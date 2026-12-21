const fs = require('fs');
const csv = require('csv-parser');
const xlsx = require('xlsx');
const { PrismaClient } = require('@prisma/client');
const prisma = require('../prismaClient');
const { getLeadByEmail, upsertUnifiedLead, updateLeadFields, updateUnifiedLeadStatus, getAllActiveLeads, getCompanyEmailContacts, getManualLeads, getActiveUserById, createManualLead, updateManualLead, recordEmailHistory, upsertEmailLead, upsertWhatsAppLead, syncCompanyWhatsAppLead, deleteUnifiedLead, getUnifiedLeadByIdentifier, updateEmailLeadStatus, updateUnifiedLeadEmailStatus } = require('../unifiedDb');
const { getScopeUserIds, inScope, leadAccessWhere, canAccessLead } = require('../middleware/auth');
const { cleanFollowUpNote } = require('../services/geminiService');
const ExcelJS = require('exceljs');
const { findProductColumn, normalizeLeadProduct, normalizeCountry, detectCountry } = require('../utils/helpers');
const { phoneError, hasContact, CONTACT_REQUIRED_MESSAGE } = require('../utils/contactValidation');
const { getPendingWhatsAppReplyFollowUps, getWhatsAppReplyMessageStatuses } = require('../services/whatsappReplyFollowUpService');
const {
  sendTemplate,
  readImportRows,
  normalizeImportRow,
  getImportText,
  getImportPhoneText,
  createDuplicateTracker,
  startImportProgress,
  writeImportProgress,
  finishImportProgress,
  failImportProgress,
} = require('../utils/excelImport');

const LEAD_TEMPLATE_COLUMNS = [
  'full_name',
  'email',
  'phone_number',
  'whatsapp_number',
  'company_name',
  'role',
  'linkedin_url',
  'facebook_url',
  'source',
  'note',
  'address',
  'country',
  'assigned_user_name',
];

function isValidImportFile(file) {
  return file && /\.(xlsx|xls|csv)$/i.test(file.originalname);
}

async function getSelectedImportUser(userId) {
  const parsedId = Number(userId);
  if (!Number.isInteger(parsedId) || parsedId < 1) return null;
  return getActiveUserById(parsedId);
}

async function getImportUserId(row, selectedUser, usersByName) {
  const assignedUserName = getImportText(row, 'assigned_user_name', 'assigned_user', 'user_name');
  if (!assignedUserName) return selectedUser.id;
  const user = usersByName.get(assignedUserName.toLowerCase());
  return user?.id || null;
}

async function sendLeadTemplate(req, res) {
  const userId = Number(req.query.user_id) || req.user?.id;
  const source = typeof req.query.source === 'string' ? req.query.source.trim() : '';
  try {
    const user = await getActiveUserById(userId);

    sendTemplate(res, {
      filename: 'leads_template.xlsx',
      sheetName: 'Leads',
      columns: LEAD_TEMPLATE_COLUMNS,
      assignedUserName: user?.employee_name || '',
      source,
    });
  } catch (error) {
    console.error('Failed to create lead import template:', error.message);
    return res.status(500).json({ error: 'Failed to create lead import template.' });
  }
}

async function importManualLeads(req, res) {
  if (!isValidImportFile(req.file)) {
    return res.status(400).json({ error: 'Upload a CSV, XLS, or XLSX template.' });
  }

  try {
    // Assigned user is optional: fall back to the person uploading
    const selectedUser =
      (await getSelectedImportUser(req.body?.user_id)) ||
      (await getActiveUserById(req.user.id));
    if (!selectedUser) {
      return res.status(400).json({ error: 'Your user account is not active.' });
    }
    const importScope = await getScopeUserIds(req.user);
    const rows = readImportRows(req.file.buffer);
    const activeUsers = await prisma.users.findMany({
      where: { is_active: true },
      select: { id: true, employee_name: true },
    });
    const [existingLeads, existingCompanies, existingEmailLeads, existingWhatsAppLeads] = await Promise.all([
      prisma.leads.findMany({ select: { email: true, phone_number: true, whatsapp_number: true } }),
      prisma.company.findMany({ select: { email: true, phone_number: true, whatsapp_number: true } }),
      prisma.emailLeads.findMany({ select: { email: true, phone: true } }),
      prisma.whatsAppLeads.findMany({ select: { email: true, whatsapp_number: true } }),
    ]);
    const duplicateTracker = createDuplicateTracker(
      [
        ...existingLeads,
        ...existingCompanies,
        ...existingEmailLeads.map((lead) => ({ ...lead, phone_number: lead.phone })),
        ...existingWhatsAppLeads,
      ],
      'email',
      ['phone_number', 'whatsapp_number']
    );
    const usersByName = new Map(activeUsers.map((user) => [user.employee_name.trim().toLowerCase(), user]));
    let imported = 0;
    const errors = [];
    const duplicates = [];
    startImportProgress(res, rows.length);
    let processed = 0;

    for (const [index, rawRow] of rows.entries()) {
      const row = normalizeImportRow(rawRow);
      const full_name = getImportText(row, 'full_name', 'name');
      const values = {
        full_name,
        email: getImportText(row, 'email').toLowerCase() || null,
        phone_number: getImportPhoneText(row, 'phone_number', 'phone'),
        whatsapp_number: getImportPhoneText(row, 'whatsapp_number'),
        company_name: getImportText(row, 'company_name', 'company'),
        role: getImportText(row, 'role', 'designation'),
        linkedin_url: /linkedin\.com\/in\//i.test(getImportText(row, 'linkedin_url')) ? getImportText(row, 'linkedin_url') : '',
        facebook_url: getImportText(row, 'facebook_url'),
        source: getImportText(row, 'source') || 'Manual Entry',
        note: getImportText(row, 'note'),
        address: getImportText(row, 'address'),
        country: normalizeCountry(getImportText(row, 'country')),
      };
      if (!values.country) values.country = detectCountry({ address: values.address, phone: values.phone_number, whatsapp: values.whatsapp_number });

      if (!Object.values(values).some(Boolean)) {
        writeImportProgress(res, ++processed, rows.length);
        continue;
      }
      if (!full_name) {
        errors.push({ row: index + 2, name: full_name || 'Unnamed lead', error: 'Full name is required.' });
        writeImportProgress(res, ++processed, rows.length);
        continue;
      }
      if (values.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(values.email)) {
        errors.push({ row: index + 2, name: full_name, error: 'Email is invalid.' });
        writeImportProgress(res, ++processed, rows.length);
        continue;
      }
            const importPhoneErr = phoneError(values.phone_number, 'Phone number') ||
        phoneError(values.whatsapp_number, 'WhatsApp number');
      if (importPhoneErr) {
        errors.push({ row: index + 2, name: full_name, error: importPhoneErr });
        writeImportProgress(res, ++processed, rows.length);
        continue;
      }
      if (!hasContact(values.email, values.phone_number, values.whatsapp_number)) {
        errors.push({ row: index + 2, name: full_name, error: CONTACT_REQUIRED_MESSAGE });
        writeImportProgress(res, ++processed, rows.length);
        continue;
      }
      const tooLong = Object.entries(values).some(([field, value]) =>
        value && value.length > (field === 'note' || field === 'address' ? 2000 : 255)
      );
      if (tooLong) {
        errors.push({ row: index + 2, name: full_name, error: 'A field exceeds the allowed length.' });
        writeImportProgress(res, ++processed, rows.length);
        continue;
      }

      const userId = await getImportUserId(row, selectedUser, usersByName);
      if (!userId) {
        errors.push({ row: index + 2, name: full_name, error: 'Assigned User Name does not match an active employee.' });
        writeImportProgress(res, ++processed, rows.length);
        continue;
      }
      if (!inScope(importScope, userId)) {
        errors.push({ row: index + 2, name: full_name, error: 'You can only upload leads for yourself or your team members.' });
        writeImportProgress(res, ++processed, rows.length);
        continue;
      }

      const phoneValues = [values.phone_number, values.whatsapp_number];
      const duplicateReason = duplicateTracker.find(values.email, phoneValues);
      if (duplicateReason) {
        duplicates.push({
          row: index + 2,
          name: values.full_name,
          email: values.email,
          phone: values.phone_number || values.whatsapp_number,
          reason: `Duplicate ${duplicateReason}`,
        });
        writeImportProgress(res, ++processed, rows.length);
        continue;
      }

      try {
        await createManualLead({
          ...values,
          user_id: userId,
          status: 'new',
          email_status: 'not sent',
        });
        duplicateTracker.remember(values.email, phoneValues);
        imported += 1;
      } catch (error) {
        if (error.code === 'P2002') {
          duplicates.push({
            row: index + 2,
            name: values.full_name,
            email: values.email,
            phone: values.phone_number || values.whatsapp_number,
            reason: 'Duplicate email',
          });
        } else {
          console.error(`Failed to import lead row ${index + 2}:`, error.message);
          errors.push({ row: index + 2, name: full_name, error: 'Failed to save this lead.' });
        }
      }
      writeImportProgress(res, ++processed, rows.length);
    }

    finishImportProgress(res, {
      imported,
      skipped: errors.length + duplicates.length,
      duplicates,
      errors,
    });
  } catch (error) {
    console.error('Failed to import manually added leads:', error.message);
    failImportProgress(res, error.message || 'Failed to read the uploaded spreadsheet.');
  }
}

async function getAllLeads(req, res) {
  try {
    res.json(await getAllActiveLeads());
  } catch (err) {
    console.error("Failed to fetch unified leads:", err.message);
    res.status(500).json({
      error: "Failed to fetch customers"
    });
  }
}

// Checks that the signed-in user may touch this lead. Returns the lead's owner info,
// or sends the 404/403 response itself and returns null.
async function authorizeLead(req, res, id) {
  const lead = await prisma.leads.findUnique({ where: { id }, select: { id: true, user_id: true, called_by_user_id: true, uploaded_team_id: true, transferred_at: true } });
  if (!lead) { res.status(404).json({ error: 'Lead not found.' }); return null; }
  const scope = await getScopeUserIds(req.user);
  if (!canAccessLead(req.user, scope, lead)) {
    // a lead this team sent away stays visible but read-only
    const sent = scope
      ? await prisma.lead_transfers.findFirst({ where: { lead_id: id, from_user_id: { in: scope } }, select: { id: true } }).catch(() => null)
      : null;
    res.status(403).json({
      error: sent
        ? 'This lead was sent to another team. Only the receiving team can edit it.'
        : 'This lead belongs to another employee.',
    });
    return null;
  }
  return lead;
}

async function getManualLeadsController(req, res) {
  try {
    const scope = await getScopeUserIds(req.user);
    const startedAt = Date.now();
    const rows = await getManualLeads(scope, { where: leadAccessWhere(req.user, scope), can: (lead) => canAccessLead(req.user, scope, lead) });
    const took = Date.now() - startedAt;
    if (took > 500) console.log(`[manual-leads] ${rows.length} rows in ${took} ms for user ${req.user.id}`);
    res.json(rows);
  } catch (err) {
    console.error("Failed to fetch manually added leads:", err.message);
    res.status(500).json({ error: "Failed to fetch manually added leads" });
  }
}

async function createManualLeadController(req, res) {
  const body = req.body || {};
  const userIdValue = body.user_id;
  let userId = userIdValue === undefined || userIdValue === '' || userIdValue === null
    ? null
    : Number(userIdValue);
  const textFields = [
    'full_name', 'whatsapp_number', 'facebook_url', 'linkedin_url',
    'company_name', 'phone_number', 'role', 'source', 'status', 'note', 'address', 'country'
  ];
  const lead = Object.fromEntries(textFields.map((field) => [
    field,
    body[field] === undefined || body[field] === null
      ? null
      : typeof body[field] === 'string' ? body[field].trim() || null : undefined
  ]));
  if (body.email !== undefined && body.email !== null && typeof body.email !== 'string') {
    return res.status(400).json({ error: 'Email must be text.' });
  }
  lead.email = typeof body.email === 'string' ? body.email.trim().toLowerCase() || null : null;
  lead.status = lead.status || 'new';
  if (body.email_status !== undefined && body.email_status !== null &&
      typeof body.email_status !== 'string') {
    return res.status(400).json({ error: 'Email status must be text.' });
  }
  lead.email_status = typeof body.email_status === 'string'
    ? body.email_status.trim().toLowerCase() || 'not sent'
    : 'not sent';

  if (textFields.some((field) =>
  body[field] !== undefined &&
  body[field] !== null &&
  typeof body[field] !== 'string'
)) {
    return res.status(400).json({ error: "Lead fields must contain valid text values." });
  }
  if (userId !== null && (!Number.isInteger(userId) || userId < 1)) {
    return res.status(400).json({ error: "Select a valid employee." });
  }
  if (!lead.full_name) {
    return res.status(400).json({ error: "Full name is required." });
  }
  if (lead.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(lead.email)) {
    return res.status(400).json({ error: "Enter a valid email address." });
  }
  {
    const pErr = phoneError(lead.phone_number, 'Phone number') || phoneError(lead.whatsapp_number, 'WhatsApp number');
    if (pErr) return res.status(400).json({ error: pErr });
    if (!hasContact(lead.email, lead.phone_number, lead.whatsapp_number)) {
      return res.status(400).json({ error: CONTACT_REQUIRED_MESSAGE });
    }
  }
  if (textFields.some((field) => lead[field] &&
      lead[field].length > (field === 'note' || field === 'address' ? 2000 : 255)) ||
      (lead.email && lead.email.length > 255)) {
    return res.status(400).json({ error: "Field length exceeds the allowed limit." });
  }
  if (!['not sent', 'new', 'sent', 'failed'].includes(lead.email_status)) {
    return res.status(400).json({ error: "Email status must be Not Sent, New, Sent, or Failed." });
  }

  try {
    const scope = await getScopeUserIds(req.user);
    if (scope !== null) {
      // callers and team leads can only create leads for themselves / their team
      if (userId === null) userId = req.user.id;
      if (!scope.includes(userId)) {
        return res.status(403).json({ error: "You can only assign leads to yourself or your team." });
      }
    }
    lead.user_id = userId;
    if (userId !== null && !(await getActiveUserById(userId))) {
      return res.status(400).json({ error: "Selected employee was not found or is inactive." });
    }
    res.status(201).json(await createManualLead(lead));
  } catch (err) {
    if (err.code === 'P2002') {
      return res.status(409).json({ error: "A lead with this email already exists." });
    }
    console.error("Failed to create manually added lead:", err.message);
    res.status(500).json({ error: "Failed to save lead." });
  }
}

async function getWhatsAppLeads(req, res) {
  try {
    const companyContacts = await prisma.company.findMany({
      where: {
        OR: [
          { phone_number: { not: null } },
          { whatsapp_number: { not: null } }
        ]
      },
      orderBy: { created_at: 'desc' },
      include: { owner: { select: { employee_name: true } } }
    });
    await Promise.all(companyContacts.map(syncCompanyWhatsAppLead));
    const allLeads = await getAllActiveLeads();

    const formattedCompanies = companyContacts.map(c => ({
      id: `company-${c.id}`,
      originalId: c.id,
      name: c.full_name || c.company_name || 'Company Contact',
      email: c.email || '',
      phone: c.whatsapp_number || c.phone_number || '',
      phoneNumber: c.whatsapp_number || c.phone_number || '',
      whatsappNumber: c.whatsapp_number || c.phone_number || '',
      company: c.company_name || '',
      role: c.role || '',
      status: c.status || 'new',
      whatsappStatus: c.status === 'sent' ? 'sent' : (c.status === 'failed' ? 'failed' : 'not sent'),
      whatsappBookDemoClickCount: c.demo_click_count || 0,
      whatsappVideoClickCount: c.video_click_count || 0,
      read: Boolean(c.whatsapp_read),
      failureReason: c.status === 'failed' ? 'Message undeliverable' : null,
      createdByName: c.owner?.employee_name || null,
      isCompanyContact: true,
      isWhatsAppLead: true,
      created_at: c.created_at
    }));

    const rawLeads = [
      ...formattedCompanies,
      ...allLeads.filter(lead => lead.isWhatsAppLead || lead.whatsappNumber || lead.phone || lead.phoneNumber)
    ];

    const seenMap = new Map();
    const unique = [];
    for (const lead of rawLeads) {
      const p = (lead.whatsappNumber || lead.phoneNumber || lead.phone || '').trim();
      const digits = p.replace(/\D/g, '');
      const key = digits.length >= 10 ? digits.slice(-10) : p;
      if (!key) continue;
      if (seenMap.has(key)) {
        const existing = seenMap.get(key);
        if (!existing.read && lead.read) existing.read = true;
        if ((!existing.whatsappStatus || existing.whatsappStatus === 'not sent') && lead.whatsappStatus && lead.whatsappStatus !== 'not sent') {
          existing.whatsappStatus = lead.whatsappStatus;
        }
        if ((!existing.status || existing.status === 'new') && lead.status && lead.status !== 'new') {
          existing.status = lead.status;
        }
        if (!existing.failureReason && lead.failureReason) {
          existing.failureReason = lead.failureReason;
        }
        if (!existing.createdByName && lead.createdByName) {
          existing.createdByName = lead.createdByName;
        }
        if ((!existing.whatsappTemplateStatuses || !existing.whatsappTemplateStatuses.length) && lead.whatsappTemplateStatuses?.length) {
          existing.whatsappTemplateStatuses = lead.whatsappTemplateStatuses;
        }
        continue;
      }
      lead.read = Boolean(lead.read);
      seenMap.set(key, lead);
      unique.push(lead);
    }

    const contactByIdentifier = new Map();
    const contactEmails = new Set();
    const contactPhoneSuffixes = new Set();
    for (const lead of unique) {
      const phone = String(lead.whatsappNumber || lead.phoneNumber || lead.phone || '').trim();
      const digits = phone.replace(/\D/g, '');
      const phoneKey = digits.length >= 10 ? digits.slice(-10) : phone;
      if (phoneKey) {
        contactByIdentifier.set(phoneKey, lead);
        contactPhoneSuffixes.add(phoneKey);
      }
      if (lead.email) {
        const email = String(lead.email).trim().toLowerCase();
        contactByIdentifier.set(email, lead);
        contactEmails.add(email);
      }
    }

    const statusIdentityFilters = [
      ...(contactEmails.size ? [{ email: { in: [...contactEmails] } }] : []),
      ...[...contactPhoneSuffixes].map((suffix) => ({ email: { contains: suffix } })),
    ];
    const conversationStatuses = statusIdentityFilters.length
      ? await prisma.lead_status.findMany({
        where: {
          channel: 'whatsapp',
          action: { in: ['chat_received', 'button_reply_received', 'whatsapp_conversation', 'demo_clicked', 'video_clicked'] },
          OR: statusIdentityFilters,
        },
        select: { email: true, action: true, metadata: true },
      })
      : [];
    for (const status of conversationStatuses) {
      const identifier = String(status.email || '').trim().toLowerCase();
      const digits = identifier.replace(/\D/g, '');
      const contact = contactByIdentifier.get(identifier)
        || (digits.length >= 10 ? contactByIdentifier.get(digits.slice(-10)) : null);
      if (!contact) continue;

      const chatHistory = status.metadata?.Chat;
      const hasInboundChat = Array.isArray(chatHistory)
        ? chatHistory.some((chat) => chat?.direction !== 'outbound')
        : Boolean(chatHistory && chatHistory.direction !== 'outbound');
      if (
        status.action === 'chat_received' ||
        status.action === 'button_reply_received' ||
        (status.action === 'whatsapp_conversation' && hasInboundChat)
      ) {
        contact.hasWhatsAppReply = true;
      }
      if (
        status.action === 'demo_clicked' ||
        status.action === 'video_clicked' ||
        status.metadata?.Button
      ) {
        contact.hasWhatsAppButtonClick = true;
      }
    }

    try {
      const pendingReplyFollowUps = await getPendingWhatsAppReplyFollowUps();
      for (const [phoneKey, pending] of pendingReplyFollowUps) {
        const contact = contactByIdentifier.get(phoneKey);
        if (contact) {
          contact.replyFollowUpDueAt = pending.dueAt;
          contact.replyFollowUpOverdue = pending.overdue;
        }
      }
    } catch (pendingErr) {
      console.error('Failed to load pending WhatsApp reply follow-ups:', pendingErr.message);
    }

    try {
      const replyMessageStatuses = await getWhatsAppReplyMessageStatuses();
      for (const [phoneKey, replyStatus] of replyMessageStatuses) {
        const contact = contactByIdentifier.get(phoneKey);
        if (contact) {
          contact.replyMessageStatus = replyStatus.status;
          contact.replyMessageFailureReason = replyStatus.failureReason;
        }
      }
    } catch (replyStatusErr) {
      console.error('Failed to load WhatsApp reply message statuses:', replyStatusErr.message);
    }

    res.json(unique);
  } catch (err) {
    console.error("Failed to fetch WhatsApp leads:", err.message);
    res.status(500).json({
      error: "Failed to fetch WhatsApp leads"
    });
  }
}

async function getEmailLeads(req, res) {
  try {
    const [allLeads, companyContacts] = await Promise.all([
      getAllActiveLeads(),
      getCompanyEmailContacts()
    ]);
    const ownerByEmail = new Map();
    for (const lead of allLeads) {
      if (!lead.email || (lead.user_id == null && !lead.createdByName)) continue;
      const emailKey = lead.email.toLowerCase();
      if (!ownerByEmail.has(emailKey)) {
        ownerByEmail.set(emailKey, { user_id: lead.user_id, createdByName: lead.createdByName });
      }
    }

    const leadsByEmail = new Map();
    for (const lead of [...allLeads, ...companyContacts]) {
      if (!lead.email) continue;
      const emailKey = lead.email.toLowerCase();
      const existing = leadsByEmail.get(emailKey);
      if (!existing || lead.isEmailLead) {
        leadsByEmail.set(emailKey, lead);
      }
    }

    const result = [...leadsByEmail.entries()].map(([emailKey, lead]) => {
      const owner = ownerByEmail.get(emailKey);
      if (!owner) return lead;
      return {
        ...lead,
        user_id: lead.user_id ?? owner.user_id,
        createdByName: lead.createdByName ?? owner.createdByName,
      };
    });

    res.json(result);
  } catch (err) {
    console.error("Failed to fetch Email leads:", err.message);
    res.status(500).json({
      error: "Failed to fetch Email leads"
    });
  }
}

async function updateStatus(req, res) {
  const email = req.params.email;
  const { status } = req.body || {};

  if (status !== 'converted_to_lead') {
    return res.status(400).json({
      error: "Only Converted to Lead can be set manually"
    });
  }

  try {
    const updatedLead = await updateLeadFields(email, { status });
    if (!updatedLead) {
      return res.status(404).json({
        error: "Lead not found"
      });
    }

    await updateUnifiedLeadStatus(updatedLead, "manual", status, "converted_to_lead", {
      manual: true
    });

    res.json({
      success: true,
      lead: await getLeadByEmail(email)
    });
  } catch (error) {
    console.error("Manual lead status update failed:", error.message);
    res.status(500).json({
      error: "Failed to update lead status"
    });
  }
}

async function deleteLead(req, res) {
  const identifier = req.body.identifier;

  try {
    // only the lead's owner (or the super admin) can delete a single lead
    if (req.user.role !== 'super_admin') {
      const existing = await getUnifiedLeadByIdentifier(identifier);
      if (existing && existing.user_id !== req.user.id) {
        return res.status(403).json({ error: 'Only the lead owner can delete this lead.' });
      }
    }
    const deleted = await deleteUnifiedLead(identifier);

    if (!deleted) {
      return res.status(404).json({
        error: "Lead not found"
      });
    }

    res.json({
      success: true,
      message: "Lead deleted successfully",
      identifier
    });

  } catch (error) {
    if (error.code === 'P2025') {
      res.status(404).json({
        error: "Lead not found"
      });
    } else {
      res.status(500).json({
        error: "Failed to delete lead"
      });
    }
  }
}

async function saveLeads(results, filePath, res) {
  let added = 0;
  let skipped = 0;

  for (let user of results) {
    try {
      const existing = await getUnifiedLeadByIdentifier(user.email || user.phone);
      const isDeleted = existing && (existing.status === 'deleted' || existing.Status === 'deleted' || existing.status === 'lead_deleted');
      const isNew = !existing || isDeleted;
      let emailTargetStatus = 'new';
      if (!isDeleted && existing?.isEmailLead) {
        emailTargetStatus = existing.status || 'new';
      } else if (!isDeleted && existing?.email_status === 'sent') {
        emailTargetStatus = ['clicked', 'converted_to_lead', 'follow_up_sent'].includes(existing.status)
          ? existing.status
          : 'sent';
      } else if (!isDeleted && existing?.email_status === 'failed') {
        emailTargetStatus = 'failed';
      }
      const whatsappTargetStatus = isDeleted
        ? 'new'
        : existing?.whatsappStatus || (existing?.isWhatsAppLead ? existing.status : null) || 'new';

      if (user.email) {
         await upsertEmailLead({
           name: user.name,
           email: user.email,
           phone: user.phone,
           project: user.product_type || 'workflow_ai',
           source: "File Upload",
           status: emailTargetStatus
         }, "email_excel_uploaded");
      }

      if (user.phone) {
         await upsertWhatsAppLead({
           name: user.name,
           email: user.email,
           phone: user.phone,
           project: user.product_type || 'workflow_ai',
           source: "File Upload",
           status: whatsappTargetStatus
         }, "whatsapp_excel_uploaded");
      }

      await upsertUnifiedLead({
        name: user.name,
        email: user.email,
        phoneNumber: user.phone,
        product_type: user.product_type || 'workflow_ai',
        metadata: {
          product_type: user.product_type || 'workflow_ai'
        },
        source: "File Upload",
        Status: emailTargetStatus,
        user_id: user.user_id
      }, "excel_uploaded");

      if (!isNew) {
        skipped++;
      } else {
        added++;
      }
    } catch (err) {
      console.log("Lead save error:", err.message);
    }
  }

  if (filePath) {
    fs.unlinkSync(filePath);
  }

  return res.json({
    message: `Added ${added} new leads. Updated ${skipped} existing leads. This upload batch contains ${results.length} campaign leads.`,
    campaignLeadCount: results.length
  });
}

async function uploadLeads(req, res) {
  try {
    if (!req.file) {
      return res.status(400).json({
        error: "No file uploaded"
      });
    }

    const userId = req.body?.user_id === undefined || req.body.user_id === ''
      ? null
      : Number(req.body.user_id);
    if (userId !== null && (!Number.isInteger(userId) || userId < 1 || !(await getActiveUserById(userId)))) {
      fs.unlinkSync(req.file.path);
      return res.status(400).json({ error: "Select a valid active employee for this upload." });
    }

    const fileName = req.file.originalname.toLowerCase();
    const results = [];
    console.log("------ UPLOAD DEBUG LOGS ------");
    console.log("Uploaded filename:", req.file.originalname);

    if (fileName.endsWith('.csv')) {
      fs.createReadStream(req.file.path)
        .pipe(
          csv({
            mapHeaders: ({ header }) =>
              header.toLowerCase().trim()
          })
        )
        .on('data', (data) => {
          const keys = Object.keys(data);
          if (results.length === 0) {
            console.log("CSV Columns detected:", keys);
          }

          const nameKey =
            keys.find(k => k.includes('name'));

          const emailKey =
            keys.find(k => k.includes('email'));

          const phoneKey = keys.find(k => k.includes('phone'));
          const productKey = findProductColumn(keys);

          if (results.length === 0) {
            console.log("CSV First row detected keys -> emailKey:", emailKey, "nameKey:", nameKey);
          }

          const name =
            nameKey ? String(data[nameKey]).trim() : "";

          const email =
            emailKey ? String(data[emailKey]).trim() : "";

          const phone =
            phoneKey ? String(data[phoneKey]).trim() : "";

          if (email || phone) {
            results.push({
              name,
              email,
              phone,
              product_type: normalizeLeadProduct(productKey ? data[productKey] : ''),
              user_id: userId
            });
          }
        })
        .on('end', async () => {
          console.log(`CSV Extract Complete. Final results.length: ${results.length}`);
          console.log("Sample extracted rows:", results.slice(0, 2));
          await saveLeads(results, req.file.path, res);
        });

    } else if (
      fileName.endsWith('.xlsx') ||
      fileName.endsWith('.xls')
    ) {
      const workbook = xlsx.readFile(req.file.path);
      const sheetName = workbook.SheetNames[0];
      const sheet = workbook.Sheets[sheetName];

      const rows =
        xlsx.utils.sheet_to_json(sheet, {
          defval: ""
        });

      console.log("XLSX Total raw rows read:", rows.length);
      if (rows.length > 0) {
        console.log("XLSX Columns detected (from first row):", Object.keys(rows[0]));
      }

      rows.forEach((data, index) => {
        const keys = Object.keys(data);

        const nameKey =
          keys.find(k =>
            k.toLowerCase().includes('name')
          );

        const emailKey =
          keys.find(k =>
            k.toLowerCase().includes('email')
          );

        const phoneKey =
          keys.find(k =>
            k.toLowerCase().includes('phone')
          );
        const productKey = findProductColumn(keys);

        if (index === 0) {
          console.log("XLSX First row detected keys -> emailKey:", emailKey, "nameKey:", nameKey);
        }

        const name =
          nameKey ? String(data[nameKey]).trim() : "";

        const email =
          emailKey ? String(data[emailKey]).trim() : "";

        const phone =
          phoneKey ? String(data[phoneKey]).trim() : "";

        if (email || phone) {
          results.push({
            name,
            email,
            phone,
            product_type: normalizeLeadProduct(productKey ? data[productKey] : ''),
            user_id: userId
          });
        }
      });

      console.log(`XLSX Extract Complete. Final results.length: ${results.length}`);
      console.log("Sample extracted rows:", results.slice(0, 2));

      await saveLeads(results, req.file.path, res);

    } else {
      fs.unlinkSync(req.file.path);

      return res.status(400).json({
        error: "Invalid file type. Please upload CSV, XLSX, or XLS file."
      });
    }

  } catch (err) {
    console.error("Upload error:", err.message);
    res.status(500).json({
      error: "Upload failed"
    });
  }
}

async function uploadSingleLead(req, res) {
  try {
    const data = req.body;
    const userId = data?.user_id === undefined || data.user_id === '' || data.user_id === null
      ? null
      : Number(data.user_id);

    if (!data || (!data.email && !data.phone)) {
      return res.status(400).json({ error: "Email or phone number is required." });
    }
    if (userId !== null && (!Number.isInteger(userId) || userId < 1 || !(await getActiveUserById(userId)))) {
      return res.status(400).json({ error: "Select a valid active employee." });
    }

    const results = [{
      name: data.name || data.full_name || "",
      email: data.email || "",
      phone: data.phone || data.phone_number || data.whatsapp_number || "",
      product_type: normalizeLeadProduct(data.project || data.product_type || data.product || ""),
      user_id: userId
    }];

    // Using the same logic as CSV but without a file
    const fakeRes = {
      json: (data) => data
    };
    
    const responseData = await saveLeads(results, null, fakeRes);

    if (data.sendImmediately) {
      const { sendInitialEmail } = require('../services/emailService');
      const { sendWhatsAppTemplate } = require('../services/whatsappService');
      
      const lead = results[0];
      let emailSent = false;
      try {
        if (lead.email) {
          const brevoResult = await sendInitialEmail(lead, lead.product_type);
          emailSent = true;
          try {
            await recordEmailHistory({
              email: lead.email,
              status: 'sent',
              eventType: 'initial',
              attemptNumber: 1,
              providerMessageId: brevoResult?.messageId || null
            });
          } catch (historyError) {
            console.error(`Failed to record email history for ${lead.email}:`, historyError.message);
          }
          await updateUnifiedLeadEmailStatus(lead.email, "sent");
        }
        if (lead.phone) {
          await sendWhatsAppTemplate(lead, lead.product_type);
        }
      } catch (sendErr) {
        if (lead.email && !emailSent) {
          try {
            await recordEmailHistory({
              email: lead.email,
              status: 'failed',
              eventType: 'initial',
              attemptNumber: 1,
              errorMessage: sendErr.message
            });
          } catch (historyError) {
            console.error(`Failed to record email history for ${lead.email}:`, historyError.message);
          }
        }
        console.error("Error sending immediate campaign to single lead:", sendErr.message);
      }
    }

    return res.json(responseData);

  } catch (err) {
    console.error("Single lead upload error:", err.message);
    res.status(500).json({ error: "Failed to save and send to lead" });
  }
}

async function updateManualLeadController(req, res) {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id < 1) {
    return res.status(400).json({ error: 'Invalid lead ID.' });
  }

  const body = req.body || {};
  const userIdValue = body.user_id;
  let userId = userIdValue === undefined || userIdValue === '' || userIdValue === null
    ? null
    : Number(userIdValue);

  const textFields = [
    'full_name', 'whatsapp_number', 'facebook_url', 'linkedin_url',
    'company_name', 'phone_number', 'role', 'source', 'status', 'note', 'address'
  ];
  const lead = Object.fromEntries(textFields.map((field) => [
  field,
  body[field] === undefined
    ? undefined
    : body[field] === null
      ? null
      : typeof body[field] === 'string'
        ? body[field].trim() || null
        : undefined
]));
  if (body.email !== undefined && body.email !== null && typeof body.email !== 'string') {
    return res.status(400).json({ error: 'Email must be text.' });
  }
  if (body.email !== undefined) {
    lead.email = typeof body.email === 'string' ? body.email.trim().toLowerCase() || null : null;
  }

  if (body.full_name !== undefined && !lead.full_name) {
    return res.status(400).json({ error: 'Full name cannot be empty.' });
  }

  if (textFields.some((field) =>
  body[field] !== undefined &&
  body[field] !== null &&
  typeof body[field] !== 'string'
)) {
    return res.status(400).json({ error: 'Lead fields must contain valid text values.' });
  }
  if (userId !== null && (!Number.isInteger(userId) || userId < 1)) {
    return res.status(400).json({ error: 'Select a valid employee.' });
  }
  if (lead.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(lead.email)) {
    return res.status(400).json({ error: 'Enter a valid email address.' });
  }
  {
    const pErr = phoneError(lead.phone_number, 'Phone number') || phoneError(lead.whatsapp_number, 'WhatsApp number');
    if (pErr) return res.status(400).json({ error: pErr });
  }
  if (textFields.some((field) => lead[field] &&
      lead[field].length > (field === 'note' || field === 'address' ? 2000 : 255)) ||
      (lead.email && lead.email.length > 255)) {
    return res.status(400).json({ error: 'Field length exceeds the allowed limit.' });
  }
  if (lead.email_status && !['not sent', 'new', 'sent', 'failed'].includes(lead.email_status)) {
    return res.status(400).json({ error: 'Email status must be Not Sent, New, Sent, or Failed.' });
  }

  try {
    if (!(await authorizeLead(req, res, id))) return;
    const scope = await getScopeUserIds(req.user);
    if (scope !== null) {
      if (userId === null) userId = req.user.id;
      if (!scope.includes(userId)) {
        return res.status(403).json({ error: 'You can only assign leads to yourself or your team.' });
      }
    }
    lead.user_id = userId;
    const updated = await updateManualLead(id, lead);
    if (!updated) return res.status(404).json({ error: 'Lead not found or not a manual lead.' });
    res.json(updated);
  } catch (err) {
    if (err.code === 'P2002') {
      return res.status(409).json({ error: 'A lead with this email already exists.' });
    }
    console.error('Failed to update manual lead:', err.message);
    res.status(500).json({ error: 'Failed to update lead.' });
  }
}

async function deleteManualLeadController(req, res) {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id < 1) {
    return res.status(400).json({ error: 'Invalid lead ID.' });
  }

  try {
    const lead = await prisma.leads.findUnique({ where: { id } });
    if (!lead) return res.status(404).json({ error: 'Lead not found.' });

    // only the lead's owner (or the super admin) can delete a single lead
    // Any member of the lead owner's team can delete the lead.
// Super Admin and Admin retain their existing wider access.
const scope = await getScopeUserIds(req.user);

if (!canAccessLead(req.user, scope, lead)) {
  return res.status(403).json({
    error: 'You can only delete leads belonging to yourself or your team.'
  });
}

    await prisma.lead_status.deleteMany({ where: { lead_id: id } }).catch(() => {});
    await prisma.automation_logs.deleteMany({ where: { lead_id: id } }).catch(() => {});
    await prisma.leads.delete({ where: { id } });

    if (lead.email) {
      await prisma.emailLeads.deleteMany({ where: { email: lead.email } }).catch(() => {});
    }

    res.json({ success: true, message: 'Lead deleted successfully.' });
  } catch (err) {
    console.error('Failed to delete manual lead:', err.message);
    res.status(500).json({ error: 'Failed to delete lead.' });
  }
}async function updateLeadCallStatus(req, res) {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id < 1) {
    return res.status(400).json({ error: 'Invalid lead ID.' });
  }
  const { is_called, called_by_user_id } = req.body;
  const nextCalled = Boolean(is_called);
  const nextCaller = called_by_user_id ? Number(called_by_user_id) : null;
  try {
    if (!(await authorizeLead(req, res, id))) return;
    const scope = await getScopeUserIds(req.user);
    if (nextCaller !== null && scope !== null && !scope.includes(nextCaller)) {
      return res.status(403).json({ error: 'You can only mark calls for yourself or your team.' });
    }
    const existing = await prisma.leads.findUnique({
      where: { id },
      select: { is_called: true, called_by_user_id: true, called_at: true, called_team_id: true },
    });
    if (!existing) {
      return res.status(404).json({ error: 'Lead not found.' });
    }
    const changed = nextCalled && (!existing.is_called || existing.called_by_user_id !== nextCaller);
    const calledAt = !nextCalled ? null : changed ? new Date() : existing.called_at;
    // Team this call is credited to. Set when the lead first becomes called or the caller changes, then kept.
    let calledTeamId = existing.called_team_id;
    if (!nextCalled) {
      calledTeamId = null;
    } else if (changed) {
      const caller = nextCaller
        ? await prisma.users.findUnique({ where: { id: nextCaller }, select: { team_id: true } })
        : null;
      calledTeamId = caller ? caller.team_id : null;
    }

    const updated = await prisma.leads.update({
      where: { id },
      data: {
        is_called: nextCalled,
        called_by_user_id: nextCaller,
        called_at: calledAt,
        called_team_id: calledTeamId,
        updated_at: new Date(),
      },
      select: {
        id: true,
        is_called: true,
        called_by_user_id: true,
        called_by: { select: { employee_name: true } },
      },
    });
// Call log: one entry per person per lead, kept for good. Transfers, re-assignments and team moves never remove it.
    if (nextCalled && nextCaller && changed) {
      try {
        await prisma.call_log.createMany({
          data: [{ lead_id: id, user_id: nextCaller, team_id: calledTeamId, called_at: calledAt || new Date() }],
          skipDuplicates: true,
        });
      } catch (logError) {
        console.error('Failed to write the call log:', logError.message);
      }
    }
    return res.json({ success: true, data: updated });
    } catch (err) {
    console.error('Failed to update call status:', err.message);
    return res.status(500).json({ error: 'Failed to update call status.' });
  }
}
async function bulkDeleteManualLeads(req, res) {
  
  if (req.user?.role !== 'super_admin') {
    return res.status(403).json({
      error: 'Only Super Admin can bulk delete leads.'
    });
  }

  const ids = [...new Set((req.body?.ids || []).map(Number))]
    .filter((n) => Number.isInteger(n) && n > 0);
try {
    const leads = await prisma.leads.findMany({
      where: { id: { in: ids } },
      select: { id: true, email: true },
    });
    const foundIds = leads.map((l) => l.id);
    const emails = leads.map((l) => l.email).filter(Boolean);

    await prisma.lead_status.deleteMany({ where: { lead_id: { in: foundIds } } }).catch(() => {});
    await prisma.automation_logs.deleteMany({ where: { lead_id: { in: foundIds } } }).catch(() => {});
    await prisma.leads.deleteMany({ where: { id: { in: foundIds } } });
    if (emails.length) {
      await prisma.emailLeads.deleteMany({ where: { email: { in: emails } } }).catch(() => {});
    }

    res.json({ success: true, deleted: foundIds.length });
  } catch (err) {
    console.error('Failed to bulk delete leads:', err.message);
    res.status(500).json({ error: 'Failed to delete selected leads.' });
  }
}
const LEAD_STATUS_VALUES = ['interested', 'not_interested', 'converted', 'invalid_number', 'refer_someone', 'call_not_attended'];
const LINKEDIN_STATUS_VALUES = ['connect_sent', 'accepted', 'message_sent'];

function todayInIndia() {
  return new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
}

const FOLLOWUP_MODES = ['email', 'call', 'whatsapp', 'meeting'];
const FOLLOWUP_PRIORITIES = ['Critical', 'Active', 'Nurture'];
async function updateLeadStatusFollowup(req, res) {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id < 1) {
    return res.status(400).json({ error: 'Invalid lead ID.' });
  }
  const body = req.body || {};
  const data = { updated_at: new Date() };

  try {
    if (!(await authorizeLead(req, res, id))) return;
    const existing = await prisma.leads.findUnique({
      where: { id },
      select: { id: true, converted_at: true, interested_at: true, lead_status: true, linkedin_connect_at: true, linkedin_accepted_at: true, linkedin_message_at: true },
    });
    if (!existing) return res.status(404).json({ error: 'Lead not found.' });

    if ('lead_status' in body) {
      const value = body.lead_status ? String(body.lead_status) : null;
      if (value && !LEAD_STATUS_VALUES.includes(value)) {
        return res.status(400).json({ error: 'Invalid status.' });
      }
      data.lead_status = value;
      if (value !== existing.lead_status) data.lead_status_at = value ? new Date() : null;
      data.converted_at = value === 'converted' ? (existing.converted_at || new Date()) : null;
      // Interested starts the follow-up email schedule (day 7/15/30 from this date)
      data.interested_at = value === 'interested' ? (existing.interested_at || new Date()) : null;
    }

    if ('linkedin_status' in body) {
      const li = body.linkedin_status ? String(body.linkedin_status) : null;
      if (li && !LINKEDIN_STATUS_VALUES.includes(li)) {
        return res.status(400).json({ error: 'Invalid LinkedIn status.' });
      }
      const now = new Date();
      data.linkedin_status = li;
      // each stage keeps its own date so the report can count per day; going back a step clears the later dates
      data.linkedin_connect_at = li ? (existing.linkedin_connect_at || now) : null;
      data.linkedin_accepted_at = li === 'accepted' || li === 'message_sent' ? (existing.linkedin_accepted_at || now) : null;
      data.linkedin_message_at = li === 'message_sent' ? (existing.linkedin_message_at || now) : null;
    }

    if ('followup_date' in body) {
      if (!body.followup_date) {
        data.followup_date = null;
        data.followup_note = null;
        data.followup_set_at = null;
        data.followup_note_clean = null;
        data.followup_mode = null;
        data.followup_time = null;
        data.followup_priority = null;
      } else {
        const text = String(body.followup_date);
        const parsed = new Date(`${text}T00:00:00.000Z`);
        if (!/^\d{4}-\d{2}-\d{2}$/.test(text) || Number.isNaN(parsed.getTime())) {
          return res.status(400).json({ error: 'Follow-up date must be a valid date.' });
        }
        data.followup_date = parsed;
        data.followup_note = typeof body.followup_note === 'string'
          ? body.followup_note.trim().slice(0, 1000) || null
          : null;
        data.followup_set_at = new Date();
        data.followup_note_clean = data.followup_note ? await cleanFollowUpNote(data.followup_note) : null;
        data.followup_mode = FOLLOWUP_MODES.includes(body.followup_mode) ? body.followup_mode : null;
                const timeText = body.followup_time ? String(body.followup_time).slice(0, 5) : '';
        if (timeText && !/^([01]\d|2[0-3]):[0-5]\d$/.test(timeText)) {
          return res.status(400).json({ error: 'Follow-up time must be a valid time (HH:MM).' });
        }
        const priority = FOLLOWUP_PRIORITIES.includes(body.followup_priority) ? body.followup_priority : 'Active';
        if (priority === 'Critical' && !timeText) {
          return res.status(400).json({ error: 'Critical follow-ups need a time so the 1-hour reminder can be sent.' });
        }
        data.followup_time = timeText || null;
        data.followup_priority = priority;
      }
    }

    const updated = await prisma.leads.update({
      where: { id },
      data,
      select: { id: true, lead_status: true, linkedin_status: true, converted_at: true, followup_date: true, followup_time: true, followup_priority: true, followup_note: true, followup_note_clean: true, followup_mode: true, interested_at: true },
    });
    return res.json({ success: true, data: updated });
  } catch (err) {
    console.error('Failed to update lead status/follow-up:', err.message);
    return res.status(500).json({ error: 'Failed to save.' });
  }
}

async function getLeadFollowups(req, res) {
  try {
    const today = todayInIndia();
    const scope = await getScopeUserIds(req.user);
    const rows = await prisma.leads.findMany({
      where: {
        followup_date: { gte: new Date(`${today}T00:00:00.000Z`) },
        OR: [{ lead_status: null }, { lead_status: { not: 'converted' } }],
        ...(scope && { AND: [leadAccessWhere(req.user, scope)] }),
      },
      orderBy: [{ followup_date: 'asc' }, { followup_set_at: 'asc' }],
      take: 300,
      select: {
        id: true,
        full_name: true,
        company_name: true,
        phone_number: true,
        whatsapp_number: true,
        followup_date: true,
        followup_note: true,
        lead_status: true,
        owner: { select: { employee_name: true } },
      },
    });
    return res.json({
      today,
      data: rows.map((row) => ({
        id: row.id,
        name: row.full_name,
        company: row.company_name,
        phone: row.phone_number || row.whatsapp_number || null,
        followupDate: row.followup_date.toISOString().slice(0, 10),
        note: row.followup_note,
        status: row.lead_status,
        assignedTo: row.owner?.employee_name || null,
      })),
    });
  } catch (err) {
    console.error('Failed to load follow-ups:', err.message);
    return res.status(500).json({ error: 'Failed to load follow-ups.' });
  }
}
// POST /api/manual-leads/export   body: { ids: [lead ids, in the order shown on screen] }
async function exportManualLeads(req, res) {
  try {
    const ids = (Array.isArray(req.body?.ids) ? req.body.ids : []).map(Number).filter((n) => Number.isInteger(n) && n > 0).slice(0, 20000);
    if (!ids.length) return res.status(400).json({ error: 'No leads to export.' });
    const scope = await getScopeUserIds(req.user);
    const where = { id: { in: ids } };
    if (scope !== null) where.AND = [leadAccessWhere(req.user, scope)];
    const rows = await prisma.leads.findMany({
      where,
      select: {
        id: true, full_name: true, company_name: true, email: true, phone_number: true, whatsapp_number: true,
        role: true, source: true, country: true, address: true, linkedin_url: true, linkedin_status: true,
        lead_status: true, is_called: true, followup_date: true, created_at: true,
        owner: { select: { employee_name: true } },
      },
    });
    const byId = new Map(rows.map((r) => [r.id, r]));
    const ordered = ids.map((id) => byId.get(id)).filter(Boolean);

    const LI = { connect_sent: 'Connect request sent', accepted: 'Request accepted', message_sent: 'Message sent' };
    const ST = { interested: 'Interested', not_interested: 'Not interested', converted: 'Converted', invalid_number: 'Invalid number', refer_someone: 'Refer someone', call_not_attended: 'Call not attended' };
    const day = (d) => (d ? new Date(d).toISOString().slice(0, 10) : '');

    const workbook = new ExcelJS.Workbook();
    const sheet = workbook.addWorksheet('Leads');
    const headers = ['S.No', 'Name', 'Company', 'Email', 'Phone', 'WhatsApp', 'Role', 'Source', 'Country', 'Address', 'LinkedIn URL', 'LinkedIn Status', 'Assigned User', 'Called', 'Status', 'Follow-up', 'Added'];
    sheet.columns = [6, 24, 24, 30, 16, 16, 24, 14, 20, 28, 40, 22, 18, 9, 18, 12, 12].map((width) => ({ width }));
    const head = sheet.addRow(headers);
    head.height = 26;
    head.eachCell((cell) => {
      cell.font = { bold: true, color: { argb: 'FFFFFFFF' } };
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF2563EB' } };
      cell.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
    });
    ordered.forEach((l, i) => {
      sheet.addRow([
        i + 1, l.full_name || '', l.company_name || '', l.email || '', l.phone_number || '', l.whatsapp_number || '',
        l.role || '', l.source || '', l.country || '', l.address || '', l.linkedin_url || '',
        LI[l.linkedin_status] || '', l.owner?.employee_name || '', l.is_called ? 'Yes' : 'No',
        ST[l.lead_status] || '', day(l.followup_date), day(l.created_at),
      ]);
    });
    sheet.views = [{ state: 'frozen', ySplit: 1 }];
    sheet.autoFilter = { from: 'A1', to: { row: 1, column: headers.length } };

    const buffer = await workbook.xlsx.writeBuffer();
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="leads-${day(new Date())}.xlsx"`);
    return res.send(Buffer.from(buffer));
  } catch (error) {
    console.error('Failed to export leads:', error);
    return res.status(500).json({ error: 'Failed to export leads.' });
  }
}

module.exports = {
  exportManualLeads,
  getAllLeads,
  sendLeadTemplate,
  importManualLeads,
  getManualLeadsController,
  createManualLeadController,
  updateManualLeadController,
  deleteManualLeadController,
  bulkDeleteManualLeads,
  updateLeadCallStatus,
  getWhatsAppLeads,
  getEmailLeads,
  updateStatus,
  deleteLead,
  uploadLeads,
    updateLeadStatusFollowup,
  getLeadFollowups,
  uploadSingleLead
};
module.exports.updateLeadStatusFollowup = updateLeadStatusFollowup;
module.exports.getLeadFollowups = getLeadFollowups;
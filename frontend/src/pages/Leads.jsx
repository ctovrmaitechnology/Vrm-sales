import { useMemo, useState, useEffect } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Eye,
  Download,
  Globe,
  ExternalLink,
  Pencil,
  Plus,
  Search,
  Trash2,
  X,
  Mail,
  Phone,
  Calendar,
  User,
  Layers,
  FileSpreadsheet,
  RotateCcw,
  ChevronLeft,
  ChevronRight,
  ChevronDown,
  CheckSquare,
  ArrowRightLeft,
} from 'lucide-react';
import Button from '../components/Button';
import ExcelImportControls from '../components/ExcelImportControls';
import TablePagination from '../components/TablePagination';
import TableFilters from '../components/TableFilters';
import useTableFilters, { usePersistentState } from '../hooks/useTableFilters';
import useTablePagination from '../hooks/useTablePagination';
import CategoryDropdown from '../components/CategoryDropdown';
import FollowupBell from '../components/FollowupBell';
import '../styles/leads.css';
import '../styles/whatsapp.css';
import { isAdmin, isSuperAdmin, isTeamLead, getUser } from '../utils/auth';


// Compact page list: 1 … 4 5 [6] 7 8 … 30 (never more than ~9 buttons)
const getPageList = (page, count) => {
  if (count <= 7) return Array.from({ length: count }, (_, i) => i + 1);
  const pages = new Set([1, count, page - 1, page, page + 1]);
  if (page <= 3) { pages.add(2); pages.add(3); pages.add(4); }
  if (page >= count - 2) { pages.add(count - 1); pages.add(count - 2); pages.add(count - 3); }
  const sorted = [...pages].filter((p) => p >= 1 && p <= count).sort((a, b) => a - b);
  const out = [];
  sorted.forEach((p, i) => {
    if (i > 0 && p - sorted[i - 1] > 1) out.push('gap-' + p);
    out.push(p);
  });
  return out;
};

const BACKEND_BASE_URL = import.meta.env.VITE_BACKEND_BASE_URL || '';
const apiUrl = (path) => `${BACKEND_BASE_URL}${path}`;
const EMPTY_LIST = [];
const LEAD_FILTERS = [
  { key: 'status', label: 'Status', field: 'status' },
  { key: 'email_status', label: 'Email status', field: 'email_status' },
  { key: 'source', label: 'Source', field: 'source' },
  {
    key: 'owner',
    label: 'Assigned user',
    field: 'owner.employee_name',
    // the sender still finds a lead they sent to another team under their own name
    getValues: (item) => [item.owner?.employee_name, ...(item.transfer?.senders || [])],
  },
];

const LEAD_AVATAR_PALETTES = [
  { bg: '#dbeafe', color: '#1d4ed8' }, // Blue (rajeev)
  { bg: '#f3e8ff', color: '#7e22ce' }, // Purple (mukesh)
  { bg: '#dcfce7', color: '#15803d' }, // Green (senthil)
  { bg: '#ffedd5', color: '#c2410c' }, // Orange (im srinesh)
  { bg: '#ffe4e6', color: '#e11d48' }, // Pink (john)
  { bg: '#cffafe', color: '#0e7490' }, // Cyan (perumal)
];

const getLeadAvatarStyle = (index = 0) => {
  return LEAD_AVATAR_PALETTES[index % LEAD_AVATAR_PALETTES.length];
};

const getLeadInitial = (name) => {
  if (!name) return '?';
  return name.trim().charAt(0).toUpperCase();
};

const getUserAvatarStyle = (username) => {
  if (!username || username === '-' || username === '--') return null;
  const initial = username.trim().charAt(0).toUpperCase();
  const lower = username.toLowerCase();
  if (lower.startsWith('s')) return { bg: '#ede9fe', color: '#6d28d9', initial };
  if (lower.startsWith('a')) return { bg: '#cffafe', color: '#0e7490', initial };
  if (lower.startsWith('r')) return { bg: '#dcfce7', color: '#15803d', initial };
  return { bg: '#e0e7ff', color: '#4338ca', initial };
};

const formatLeadDateTime = (value) => {
  if (!value) return { dateStr: '-', timeStr: '' };
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return { dateStr: '-', timeStr: '' };

  const day = d.getDate();
  const month = d.toLocaleString('en-US', { month: 'short' });
  const year = d.getFullYear();

  let hours = d.getHours();
  const minutes = String(d.getMinutes()).padStart(2, '0');
  const ampm = hours >= 12 ? 'pm' : 'am';
  hours = hours % 12;
  hours = hours ? hours : 12;
  const timeStr = `${hours}:${minutes} ${ampm}`;

  return { dateStr: `${day} ${month} ${year},`, timeStr };
};

const COUNTRY_OPTIONS = ['India', 'Malaysia', 'Singapore', 'France', 'United Kingdom', 'Canada', 'Australia', 'Philippines', 'South Africa', 'United Arab Emirates', 'Netherlands', 'Ireland', 'Germany', 'Italy'];

const LEAD_FIELDS = [
  { name: 'full_name', label: 'Full name', required: true, placeholder: 'e.g. Alex Johnson' },
  { name: 'email', label: 'Email', type: 'email', placeholder: 'alex@company.com' },
  { name: 'phone_number', label: 'Phone number', type: 'tel', placeholder: '+91 98765 43210' },
  { name: 'whatsapp_number', label: 'WhatsApp number', type: 'tel', placeholder: '+91 98765 43210' },
  { name: 'company_name', label: 'Company name', placeholder: 'e.g. Acme Corp' },
  { name: 'role', label: 'Role / Designation', placeholder: 'e.g. HR Manager' },
  { name: 'linkedin_url', label: 'LinkedIn URL', type: 'url', placeholder: 'https://linkedin.com/in/...' },
  { name: 'facebook_url', label: 'Facebook URL', type: 'url', placeholder: 'https://facebook.com/...' },
  { name: 'source', label: 'Source', required: true, placeholder: 'e.g. Recruitment, Real Estate' },
  { name: 'note', label: 'Note', multiline: true, placeholder: 'Add background notes or context...', fullWidth: true },
  { name: 'address', label: 'Address', multiline: true, placeholder: 'City, State, Country...', fullWidth: true },
  { name: 'country', label: 'Country', select: true, options: ['', ...COUNTRY_OPTIONS] },
];

const EMPTY_LEAD = {
  ...Object.fromEntries(LEAD_FIELDS.map(({ name }) => [name, ''])),
  status: 'new',
  email_status: 'not sent',
  user_id: '',
};

const DATE_TIME_FORMATTER = new Intl.DateTimeFormat('en-IN', {
  dateStyle: 'medium',
  timeStyle: 'short',
  timeZone: 'Asia/Kolkata',
});

const formatDateTime = (value) => {
  if (!value) return '-';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? '-' : DATE_TIME_FORMATTER.format(date);
};
const LEAD_STATUS_OPTIONS = [
  { value: 'interested', label: 'Interested' },
  { value: 'not_interested', label: 'Not interested' },
  { value: 'converted', label: 'Converted' },
  { value: 'invalid_number', label: 'Invalid number' },
  { value: 'refer_someone', label: 'Refer someone' },
  { value: 'call_not_attended', label: 'Call not attended' },
];
const LINKEDIN_STATUS_OPTIONS = [
  { value: 'connect_sent', label: 'Connect request sent' },
  { value: 'accepted', label: 'Request accepted' },
  { value: 'message_sent', label: 'Message sent' },
];
const LINKEDIN_STATUS_STYLES = {
  '': { background: '#f8fafc', color: '#334155', border: '1px solid #cbd5e1' },
  connect_sent: { background: '#eff6ff', color: '#1d4ed8', border: '1px solid #bfdbfe' },
  accepted: { background: '#f0fdf4', color: '#15803d', border: '1px solid #bbf7d0' },
  message_sent: { background: '#faf5ff', color: '#7e22ce', border: '1px solid #e9d5ff' },
};
const LI_NAME = (lead) => String(lead?.full_name || '').trim().split(/\s+/)[0] || 'there';
const LI_MESSAGES = {
  general: {
    title: 'Recommended first message (general)',
    text: `Hi [Name],

I came across your profile and wanted to connect.

I'm reaching out from VRM AI Technology, where we develop AI-powered solutions to simplify business operations, improve productivity, and automate everyday processes.

We have a few interesting solutions across hiring automation, workforce management, and employee communication training.

I'd love to give you a quick walkthrough of one or two solutions that might be relevant to your organisation. No commitment at all — just an opportunity to explore what's possible.

Would you be open to a brief demo?`,
  },
  short: {
    title: 'Shorter and more casual version',
    text: `Hi [Name],

Greetings from VRM AI Technology!

We develop AI-powered business solutions that help organisations automate processes and improve efficiency.

I'd love to introduce you to some of our solutions through a quick demo. There is no sales commitment — just a chance to see whether anything could be useful for your team.

Would you be open to a brief walkthrough?`,
  },
  it: {
    title: 'IT companies',
    text: `Hi [Name],

We at VRM AI Technology develop AI solutions for IT organisations, particularly in recruitment automation and bench management.

I thought it might be worth introducing our Workflow SI and Bench to Deploy platforms.

Would you be open to a short demo? It might give you a few ideas on how AI could simplify your existing processes. No obligation at all.`,
  },
  bpo: {
    title: 'BPO / Call centres',
    text: `Hi [Name],

I'm reaching out from VRM AI Technology. We have developed SI Buddy, a language and communication coaching platform designed to help employees improve their speaking skills through interactive AI conversations and real-time feedback.

I thought this could be interesting for your employee training and development initiatives.

Would you be open to a quick demo to see how it works?`,
  },
  recruitment: {
    title: 'Recruitment / Staffing companies',
    text: `Hi [Name],

We at VRM AI Technology have developed Workflow SI, an end-to-end recruitment automation platform covering resume screening, AI interviews, video assessments, and coding evaluations.

I'd love to show you a quick walkthrough so you can explore how it works and whether it could complement your existing recruitment process.

Would you be open to a brief demo?`,
  },
  non_it: {
    title: 'Non-IT companies',
    text: `Hi [Name],

I'm reaching out from VRM AI Technology. We build AI-powered solutions that help businesses simplify operations and improve workforce productivity.

I'd love to introduce you to one of our solutions that could be relevant to your organisation.

Would you be interested in a short, no-obligation demo?`,
  },
};
const liSourceKey = (source) => {
  const s = String(source || '').trim().toLowerCase().replace(/[\s_-]+/g, ' ');
  if (s === 'it') return 'it';
  if (s === 'bpo') return 'bpo';
  if (s === 'recruitment') return 'recruitment';
  if (s === 'non it') return 'non_it';
  return null;
};
const linkedinHref = (u) => (/^https?:\/\//i.test(String(u).trim()) ? String(u).trim() : `https://${String(u).trim()}`);
// valid = a linkedin.com profile link (/in/name). "-", "—", "N/A", other sites or random text are NOT valid
const isValidLinkedinUrl = (u) => /^(https?:\/\/)?([a-z0-9-]+\.)?linkedin\.com\/in\/[^\s/?#]+/i.test(String(u || '').trim());
// LinkedIn filter options, in this order
const LINKEDIN_FILTER_OPTIONS = [
  { value: '', label: 'All LinkedIn' },
  { value: 'has_url', label: 'Leads with LinkedIn URL' },
  { value: 'no_url', label: 'Leads without valid LinkedIn URL' },
  { value: 'sent', label: 'Connection request sent' },
  { value: 'accepted', label: 'Connection request accepted' },
  { value: 'message_sent', label: 'First message sent' },
];
// a later stage also counts as the earlier ones (accepted => request was sent too)
const LINKEDIN_STAGE_MATCH = {
  sent: ['connect_sent', 'accepted', 'message_sent'],
  accepted: ['accepted', 'message_sent'],
  message_sent: ['message_sent'],
};
const LEAD_STATUS_STYLES = {
  '': { background: '#f8fafc', color: '#334155', border: '1px solid #cbd5e1' },
  interested: { background: '#fffbeb', color: '#b45309', border: '1px solid #fde68a' },
  not_interested: { background: '#fef2f2', color: '#b91c1c', border: '1px solid #fecaca' },
  converted: { background: '#f0fdf4', color: '#15803d', border: '1px solid #bbf7d0' },
  invalid_number: { background: '#f1f5f9', color: '#475569', border: '1px solid #cbd5e1' },
  refer_someone: { background: '#eff6ff', color: '#1d4ed8', border: '1px solid #bfdbfe' },
  call_not_attended: { background: '#fff7ed', color: '#c2410c', border: '1px solid #fed7aa' },
};
const todayIST = () => new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
const formatFollowupDate = (iso) => {
  if (!iso) return '';
  const [y, m, d] = String(iso).slice(0, 10).split('-');
  return `${d}/${m}/${String(y).slice(2)}`;
};
const getFollowupTone = (iso) => {
  if (!iso) return 'none';
  const day = String(iso).slice(0, 10);
  const today = todayIST();
  if (day === today) return 'today';
  return day > today ? 'upcoming' : 'past';
};
const FOLLOWUP_TONES = {
  none: { background: '#f8fafc', color: '#2563eb', border: '1px dashed #93c5fd' },
  upcoming: { background: '#eff6ff', color: '#1d4ed8', border: '1px solid #bfdbfe' },
  today: { background: '#fef2f2', color: '#b91c1c', border: '1px solid #fecaca' },
  past: { background: '#f1f5f9', color: '#64748b', border: '1px solid #e2e8f0' },
};
const Leads = () => {
  const queryClient = useQueryClient();
  const admin = isAdmin();
  const superAdmin = isSuperAdmin(); // only super admin can bulk-delete
  const canImport = admin || isTeamLead() || getUser()?.role === 'caller';
  const manualLeadsQuery = useQuery({
    queryKey: ['manual-leads'],
    queryFn: async () => {
      const response = await fetch(apiUrl('/api/manual-leads'));
      const data = await response.json().catch(() => null);
      if (!response.ok) throw new Error(data?.error || 'Failed to load manually added leads.');
      if (!Array.isArray(data)) throw new Error('The leads API returned an invalid response.');
      return data;
    },
  });
  const usersQuery = useQuery({
    queryKey: ['users'],
    queryFn: async () => {
      const response = await fetch(apiUrl('/api/users'));
      const data = await response.json().catch(() => null);
      if (!response.ok) throw new Error(data?.error || 'Failed to load employees.');
      if (!Array.isArray(data?.data)) throw new Error('The employees API returned an invalid response.');
      return data.data;
    },
  });
  // super admin: lead history popup
  const [historyLead, setHistoryLead] = useState(null);
  const historyQuery = useQuery({
    queryKey: ['lead-history', historyLead?.id],
    enabled: superAdmin && !!historyLead,
    queryFn: async () => {
      const response = await fetch(apiUrl(`/api/manual-leads/${historyLead.id}/history`));
      const data = await response.json().catch(() => null);
      if (!response.ok) throw new Error(data?.error || 'Failed to load lead history.');
      return data.data;
    },
  });
  const [sendOpen, setSendOpen] = useState(false);
  const [sendTo, setSendTo] = useState('');
  const [sending, setSending] = useState(false);
  const [sendError, setSendError] = useState('');
  // users in other teams that leads can be sent to
  const targetsQuery = useQuery({
    queryKey: ['transfer-targets'],
    enabled: sendOpen,
    queryFn: async () => {
      const response = await fetch(apiUrl('/api/manual-leads/transfer-targets'));
      const data = await response.json().catch(() => null);
      if (!response.ok) throw new Error(data?.error || 'Failed to load users.');
      return Array.isArray(data?.data) ? data.data : [];
    },
  });
  const transferTargets = targetsQuery.data || EMPTY_LIST;
  const manualLeads = manualLeadsQuery.data || EMPTY_LIST;
  const users = usersQuery.data || EMPTY_LIST;
  const loading = manualLeadsQuery.isLoading;
  const [modalOpen, setModalOpen] = useState(false);
  const [viewModalOpen, setViewModalOpen] = useState(false);
  const [deleteModalOpen, setDeleteModalOpen] = useState(false);
  const [viewingLead, setViewingLead] = useState(null);
  const [deletingLead, setDeletingLead] = useState(null);
  const [deleting, setDeleting] = useState(false);
  const [saving, setSaving] = useState(false);
  const [lead, setLead] = useState(EMPTY_LEAD);
  const [editingId, setEditingId] = useState(null); // null = add mode, number = edit mode
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [searchTerm, setSearchTerm] = usePersistentState('leads:search', '');

  const openAddModal = () => {
    setError('');
    setEditingId(null);
    setLead(EMPTY_LEAD);
    setModalOpen(true);
  };

  const openEditModal = (item) => {
    setError('');
    setEditingId(item.id);
    setLead({
      full_name: item.full_name || '',
      whatsapp_number: item.whatsapp_number || '',
      facebook_url: item.facebook_url || '',
      linkedin_url: item.linkedin_url || '',
      company_name: item.company_name || '',
      phone_number: item.phone_number || '',
      email: item.email || '',
      role: item.role || '',
      source: item.source || '',
      status: item.status || 'new',
      note: item.note || '',
      email_status: item.email_status || 'not sent',
      address: item.address || '',
      country: item.country || '',
      user_id: item.user_id != null ? String(item.user_id) : '',
    });
    setModalOpen(true);
  };

  const closeModal = () => {
    setError('');
    setModalOpen(false);
    setEditingId(null);
    setLead(EMPTY_LEAD);
  };

  const saveLead = async (event) => {
    event.preventDefault();
    setSaving(true);
    setError('');
    setNotice('');
    event.currentTarget?.querySelector?.('[role="alert"]')?.scrollIntoView?.({ block: 'nearest' });
        if (!lead.user_id) {
      setError('Please select an assigned user.');
      setSaving(false);
      return;
    }
    if (!lead.source) {
      setError('Please select a source.');
      setSaving(false);
      return;
    }

    if (String(lead.linkedin_url || '').trim() && !isValidLinkedinUrl(lead.linkedin_url)) {
      setError('Enter a valid LinkedIn profile URL, like https://www.linkedin.com/in/name (or leave it empty).');
      setSaving(false);
      return;
    }

    const phoneRe = /^\+?\d{7,15}$/;
    const cleanP = (v) => String(v || '').trim().replace(/[\s\-.()]/g, '');
    if (lead.phone_number && !phoneRe.test(cleanP(lead.phone_number))) {
      setError('Phone number is invalid. Use 7 to 15 digits, with an optional leading +.');
      setSaving(false);
      return;
    }
    if (lead.whatsapp_number && !phoneRe.test(cleanP(lead.whatsapp_number))) {
      setError('WhatsApp number is invalid. Use 7 to 15 digits, with an optional leading +.');
      setSaving(false);
      return;
    }
    if (editingId === null &&
        !String(lead.email || '').trim() && !String(lead.phone_number || '').trim() && !String(lead.whatsapp_number || '').trim()) {
      setError('Enter an email or a phone number.');
      setSaving(false);
      return;
    }

    const isEdit = editingId !== null;
    const url = isEdit ? apiUrl(`/api/manual-leads/${editingId}`) : apiUrl('/api/manual-leads');
    const method = isEdit ? 'PUT' : 'POST';
    try {
      const response = await fetch(url, {
        method,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(lead),
      });
      const data = await response.json().catch(() => null);
      if (!response.ok) throw new Error(data?.error || 'Failed to save lead.');

      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['manual-leads'] }),
        queryClient.invalidateQueries({ queryKey: ['email-leads'] }),
        queryClient.invalidateQueries({ queryKey: ['whatsapp-leads'] }),
        queryClient.invalidateQueries({ queryKey: ['overview-stats'] }),
        queryClient.invalidateQueries({ queryKey: ['global-search'] }),
      ]);
      setNotice(isEdit ? 'Lead updated successfully.' : 'Lead added successfully.');

      closeModal();
    } catch (saveError) {
      setError(saveError.message);
    } finally {
      setSaving(false);
    }
  };

  const openViewModal = (item) => {
    setViewingLead(item);
    setViewModalOpen(true);
  };

  const openDeleteModal = (item) => {
    setDeletingLead(item);
    setError('');
    setDeleteModalOpen(true);
  };

  const confirmDelete = async () => {
    if (!deletingLead) return;
    setDeleting(true);
    setError('');
    setNotice('');
    try {
      const response = await fetch(apiUrl(`/api/manual-leads/${deletingLead.id}`), {
        method: 'DELETE',
      });
      const data = await response.json().catch(() => null);
      if (!response.ok) throw new Error(data?.error || 'Failed to delete lead.');
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['manual-leads'] }),
        queryClient.invalidateQueries({ queryKey: ['email-leads'] }),
        queryClient.invalidateQueries({ queryKey: ['whatsapp-leads'] }),
        queryClient.invalidateQueries({ queryKey: ['overview-stats'] }),
        queryClient.invalidateQueries({ queryKey: ['global-search'] }),
      ]);
      setDeleteModalOpen(false);
      setDeletingLead(null);
      setNotice('Lead deleted successfully.');
    } catch (delError) {
      setError(delError.message);
    } finally {
      setDeleting(false);
    }
  };

  const leadTableFilters = useTableFilters(manualLeads, {
    facets: LEAD_FILTERS,
    persistKey: 'leads',
    dateField: 'created_at',
  });
  const ownerFilterValue = leadTableFilters.facets.find((f) => f.key === 'owner')?.value || '';
  const [selectedIds, setSelectedIds] = useState(new Set());
  const [bulkDeleting, setBulkDeleting] = useState(false);
  const [sortField, setSortField] = usePersistentState('leads:sortField', 'created_at');
  const [sortOrder, setSortOrder] = usePersistentState('leads:sortOrder', 'desc'); // 'asc' | 'desc'

  // Called / Not Called filter state
  const [calledFilter, setCalledFilter] = usePersistentState('leads:called', ''); // '' | 'called' | 'not_called'
  const [calledByUserFilter, setCalledByUserFilter] = usePersistentState('leads:calledBy', ''); // userId string
    const [stageFilter, setStageFilter] = usePersistentState('leads:stage', ''); // '' | interested | not_interested | followup | converted
    const [countryFilter, setCountryFilter] = usePersistentState('leads:country', '');
  const [linkedinFilter, setLinkedinFilter] = useState('');  const [exporting, setExporting] = useState(false);
  const [phoneFilter, setPhoneFilter] = useState('');
  // Inline call-status row state: { [leadId]: { is_called, called_by_user_id, saving } }
  const [rowCallState, setRowCallState] = useState({});

  const getRowCall = (item) => {
    const s = rowCallState[item.id];
    if (s) return s;
    return {
      is_called: Boolean(item.is_called),
      called_by_user_id: item.called_by_user_id ? String(item.called_by_user_id) : '',
      saving: false,
    };
  };

  const setRowCallField = (leadId, field, value) => {
    setRowCallState((prev) => ({
      ...prev,
      [leadId]: { ...getRowCall({ id: leadId, is_called: false, called_by_user_id: null, ...manualLeads.find(l => l.id === leadId) }), ...prev[leadId], [field]: value },
    }));
  };

  const saveCallStatus = async (item) => {
    const state = getRowCall(item);
    setRowCallState((prev) => ({ ...prev, [item.id]: { ...state, saving: true } }));
    try {
      const response = await fetch(apiUrl(`/api/manual-leads/${item.id}/call-status`), {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          is_called: state.is_called,
          called_by_user_id: state.called_by_user_id ? Number(state.called_by_user_id) : null,
        }),
      });
      const data = await response.json().catch(() => null);
      if (!response.ok) throw new Error(data?.error || 'Failed to save.');
      // show the saved value at once, then refresh the list in the background
      queryClient.setQueryData(['manual-leads'], (old) => (Array.isArray(old)
        ? old.map((l) => (l.id === item.id
          ? { ...l, is_called: state.is_called, called_by_user_id: state.called_by_user_id ? Number(state.called_by_user_id) : null }
          : l))
        : old));
      setRowCallState((prev) => { const next = { ...prev }; delete next[item.id]; return next; });
      queryClient.invalidateQueries({ queryKey: ['manual-leads'] });
      queryClient.invalidateQueries({ queryKey: ['users'] });
      setNotice(`Call status saved for ${item.full_name || 'lead'}.`);
      setTimeout(() => setNotice(''), 3000);
    } catch (err) {
      setRowCallState((prev) => ({ ...prev, [item.id]: { ...state, saving: false } }));
      setError(err.message);
    }
  };
  const [followupLead, setFollowupLead] = useState(null);
  const [followupDate, setFollowupDate] = useState('');
  const [followupNote, setFollowupNote] = useState('');
  const [followupTime, setFollowupTime] = useState('');
  const [followupPriority, setFollowupPriority] = useState('Active');
  const [followupSaving, setFollowupSaving] = useState(false);
  const [followupError, setFollowupError] = useState('');
  const [statusSavingId, setStatusSavingId] = useState(null);
  const [liMsgLead, setLiMsgLead] = useState(null);
  const [liCopied, setLiCopied] = useState('');

  const patchStatusFollowup = async (id, payload) => {
    const response = await fetch(apiUrl(`/api/manual-leads/${id}/status-followup`), {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    const data = await response.json().catch(() => null);
    if (!response.ok) throw new Error(data?.error || 'Failed to save.');
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ['manual-leads'] }),
      queryClient.invalidateQueries({ queryKey: ['lead-followups'] }),
    ]);
  };

  const changeLeadStatus = async (item, value) => {
    setStatusSavingId(item.id);
    try {
      await patchStatusFollowup(item.id, { lead_status: value || null });
    } catch (err) {
      setError(err.message);
    } finally {
      setStatusSavingId(null);
    }
  };

  const copyLinkedinMessage = async (key, text) => {
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      const ta = document.createElement('textarea');
      ta.value = text;
      document.body.appendChild(ta);
      ta.select();
      try { document.execCommand('copy'); } catch { /* ignore */ }
      document.body.removeChild(ta);
    }
    setLiCopied(key);
    setTimeout(() => setLiCopied(''), 1800);
  };

  const changeLinkedinStatus = async (item, value) => {
    setStatusSavingId(item.id);
    try {
      await patchStatusFollowup(item.id, { linkedin_status: value || null });
    } catch (err) {
      setError(err.message);
    } finally {
      setStatusSavingId(null);
    }
  };

  const openFollowup = (item) => {
    setFollowupLead(item);
    setFollowupDate(item.followup_date ? String(item.followup_date).slice(0, 10) : '');
    setFollowupNote(item.followup_note || '');
    setFollowupTime(item.followup_time ? String(item.followup_time).slice(0, 5) : '');
    setFollowupPriority(item.followup_priority || 'Active');
    setFollowupError('');
  };
  const closeFollowup = () => { setFollowupLead(null); setFollowupError(''); };

  const saveFollowup = async () => {
    if (!followupDate) { setFollowupError('Please pick a follow-up date.'); return; }
    if (followupPriority === 'Critical' && !followupTime) { setFollowupError('Critical follow-ups need a time so the 1-hour reminder can be sent.'); return; }
    setFollowupSaving(true);
    setFollowupError('');
    try {
      await patchStatusFollowup(followupLead.id, { followup_date: followupDate, followup_note: followupNote, followup_time: followupTime || null, followup_priority: followupPriority });
      closeFollowup();
    } catch (err) {
      setFollowupError(err.message);
    } finally {
      setFollowupSaving(false);
    }
  };
  const clearFollowup = async () => {
    setFollowupSaving(true);
    setFollowupError('');
    try {
      await patchStatusFollowup(followupLead.id, { followup_date: null });
      closeFollowup();
    } catch (err) {
      setFollowupError(err.message);
    } finally {
      setFollowupSaving(false);
    }
  };
  const handleSort = (field) => {
    if (sortField === field) {
      setSortOrder((prev) => (prev === 'asc' ? 'desc' : 'asc'));
    } else {
      setSortField(field);
      setSortOrder('asc');
    }
  };
  useEffect(() => {
    if (error && modalOpen) {
      document.querySelector('p[role="alert"]')?.scrollIntoView({ block: 'center', behavior: 'smooth' });
    }
  }, [error, modalOpen]);

  const filteredLeads = useMemo(() => {
    const q = searchTerm.trim().toLowerCase();
    let list = leadTableFilters.filteredItems;
    if (countryFilter) list = list.filter((item) => (item.country || '') === countryFilter);
    if (linkedinFilter === 'has_url') list = list.filter((item) => isValidLinkedinUrl(item.linkedin_url));
    else if (linkedinFilter === 'no_url') list = list.filter((item) => !isValidLinkedinUrl(item.linkedin_url));
    else if (linkedinFilter) list = list.filter((item) => (LINKEDIN_STAGE_MATCH[linkedinFilter] || []).includes(item.linkedin_status));

    // Called / Not Called filter
    if (calledFilter === 'called') {
      list = list.filter((item) => item.is_called === true);
      if (calledByUserFilter) {
        list = list.filter((item) => item.called_by_user_id && String(item.called_by_user_id) === calledByUserFilter);
      }
    } else if (calledFilter === 'not_called') {
      list = list.filter((item) => !item.is_called);
    }
    // Interested / Not Interested / Follow up / Converted filter
    if (stageFilter) {
      list = list.filter((item) => (
        stageFilter === 'followup'
          ? Boolean(item.followup_date)
          : item.lead_status === stageFilter
      ));
    }

    if (phoneFilter) {
      const hasPhone = (item) =>
        Boolean(String(item.phone_number || '').trim() || String(item.whatsapp_number || '').trim());
      list = list.filter((item) => (phoneFilter === 'with_phone' ? hasPhone(item) : !hasPhone(item)));
    }
    if (q) {
      list = list.filter((item) => (
        (item.full_name && item.full_name.toLowerCase().includes(q)) ||
        (item.email && item.email.toLowerCase().includes(q)) ||
        (item.phone_number && item.phone_number.toLowerCase().includes(q)) ||
        (item.whatsapp_number && item.whatsapp_number.toLowerCase().includes(q)) ||
        (item.company_name && item.company_name.toLowerCase().includes(q)) ||
        (item.role && item.role.toLowerCase().includes(q)) ||
        (item.source && item.source.toLowerCase().includes(q)) ||
        (item.note && item.note.toLowerCase().includes(q)) ||
        (item.address && item.address.toLowerCase().includes(q)) ||
        (item.owner?.employee_name && item.owner.employee_name.toLowerCase().includes(q))
      ));
    }

    if (sortField) {
      list = [...list].sort((a, b) => {
        let valA = '';
        let valB = '';
        if (sortField === 'full_name') {
          valA = (a.full_name || '').toLowerCase();
          valB = (b.full_name || '').toLowerCase();
        } else if (sortField === 'company_name') {
          valA = (a.company_name || '').toLowerCase();
          valB = (b.company_name || '').toLowerCase();
        } else if (sortField === 'email') {
          valA = (a.email || '').toLowerCase();
          valB = (b.email || '').toLowerCase();
        } else if (sortField === 'phone_number') {
          valA = (a.phone_number || '').toLowerCase();
          valB = (b.phone_number || '').toLowerCase();
        } else if (sortField === 'source') {
          valA = (a.source || '').toLowerCase();
          valB = (b.source || '').toLowerCase();
        } else if (sortField === 'owner') {
          valA = (a.owner?.employee_name || '').toLowerCase();
          valB = (b.owner?.employee_name || '').toLowerCase();
        } else if (sortField === 'created_at') {
          valA = new Date(a.created_at || 0).getTime();
          valB = new Date(b.created_at || 0).getTime();
        }
        if (valA < valB) return sortOrder === 'asc' ? -1 : 1;
        if (valA > valB) return sortOrder === 'asc' ? 1 : -1;
        return 0;
      });
    }

    return list;
  }, [leadTableFilters.filteredItems, searchTerm, sortField, sortOrder, calledFilter, calledByUserFilter, phoneFilter, stageFilter, countryFilter, linkedinFilter]);

  const leadPagination = useTablePagination(filteredLeads);

  // leads this team already sent to another team are view-only, so they can't be selected
  const selectableOnPage = leadPagination.pageItems.filter((item) => !item.read_only);
  const allOnPageSelected = selectableOnPage.length > 0 &&
    selectableOnPage.every((item) => selectedIds.has(item.id));

  const toggleSelectAll = () => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (allOnPageSelected) {
        selectableOnPage.forEach((item) => next.delete(item.id));
      } else {
        selectableOnPage.forEach((item) => next.add(item.id));
      }
      return next;
    });
  };

  const toggleSelectOne = (id) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const totalResults = filteredLeads.length;
  // counts follow ownership: a lead sent to another team leaves this person's count
  const isSentAway = (lead) =>
    lead.read_only ||
    Boolean(ownerFilterValue && lead.owner?.employee_name !== ownerFilterValue && (lead.transfer?.senders || []).includes(ownerFilterValue));
  const sentLeadCount = filteredLeads.filter(isSentAway).length;
  const ownedLeadCount = totalResults - sentLeadCount;
  const handleBulkDelete = async () => {
    const ids = [...selectedIds];
    if (!ids.length) return;
    if (!window.confirm(`Delete ${ids.length} selected lead${ids.length === 1 ? '' : 's'}? This cannot be undone.`)) return;
    setBulkDeleting(true);
    setError('');
    setNotice('');
    try {
      const response = await fetch(apiUrl('/api/manual-leads/bulk-delete'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ids }),
      });
      const data = await response.json().catch(() => null);
      if (!response.ok) throw new Error(data?.error || 'Failed to delete selected leads.');
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['manual-leads'] }),
        queryClient.invalidateQueries({ queryKey: ['email-leads'] }),
        queryClient.invalidateQueries({ queryKey: ['whatsapp-leads'] }),
        queryClient.invalidateQueries({ queryKey: ['overview-stats'] }),
        queryClient.invalidateQueries({ queryKey: ['global-search'] }),
      ]);
      setSelectedIds(new Set());
      setNotice(`${data?.deleted ?? ids.length} lead${ids.length === 1 ? '' : 's'} deleted successfully.`);
    } catch (bulkError) {
      setError(bulkError.message);
    } finally {
      setBulkDeleting(false);
    }
  };
  const openSendModal = () => { setSendTo(''); setSendError(''); setSendOpen(true); };
  const handleSendLeads = async () => {
    const ids = [...selectedIds];
    if (!ids.length) return;
    if (!sendTo) { setSendError('Select the user who will receive these leads.'); return; }
    setSending(true);
    setSendError('');
    try {
      const response = await fetch(apiUrl('/api/manual-leads/transfer'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ids, to_user_id: Number(sendTo) }),
      });
      const data = await response.json().catch(() => null);
      if (!response.ok) throw new Error(data?.error || 'Failed to send the leads.');
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['manual-leads'] }),
        queryClient.invalidateQueries({ queryKey: ['followups'] }),
        queryClient.invalidateQueries({ queryKey: ['overview-stats'] }),
      ]);
      setSelectedIds(new Set());
      setSendOpen(false);
      setNotice(
        `${data.transferred} lead${data.transferred === 1 ? '' : 's'} sent to ${data.to_user} (${data.to_team}).` +
        (data.skipped ? ` ${data.skipped} skipped (not yours to send, or already in that team).` : '')
      );
    } catch (sendErr) {
      setSendError(sendErr.message);
    } finally {
      setSending(false);
    }
  };
  const startIndex = totalResults === 0 ? 0 : (leadPagination.page - 1) * leadPagination.pageSize + 1;
  const endIndex = Math.min(leadPagination.page * leadPagination.pageSize, totalResults);
  const totalPages = Math.max(1, Math.ceil(totalResults / leadPagination.pageSize));
  const pageNumbers = getPageList(leadPagination.page, totalPages);

  // Downloads every lead that matches the current filters/search/sort (all pages, not just this page).
  const exportLeads = async () => {
    if (!filteredLeads.length) { setError('There are no leads to export.'); return; }
    setExporting(true);
    try {
      const response = await fetch(apiUrl('/api/manual-leads/export'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ids: filteredLeads.map((item) => item.id) }),
      });
      if (!response.ok) {
        const data = await response.json().catch(() => null);
        throw new Error(data?.error || 'Failed to export leads.');
      }
      const url = URL.createObjectURL(await response.blob());
      const a = document.createElement('a');
      a.href = url;
      a.download = `leads-${new Date().toISOString().slice(0, 10)}.xlsx`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    } catch (err) {
      setError(err.message);
    } finally {
      setExporting(false);
    }
  };

  return (
    <div className="leads-page-container">
      <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', width: '100%', marginBottom: '0.75rem' }}>
        <div>
          <h1 className="page-title">Leads</h1>
          <p className="page-subtitle">Manage manually added leads</p>
        </div>
        <FollowupBell />
      </div>
      <div className="flex items-center justify-between mb-6" style={{ flexWrap: 'wrap', gap: '1rem' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: '0.75rem', flexWrap: 'wrap' }}>
          {canImport && (
          <ExcelImportControls
            entity="lead"
            users={users}
            onImported={() => Promise.all([
              queryClient.invalidateQueries({ queryKey: ['manual-leads'] }),
              queryClient.invalidateQueries({ queryKey: ['email-leads'] }),
              queryClient.invalidateQueries({ queryKey: ['whatsapp-leads'] }),
              queryClient.invalidateQueries({ queryKey: ['overview-stats'] }),
              queryClient.invalidateQueries({ queryKey: ['global-search'] }),
            ])}
          />
          )}
          <Button
            variant="primary"
            icon={<Plus size={16} />}
            onClick={openAddModal}
          >
            Add Lead
          </Button>
          <Button
            variant="secondary"
            icon={<Download size={16} />}
            onClick={exportLeads}
            disabled={exporting}
          >
            {exporting ? 'Exporting...' : `Export (${filteredLeads.length})`}
          </Button>
        </div>
      </div>

      {notice && (
        <div role="status" style={{ position: 'fixed', top: 16, right: 16, zIndex: 1000, maxWidth: 360, padding: '0.75rem 1rem', background: '#ecfdf5', color: '#065f46', border: '1px solid #a7f3d0', borderRadius: 10, boxShadow: '0 6px 20px rgba(0,0,0,0.12)', fontSize: '0.9rem' }}>
          {notice}
        </div>
      )}

      {error && !modalOpen && (
        <div className="dashboard-section" role="alert" style={{ marginBottom: '1rem', color: '#b91c1c' }}>
          {error}
        </div>
      )}

      {/* 1. Header Toolbar: Title, count pill, capsule search */}
      <div className="wa-table-toolbar" style={{ marginBottom: '1rem' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: '0.65rem' }}>
          <h2 style={{ fontSize: '1.25rem', fontWeight: 700, color: '#0f172a', margin: 0 }}>
            Manually Added Leads
          </h2>
          <span className="wa-pill-badge" style={{ padding: '0.2rem 0.65rem' }} title="Leads you own">
            {ownedLeadCount}
          </span>
          {sentLeadCount > 0 && (
            <span style={{ fontSize: '0.78rem', fontWeight: 600, color: '#b45309' }}>
              · {sentLeadCount} sent (view only)
            </span>
          )}
        </div>

        <div className="wa-toolbar-actions">
          <div className="wa-capsule-search">
            <Search size={15} color="#94a3b8" />
            <input
              type="text"
              value={searchTerm}
              onChange={(e) => {
                setSearchTerm(e.target.value);
                leadPagination.setPage(1);
              }}
              placeholder="Search leads by name, email, company, phone..."
            />
            {searchTerm ? (
              <button
                type="button"
                onClick={() => setSearchTerm('')}
                style={{ background: 'none', border: 'none', cursor: 'pointer', color: '#94a3b8', display: 'flex', alignItems: 'center', padding: '2px' }}
                title="Clear search"
              >
                <X size={13} />
              </button>
            ) : (
              <span className="wa-kbd-shortcut">Ctrl K</span>
            )}
          </div>
        </div>
      </div>

      {/* 2. Filter Pills Card */}
      <div
        style={{
          backgroundColor: '#ffffff',
          borderRadius: '16px',
          border: '1px solid rgba(220, 234, 250, 0.95)',
          boxShadow: '0 4px 18px rgba(180, 205, 235, 0.16)',
          padding: '0.85rem 1.15rem',
          marginBottom: '1.25rem',
        }}
      >
        <div className="leads-filter-row" style={{ margin: 0 }}>
          {leadTableFilters.facets[0] && (
            <div className={`leads-filter-pill ${leadTableFilters.facets[0].value ? 'active' : ''}`}>
              <FileSpreadsheet size={15} color="#16a34a" />
              <select
                value={leadTableFilters.facets[0].value}
                onChange={(e) => leadTableFilters.facets[0].onChange(e.target.value)}
                className="leads-filter-select"
              >
                <option value="">All Status</option>
                {leadTableFilters.facets[0].options.map((opt) => (
                  <option key={opt.value ?? opt} value={opt.value ?? opt}>
                    {opt.label ?? opt}
                  </option>
                ))}
              </select>
            </div>
          )}

          {leadTableFilters.facets[1] && (
            <div className={`leads-filter-pill ${leadTableFilters.facets[1].value ? 'active' : ''}`}>
              <Mail size={15} color="#2563eb" />
              <select
                value={leadTableFilters.facets[1].value}
                onChange={(e) => leadTableFilters.facets[1].onChange(e.target.value)}
                className="leads-filter-select"
              >
                <option value="">All Email status</option>
                {leadTableFilters.facets[1].options.map((opt) => (
                  <option key={opt.value ?? opt} value={opt.value ?? opt}>
                    {opt.label ?? opt}
                  </option>
                ))}
              </select>
            </div>
          )}

          {leadTableFilters.facets[2] && (
            <div className={`leads-filter-pill ${leadTableFilters.facets[2].value ? 'active' : ''}`}>
              <Layers size={15} color="#2563eb" />
              <select
                value={leadTableFilters.facets[2].value}
                onChange={(e) => leadTableFilters.facets[2].onChange(e.target.value)}
                className="leads-filter-select"
              >
                <option value="">All Source</option>
                {leadTableFilters.facets[2].options.map((opt) => (
                  <option key={opt.value ?? opt} value={opt.value ?? opt}>
                    {opt.label ?? opt}
                  </option>
                ))}
              </select>
            </div>
          )}

          {leadTableFilters.facets[3] && (
            <div className={`leads-filter-pill ${leadTableFilters.facets[3].value ? 'active' : ''}`}>
              <User size={15} color="#2563eb" />
              <select
                value={leadTableFilters.facets[3].value}
                onChange={(e) => leadTableFilters.facets[3].onChange(e.target.value)}
                className="leads-filter-select"
              >
                <option value="">All Assigned user</option>
                {leadTableFilters.facets[3].options.map((opt) => (
                  <option key={opt.value ?? opt} value={opt.value ?? opt}>
                    {opt.label ?? opt}
                  </option>
                ))}
              </select>
            </div>
          )}

          {/* Called / Not Called filter */}
          <div className={`leads-filter-pill ${calledFilter ? 'active' : ''}`}>
            <Phone size={15} color="#16a34a" />
            <select
              value={calledFilter}
              onChange={(e) => {
                setCalledFilter(e.target.value);
                if (!e.target.value) setCalledByUserFilter('');
                leadPagination.setPage(1);
              }}
              className="leads-filter-select"
            >
              <option value="">Call Status</option>
              <option value="called">Called</option>
              <option value="not_called">Yet to call</option>
            </select>
          </div>
          <div className={`leads-filter-pill ${phoneFilter ? 'active' : ''}`}>
            <Phone size={15} color="#2563eb" />
            <select
              value={phoneFilter}
              onChange={(e) => { setPhoneFilter(e.target.value); leadPagination.setPage(1); }}
              className="leads-filter-select"
            >
              <option value="">Leads With Phone</option>
              <option value="with_phone">With Phone</option>
              <option value="without_phone">Without Phone</option>
            </select>
          </div>

          {/* Lead stage filter */}
          <div className={`leads-filter-pill ${stageFilter ? 'active' : ''}`}>
            <Layers size={15} color="#7e22ce" />
            <select
              value={stageFilter}
              onChange={(e) => { setStageFilter(e.target.value); leadPagination.setPage(1); }}
              className="leads-filter-select"
            >
              <option value="">Lead Stage</option>
              <option value="interested">Interested</option>
              <option value="not_interested">Not Interested</option>
              <option value="followup">Follow up</option>
              <option value="converted">Converted</option>
              <option value="invalid_number">Invalid number</option>
              <option value="refer_someone">Refer someone</option>
              <option value="call_not_attended">Call not attended</option>
            </select>
          </div>

          {/* LinkedIn filter */}
          <div className={`leads-filter-pill ${linkedinFilter ? 'active' : ''}`}>
            <ExternalLink size={15} color="#0a66c2" />
            <select
              value={linkedinFilter}
              onChange={(e) => { setLinkedinFilter(e.target.value); leadPagination.setPage(1); }}
              className="leads-filter-select"
            >
              {LINKEDIN_FILTER_OPTIONS.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
            </select>
          </div>

          {/* Country filter */}
          <div className={`leads-filter-pill ${countryFilter ? 'active' : ''}`}>
            <Globe size={15} color="#0f766e" />
            <select
              value={countryFilter}
              onChange={(e) => { setCountryFilter(e.target.value); leadPagination.setPage(1); }}
              className="leads-filter-select"
            >
              <option value="">All Countries</option>
              {COUNTRY_OPTIONS.map((c) => <option key={c} value={c}>{c}</option>)}
            </select>
          </div>
          
          {/* Called By User filter — only shows when "Called" is selected */}
          {calledFilter === 'called' && (
            <div className={`leads-filter-pill ${calledByUserFilter ? 'active' : ''}`}>
              <User size={15} color="#7e22ce" />
              <select
                value={calledByUserFilter}
                onChange={(e) => { setCalledByUserFilter(e.target.value); leadPagination.setPage(1); }}
                className="leads-filter-select"
              >
                <option value="">Any caller</option>
                {users.map((u) => (
                  <option key={u.id} value={String(u.id)}>{u.employee_name}</option>
                ))}
              </select>
            </div>
          )}

          <div className={`leads-date-picker-box ${(leadTableFilters.fromDate || leadTableFilters.toDate) ? 'active' : ''}`}>
            <Calendar size={14} color="#2563eb" />
            <span style={{ fontSize: '0.78rem', color: '#64748b', fontWeight: 500 }}>From:</span>
            <input
              type="date"
              value={leadTableFilters.fromDate || ''}
              onChange={(e) => leadTableFilters.setFromDate(e.target.value)}
              className="leads-date-input"
            />
            <span style={{ color: '#94a3b8' }}>—</span>
            <span style={{ fontSize: '0.78rem', color: '#64748b', fontWeight: 500 }}>To:</span>
            <input
              type="date"
              value={leadTableFilters.toDate || ''}
              onChange={(e) => leadTableFilters.setToDate(e.target.value)}
              className="leads-date-input"
            />
            {(leadTableFilters.fromDate || leadTableFilters.toDate) && (
              <button
                type="button"
                onClick={() => { leadTableFilters.setFromDate(''); leadTableFilters.setToDate(''); }}
                style={{ border: 'none', background: 'none', cursor: 'pointer', padding: '2px', color: '#94a3b8', display: 'flex', alignItems: 'center' }}
                title="Clear date range"
              >
                <X size={13} />
              </button>
            )}
          </div>

          <button
            type="button"
            onClick={() => {
              leadTableFilters.clearFilters();
              setSearchTerm('');
              setCalledFilter('');
              setCalledByUserFilter('');
              setPhoneFilter('');
              setStageFilter('');
              setCountryFilter('');
              setLinkedinFilter('');
            }}
            className="leads-reset-btn"
            title="Reset filters"
          >
            <RotateCcw size={13} color="#2563eb" />
            <span>Reset</span>
          </button>
        </div>
      </div>

      {/* Selection Banner */}
      {selectedIds.size > 0 && (
        <div className="wa-selection-banner" style={{ marginBottom: '1rem' }}>
          <div className="wa-selection-info">
            <CheckSquare size={16} />
            <span>{selectedIds.size} lead{selectedIds.size === 1 ? '' : 's'} selected</span>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: '1.75rem' }}>
            <button
              type="button"
              onClick={() => setSelectedIds(new Set())}
              style={{ display:'inline-flex', alignItems:'center', padding:'0.45rem 1rem', borderRadius:'8px', border:'1px solid #cbd5e1', background:'#f1f5f9', color:'#334155', fontSize:'0.82rem', fontWeight:600, cursor:'pointer' }}
            >
              Deselect all
            </button>
            <button
              type="button"
              onClick={openSendModal}
              style={{
                display: 'inline-flex', alignItems: 'center', gap: '0.35rem',
                padding: '0.45rem 1rem', borderRadius: '8px',
                border: '1px solid #2563eb', background: '#2563eb', color: '#ffffff',
                fontSize: '0.82rem', fontWeight: 600, cursor: 'pointer',
              }}
            >
              <ArrowRightLeft size={14} /> Send to team
            </button>
            {superAdmin && (
            <button
              type="button"
              onClick={handleBulkDelete}
              disabled={bulkDeleting}
              style={{
                display: 'inline-flex', alignItems: 'center', gap: '0.35rem',
                padding: '0.45rem 1rem', borderRadius: '8px',
                border: '1px solid #dc2626', background: '#dc2626', color: '#ffffff',
                fontSize: '0.82rem', fontWeight: 600,
                cursor: bulkDeleting ? 'not-allowed' : 'pointer',
                opacity: bulkDeleting ? 0.6 : 1,
              }}
            >
              <Trash2 size={14} /> {bulkDeleting ? 'Deleting...' : 'Delete'}
            </button>
            )}
          </div>
        </div>
      )}
      {/* 3. Floating Card Table matching WhatsApp Campaign UI */}
      <div className="wa-table-container-wrapper" style={{ minWidth: 0, marginTop: 0 }}>
        <div className="wa-cards-table-container">
          <table className="wa-cards-table sticky-lead3" style={{ minWidth: '1700px' }}>
            <thead>
              <tr>
                <th style={{
  width: '36px',
  minWidth: '36px',
  textAlign: 'center',
  paddingLeft: '0.65rem'
}}>
  {selectableOnPage.length > 0 && (
    <input
      type="checkbox"
      aria-label="Select all leads on this page"
      checked={allOnPageSelected}
      onChange={toggleSelectAll}
    />
  )}
</th>

<th style={{
  width: '48px',
  minWidth: '48px',
  textAlign: 'center'
}}>
  S.NO
</th>

<th
  style={{ width: '190px', minWidth: '190px' }}
  className="leads-th-sortable"
  onClick={() => handleSort('full_name')}
>
  <span className="wa-th-content">
    NAME
    <span className="wa-sort-arrows">
      {sortField === 'full_name'
        ? (sortOrder === 'asc' ? '↑' : '↓')
        : '↑↓'}
    </span>
  </span>
</th>
                <th style={{ width: '9%' }} className="leads-th-sortable" onClick={() => handleSort('company_name')}>
                  <span className="wa-th-content">COMPANY <span className="wa-sort-arrows">{sortField === 'company_name' ? (sortOrder === 'asc' ? '↑' : '↓') : '↑↓'}</span></span>
                </th>
                <th style={{ width: '13%' }} className="leads-th-sortable" onClick={() => handleSort('email')}>
                  <span className="wa-th-content">EMAIL <span className="wa-sort-arrows">{sortField === 'email' ? (sortOrder === 'asc' ? '↑' : '↓') : '↑↓'}</span></span>
                </th>
                <th style={{ width: '11%' }} className="leads-th-sortable" onClick={() => handleSort('phone_number')}>
                  <span className="wa-th-content">PHONE NUMBER <span className="wa-sort-arrows">{sortField === 'phone_number' ? (sortOrder === 'asc' ? '↑' : '↓') : '↑↓'}</span></span>
                </th>
                <th style={{ width: '6%' }} className="leads-th-sortable" onClick={() => handleSort('source')}>
                  <span className="wa-th-content">SOURCE <span className="wa-sort-arrows">{sortField === 'source' ? (sortOrder === 'asc' ? '↑' : '↓') : '↑↓'}</span></span>
                </th>
                <th style={{ width: '7%' }} className="leads-th-sortable" onClick={() => handleSort('owner')}>
                  <span className="wa-th-content">ASSIGNED USER <span className="wa-sort-arrows">{sortField === 'owner' ? (sortOrder === 'asc' ? '↑' : '↓') : '↑↓'}</span></span>
                </th>

                <th style={{ width: '10%', minWidth: '170px' }}>
                  <span className="wa-th-content">CALLED STATUS</span>
                </th>
                <th style={{ width: '8%', minWidth: '140px' }}>
                  <span className="wa-th-content">STATUS</span>
                </th>
                <th style={{ width: '8%', minWidth: '120px' }}>
                  <span className="wa-th-content">FOLLOW-UP</span>
                </th>
                <th style={{ width: '8%', minWidth: '110px' }}>
                  <span className="wa-th-content">LINKEDIN</span>
                </th>
                <th style={{ width: '9%', minWidth: '160px' }}>
                  <span className="wa-th-content">LINKEDIN STATUS</span>
                </th>
                <th style={{ width: '7%', minWidth: '120px' }}>
                  <span className="wa-th-content">COUNTRY</span>
                </th>
                <th style={{ width: '7%' }} className="leads-th-sortable" onClick={() => handleSort('created_at')}>
                  <span className="wa-th-content">ADDED <span className="wa-sort-arrows">{sortField === 'created_at' ? (sortOrder === 'asc' ? '↑' : '↓') : '↑↓'}</span></span>
                </th>
                {superAdmin && (
                  <th style={{ width: '6%', minWidth: '90px', textAlign: 'center' }}>
                    <span className="wa-th-content" style={{ justifyContent: 'center' }}>HISTORY</span>
                  </th>
                )}
                <th style={{ width: '8%', minWidth: '125px', textAlign: 'center', paddingRight: '0.75rem' }}>
                  <span className="wa-th-content" style={{ justifyContent: 'center' }}>ACTIONS</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {loading ? (
                <tr>
                  <td colSpan={superAdmin ? 16 : 15} style={{ textAlign: 'center', padding: '3.5rem 1rem', color: '#94a3b8', background: '#ffffff', borderRadius: '14px' }}>
                    Loading leads...
                  </td>
                </tr>
              ) : manualLeadsQuery.error || usersQuery.error ? (
                <tr>
                  <td colSpan={superAdmin ? 16 : 15} role="alert" style={{ textAlign: 'center', color: '#b91c1c', padding: '3.5rem 1rem', background: '#ffffff', borderRadius: '14px' }}>
                    {manualLeadsQuery.error?.message || usersQuery.error?.message}
                  </td>
                </tr>
              ) : filteredLeads.length ? (
                leadPagination.pageItems.map((item, idx) => {
                  const dt = formatLeadDateTime(item.created_at);
                  const isChecked = selectedIds.has(item.id);
                  const avatar = getLeadAvatarStyle(idx);
                  const initial = getLeadInitial(item.full_name);
                  const userAvatar = getUserAvatarStyle(item.owner?.employee_name);

                  const rowCall = getRowCall(item);
                  const rowDirty = rowCallState[item.id] !== undefined;

                  return (
                    <tr key={item.id} className={isChecked ? 'wa-row-selected' : ''}>
                      <td style={{ textAlign: 'center' }}>
                        {!item.read_only && (
                        <input
                          type="checkbox"
                          aria-label={`Select ${item.full_name || 'lead'}`}
                          checked={isChecked}
                          onChange={() => toggleSelectOne(item.id)}
                        />
                        )}
                      </td>
                      <td style={{ textAlign: 'center', fontWeight: 600, color: '#64748b', fontSize: '0.84rem' }}>
                        {startIndex + idx}
                      </td>
                      {/* NAME */}
                      <td>
                        <span style={{ fontWeight: 600, color: '#0f172a', fontSize: '0.86rem' }}>
                          {item.full_name || '-'}
                        </span>
                        {item.transfer && !item.read_only && !(ownerFilterValue && item.owner?.employee_name !== ownerFilterValue && (item.transfer.senders || []).includes(ownerFilterValue)) && (
                          <span
                            title={`Received from ${item.transfer.from_user || 'another team'}${item.transfer.from_team ? ` (${item.transfer.from_team})` : ''}${(item.transfer.route || []).length > 1 ? `\nRoute: ${item.transfer.route.join(' → ')}` : ''}`}
                            style={{ marginLeft: 6, color: '#047857', fontSize: '0.75rem', fontWeight: 600 }}
                          >
                            (received from {item.transfer.from_user || item.transfer.from_team || 'another team'})
                          </span>
                        )}
                        {item.transfer && (item.read_only || (ownerFilterValue && item.owner?.employee_name !== ownerFilterValue && (item.transfer.senders || []).includes(ownerFilterValue))) && (
                          <span
                            title={`Sent to ${item.transfer.to_user || 'another team'}${item.transfer.to_team ? ` (${item.transfer.to_team})` : ''}. View only: only the receiving team can edit it.${(item.transfer.route || []).length > 1 ? `\nRoute: ${item.transfer.route.join(' → ')}` : ''}`}
                            style={{ marginLeft: 6, color: '#b45309', fontSize: '0.75rem', fontWeight: 600 }}
                          >
                            (sent to {item.transfer.to_user || item.transfer.to_team || 'another team'})
                          </span>
                        )}
                      </td>

                      {/* COMPANY */}
                      <td>
                        <span style={{ color: '#475569', fontWeight: 500, fontSize: '0.84rem' }}>
                          {item.company_name || '-'}
                        </span>
                      </td>

                      {/* EMAIL */}
                      <td>
                        {item.email ? (
                          <div style={{ display: 'flex', alignItems: 'center', gap: '0.45rem', minWidth: 0 }}>
                            <Mail size={13} color="#2563eb" style={{ flexShrink: 0 }} />
                            <span style={{ color: '#334155', fontSize: '0.84rem', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                              {item.email}
                            </span>
                          </div>
                        ) : (
                          <span style={{ color: '#94a3b8' }}>-</span>
                        )}
                      </td>

                      {/* PHONE NUMBER */}
                      <td style={{ whiteSpace: 'nowrap' }}>
                        {item.phone_number ? (
                          <div style={{ display: 'flex', alignItems: 'center', gap: '0.45rem' }}>
                            <span className="wa-phone-wa-icon"><Phone size={11} color="#16a34a" /></span>
                            <span style={{ color: '#334155', fontSize: '0.84rem', fontWeight: 500 }}>
                              {item.phone_number}
                            </span>
                          </div>
                        ) : (
                          <span style={{ color: '#94a3b8' }}>-</span>
                        )}
                      </td>

                      {/* SOURCE */}
                      <td>
                        <span style={{ color: '#475569', fontWeight: 500, fontSize: '0.84rem' }}>
                          {item.source || '-'}
                        </span>
                      </td>

                      {/* ASSIGNED USER */}
                      <td>
                        {item.owner?.employee_name ? (
                          <span style={{ color: '#2563eb', fontWeight: 600, fontSize: '0.82rem' }}>
                            {item.owner.employee_name}
                          </span>
                        ) : (
                          <span style={{ color: '#94a3b8' }}>-</span>
                        )}
                      </td>

                      {/* CALLED STATUS */}
                      <td style={{ padding: '0.5rem 0.6rem' }}>
                        <div style={{ display: 'flex', flexDirection: 'column', gap: '0.35rem' }}>
                          {/* Checkbox + label */}
                          <label style={{ display: 'flex', alignItems: 'center', gap: '0.4rem', cursor: 'pointer', fontSize: '0.8rem', fontWeight: 600, color: rowCall.is_called ? '#15803d' : '#64748b', whiteSpace: 'nowrap' }}>
                            <input
                              type="checkbox"
                              checked={rowCall.is_called}
                              disabled={item.read_only}
                              onChange={(e) => setRowCallField(item.id, 'is_called', e.target.checked)}
                              style={{ width: '14px', height: '14px', cursor: 'pointer', accentColor: '#16a34a' }}
                            />
                            {rowCall.is_called ? 'Called' : 'Not Called'}
                          </label>
                          {/* User select */}
                          <select
                            value={rowCall.called_by_user_id}
                            disabled={item.read_only}
                            onChange={(e) => setRowCallField(item.id, 'called_by_user_id', e.target.value)}
                            style={{ fontSize: '0.76rem', border: '1px solid #cbd5e1', borderRadius: '7px', padding: '2px 6px', background: '#f8fafc', color: '#334155', maxWidth: '130px', cursor: 'pointer' }}
                          >
                            <option value="">Assign user</option>
                            {users.map((u) => (
                              <option key={u.id} value={String(u.id)}>{u.employee_name}</option>
                            ))}
                          </select>
                          {/* Save button */}
                          {(rowDirty || rowCall.is_called !== Boolean(item.is_called) || rowCall.called_by_user_id !== (item.called_by_user_id ? String(item.called_by_user_id) : '')) && (
                            <button
                              type="button"
                              disabled={rowCall.saving}
                              onClick={() => saveCallStatus(item)}
                              style={{ fontSize: '0.74rem', fontWeight: 600, padding: '2px 10px', borderRadius: '7px', border: '1px solid #bbf7d0', background: '#f0fdf4', color: '#15803d', cursor: 'pointer', whiteSpace: 'nowrap' }}
                            >
                              {rowCall.saving ? 'Saving…' : 'Save'}
                            </button>
                          )}
                        </div>
                      </td>
                      {/* LEAD STATUS */}
                      <td style={{ padding: '0.5rem 0.6rem' }}>
                        <select
                          value={item.lead_status || ''}
                          disabled={statusSavingId === item.id || item.read_only}
                          onChange={(e) => changeLeadStatus(item, e.target.value)}
                          style={{ fontSize: '0.76rem', fontWeight: 600, borderRadius: '7px', padding: '3px 6px', maxWidth: '130px', cursor: 'pointer', ...(LEAD_STATUS_STYLES[item.lead_status || ''] || LEAD_STATUS_STYLES['']) }}
                        >
                          <option value="">Select status</option>
                          {LEAD_STATUS_OPTIONS.map((o) => (
                            <option key={o.value} value={o.value}>{o.label}</option>
                          ))}
                        </select>
                      </td>

                      {/* FOLLOW-UP */}
                      <td style={{ padding: '0.5rem 0.6rem' }}>
                        {(() => {
                          const tone = getFollowupTone(item.followup_date);
                          const label = tone === 'none' ? 'Add follow-up' : tone === 'today' ? 'Today' : formatFollowupDate(item.followup_date);
                          return (
                            <button
                              type="button"
                              title={`${item.followup_priority ? `${item.followup_priority} · ` : ''}${item.followup_note || ''}`}
                              disabled={item.read_only}
                              onClick={() => openFollowup(item)}
                              style={{ fontSize: '0.76rem', fontWeight: 600, padding: '3px 10px', borderRadius: '7px', cursor: 'pointer', whiteSpace: 'nowrap', ...FOLLOWUP_TONES[tone] }}
                            >
                              {label}{tone !== 'none' && item.followup_time ? ` · ${String(item.followup_time).slice(0, 5)}` : ''}
                            </button>
                          );
                        })()}
                      </td>
                      {/* LINKEDIN URL */}
                      <td style={{ padding: '0.5rem 0.6rem', whiteSpace: 'nowrap' }}>
                        <div style={{ display: 'flex', flexDirection: 'column', gap: '4px', alignItems: 'flex-start' }}>
                          {isValidLinkedinUrl(item.linkedin_url) ? (
                            <a
                              href={linkedinHref(item.linkedin_url)}
                              target="_blank"
                              rel="noopener noreferrer"
                              title={item.linkedin_url}
                              style={{ color: '#0a66c2', fontWeight: 600, fontSize: '0.8rem', textDecoration: 'none' }}
                            >
                              Open profile ↗
                            </a>
                          ) : (
                            <span
                              style={{ color: '#94a3b8', fontSize: '0.76rem', cursor: 'pointer' }}
                              title="Click to edit this lead and enter a valid LinkedIn URL"
                              onClick={() => openEditModal(item)}
                            >
                              {String(item.linkedin_url || '').trim() ? 'Enter valid URL' : '-'}
                            </span>
                          )}
                          <button
                            type="button"
                            onClick={() => setLiMsgLead(item)}
                            style={{ border: '1px solid #bfdbfe', background: '#eff6ff', color: '#1d4ed8', borderRadius: '7px', padding: '1px 8px', fontSize: '0.72rem', fontWeight: 700, cursor: 'pointer' }}
                          >
                            Message
                          </button>
                        </div>
                      </td>

                      {/* LINKEDIN STATUS */}
                      <td style={{ padding: '0.5rem 0.6rem' }}>
                        <select
                          value={item.linkedin_status || ''}
                          disabled={statusSavingId === item.id || item.read_only}
                          onChange={(e) => changeLinkedinStatus(item, e.target.value)}
                          style={{ fontSize: '0.76rem', fontWeight: 600, borderRadius: '7px', padding: '3px 6px', maxWidth: '150px', cursor: 'pointer', ...(LINKEDIN_STATUS_STYLES[item.linkedin_status || ''] || LINKEDIN_STATUS_STYLES['']) }}
                        >
                          <option value="">Select status</option>
                          {LINKEDIN_STATUS_OPTIONS.map((o) => (
                            <option key={o.value} value={o.value}>{o.label}</option>
                          ))}
                        </select>
                      </td>

                      {/* COUNTRY */}
                      <td style={{ padding: '0.5rem 0.6rem', whiteSpace: 'nowrap', fontSize: '0.82rem' }}>
                        {item.country || <span style={{ color: '#94a3b8' }}>-</span>}
                      </td>

                      {/* ADDED */}
                      <td style={{ whiteSpace: 'nowrap' }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: '0.45rem' }}>
                          <Calendar size={13} color="#2563eb" style={{ flexShrink: 0 }} />
                          <div style={{ display: 'flex', flexDirection: 'column', fontSize: '0.78rem', color: '#64748b', lineHeight: 1.25 }}>
                            <span>{dt.dateStr}</span>
                            <span>{dt.timeStr}</span>
                          </div>
                        </div>
                      </td>

                      {superAdmin && (
                        <td style={{ textAlign: 'center' }}>
                          <button
                            type="button"
                            onClick={() => setHistoryLead(item)}
                            style={{ border: '1px solid #c7d2fe', background: '#eef2ff', color: '#4338ca', borderRadius: '8px', padding: '0.25rem 0.6rem', fontSize: '0.76rem', fontWeight: 600, cursor: 'pointer' }}
                          >
                            History
                          </button>
                        </td>
                      )}
                      {/* ACTIONS */}
                      <td style={{ textAlign: 'center', whiteSpace: 'nowrap', paddingRight: '0.75rem', overflow: 'visible' }}>
                        <div style={{ display: 'inline-flex', alignItems: 'center', gap: '0.35rem', justifyContent: 'center' }}>
                          <button
                            type="button"
                            title="View full details"
                            onClick={() => openViewModal(item)}
                            style={{
                              width: '28px',
                              height: '28px',
                              flexShrink: 0,
                              borderRadius: '7px',
                              border: '1px solid #cbd5e1',
                              backgroundColor: '#ffffff',
                              display: 'inline-flex',
                              alignItems: 'center',
                              justifyContent: 'center',
                              color: '#2563eb',
                              cursor: 'pointer',
                              transition: 'all 0.15s ease',
                            }}
                          >
                            <Eye size={14} />
                          </button>
                          {!item.read_only && (
                          <button
                            type="button"
                            title="Edit lead"
                            onClick={() => openEditModal(item)}
                            style={{
                              width: '28px',
                              height: '28px',
                              flexShrink: 0,
                              borderRadius: '7px',
                              border: '1px solid #cbd5e1',
                              backgroundColor: '#ffffff',
                              display: 'inline-flex',
                              alignItems: 'center',
                              justifyContent: 'center',
                              color: '#0284c7',
                              cursor: 'pointer',
                              transition: 'all 0.15s ease',
                            }}
                          >
                            <Pencil size={13} />
                          </button>
                          )}
                         {!item.read_only && ( <button
                            type="button"
                            title="Delete lead"
                            onClick={() => openDeleteModal(item)}
                            style={{
                              width: '28px',
                              height: '28px',
                              flexShrink: 0,
                              borderRadius: '7px',
                              border: '1px solid #fecaca',
                              backgroundColor: '#ffffff',
                              display: 'inline-flex',
                              alignItems: 'center',
                              justifyContent: 'center',
                              color: '#ef4444',
                              cursor: 'pointer',
                              transition: 'all 0.15s ease',
                            }}
                          >
                            <Trash2 size={13} />
                          </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })
              ) : (
                <tr>
                  <td colSpan={superAdmin ? 16 : 15} style={{ textAlign: 'center', color: '#64748b', padding: '3.5rem 1rem', background: '#ffffff', borderRadius: '14px' }}>
                    {searchTerm || leadTableFilters.hasFilters || calledFilter ? (
                      <div>
                        <p style={{ margin: 0, fontWeight: 500 }}>No leads match the selected filters.</p>
                        <button
                          type="button"
                          onClick={() => {
                            setSearchTerm('');
                            leadTableFilters.clearFilters();
                            setCalledFilter('');
                            setCalledByUserFilter('');
                          }}
                          style={{
                            marginTop: '0.5rem',
                            background: 'none',
                            border: 'none',
                            color: '#2563eb',
                            cursor: 'pointer',
                            fontSize: '0.85rem',
                            textDecoration: 'underline',
                          }}
                        >
                          Clear search filter
                        </button>
                      </div>
                    ) : (
                      'No manually added leads yet.'
                    )}
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>

        {/* Footer Pagination matching WhatsApp UI */}
        <div className="wa-table-footer">
          <div className="wa-footer-left">
            Showing {totalResults === 0 ? 0 : startIndex} to {endIndex} of {totalResults} results
          </div>

          <div className="wa-footer-right">
            <button
              type="button"
              className="wa-pg-nav-btn"
              disabled={leadPagination.page <= 1}
              onClick={() => leadPagination.setPage(Math.max(1, leadPagination.page - 1))}
              aria-label="Previous page"
            >
              <ChevronLeft size={16} />
            </button>

            {pageNumbers.map((p) => (
              typeof p === 'string' ? (
                <span key={p} style={{ padding: '0 4px', color: '#94a3b8' }}>…</span>
              ) : (
                <button
                  key={p}
                  type="button"
                  className={`wa-pg-num-btn ${leadPagination.page === p ? 'wa-pg-num-active' : ''}`}
                  onClick={() => leadPagination.setPage(p)}
                >
                  {p}
                </button>
              )
            ))}

            <button
              type="button"
              className="wa-pg-nav-btn"
              disabled={leadPagination.page >= totalPages}
              onClick={() => leadPagination.setPage(Math.min(totalPages, leadPagination.page + 1))}
              aria-label="Next page"
            >
              <ChevronRight size={16} />
            </button>

            <span className="wa-rows-label">Rows per page</span>
            <div className="wa-rows-select-wrap">
              <select
                value={leadPagination.pageSize}
                onChange={(e) => leadPagination.setPageSize(Number(e.target.value))}
                aria-label="Rows per page"
              >
                <option value={10}>10</option>
                <option value={25}>25</option>
                <option value={50}>50</option>
                <option value={100}>100</option>
              </select>
              <ChevronDown size={14} className="wa-rows-arrow" />
            </div>
          </div>
        </div>
      </div>

      {modalOpen && (
        <div style={{
          position: 'fixed',
          inset: 0,
          background: 'rgba(15, 23, 42, 0.45)',
          backdropFilter: 'blur(4px)',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          zIndex: 100,
          padding: '1rem',
        }}>
          <form
            onSubmit={saveLead}
            style={{
              width: '100%',
              maxWidth: '760px',
              maxHeight: '92vh',
              display: 'flex',
              flexDirection: 'column',
              background: '#ffffff',
              borderRadius: '16px',
              boxShadow: '0 25px 50px -12px rgba(15, 23, 42, 0.25)',
              border: '1px solid #e2e8f0',
              overflow: 'hidden',
              margin: 'auto',
            }}
          >
            {/* Modal Header */}
            <div style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              padding: '1.25rem 1.75rem',
              borderBottom: '1px solid #e2e8f0',
              backgroundColor: '#f8fafc',
            }}>
              <div>
                <h2 style={{ fontSize: '1.25rem', fontWeight: 700, color: '#0f172a', margin: 0 }}>
                  {editingId !== null ? 'Edit Lead' : 'Add Lead'}
                </h2>
                <p style={{ fontSize: '0.8rem', color: '#64748b', margin: '0.25rem 0 0' }}>
                  Fields marked with <span style={{ color: '#ef4444', fontWeight: 700 }}>*</span> are required. All other fields are optional.
                </p>
              </div>
              <button
                type="button"
                onClick={closeModal}
                style={{
                  background: 'none',
                  border: 'none',
                  cursor: 'pointer',
                  color: '#64748b',
                  padding: '6px',
                  borderRadius: '8px',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  transition: 'background-color 0.15s, color 0.15s',
                }}
                onMouseEnter={(e) => { e.currentTarget.style.backgroundColor = '#e2e8f0'; e.currentTarget.style.color = '#0f172a'; }}
                onMouseLeave={(e) => { e.currentTarget.style.backgroundColor = 'transparent'; e.currentTarget.style.color = '#64748b'; }}
                aria-label="Close"
              >
                <X size={20} />
              </button>
            </div>

            {/* Modal Body: 2-Column Responsive Grid */}
            <div style={{
              padding: '1.5rem 1.75rem',
              overflowY: 'auto',
              flex: 1,
              display: 'grid',
              gridTemplateColumns: 'repeat(2, minmax(0, 1fr))',
              gap: '1rem 1.25rem',
            }}>
              {/* Assigned user field - ON TOP and MANDATORY */}
              <div style={{
                gridColumn: 'span 2',
                display: 'flex',
                flexDirection: 'column',
                paddingBottom: '0.25rem',
              }}>
                <label
                  htmlFor="manual-lead-owner"
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: '4px',
                    fontSize: '0.85rem',
                    fontWeight: 600,
                    color: '#1e293b',
                    marginBottom: '0.35rem',
                  }}
                >
                  <span>Assigned user</span>
                  <span style={{ color: '#ef4444', fontWeight: 700 }} title="Required field">*</span>
                </label>
                <select
                  id="manual-lead-owner"
                  required
                  value={lead.user_id}
                  onChange={(event) => setLead({ ...lead, user_id: event.target.value })}
                  style={{
                    width: '100%',
                    padding: '0.65rem 0.85rem',
                    borderRadius: '8px',
                    border: '1.5px solid #cbd5e1',
                    fontSize: '0.875rem',
                    color: '#0f172a',
                    backgroundColor: '#ffffff',
                    outline: 'none',
                    cursor: 'pointer',
                    boxShadow: '0 1px 2px rgba(0, 0, 0, 0.04)',
                  }}
                >
                  <option value="">Select assigned user...</option>
                  {users.map((user) => <option key={user.id} value={user.id}>{user.employee_name}</option>)}
                </select>
              </div>

              {LEAD_FIELDS.map((field) => {
                const isFullWidth = field.fullWidth;
                return (
                  <div
                    key={field.name}
                    style={{
                      gridColumn: isFullWidth ? 'span 2' : 'span 1',
                      display: 'flex',
                      flexDirection: 'column',
                    }}
                  >
                    <label
                      htmlFor={`manual-lead-${field.name}`}
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        gap: '4px',
                        fontSize: '0.825rem',
                        fontWeight: 600,
                        color: '#334155',
                        marginBottom: '0.35rem',
                      }}
                    >
                      <span>{field.label}</span>
                      {field.required ? (
                        <span style={{ color: '#ef4444', fontWeight: 700 }} title="Required field">*</span>
                      ) : (
                        <span style={{ color: '#94a3b8', fontSize: '0.72rem', fontWeight: 400 }}>(optional)</span>
                      )}
                    </label>

                    {field.name === 'source' ? (
                      <CategoryDropdown
                        id={`manual-lead-${field.name}`}
                        name={field.name}
                        value={lead[field.name]}
                        onChange={(event) => setLead({ ...lead, [field.name]: event.target.value })}
                        placeholder={field.placeholder || 'Select category (e.g. IT, Recruitment...)'}
                        required={field.required}
                      />
                    ) : field.select ? (
                      <select
                        id={`manual-lead-${field.name}`}
                        value={lead[field.name]}
                        onChange={(event) => setLead({ ...lead, [field.name]: event.target.value })}
                        style={{
                          width: '100%',
                          padding: '0.65rem 0.85rem',
                          borderRadius: '8px',
                          border: '1.5px solid #cbd5e1',
                          fontSize: '0.875rem',
                          color: '#0f172a',
                          backgroundColor: '#ffffff',
                          outline: 'none',
                          cursor: 'pointer',
                          boxShadow: '0 1px 2px rgba(0, 0, 0, 0.04)',
                        }}
                      >
                        {(field.options || ['not sent', 'new', 'sent', 'failed']).map((status) => (
                          <option key={status} value={status}>{status}</option>
                        ))}
                      </select>
                    ) : field.multiline ? (
                      <textarea
                        id={`manual-lead-${field.name}`}
                        value={lead[field.name]}
                        onChange={(event) => setLead({ ...lead, [field.name]: event.target.value })}
                        maxLength={field.name === 'note' || field.name === 'address' ? 2000 : 255}
                        rows={3}
                        required={field.required}
                        placeholder={field.placeholder || ''}
                        style={{
                          width: '100%',
                          padding: '0.65rem 0.85rem',
                          borderRadius: '8px',
                          border: '1.5px solid #cbd5e1',
                          fontSize: '0.875rem',
                          color: '#0f172a',
                          backgroundColor: '#ffffff',
                          outline: 'none',
                          resize: 'vertical',
                          minHeight: '75px',
                          boxShadow: '0 1px 2px rgba(0, 0, 0, 0.04)',
                        }}
                      />
                    ) : (
                      <input
                        id={`manual-lead-${field.name}`}
                        type={field.type || 'text'}
                        value={lead[field.name]}
                        onChange={(event) => {
                          let value = event.target.value;
                          if (field.name === 'phone_number' || field.name === 'whatsapp_number') {
                            value = value.replace(/[^\d+\s\-().]/g, '');
                          }
                          setLead((current) => {
                            const next = { ...current, [field.name]: value };
                            if (
                              field.name === 'phone_number' &&
                              (!current.whatsapp_number || current.whatsapp_number === current.phone_number)
                            ) {
                              next.whatsapp_number = value;
                            }
                            return next;
                          });
                        }}
                        maxLength={255}
                        required={field.required}
                        placeholder={field.placeholder || ''}
                        style={{
                          width: '100%',
                          padding: '0.65rem 0.85rem',
                          borderRadius: '8px',
                          border: '1.5px solid #cbd5e1',
                          fontSize: '0.875rem',
                          color: '#0f172a',
                          backgroundColor: '#ffffff',
                          outline: 'none',
                          boxShadow: '0 1px 2px rgba(0, 0, 0, 0.04)',
                        }}
                      />
                    )}
                  </div>
                );
              })}

              {error && (
                <div style={{ gridColumn: 'span 2', padding: '0.75rem 1rem', background: '#fef2f2', border: '1px solid #fecaca', borderRadius: '8px' }}>
                  <p role="alert" style={{ color: '#b91c1c', margin: 0, fontSize: '0.875rem', fontWeight: 500 }}>{error}</p>
                </div>
              )}
            </div>

            {/* Modal Footer */}
            <div style={{
              display: 'flex',
              gap: '0.75rem',
              justifyContent: 'flex-end',
              padding: '1.1rem 1.75rem',
              borderTop: '1px solid #e2e8f0',
              backgroundColor: '#f8fafc',
            }}>
              <Button type="button" variant="secondary" onClick={closeModal} disabled={saving}>Cancel</Button>
              <Button type="submit" variant="primary" disabled={saving}>
                {saving ? 'Saving...' : editingId !== null ? 'Save Changes' : 'Save Lead'}
              </Button>
            </div>
          </form>
        </div>
      )}

      {/* Lead history popup (super admin) */}
      {superAdmin && historyLead && (
        <div
          onClick={() => setHistoryLead(null)}
          onKeyDown={(e) => { if (e.key === 'Escape') setHistoryLead(null); }}
          role="dialog"
          aria-modal="true"
          style={{ position: 'fixed', inset: 0, background: 'rgba(15,23,42,0.45)', backdropFilter: 'blur(4px)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 110, padding: '1rem' }}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            style={{ width: '100%', maxWidth: '560px', maxHeight: '90vh', overflowY: 'auto', background: '#fff', borderRadius: '16px', border: '1px solid #e2e8f0', boxShadow: '0 25px 50px -12px rgba(15,23,42,0.25)' }}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', padding: '1rem 1.25rem', borderBottom: '1px solid #e2e8f0' }}>
              <div>
                <div style={{ fontWeight: 700, fontSize: '1.05rem', color: '#0f172a' }}>Lead history</div>
                <div style={{ fontSize: '0.84rem', color: '#64748b' }}>
                  {historyLead.full_name}{historyLead.phone_number ? ` · ${historyLead.phone_number}` : ''}
                </div>
              </div>
              <button type="button" aria-label="Close" onClick={() => setHistoryLead(null)} style={{ border: 'none', background: 'transparent', cursor: 'pointer', color: '#64748b' }}>
                <X size={20} />
              </button>
            </div>
            <div style={{ padding: '1rem 1.25rem', fontSize: '0.9rem', color: '#334155' }}>
              {historyQuery.isLoading && <div>Loading history…</div>}
              {historyQuery.isError && <div role="alert" style={{ color: '#b91c1c' }}>{historyQuery.error.message}</div>}
              {historyQuery.data && (() => {
                const h = historyQuery.data;
                const who = (u, t) => `${u || 'Unknown'}${t ? ` (${t})` : ''}`;
                return (
                  <>
                    <div style={{ display: 'grid', gap: '0.5rem', marginBottom: '1rem' }}>
                      <div><strong>Initially uploaded by:</strong> {who(h.uploaded_by.user, h.uploaded_by.team)}<span style={{ color: '#94a3b8' }}> · {formatDateTime(h.uploaded_by.at)}</span></div>
                      <div><strong>Current holder:</strong> {who(h.current_holder.user, h.current_holder.team)}</div>
                      {h.status && <div><strong>Status:</strong> {h.status}</div>}
                    </div>
                    <div style={{ fontWeight: 700, marginBottom: '0.4rem' }}>Timeline</div>
                    <ol style={{ margin: 0, paddingLeft: '1.2rem', display: 'grid', gap: '0.55rem' }}>
                      <li>Uploaded by {who(h.uploaded_by.user, h.uploaded_by.team)}<div style={{ fontSize: '0.78rem', color: '#94a3b8' }}>{formatDateTime(h.uploaded_by.at)}</div></li>
                      {h.moves.map((m, i) => (
                        <li key={i}>
                          {who(m.from_user, m.from_team)} → {who(m.to_user, m.to_team)}
                          <div style={{ fontSize: '0.78rem', color: '#94a3b8' }}>
                            {formatDateTime(m.at)}{m.sent_by ? ` · sent by ${m.sent_by}` : ''}
                          </div>
                        </li>
                      ))}
                    </ol>
                    {h.moves.length === 0 && <div style={{ marginTop: '0.6rem', color: '#64748b' }}>This lead has never been transferred.</div>}
                    {h.route.length > 1 && (
                      <div style={{ marginTop: '1rem', padding: '0.6rem 0.8rem', background: '#f1f5f9', borderRadius: '8px' }}>
                        <strong>Route:</strong> {h.route.join(' → ')}
                      </div>
                    )}
                  </>
                );
              })()}
            </div>
          </div>
        </div>
      )}

      {/* View Full Details Modal */}
      {viewModalOpen && viewingLead && (
        <div style={{
          position: 'fixed',
          inset: 0,
          background: 'rgba(15, 23, 42, 0.45)',
          backdropFilter: 'blur(4px)',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          zIndex: 100,
          padding: '1rem',
        }}>
          <div
            style={{
              width: '100%',
              maxWidth: '720px',
              maxHeight: '90vh',
              display: 'flex',
              flexDirection: 'column',
              background: '#ffffff',
              borderRadius: '16px',
              boxShadow: '0 25px 50px -12px rgba(15, 23, 42, 0.25)',
              border: '1px solid #e2e8f0',
              overflow: 'hidden',
              margin: 'auto',
            }}
          >
            {/* Header */}
            <div style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              padding: '1.25rem 1.75rem',
              borderBottom: '1px solid #e2e8f0',
              backgroundColor: '#f8fafc',
            }}>
              <div>
                <h2 style={{ fontSize: '1.25rem', fontWeight: 700, color: '#0f172a', margin: 0 }}>
                  {viewingLead.full_name || 'Lead Details'}
                </h2>
                <p style={{ fontSize: '0.8rem', color: '#64748b', margin: '0.25rem 0 0' }}>
                  {viewingLead.company_name ? `Company: ${viewingLead.company_name}` : 'Full contact profile and notes'}
                </p>
              </div>
              <button
                type="button"
                onClick={() => { setViewModalOpen(false); setViewingLead(null); }}
                style={{
                  background: 'none',
                  border: 'none',
                  cursor: 'pointer',
                  color: '#64748b',
                  padding: '6px',
                  borderRadius: '8px',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                }}
                aria-label="Close"
              >
                <X size={20} />
              </button>
            </div>

            {/* Body */}
            <div style={{ padding: '1.5rem 1.75rem', overflowY: 'auto', flex: 1 }}>
              {/* Primary Contact Info Grid */}
              <div style={{
                display: 'grid',
                gridTemplateColumns: 'repeat(2, minmax(0, 1fr))',
                gap: '1rem 1.5rem',
                marginBottom: '1.5rem',
              }}>
                <div>
                  <div style={{ fontSize: '0.75rem', fontWeight: 600, color: '#64748b', textTransform: 'uppercase' }}>Full Name</div>
                  <div style={{ fontSize: '0.95rem', fontWeight: 600, color: '#0f172a', marginTop: '2px' }}>
                    {viewingLead.full_name || '-'}
                  </div>
                </div>

                <div>
                  <div style={{ fontSize: '0.75rem', fontWeight: 600, color: '#64748b', textTransform: 'uppercase' }}>Company Name</div>
                  <div style={{ fontSize: '0.95rem', fontWeight: 600, color: '#0f172a', marginTop: '2px' }}>
                    {viewingLead.company_name || '-'}
                  </div>
                </div>

                <div>
                  <div style={{ fontSize: '0.75rem', fontWeight: 600, color: '#64748b', textTransform: 'uppercase' }}>Email Address</div>
                  <div style={{ fontSize: '0.95rem', color: '#0f172a', marginTop: '2px' }}>
                    {viewingLead.email || '-'}
                  </div>
                </div>

                <div>
                  <div style={{ fontSize: '0.75rem', fontWeight: 600, color: '#64748b', textTransform: 'uppercase' }}>Phone Number</div>
                  <div style={{ fontSize: '0.95rem', color: '#0f172a', marginTop: '2px' }}>
                    {viewingLead.phone_number || '-'}
                  </div>
                </div>

                <div>
                  <div style={{ fontSize: '0.75rem', fontWeight: 600, color: '#64748b', textTransform: 'uppercase' }}>WhatsApp Number</div>
                  <div style={{ fontSize: '0.95rem', color: '#0f172a', marginTop: '2px' }}>
                    {viewingLead.whatsapp_number || '-'}
                  </div>
                </div>

                <div>
                  <div style={{ fontSize: '0.75rem', fontWeight: 600, color: '#64748b', textTransform: 'uppercase' }}>Role / Designation</div>
                  <div style={{ fontSize: '0.95rem', color: '#0f172a', marginTop: '2px' }}>
                    {viewingLead.role || '-'}
                  </div>
                </div>

                <div>
                  <div style={{ fontSize: '0.75rem', fontWeight: 600, color: '#64748b', textTransform: 'uppercase' }}>Assigned User</div>
                  <div style={{ fontSize: '0.95rem', fontWeight: 600, color: '#2563eb', marginTop: '2px' }}>
                    {viewingLead.owner?.employee_name || 'Unassigned'}
                  </div>
                </div>

                <div>
                  <div style={{ fontSize: '0.75rem', fontWeight: 600, color: '#64748b', textTransform: 'uppercase' }}>Source</div>
                  <div style={{ fontSize: '0.95rem', color: '#0f172a', marginTop: '2px' }}>
                    {viewingLead.source || 'Manual Entry'}
                  </div>
                </div>

                <div>
                  <div style={{ fontSize: '0.75rem', fontWeight: 600, color: '#64748b', textTransform: 'uppercase' }}>Email Status</div>
                  <div style={{ fontSize: '0.85rem', fontWeight: 600, color: viewingLead.email_status === 'sent' ? '#047857' : '#64748b', marginTop: '2px', textTransform: 'capitalize' }}>
                    {viewingLead.email_status || 'not sent'}
                  </div>
                </div>

                <div>
                  <div style={{ fontSize: '0.75rem', fontWeight: 600, color: '#64748b', textTransform: 'uppercase' }}>Lead Status</div>
                  <div style={{ fontSize: '0.85rem', fontWeight: 600, color: '#0f172a', marginTop: '2px', textTransform: 'capitalize' }}>
                    {viewingLead.status || 'new'}
                  </div>
                </div>

                {viewingLead.address && (
                  <div style={{ gridColumn: 'span 2' }}>
                    <div style={{ fontSize: '0.75rem', fontWeight: 600, color: '#64748b', textTransform: 'uppercase' }}>Address</div>
                    <div style={{ fontSize: '0.9rem', color: '#334155', marginTop: '2px', whiteSpace: 'pre-line' }}>
                      {viewingLead.address}
                    </div>
                  </div>
                )}
              </div>

              {/* Social Profiles */}
              {(viewingLead.linkedin_url || viewingLead.facebook_url) && (
                <div style={{
                  display: 'flex',
                  gap: '1.5rem',
                  marginBottom: '1.25rem',
                  flexWrap: 'wrap',
                }}>
                  {isValidLinkedinUrl(viewingLead.linkedin_url) && (
                    <a
                      href={linkedinHref(viewingLead.linkedin_url)}
                      target="_blank"
                      rel="noopener noreferrer"
                      style={{
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: '6px',
                        color: '#0076FF',
                        fontSize: '0.85rem',
                        fontWeight: 600,
                        textDecoration: 'none',
                      }}
                    >
                      <span>LinkedIn Profile</span>
                      <ExternalLink size={14} />
                    </a>
                  )}
                  {viewingLead.facebook_url && (
                    <a
                      href={viewingLead.facebook_url}
                      target="_blank"
                      rel="noopener noreferrer"
                      style={{
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: '6px',
                        color: '#0076FF',
                        fontSize: '0.85rem',
                        fontWeight: 600,
                        textDecoration: 'none',
                      }}
                    >
                      <span>Facebook Profile</span>
                      <ExternalLink size={14} />
                    </a>
                  )}
                </div>
              )}

              {/* Additional Information / Notes */}
              {viewingLead.note && (
                <div style={{ marginBottom: '1.25rem' }}>
                  <div style={{ fontSize: '0.75rem', fontWeight: 600, color: '#64748b', textTransform: 'uppercase', marginBottom: '4px' }}>Additional Information / Note</div>
                  <div style={{
                    background: '#f1f5f9',
                    padding: '0.85rem 1rem',
                    borderRadius: '8px',
                    fontSize: '0.875rem',
                    color: '#334155',
                    whiteSpace: 'pre-line',
                  }}>
                    {viewingLead.note}
                  </div>
                </div>
              )}

              {/* Added timestamp */}
              <div style={{ fontSize: '0.75rem', color: '#94a3b8', borderTop: '1px solid #f1f5f9', paddingTop: '0.75rem' }}>
                Added on: {formatDateTime(viewingLead.created_at)}
              </div>
            </div>

            {/* Footer */}
            <div style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'flex-end',
              gap: '0.75rem',
              padding: '1rem 1.75rem',
              borderTop: '1px solid #e2e8f0',
              backgroundColor: '#f8fafc',
            }}>
              <Button
                type="button"
                variant="secondary"
                onClick={() => { setViewModalOpen(false); setViewingLead(null); }}
              >
                Close
              </Button>
              <Button
                type="button"
                variant="primary"
                icon={<Pencil size={15} />}
                onClick={() => {
                  const leadToEdit = viewingLead;
                  setViewModalOpen(false);
                  setViewingLead(null);
                  openEditModal(leadToEdit);
                }}
              >
                Edit Lead
              </Button>
            </div>
          </div>
        </div>
      )}
      {/* LinkedIn message helper */}
      {liMsgLead && (() => {
        const srcKey = liSourceKey(liMsgLead.source);
        const keys = [...(srcKey ? [srcKey] : []), 'general', 'short'];
        return (
          <div
            onClick={() => setLiMsgLead(null)}
            style={{ position: 'fixed', inset: 0, background: 'rgba(15,23,42,0.45)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 2000, padding: '1rem' }}
          >
            <div
              onClick={(e) => e.stopPropagation()}
              style={{ background: '#fff', borderRadius: '14px', padding: '1.25rem', width: '100%', maxWidth: '640px', maxHeight: '88vh', overflowY: 'auto', boxShadow: '0 20px 50px rgba(15,23,42,0.3)' }}
            >
              <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: '1rem' }}>
                <div>
                  <h2 style={{ fontSize: '1.15rem', fontWeight: 700, color: '#0f172a', margin: 0 }}>LinkedIn message</h2>
                  <p style={{ margin: '0.15rem 0 0.9rem', color: '#64748b', fontSize: '0.85rem' }}>
                    {liMsgLead.full_name}{liMsgLead.role ? ` · ${liMsgLead.role}` : ''}{liMsgLead.source ? ` · ${liMsgLead.source}` : ''}
                  </p>
                </div>
                <button type="button" onClick={() => setLiMsgLead(null)} style={{ border: 'none', background: 'transparent', fontSize: '1.4rem', lineHeight: 1, cursor: 'pointer', color: '#64748b' }} aria-label="Close">×</button>
              </div>
              {isValidLinkedinUrl(liMsgLead.linkedin_url) && (
                <a href={linkedinHref(liMsgLead.linkedin_url)} target="_blank" rel="noopener noreferrer" style={{ display: 'inline-block', marginBottom: '0.9rem', color: '#0a66c2', fontWeight: 600, fontSize: '0.85rem', textDecoration: 'none' }}>
                  Open LinkedIn profile ↗
                </a>
              )}
              {keys.map((k, idx) => {
                const text = LI_MESSAGES[k].text.replace(/\[Name\]/g, LI_NAME(liMsgLead));
                return (
                  <div key={k} style={{ border: '1px solid #e2e8f0', borderRadius: '12px', padding: '0.8rem 0.9rem', marginBottom: '0.8rem', background: idx === 0 ? '#f0f9ff' : '#f8fafc' }}>
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '0.6rem', marginBottom: '0.5rem' }}>
                      <span style={{ fontWeight: 700, fontSize: '0.84rem', color: '#0f172a' }}>
                        {LI_MESSAGES[k].title}{idx === 0 ? ' · best match' : ''}
                      </span>
                      <button
                        type="button"
                        onClick={() => copyLinkedinMessage(k, text)}
                        style={{ border: '1px solid #bfdbfe', background: liCopied === k ? '#dcfce7' : '#eff6ff', color: liCopied === k ? '#15803d' : '#1d4ed8', borderRadius: '8px', padding: '0.25rem 0.8rem', fontSize: '0.78rem', fontWeight: 700, cursor: 'pointer', whiteSpace: 'nowrap' }}
                      >
                        {liCopied === k ? 'Copied ✓' : 'Copy'}
                      </button>
                    </div>
                    <pre style={{ margin: 0, whiteSpace: 'pre-wrap', fontFamily: 'inherit', fontSize: '0.82rem', lineHeight: 1.5, color: '#334155' }}>{text}</pre>
                  </div>
                );
              })}
            </div>
          </div>
        );
      })()}

      {/* Follow-up Modal */}
      {followupLead && (
        <div
          onClick={closeFollowup}
          style={{ position: 'fixed', inset: 0, background: 'rgba(15,23,42,0.45)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 2000, padding: '1rem' }}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            style={{ background: '#fff', borderRadius: '14px', padding: '1.25rem', width: '100%', maxWidth: '420px', boxShadow: '0 20px 50px rgba(15,23,42,0.3)' }}
          >
            <h2 style={{ fontSize: '1.15rem', fontWeight: 700, color: '#0f172a', margin: 0 }}>Follow-up</h2>
            <p style={{ margin: '0.15rem 0 1rem', color: '#64748b', fontSize: '0.85rem' }}>{followupLead.full_name}</p>
            <label style={{ display: 'block', fontSize: '0.8rem', fontWeight: 600, color: '#334155', marginBottom: '0.25rem' }}>Follow-up date</label>
            <input
              type="date"
              value={followupDate}
              min={todayIST()}
              onChange={(e) => setFollowupDate(e.target.value)}
              style={{ width: '100%', padding: '0.5rem', border: '1px solid #cbd5e1', borderRadius: '8px', marginBottom: '0.85rem' }}
            />
            <div style={{ display: 'flex', gap: '0.75rem', marginBottom: '0.85rem' }}>
              <div style={{ flex: 1 }}>
                <label style={{ display: 'block', fontSize: '0.8rem', fontWeight: 600, color: '#334155', marginBottom: '0.25rem' }}>Time</label>
                <input
                  type="time"
                  value={followupTime}
                  onChange={(e) => setFollowupTime(e.target.value)}
                  style={{ width: '100%', padding: '0.5rem', border: '1px solid #cbd5e1', borderRadius: '8px', boxSizing: 'border-box' }}
                />
              </div>
              <div style={{ flex: 1 }}>
                <label style={{ display: 'block', fontSize: '0.8rem', fontWeight: 600, color: '#334155', marginBottom: '0.25rem' }}>Priority</label>
                <select
                  value={followupPriority}
                  onChange={(e) => setFollowupPriority(e.target.value)}
                  style={{ width: '100%', padding: '0.5rem', border: '1px solid #cbd5e1', borderRadius: '8px', background: '#fff', boxSizing: 'border-box' }}
                >
                  <option value="Critical">Critical</option>
                  <option value="Active">Active</option>
                  <option value="Nurture">Nurture</option>
                </select>
              </div>
            </div>
            <label style={{ display: 'block', fontSize: '0.8rem', fontWeight: 600, color: '#334155', marginBottom: '0.25rem' }}>Notes</label>
            <textarea
              value={followupNote}
              maxLength={1000}
              rows={4}
              placeholder="e.g. Client asked to call at 5:30 PM, or to send details on WhatsApp"
              onChange={(e) => setFollowupNote(e.target.value)}
              style={{ width: '100%', padding: '0.5rem', border: '1px solid #cbd5e1', borderRadius: '8px', resize: 'vertical' }}
            />
            {followupError && <p role="alert" style={{ color: '#b91c1c', fontSize: '0.8rem', margin: '0.5rem 0 0' }}>{followupError}</p>}
            <div style={{ display: 'flex', justifyContent: 'space-between', gap: '0.5rem', marginTop: '1rem' }}>
              <div>
                {followupLead.followup_date && (
                  <button type="button" disabled={followupSaving} onClick={clearFollowup} style={{ padding: '0.45rem 0.9rem', borderRadius: '8px', border: '1px solid #fecaca', background: '#fef2f2', color: '#b91c1c', fontWeight: 600, cursor: 'pointer' }}>Clear</button>
                )}
              </div>
              <div style={{ display: 'flex', gap: '0.5rem' }}>
                <button type="button" onClick={closeFollowup} style={{ padding: '0.45rem 0.9rem', borderRadius: '8px', border: '1px solid #cbd5e1', background: '#fff', color: '#334155', fontWeight: 600, cursor: 'pointer' }}>Cancel</button>
                <button type="button" disabled={followupSaving} onClick={saveFollowup} style={{ padding: '0.45rem 0.9rem', borderRadius: '8px', border: 'none', background: '#2563eb', color: '#fff', fontWeight: 600, cursor: 'pointer' }}>{followupSaving ? 'Saving…' : 'Save'}</button>
              </div>
            </div>
          </div>
        </div>
      )}
      {/* Send to team modal */}
      {sendOpen && (
        <div style={{
          position: 'fixed', inset: 0, background: 'rgba(15, 23, 42, 0.45)',
          display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 100, padding: '1rem',
        }}>
          <div className="dashboard-section" style={{ maxWidth: 460, width: '100%', margin: 0 }}>
            <h2 className="section-title">Send {selectedIds.size} lead{selectedIds.size === 1 ? '' : 's'} to another team</h2>
            <p style={{ marginBottom: '1rem', color: '#475569', fontSize: '0.86rem' }}>
              The receiving user's team will own and edit these leads. Your team will still see them, but only as view-only.
            </p>
            <label style={{ display: 'block', marginBottom: '0.35rem', fontSize: '0.82rem', fontWeight: 600, color: '#334155' }}>
              Send to user
            </label>
            <select
              value={sendTo}
              onChange={(e) => setSendTo(e.target.value)}
              disabled={sending || targetsQuery.isLoading}
              style={{ width: '100%', padding: '0.65rem 0.85rem', borderRadius: '8px', border: '1.5px solid #cbd5e1', fontSize: '0.875rem', color: '#0f172a', backgroundColor: '#ffffff', marginBottom: '1rem' }}
            >
              <option value="">{targetsQuery.isLoading ? 'Loading users...' : 'Select a user...'}</option>
              {transferTargets.map((u) => (
                <option key={u.id} value={String(u.id)}>{u.employee_name} — {u.team_name}</option>
              ))}
            </select>
            {(sendError || targetsQuery.error) && (
              <p role="alert" style={{ color: '#b91c1c', marginBottom: '1rem', fontSize: '0.85rem' }}>
                {sendError || targetsQuery.error?.message}
              </p>
            )}
            <div className="flex gap-2" style={{ justifyContent: 'flex-end' }}>
              <Button type="button" variant="secondary" onClick={() => setSendOpen(false)} disabled={sending}>
                Cancel
              </Button>
              <Button type="button" variant="primary" onClick={handleSendLeads} disabled={sending || !sendTo}>
                {sending ? 'Sending...' : 'Send leads'}
              </Button>
            </div>
          </div>
        </div>
      )}
      {/* Delete Confirmation Modal */}
      {deleteModalOpen && (
        <div style={{
          position: 'fixed', inset: 0, background: 'rgba(15, 23, 42, 0.45)',
          display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 100, padding: '1rem',
        }}>
          <div className="dashboard-section" style={{ maxWidth: 440, width: '100%', margin: 0 }}>
            <h2 className="section-title">Delete Lead</h2>
            <p style={{ marginBottom: '1rem', color: '#334155', fontSize: '0.9rem' }}>
              Are you sure you want to delete{' '}
              <strong>{deletingLead?.full_name || deletingLead?.email || 'this lead'}</strong>?
              This action cannot be undone.
            </p>
            {error && <p role="alert" style={{ color: '#b91c1c', marginBottom: '1rem' }}>{error}</p>}
            <div className="flex gap-2" style={{ justifyContent: 'flex-end' }}>
              <Button
                type="button"
                variant="secondary"
                onClick={() => { setDeleteModalOpen(false); setDeletingLead(null); }}
                disabled={deleting}
              >
                Cancel
              </Button>
              <Button
                type="button"
                variant="primary"
                onClick={confirmDelete}
                disabled={deleting}
                style={{ background: '#dc2626', borderColor: '#dc2626' }}
              >
                {deleting ? 'Deleting...' : 'Delete'}
              </Button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

export default Leads;
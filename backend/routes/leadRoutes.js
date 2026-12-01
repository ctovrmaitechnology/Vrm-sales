const express = require('express');
const { requireRole } = require('../middleware/auth');
const adminOnly = requireRole('admin');

const router = express.Router();
const multer = require('multer');
const path = require('path');
const fs = require('fs');
const { getAllLeads, getManualLeadsController, createManualLeadController, updateManualLeadController, deleteManualLeadController, bulkDeleteManualLeads, updateLeadCallStatus, getWhatsAppLeads, getEmailLeads, updateStatus, deleteLead, uploadLeads, uploadSingleLead, sendLeadTemplate, importManualLeads } = require('../controllers/leadController');
const { updateLeadStatusFollowup, getLeadFollowups, exportManualLeads } = require('../controllers/leadController');
const { getTransferTargets, transferLeads, getLeadHistory } = require('../controllers/transferController');
const uploadDir = path.join(__dirname, '../uploads');
fs.mkdirSync(uploadDir, { recursive: true });
const upload = multer({ dest: uploadDir });
const importUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 25 * 1024 * 1024 },
});
const handleImportUpload = (req, res, next) => {
  importUpload.single('file')(req, res, (error) => {
    if (!error) return next();
    const tooLarge = error.code === 'LIMIT_FILE_SIZE';
    return res.status(tooLarge ? 413 : 400).json({
      error: tooLarge
        ? 'The spreadsheet is larger than the 25 MB upload limit.'
        : error.message || 'The spreadsheet could not be uploaded.',
    });
  });
};

router.get('/ingestion/all', getAllLeads);
router.get('/manual-leads/template', sendLeadTemplate);
router.post('/manual-leads/import', requireRole('admin', 'team_lead', 'caller'), handleImportUpload, importManualLeads);
router.get('/manual-leads', getManualLeadsController);
router.post('/manual-leads/export', exportManualLeads);
router.get('/manual-leads/transfer-targets', getTransferTargets);
router.post('/manual-leads/transfer', requireRole('admin', 'team_lead', 'caller'), transferLeads);
router.get('/manual-leads/:id/history', requireRole('super_admin'), getLeadHistory);
router.post('/manual-leads', createManualLeadController);
router.put('/manual-leads/:id', updateManualLeadController);
router.patch('/manual-leads/:id/status-followup', updateLeadStatusFollowup);
router.get('/lead-followups', getLeadFollowups);
router.delete('/manual-leads/:id', deleteManualLeadController);
router.patch('/manual-leads/:id/call-status', updateLeadCallStatus);
router.delete('/manual-leads/:id', requireRole('super_admin'), deleteManualLeadController);
router.post('/manual-leads/bulk-delete', requireRole('super_admin'), bulkDeleteManualLeads);
router.get('/ingestion/whatsapp', getWhatsAppLeads);
router.get('/ingestion/email', getEmailLeads);
router.patch('/lead/:email/status', updateStatus);
router.delete('/delete', deleteLead);
router.post('/upload-leads', upload.single('file'), uploadLeads);
router.post('/upload-lead-json', uploadSingleLead);

module.exports = router;
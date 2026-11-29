const express = require('express');
const Joi = require('joi');
const validate = require('../../middleware/validate');
const { requireAdmin } = require('../../middleware/requireAdmin');
const ctrl = require('../../controllers/adminUserController');

const router = express.Router();

// ---- Shared schemas ----
const phoneSchema = Joi.string().pattern(/^[6-9]\d{9}$/).messages({
  'string.pattern.base': 'Phone must be a 10-digit Indian number starting with 6-9',
});

const propertySchema = Joi.object({
  label: Joi.string().allow('', null).max(120),
  projectName: Joi.string().allow('', null).max(180),
  tower: Joi.string().allow('', null).max(60),
  flatNo: Joi.string().allow('', null).max(40),
  floor: Joi.string().allow('', null).max(20),
  areaSqft: Joi.number().positive().allow(null),
  // What the buyer was quoted in (e.g. 150 gaj); areaSqft is the sq.ft equivalent.
  areaValue: Joi.number().positive().allow(null),
  areaUnit: Joi.string().allow('', null).max(20),
  propertyType: Joi.string().allow('', null).max(40),
  addressLine: Joi.string().allow('', null).max(250),
  city: Joi.string().allow('', null).max(80),
  state: Joi.string().allow('', null).max(80),
  pincode: Joi.string().allow('', null).pattern(/^\d{6}$/).messages({ 'string.pattern.base': 'Pincode must be 6 digits' }),
  notes: Joi.string().allow('', null).max(500),
  // Construction overall (set at creation, editable on the construction tab too)
  workStatus: Joi.string().valid('expected', 'completed'),
  workTargetDate: Joi.string().isoDate().allow('', null),
  workPercent: Joi.number().integer().min(0).max(100),
  floorsTotal: Joi.number().integer().min(0).allow(null),
  floorsDone: Joi.number().integer().min(0).allow(null),
  // Payment plan (optional) — set at creation so the EMI schedule is generated.
  plan: Joi.object({
    totalAmount: Joi.number().min(0),
    downpayment: Joi.number().min(0),
    monthlyAmount: Joi.number().min(0),
    gapMonths: Joi.number().valid(1, 2, 3, 6),
    installmentCount: Joi.number().integer().min(0).max(600),
    installmentAmount: Joi.number().min(0),
    frequency: Joi.string().max(20),
    firstDueDate: Joi.string().isoDate().allow('', null),
    startDate: Joi.string().isoDate().allow('', null),
    notes: Joi.string().allow('', null).max(500),
    lateFeeEnabled: Joi.boolean(),
    lateFeeGraceDays: Joi.number().integer().min(0).max(365),
    lateFeeType: Joi.string().valid('flat', 'percent'),
    lateFeeValue: Joi.number().min(0),
    lateFeeMode: Joi.string().valid('final', 'separate'),
  }).optional(),
});

const createUserSchema = Joi.object({
  name: Joi.string().min(2).max(120).required(),
  email: Joi.string().email().required(),
  mobile: phoneSchema.required(),
  profilePhoto: Joi.string().uri({ scheme: ['https', 'http'] }).allow('', null).max(500),
  addressLine: Joi.string().allow('', null).max(250),
  city: Joi.string().allow('', null).max(80),
  state: Joi.string().allow('', null).max(80),
  pincode: Joi.string().allow('', null).pattern(/^\d{6}$/).messages({ 'string.pattern.base': 'Pincode must be 6 digits' }),
  properties: Joi.array().items(propertySchema).default([]),
});

const updateUserSchema = Joi.object({
  name: Joi.string().min(2).max(120),
  email: Joi.string().email(),
  mobile: phoneSchema,
  profilePhoto: Joi.string().uri({ scheme: ['https', 'http'] }).allow('', null).max(500),
  addressLine: Joi.string().allow('', null).max(250),
  city: Joi.string().allow('', null).max(80),
  state: Joi.string().allow('', null).max(80),
  pincode: Joi.string().allow('', null).pattern(/^\d{6}$/).messages({ 'string.pattern.base': 'Pincode must be 6 digits' }),
}).min(1);

// Reading residents: any admin role. Mutations: scoped below.
router.get(
  '/',
  requireAdmin(),
  validate({
    query: Joi.object({
      search: Joi.string().allow('').max(120),
      kyc: Joi.string().valid('none', 'pending', 'approved', 'rejected'),
      active: Joi.string().valid('true', 'false'),
      page: Joi.number().integer().min(1),
      pageSize: Joi.number().integer().min(1).max(100),
    }),
  }),
  ctrl.list,
);

router.get('/:id', requireAdmin(), ctrl.detail);
router.get('/:id/bookings', requireAdmin(), ctrl.bookings);
// Send this resident an email from the office (subject, message, attachments).
// The address is always the one on file. Logged in Communications + bell.
{
  const multer = require('multer');
  const mailUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 10 * 1024 * 1024, files: 5 } });
  router.post('/:id/email', requireAdmin(), require('../../middleware/security').limits.upload, mailUpload.array('files', 5), require('../../utils/fileSniff').uploadGuard(['image', 'pdf', 'video', 'office', 'text']), async (req, res, next) => {
    try {
      const { pool } = require('../../config/db');
      const hub = require('../../services/notifyHub');
      const tpl = require('../../services/emailTemplates');
      const subject = String(req.body.subject || '').trim().slice(0, 200);
      const message = String(req.body.body || '').trim().slice(0, 20000);
      if (!subject || !message) return res.status(400).json({ success: false, message: 'Subject and message are required' });
      const [[u]] = await pool.query('SELECT id, name, email FROM users WHERE id = ?', [req.params.id]);
      if (!u) return res.status(404).json({ success: false, message: 'Resident not found' });
      if (!u.email) return res.status(400).json({ success: false, message: 'This resident has no email address on file' });
      const esc = s => s.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
      const files = (req.files || []).map(f => ({ name: f.originalname, content: f.buffer, contentType: f.mimetype }));
      const html = tpl.layout({
        preheader: message.slice(0, 120), heading: esc(subject),
        intro: `Dear ${esc(u.name || 'Resident')},`,
        body: `<div style="font-size:14px;line-height:1.7;color:#334155;white-space:pre-line">${esc(message)}</div>
          ${files.length ? `<p style="font-size:13px;color:#64748B;margin-top:16px">📎 ${files.length} attachment(s) included with this email.</p>` : ''}
          <p style="font-size:14px;color:#334155;margin-top:18px">Regards,<br/>${esc(req.admin?.name || 'Office')}<br/>Shri Yamuna Infra</p>`,
      });
      const r = await hub.dispatch({
        userId: u.id, event: 'admin_email', title: `📧 ${subject}`,
        body: `The office sent you an email${files.length ? ` with ${files.length} attachment(s)` : ''}. Check ${u.email}.`,
        icon: '📧', category: 'document', link: 'notifications', refType: 'email',
        meta: { subject, message: message.slice(0, 2000), files: files.map(f => f.name) },
        email: { subject, html, text: `${message}\n\n— ${req.admin?.name || 'Office'}, Shri Yamuna Infra` },
        attachments: files, actor: req.admin?.name || 'admin',
      });
      const ok = r?.log?.emailStatus === 'sent';
      return res.status(ok ? 200 : 502).json({ success: ok, message: ok ? `Email sent to ${u.email}` : `Email could not be sent${r?.log?.emailError ? `: ${r.log.emailError}` : ''}`, data: r?.log || null });
    } catch (e) { return next(e); }
  });
}

// Who did what to this resident (from the admin audit log).
router.get('/:id/audit', requireAdmin(), (req, res, next) => require('../../models/AdminAuditModel').forResident(req.params.id)
  .then(data => res.json({ success: true, message: 'OK', data })).catch(next));

// ----- Resident CRUD (admin-managed onboarding) — manager & superadmin -----
router.post('/', requireAdmin(['superadmin', 'manager']), validate({ body: createUserSchema }), ctrl.create);
router.put('/:id', requireAdmin(['superadmin', 'manager']), validate({ body: updateUserSchema }), ctrl.update);
router.delete('/:id', requireAdmin(['superadmin', 'manager']), ctrl.remove);
router.post('/:id/send-welcome', requireAdmin(['superadmin', 'manager']), ctrl.sendWelcome);

// ----- Properties -----
router.post('/:id/properties', requireAdmin(['superadmin', 'manager']), validate({ body: propertySchema }), ctrl.addProperty);
router.put('/:id/properties/:propertyId', requireAdmin(['superadmin', 'manager']), validate({ body: propertySchema }), ctrl.updateProperty);
router.delete('/:id/properties/:propertyId', requireAdmin(['superadmin', 'manager']), ctrl.removeProperty);

// KYC review — support role is allowed to do this per the blueprint.
router.post(
  '/:id/kyc/:action',
  requireAdmin(),
  validate({ body: Joi.object({ reason: Joi.string().allow('').max(255) }) }),
  ctrl.reviewKyc,
);

// Block/unblock + notes — manager & superadmin only.
router.post(
  '/:id/status',
  requireAdmin(['superadmin', 'manager']),
  validate({
    body: Joi.object({
      active: Joi.boolean().required(),
      notes: Joi.string().allow('', null).max(500),
    }),
  }),
  ctrl.setStatus,
);

router.post(
  '/:id/notes',
  requireAdmin(['superadmin', 'manager']),
  validate({ body: Joi.object({ notes: Joi.string().allow('', null).max(500) }) }),
  ctrl.setNotes,
);

module.exports = router;

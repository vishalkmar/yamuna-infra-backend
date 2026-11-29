const express = require('express');
const { requireAdmin } = require('../../middleware/requireAdmin');
const { sendEmail } = require('../../services/emailService');
const config = require('../../config/env');

const router = express.Router();

// GET /api/admin/diag/email?to=someone@example.com
// Sends a test email and returns the RAW result (delivered + reason) + timing,
// so we can see the actual SMTP error from the host (e.g. connection timeout =
// the host blocks the SMTP port, vs invalid-login = credential issue).
// Superadmin only, and only to the signed-in admin's own address — never an
// arbitrary recipient (that would make it an open mail relay).
router.get('/email', requireAdmin('superadmin'), require('../../middleware/security').limits.otpSendIp, async (req, res) => {
  const me = await require('../../models/AdminModel').findById(req.admin.sub);
  const to = me && me.email;
  if (!to) return res.status(400).json({ success: false, message: 'No email on your account' });
  const t0 = Date.now();
  const result = await sendEmail(
    to,
    'Yamuna Infra SMTP diagnostic',
    'This is a diagnostic test email from the server.',
  );
  return res.json({
    success: true,
    build: 'brevo-1',
    to,
    ms: Date.now() - t0,
    transport: config.brevo.apiKey ? 'brevo' : 'smtp',
    result: { delivered: !!(result && result.delivered) },
  });
});

module.exports = router;

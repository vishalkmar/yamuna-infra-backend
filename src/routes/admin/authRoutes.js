const express = require('express');
const Joi = require('joi');
const validate = require('../../middleware/validate');
const { requireAdmin } = require('../../middleware/requireAdmin');
const { limits } = require('../../middleware/security');
const c = require('../../controllers/adminAuthController');

const router = express.Router();
const code = Joi.string().pattern(/^\d{6}$/).required();
const challenge = Joi.string().max(2000).required();

router.post('/login', limits.login,
  validate({ body: Joi.object({ email: Joi.string().email().max(180).required(), password: Joi.string().min(1).max(200).required() }) }),
  c.login);
router.post('/verify', limits.login,
  validate({ body: Joi.object({ challenge, code, method: Joi.string().valid('email', 'totp') }) }),
  c.verify);
router.post('/login/email-code', limits.otpSendIp,
  validate({ body: Joi.object({ challenge }) }),
  c.sendLoginEmail);

router.get('/me', requireAdmin(), c.me);
router.post('/logout', requireAdmin(), c.logout);
router.post('/logout-all', requireAdmin(), c.logoutAll);
router.get('/ws-ticket', requireAdmin(), c.wsTicket);

router.post('/change-password', requireAdmin(),
  validate({ body: Joi.object({ currentPassword: Joi.string().min(1).max(200).required(), newPassword: Joi.string().min(10).max(72).required() }) }),
  c.changePassword);

router.post('/mfa/email-code', requireAdmin(), limits.otpSendIp,
  validate({ body: Joi.object({ purpose: Joi.string().valid('totp-enable', 'totp-disable').required() }) }),
  c.mfaEmailCode);
router.post('/mfa/totp/setup', requireAdmin(), limits.login, validate({ body: Joi.object({ emailCode: code }) }), c.totpSetup);
router.post('/mfa/totp/confirm', requireAdmin(), limits.login, validate({ body: Joi.object({ code }) }), c.totpConfirm);
router.post('/mfa/totp/disable', requireAdmin(), limits.login, validate({ body: Joi.object({ emailCode: code, code }) }), c.totpDisable);

module.exports = router;

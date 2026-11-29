const express = require('express');
const Joi = require('joi');
const validate = require('../../middleware/validate');
const { requireAgent } = require('../../middleware/requireAgent');
const { limits } = require('../../middleware/security');
const agentAuthController = require('../../controllers/agentAuthController');

const router = express.Router();

router.post(
  '/register',
  limits.otpSendIp,
  validate({
    body: Joi.object({
      name: Joi.string().max(120).required(),
      email: Joi.string().email().max(180).required(),
      phone: Joi.string().max(15).allow('', null),
      password: Joi.string().min(8).max(72).required(),
      agentType: Joi.string().valid('channel_partner', 'broker', 'in_house', 'freelancer').default('channel_partner'),
      companyName: Joi.string().max(180).allow('', null),
      city: Joi.string().max(80).allow('', null),
      state: Joi.string().max(80).allow('', null),
    }),
  }),
  agentAuthController.register,
);

router.post(
  '/login',
  limits.login,
  validate({
    body: Joi.object({
      email: Joi.string().email().max(180).required(),
      password: Joi.string().min(1).max(200).required(),
    }),
  }),
  agentAuthController.login,
);

router.get('/me', requireAgent(), agentAuthController.me);
router.post('/logout', requireAgent(), agentAuthController.logout);

router.post(
  '/change-password',
  requireAgent(),
  validate({
    body: Joi.object({
      currentPassword: Joi.string().min(1).max(200).required(),
      newPassword: Joi.string().min(10).max(72).required(),
    }),
  }),
  agentAuthController.changePassword,
);

module.exports = router;

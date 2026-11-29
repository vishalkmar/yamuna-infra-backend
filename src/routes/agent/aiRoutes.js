const express = require('express');
const Joi = require('joi');
const validate = require('../../middleware/validate');
const { requireAgent } = require('../../middleware/requireAgent');
const ctrl = require('../../controllers/agentAiController');

const router = express.Router();
router.use(requireAgent());

router.post('/chat', require('../../middleware/security').limits.ai, validate({
  body: Joi.object({
    message: Joi.string().max(2000).required(),
    history: Joi.array().max(20).items(Joi.object({ role: Joi.string().valid('user', 'assistant'), content: Joi.string().max(4000) })).default([]),
  }),
}), ctrl.chat);

module.exports = router;

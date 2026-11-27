const express = require('express');
const Joi = require('joi');
const validate = require('../middleware/validate');
const { requireAuth } = require('../middleware/auth');
const notificationController = require('../controllers/notificationController');

const router = express.Router();
router.use(requireAuth);

router.get('/', notificationController.list);
router.get('/unread-count', notificationController.unreadCount);
router.post('/read-all', notificationController.markAllRead);
// Firebase token of this phone (for notifications when the app is closed).
router.post('/device-token', validate({ body: Joi.object({ token: Joi.string().max(400).required(), platform: Joi.string().max(20).allow('', null) }) }), notificationController.registerDevice);
router.delete('/device-token', validate({ body: Joi.object({ token: Joi.string().max(400).required() }) }), notificationController.unregisterDevice);
router.post(
  '/:id/read',
  validate({ params: Joi.object({ id: Joi.number().integer().required() }) }),
  notificationController.markRead,
);

module.exports = router;

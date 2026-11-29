// Support chat — resident side (/api/support/chat) and admin side
// (/api/admin/support). Attachments: images, PDFs, short videos (≤ 15 MB, 5 per message).
const express = require('express');
const multer = require('multer');
const { requireAuth } = require('../middleware/auth');
const { requireAdmin } = require('../middleware/requireAdmin');
const chat = require('../services/supportChat');
const { uploadGuard } = require('../utils/fileSniff');
const { limits } = require('../middleware/security');
const guard = uploadGuard(['image', 'pdf', 'video', 'office', 'text']);

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 15 * 1024 * 1024, files: 5 },
  fileFilter: (req, file, cb) => {
    const ok = /^(image|video)\//i.test(file.mimetype) || /pdf|msword|officedocument|text\/plain/i.test(file.mimetype);
    cb(ok ? null : Object.assign(new Error('Only images, videos, PDF or documents can be attached'), { statusCode: 400 }), ok);
  },
});
const wrap = fn => (req, res, next) => fn(req, res).then(data => res.json({ success: true, message: 'OK', data })).catch(e => {
  if (e.statusCode) return res.status(e.statusCode).json({ success: false, message: e.message });
  return next(e);
});

// ---------------- resident ----------------
const resident = express.Router();
resident.use(requireAuth);
resident.get('/', wrap(async req => {
  await chat.markDelivered(req.user.sub, 'user');
  return chat.messages(req.user.sub, { before: req.query.before });
}));
resident.get('/unread', wrap(async req => ({ count: await chat.unreadForUser(req.user.sub) })));
resident.post('/', limits.chat, limits.upload, upload.array('files', 5), guard, wrap(async req => chat.send(req.user.sub, { sender: 'user', body: req.body.body, files: req.files })));
resident.post('/read', wrap(async req => ({ updated: await chat.markRead(req.user.sub, 'user') })));

// ---------------- admin ----------------
const admin = express.Router();
admin.get('/conversations', requireAdmin(), wrap(async req => chat.conversations({ search: req.query.search })));
admin.get('/unread', requireAdmin(), wrap(async () => chat.unreadForAdmins()));
admin.get('/conversations/:userId', requireAdmin(), wrap(async req => {
  await chat.markDelivered(req.params.userId, 'admin');
  return chat.messages(req.params.userId, { before: req.query.before });
}));
admin.post('/conversations/:userId', requireAdmin(), limits.upload, upload.array('files', 5), guard, wrap(async req => chat.send(Number(req.params.userId), {
  sender: 'admin', adminName: req.admin?.name, body: req.body.body, files: req.files,
})));
admin.post('/conversations/:userId/read', requireAdmin(), wrap(async req => ({ updated: await chat.markRead(req.params.userId, 'admin') })));

module.exports = { resident, admin };

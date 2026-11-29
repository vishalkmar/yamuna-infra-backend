const express = require('express');
const Joi = require('joi');
const multer = require('multer');
const validate = require('../../middleware/validate');
const { requireAdmin } = require('../../middleware/requireAdmin');
const AppError = require('../../utils/AppError');
const ctrl = require('../../controllers/adminDocumentController');
const { uploadGuard } = require('../../utils/fileSniff');
const { limits } = require('../../middleware/security');

const router = express.Router();
const MUT = ['superadmin', 'manager'];

// Uploads are held in memory and written to MySQL (services/fileStore.js) —
// Render's local disk is wiped on every deploy, which used to lose dockets.
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 15 * 1024 * 1024 },
  fileFilter: (req, file, cb) => {
    const ok = /pdf$/i.test(file.mimetype) || /^image\//i.test(file.mimetype);
    cb(ok ? null : new AppError('Only PDF or image files are allowed', 400), ok);
  },
});

router.get('/residents', requireAdmin(), ctrl.residents);
router.get('/', requireAdmin(), ctrl.list);
router.post('/upload', requireAdmin(MUT), limits.upload, upload.single('file'), uploadGuard(['pdf', 'image']), ctrl.uploadLocal);
router.post('/', requireAdmin(MUT), validate({
  body: Joi.object({
    userId: Joi.number().integer().required(),
    title: Joi.string().min(1).max(200).required(),
    url: Joi.string().uri({ scheme: ['https', 'http'] }).max(600).required(),
    kind: Joi.string().max(40).default('booking_docket'),
  }),
}), ctrl.add);
router.delete('/:id', requireAdmin(MUT), ctrl.remove);

module.exports = router;

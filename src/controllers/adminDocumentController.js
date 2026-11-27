const asyncHandler = require('../utils/asyncHandler');
const { success } = require('../utils/response');
const AppError = require('../utils/AppError');
const fileStore = require('../services/fileStore');
const UserDocumentModel = require('../models/UserDocumentModel');
const events = require('../services/customerEvents');

// POST /api/admin/documents/upload  (multipart: file, userId, [title], [kind])
// Stores the file durably in MySQL (served at /files/<token>/<name>) AND creates
// the resident's docket record in one step — pick a PDF and it's saved.
exports.uploadLocal = asyncHandler(async (req, res) => {
  if (!req.file) throw new AppError('No file uploaded', 400);
  const userId = req.body.userId;
  if (!userId) throw new AppError('userId is required', 400);

  const stored = await fileStore.save(req.file.buffer, req.file.originalname, req.file.mimetype);
  const url = `${fileStore.publicOrigin(req)}${stored.path}`;
  const kind = req.body.kind || 'booking_docket';
  const title = (req.body.title && req.body.title.trim())
    || (req.file.originalname || '').replace(/\.[^.]+$/, '')
    || 'Booking Docket';

  await UserDocumentModel.add(userId, { title, url, kind });
  // Email with the docket PDF attached + in-app/push that opens Booking Docket.
  events.docketUploaded(userId, { title, url, actor: req.admin?.name || 'admin' });
  return success(res, await UserDocumentModel.listForUser(userId, kind), 'Docket uploaded', 201);
});

// GET /api/admin/documents/residents?search=
exports.residents = asyncHandler(async (req, res) => {
  return success(res, await UserDocumentModel.residents({ search: req.query.search }));
});

// GET /api/admin/documents?userId=&kind=
exports.list = asyncHandler(async (req, res) => {
  if (!req.query.userId) throw new AppError('userId is required', 400);
  return success(res, await UserDocumentModel.listForUser(req.query.userId, req.query.kind));
});

// POST /api/admin/documents  { userId, title, url, kind }
exports.add = asyncHandler(async (req, res) => {
  const { userId, title, url, kind } = req.body;
  await UserDocumentModel.add(userId, { title, url, kind });
  events.docketUploaded(userId, { title, url, actor: req.admin?.name || 'admin' });
  return success(res, await UserDocumentModel.listForUser(userId, kind), 'Document uploaded', 201);
});

// DELETE /api/admin/documents/:id
exports.remove = asyncHandler(async (req, res) => {
  const userId = await UserDocumentModel.docProperty(req.params.id);
  if (!userId) throw new AppError('Document not found', 404);
  const url = await UserDocumentModel.fileUrl(req.params.id);
  await UserDocumentModel.remove(req.params.id);
  await fileStore.removeByUrl(url);
  return success(res, await UserDocumentModel.listForUser(userId), 'Document removed');
});

module.exports = exports;

const config = require('../config/env');
const { safeMessage } = require('./security');

function notFound(req, res) {
  // Don't echo the requested URL back (no reflected content, no route probing help).
  res.status(404).json({ success: false, message: 'Not found' });
}

// eslint-disable-next-line no-unused-vars
function errorHandler(err, req, res, next) {
  let statusCode = err.statusCode || err.status || 500;
  // body-parser / multer errors → clean 4xx
  if (err.type === 'entity.too.large' || err.code === 'LIMIT_FILE_SIZE') statusCode = 413;
  if (err.type === 'entity.parse.failed') statusCode = 400;
  if (err.code === 'LIMIT_FILE_COUNT' || err.code === 'LIMIT_UNEXPECTED_FILE') statusCode = 400;
  const payload = { success: false, message: safeMessage(err, statusCode) };
  if (err.details && statusCode < 500) payload.details = err.details;
  if (config.env === 'development' && statusCode === 500) payload.stack = err.stack;
  if (statusCode >= 500) {
    // Log the failure, not the request data (no bodies, tokens or SQL values).
    console.error('[error]', req.method, String(req.originalUrl || '').split('?')[0], err.code || '', err.message);
  }
  res.status(statusCode).json(payload);
}

module.exports = { notFound, errorHandler };

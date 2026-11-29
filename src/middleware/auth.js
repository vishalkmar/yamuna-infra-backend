const sessions = require('../services/authSessions');
const AppError = require('../utils/AppError');

function bearer(req) {
  const h = req.headers.authorization;
  return h && h.startsWith('Bearer ') ? h.slice(7).trim() : null;
}

// Resident (mobile app) auth: Bearer token, HS256 verified + not revoked.
function requireAuth(req, res, next) {
  const token = bearer(req);
  if (!token) return next(new AppError('Missing or invalid Authorization header', 401));
  sessions.verify('user', token)
    .then(payload => {
      if (payload.type === 'admin' || payload.type === 'agent') throw new Error('wrong domain');
      if (payload.purpose) throw new Error('single-purpose ticket'); // dl/ws tickets aren't sessions
      req.user = payload;
      req.authToken = payload;
      next();
    })
    .catch(() => next(new AppError('Invalid or expired token', 401)));
}

// For links opened by the phone's downloader / browser, which can't send an
// Authorization header: `?ticket=` is a 2-minute, download-only token from
// GET /api/auth/download-ticket, so the real session never sits in a URL.
// (`?token=` with a full session is still accepted for app builds released
// before tickets existed — remove once every install has updated.)
function requireAuthOrTicket(req, res, next) {
  if (req.headers.authorization) return requireAuth(req, res, next);
  const ticket = req.query.ticket;
  if (ticket) {
    return sessions.verify('user', String(ticket))
      .then(p => {
        if (p.purpose !== 'dl') throw new Error('not a download ticket');
        req.user = { sub: p.sub };
        next();
      })
      .catch(() => next(new AppError('This download link has expired. Please try again.', 401)));
  }
  if (req.query.token) {
    req.headers.authorization = `Bearer ${req.query.token}`;
    return requireAuth(req, res, next);
  }
  return next(new AppError('Missing or invalid Authorization header', 401));
}

function signToken(payload) {
  return sessions.sign('user', payload);
}

module.exports = { requireAuth, requireAuthOrTicket, signToken, bearer };

const sessions = require('../services/authSessions');
const AppError = require('../utils/AppError');

// Admin portal auth. The session travels either
//   • in the httpOnly `ya_admin` cookie (set at login; JS can't read it), or
//   • as a Bearer token kept in page memory only (never localStorage).
// With the cookie, every state-changing request must also carry the session's
// CSRF token in `X-CSRF-Token` (a cross-site form can't read or send it).
const COOKIE = 'ya_admin';
const SAFE = new Set(['GET', 'HEAD', 'OPTIONS']);

function readCookie(req, name) {
  const raw = req.headers.cookie;
  if (!raw) return null;
  for (const part of raw.split(';')) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i).trim() === name) {
      try { return decodeURIComponent(part.slice(i + 1).trim()); } catch (_) { return null; }
    }
  }
  return null;
}

function signAdminToken(payload, opts) {
  return sessions.sign('admin', { ...payload, type: 'admin' }, opts);
}

// requireAdmin()            → any authenticated admin
// requireAdmin('superadmin')→ only that role
// requireAdmin(['superadmin','manager']) → any listed role
function requireAdmin(roles) {
  const allowed = roles == null ? null : Array.isArray(roles) ? roles : [roles];
  return (req, res, next) => {
    const h = req.headers.authorization;
    const fromHeader = h && h.startsWith('Bearer ') ? h.slice(7).trim() : null;
    const fromCookie = fromHeader ? null : readCookie(req, COOKIE);
    const token = fromHeader || fromCookie;
    if (!token) return next(new AppError('Not signed in', 401));
    sessions.verify('admin', token)
      .then(payload => {
        if (payload.type !== 'admin') return next(new AppError('Not signed in', 401));
        if (payload.mfa === 'pending' || payload.purpose) return next(new AppError('Not signed in', 401));
        if (fromCookie && !SAFE.has(req.method) && !sessions.csrfValid(payload, req.headers['x-csrf-token'])) {
          return next(new AppError('Security check failed. Please reload the page.', 403));
        }
        if (allowed && !allowed.includes(payload.role)) {
          return next(new AppError('Insufficient permissions', 403));
        }
        req.admin = payload; // { sub, role, name, type, jti }
        return next();
      })
      .catch(() => next(new AppError('Session expired. Please sign in again.', 401)));
  };
}

module.exports = { requireAdmin, signAdminToken, readCookie, ADMIN_COOKIE: COOKIE };

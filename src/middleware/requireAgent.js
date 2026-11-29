const sessions = require('../services/authSessions');
const AppError = require('../utils/AppError');
const { readCookie } = require('./requireAdmin');

// Agent portal auth (AMS). Same model as the admin portal: httpOnly cookie +
// CSRF header, or a Bearer token held in memory.
const COOKIE = 'ya_agent';
const SAFE = new Set(['GET', 'HEAD', 'OPTIONS']);

function signAgentToken(payload, opts) {
  return sessions.sign('agent', { ...payload, type: 'agent' }, opts);
}

function requireAgent() {
  return (req, res, next) => {
    const h = req.headers.authorization;
    const fromHeader = h && h.startsWith('Bearer ') ? h.slice(7).trim() : null;
    const fromCookie = fromHeader ? null : readCookie(req, COOKIE);
    const token = fromHeader || fromCookie;
    if (!token) return next(new AppError('Not signed in', 401));
    sessions.verify('agent', token)
      .then(payload => {
        if (payload.type !== 'agent' || payload.purpose) return next(new AppError('Not signed in', 401));
        if (fromCookie && !SAFE.has(req.method) && !sessions.csrfValid(payload, req.headers['x-csrf-token'])) {
          return next(new AppError('Security check failed. Please reload the page.', 403));
        }
        req.agent = payload; // { sub, name, email, type, jti }
        return next();
      })
      .catch(() => next(new AppError('Session expired. Please sign in again.', 401)));
  };
}

module.exports = { requireAgent, signAgentToken, AGENT_COOKIE: COOKIE };

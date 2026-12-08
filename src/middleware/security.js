// Central HTTP hardening for the API. Order of use is set in app.js.
//
//  • trust proxy (Render) so rate limits see the real client IP
//  • strict CORS allow-list (admin/agent website origins only; the mobile app
//    sends no Origin header and is unaffected)
//  • security headers (helmet) — JSON API gets a locked-down CSP
//  • rate limits: global, auth, OTP-per-identifier, AI, chat, uploads
//  • request logging that never prints tokens, OTPs or passwords
//  • a generic 500 message in production (no SQL / stack details)
const helmet = require('helmet');
const morgan = require('morgan');
const rateLimit = require('express-rate-limit');
const config = require('../config/env');

const isProd = config.env === 'production';

// ---------------------------------------------------------------- CORS
// CORS_ORIGINS="https://admin.example.com,https://agents.example.com"
// The admin/agent portal is always allowed (it sends cookies, so it needs the
// credentialed CORS answer); CORS_ORIGINS can add more origins.
const PORTAL = 'https://yamuna-infra-website.vercel.app';
const defaults = isProd ? [PORTAL] : [PORTAL, 'http://localhost:5173', 'http://127.0.0.1:5173', 'http://localhost:4173'];
const allowList = new Set(
  [...defaults, ...String(process.env.CORS_ORIGINS || '').split(',')].map(s => s.trim().replace(/\/+$/, '')).filter(Boolean),
);
// When CORS_ORIGINS isn't configured in production, other origins may still
// call the API with a Bearer header but never with credentials (cookies), so
// no website can ride on an admin's browser session.
let warned = false;
function corsMiddleware(req, res, next) {
  const origin = req.headers.origin;
  if (origin) {
    const common = () => {
      res.setHeader('Vary', 'Origin');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-CSRF-Token, X-Requested-With');
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS');
      res.setHeader('Access-Control-Max-Age', '600');
    };
    if (allowList.has(origin)) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Access-Control-Allow-Credentials', 'true');
      common();
    } else if (!allowList.size || (!isProd && /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin))) {
      if (!warned && isProd) { warned = true; console.warn('[security] CORS_ORIGINS is not set — browser sessions (cookies) are disabled for other origins'); }
      res.setHeader('Access-Control-Allow-Origin', origin); // no credentials
      common();
    } else if (req.method === 'OPTIONS') {
      return res.status(403).end();
    }
  }
  if (req.method === 'OPTIONS') return res.status(204).end();
  return next();
}

// ---------------------------------------------------------------- headers
const headers = helmet({
  // JSON API: nothing should ever be rendered/executed from these responses.
  contentSecurityPolicy: {
    useDefaults: false,
    directives: { defaultSrc: ["'none'"], frameAncestors: ["'none'"], baseUri: ["'none'"], formAction: ["'none'"] },
  },
  crossOriginResourcePolicy: { policy: 'same-site' },
  crossOriginOpenerPolicy: { policy: 'same-origin' },
  referrerPolicy: { policy: 'no-referrer' },
  hsts: { maxAge: 31536000, includeSubDomains: true, preload: true },
  frameguard: { action: 'deny' },
  noSniff: true,
  hidePoweredBy: true,
});
function noStore(req, res, next) {
  // API data is personal — never cache in shared caches / CDNs.
  if (req.path.startsWith('/api/')) {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Robots-Tag', 'noindex, nofollow');
  }
  next();
}

// ---------------------------------------------------------------- rate limits
const json429 = message => (req, res) => res.status(429).json({ success: false, message });
// IPv6 users control a whole /64 (billions of addresses): bucket them by /64
// so they can't rotate addresses to dodge limits.
function clientIp(req) {
  const ip = String(req.ip || '');
  if (!ip.includes(':') || /^::ffff:\d/.test(ip)) return ip.replace(/^::ffff:/, '');
  const full = ip.includes('::')
    ? (() => { const [a, b] = ip.split('::'); const l = a ? a.split(':') : []; const r = b ? b.split(':') : []; return [...l, ...Array(8 - l.length - r.length).fill('0'), ...r]; })()
    : ip.split(':');
  return `${full.slice(0, 4).join(':')}::/64`;
}
const limiter = (windowMs, max, message, keyGenerator) => rateLimit({
  windowMs, max, standardHeaders: true, legacyHeaders: false, handler: json429(message),
  keyGenerator: keyGenerator || (req => clientIp(req)),
});
// Route part of a key: Express matches paths case-insensitively and ignores a
// trailing slash, so normalise both — /Send-OTP/ must share /send-otp's bucket.
const route = req => `${req.baseUrl || ''}${req.path || ''}`.toLowerCase().replace(/\/+$/, '');
const ipKey = req => `${route(req)}|${clientIp(req)}`;
// The identifier this route actually validates (email routes → email, mobile
// routes → mobile). An extra junk field can't create a fresh bucket.
const idOf = req => {
  const v = route(req).includes('email') || route(req).includes('/admin/') || route(req).includes('/agent/')
    ? req.body?.email : req.body?.mobile;
  return String(typeof v === 'string' ? v : '').toLowerCase().trim() || 'none';
};
const idKey = req => `${route(req)}|${idOf(req)}`;
// verify: per account AND per IP, so a stranger can't lock a resident out
// just by guessing wrong codes from their own IP.
const idIpKey = req => `${route(req)}|${idOf(req)}|${clientIp(req)}`;

const limits = {
  global: limiter(60 * 1000, 300, 'Too many requests. Please slow down.'),
  auth: limiter(60 * 1000, 10, 'Too many attempts. Please wait a minute.'),
  otpSendIp: limiter(15 * 60 * 1000, 10, 'Too many code requests. Please try again later.', ipKey),
  otpSendId: limiter(60 * 60 * 1000, 5, 'Too many code requests for this account. Please try again later.', idKey),
  otpVerifyId: limiter(15 * 60 * 1000, 10, 'Too many attempts. Please request a new code later.', idIpKey),
  otpVerifyIp: limiter(15 * 60 * 1000, 30, 'Too many attempts. Please try again later.', ipKey),
  login: limiter(15 * 60 * 1000, 10, 'Too many login attempts. Please try again in 15 minutes.', ipKey),
  ai: limiter(60 * 1000, 20, 'You are sending messages too fast. Please wait a moment.', req => `u${req.user?.sub || req.agent?.sub || clientIp(req)}`),
  chat: limiter(60 * 1000, 40, 'You are sending messages too fast.', req => `c${req.user?.sub || req.admin?.sub || clientIp(req)}`),
  upload: limiter(10 * 60 * 1000, 60, 'Too many uploads. Please wait a few minutes.'),
  files: limiter(60 * 1000, 120, 'Too many downloads. Please slow down.'),
  webhook: limiter(60 * 1000, 120, 'Too many requests.'),
};

// ---------------------------------------------------------------- logging
// Strip secrets from logged URLs (?token=, ?otp=, ?code=, ?admin= …).
morgan.token('safe-url', req => String(req.originalUrl || req.url)
  .replace(/([?&](token|admin|otp|code|password|session|key|signature)=)[^&]*/gi, '$1[redacted]')
  .replace(/[\r\n\u2028\u2029"]/g, ''));
const requestLog = morgan(isProd
  ? ':remote-addr :method :safe-url :status :res[content-length] - :response-time ms'
  : ':method :safe-url :status :response-time ms');

// ---------------------------------------------------------------- errors
function safeMessage(err, statusCode) {
  if (statusCode < 500) return err.message || 'Request failed';
  return isProd ? 'Something went wrong. Please try again.' : (err.message || 'Internal Server Error');
}

// Slow-loris / hanging connection limits for the raw HTTP server.
function hardenServer(server) {
  server.headersTimeout = 20 * 1000;
  server.requestTimeout = 60 * 1000;
  server.keepAliveTimeout = 65 * 1000; // > Render's LB idle timeout
  server.maxHeadersCount = 100;
}

module.exports = { corsMiddleware, headers, noStore, limits, requestLog, safeMessage, hardenServer, allowList, isProd };

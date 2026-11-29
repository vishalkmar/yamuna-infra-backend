const express = require('express');

const routes = require('./routes');
const { notFound, errorHandler } = require('./middleware/error');
const sec = require('./middleware/security');

const app = express();

// Render terminates TLS at one proxy hop: trust exactly one, so req.ip is the
// real client (rate limits) and X-Forwarded-For can't be spoofed further.
app.set('trust proxy', 1);
app.disable('x-powered-by');
app.set('etag', false);

app.use(sec.headers);
app.use(sec.corsMiddleware);
app.use(sec.noStore);
app.use(sec.requestLog);

// Rate limits run BEFORE body parsing, so a flood that ends in 429 costs no
// JSON parsing. Login / OTP / AI / chat / upload routes add their own tighter
// per-route limiters (routes/*), so /me, /logout etc. aren't throttled here.
app.use('/api', sec.limits.global);
app.use('/api/payment/webhook', sec.limits.webhook);
// Webhook payloads are small; refuse big ones before reading them.
app.use('/api/payment/webhook', (req, res, next) => (
  Number(req.headers['content-length'] || 0) > 64 * 1024 ? res.status(413).json({ success: false, message: 'Payload too large' }) : next()
));

// Capture the raw body for HMAC-signed webhooks (Cashfree). Stored on
// req.rawBody as a string. The parsed JSON is still available on req.body.
app.use(
  express.json({
    limit: '1mb',
    strict: true,
    verify: (req, _res, buf) => {
      if (req.originalUrl.startsWith('/api/payment/webhook')) req.rawBody = buf.toString('utf8');
    },
  }),
);
app.use(express.urlencoded({ extended: false, limit: '100kb', parameterLimit: 100 }));

// Strip prototype-pollution keys from any parsed input.
const BAD_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
function scrub(o, depth = 0) {
  if (!o || typeof o !== 'object' || depth > 20) return;
  for (const k of Object.keys(o)) {
    if (BAD_KEYS.has(k)) { delete o[k]; continue; }
    scrub(o[k], depth + 1);
  }
}
app.use((req, res, next) => { scrub(req.body); scrub(req.query); next(); });

// Durable resident documents stored in MySQL (see services/fileStore.js).
// The token is 128 random bits. Files are served so that nothing uploaded can
// ever run as a page on this origin: only safe types are rendered inline,
// everything else is a download, and a sandbox CSP + nosniff apply always.
const INLINE_SAFE = /^(image\/(jpeg|png|webp|gif)|application\/pdf|video\/(mp4|webm|quicktime))$/;
app.get('/files/:token/:name?', sec.limits.files, async (req, res, next) => {
  try {
    const f = await require('./services/fileStore').get(req.params.token);
    if (!f) return res.status(404).json({ success: false, message: 'File not found' });
    const mime = INLINE_SAFE.test(f.mime) ? f.mime : 'application/octet-stream';
    const inline = !req.query.dl && INLINE_SAFE.test(f.mime);
    const safeName = String(f.filename).replace(/[^\w.\- ]+/g, '_').slice(0, 120) || 'file';
    res.setHeader('Content-Type', mime);
    res.setHeader('Content-Length', f.size);
    res.setHeader('Content-Disposition', `${inline ? 'inline' : 'attachment'}; filename="${safeName}"`);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Security-Policy', "default-src 'none'; img-src 'self'; media-src 'self'; plugin-types application/pdf; sandbox");
    res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
    // Short private cache only, so a deleted document doesn't linger in browsers.
    res.setHeader('Cache-Control', 'private, max-age=300');
    return res.end(f.data);
  } catch (e) { return next(e); }
});


// Root + /api index — friendly response so the base URL isn't a "Route not found".
const apiInfo = (req, res) => res.json({ success: true, service: 'Yamuna Infra API', status: 'running' });
app.get('/', apiInfo);
app.get('/api', apiInfo);
app.get('/robots.txt', (req, res) => res.type('text/plain').send('User-agent: *\nDisallow: /\n'));

app.use('/api', routes);

app.use(notFound);
app.use(errorHandler);

module.exports = app;

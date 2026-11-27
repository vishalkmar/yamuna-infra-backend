const AdminAuditModel = require('../models/AdminAuditModel');
const { pool } = require('../config/db');

// Auto-records every successful admin write (POST/PUT/PATCH/DELETE) once the
// response finishes. Reads-only requests are ignored. Derives entity + id from
// the URL so no per-route wiring is needed. Also works out WHICH resident the
// change was about (so a resident's profile shows "who did what") and keeps a
// trimmed copy of what was sent (never passwords / tokens / file bytes).
const SECRET = /pass(word)?|token|otp|secret|signature|api_?key/i;
function trim(v, depth = 0) {
  if (v == null) return v;
  if (typeof v === 'string') return v.length > 300 ? `${v.slice(0, 300)}…` : v;
  if (typeof v !== 'object') return v;
  if (depth > 2) return '…';
  if (Array.isArray(v)) return v.slice(0, 10).map(x => trim(x, depth + 1));
  const out = {};
  for (const [k, x] of Object.entries(v).slice(0, 40)) out[k] = SECRET.test(k) ? '••••' : trim(x, depth + 1);
  return out;
}

async function subjectOf(path, body) {
  let m;
  if ((m = path.match(/\/admin\/users\/(\d+)/))) return Number(m[1]);
  if (body && body.userId && /\/admin\/(documents|comms|support)/.test(path)) return Number(body.userId);
  const q = async (sql, id) => { const [[r]] = await pool.query(sql, [id]); return r ? r.u : null; };
  if ((m = path.match(/\/admin\/(?:payment-plan|construction)\/property\/(\d+)/))) return q('SELECT user_id AS u FROM user_properties WHERE id = ?', m[1]);
  if ((m = path.match(/\/admin\/payment-plan\/installment\/(\d+)/))) return q('SELECT up.user_id AS u FROM property_installments pi JOIN user_properties up ON up.id = pi.property_id WHERE pi.id = ?', m[1]);
  if ((m = path.match(/\/admin\/sos\/alerts\/(\d+)/))) return q('SELECT user_id AS u FROM sos_requests WHERE id = ?', m[1]);
  if ((m = path.match(/\/admin\/support\/conversations\/(\d+)/))) return Number(m[1]);
  return null;
}

module.exports = function auditLog(req, res, next) {
  if (!['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) return next();

  res.on('finish', async () => {
    if (!req.admin || res.statusCode >= 400) return;
    const path = (req.originalUrl || '').split('?')[0];
    if (/\/admin\/auth\//.test(path)) return;
    const after = path.replace(/^\/api\/admin\//, '');
    const parts = after.split('/').filter(Boolean);
    let entityId = null;
    if (parts.length && /^\d+$/.test(parts[parts.length - 1])) entityId = parts.pop();
    const entity = parts.join('/');
    let subjectUserId = null;
    try { subjectUserId = await subjectOf(path, req.body); } catch (_) { subjectUserId = null; }
    const details = req.body && Object.keys(req.body).length ? trim(req.body) : null;
    if (req.file) Object.assign(details || {}, { file: req.file.originalname });
    AdminAuditModel.record({
      adminId: req.admin.sub,
      adminName: req.admin.name,
      action: req.method,
      entity,
      entityId,
      path,
      statusCode: res.statusCode,
      subjectUserId,
      details: req.file ? { ...(details || {}), file: req.file.originalname } : details,
    });
  });

  next();
};

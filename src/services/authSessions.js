// Token issuing, verification and revocation for all three auth domains
// (resident `user`, `admin`, `agent`).
//
//  • HS256 only, pinned on verify (no `alg:none`, no RS/HS confusion)
//  • every token has a random `jti`, an `iat`, and the domain in `aud`
//  • logout revokes that one token (jti deny-list until it would expire)
//  • password change / reset / "log out everywhere" revokes every token of
//    the account issued before that moment (per-subject `valid_after`)
//
// Revocations live in MySQL (`auth_revocations`) and are cached in memory for
// a short time, so a check costs a DB round-trip at most every CACHE_MS.
const crypto = require('crypto');
const jwt = require('jsonwebtoken');
const config = require('../config/env');

const ISSUER = 'yamuna-infra';
const DOMAINS = {
  user: () => config.jwt,
  admin: () => config.adminJwt,
  agent: () => config.agentJwt,
};
const CACHE_MS = 30 * 1000;
const cache = new Map(); // key → { v, at }

let ensured = null;
function ensureTable() {
  if (!ensured) {
    const { pool } = require('../config/db');
    ensured = pool.query(`CREATE TABLE IF NOT EXISTS auth_revocations (
      k           VARCHAR(160) NOT NULL PRIMARY KEY,
      valid_after BIGINT       NULL,
      expires_at  DATETIME     NULL,
      created_at  TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP,
      KEY idx_rev_exp (expires_at)
    ) ENGINE=InnoDB`).catch(e => { ensured = null; throw e; });
  }
  return ensured;
}

function sign(domain, payload, opts = {}) {
  const c = DOMAINS[domain]();
  const claims = { ...payload, iat_ms: Date.now() };
  delete claims.iat; delete claims.exp; delete claims.jti; delete claims.aud; delete claims.iss;
  return jwt.sign(claims, c.secret, {
    algorithm: 'HS256',
    expiresIn: opts.expiresIn || c.expiresIn,
    issuer: ISSUER,
    audience: domain,
    jwtid: crypto.randomBytes(16).toString('hex'),
  });
}

// Signature + expiry + algorithm. Throws on any failure.
function verifySignature(domain, token) {
  const c = DOMAINS[domain]();
  const p = jwt.verify(String(token || ''), c.secret, { algorithms: ['HS256'], clockTolerance: 5 });
  // Tokens minted before this release have no aud/iss; new ones must match.
  if (p.aud !== undefined && p.aud !== domain) throw new Error('wrong audience');
  if (p.iss !== undefined && p.iss !== ISSUER) throw new Error('wrong issuer');
  return p;
}

async function lookup(keys) {
  const now = Date.now();
  const out = {};
  const missing = [];
  for (const k of keys) {
    const hit = cache.get(k);
    if (hit && now - hit.at < CACHE_MS) out[k] = hit.v;
    else missing.push(k);
  }
  if (missing.length) {
    await ensureTable();
    const { pool } = require('../config/db');
    const [rows] = await pool.query(
      `SELECT k, valid_after FROM auth_revocations WHERE k IN (${missing.map(() => '?').join(',')})
         AND (expires_at IS NULL OR expires_at > NOW())`,
      missing,
    );
    const found = Object.fromEntries(rows.map(r => [r.k, r.valid_after == null ? true : Number(r.valid_after)]));
    for (const k of missing) {
      out[k] = found[k] ?? null;
      cache.set(k, { v: out[k], at: now });
    }
    if (cache.size > 20000) cache.clear();
  }
  return out;
}

// true when the token was logged out, or issued before a "revoke all".
async function isRevoked(domain, p) {
  const keys = [`sub:${domain}:${p.sub}`];
  if (p.jti) keys.push(`jti:${p.jti}`);
  const r = await lookup(keys);
  if (p.jti && r[`jti:${p.jti}`]) return true;
  const after = r[`sub:${domain}:${p.sub}`];
  // valid_after is in ms; old rows (if any) were seconds.
  const afterMs = typeof after === 'number' ? (after < 1e12 ? after * 1000 : after) : null;
  if (afterMs != null && (p.iat_ms ?? (p.iat || 0) * 1000) < afterMs) return true;
  return false;
}

// Full check used by the auth middleware. Resolves the payload or throws.
async function verify(domain, token) {
  const p = verifySignature(domain, token);
  try {
    if (await isRevoked(domain, p)) throw Object.assign(new Error('revoked'), { revoked: true });
  } catch (e) {
    if (e.revoked) throw e;
    // DB unavailable: the API can't serve data anyway; don't lock everyone out.
    console.warn('[auth] revocation check skipped:', e.code || e.message);
  }
  return p;
}

// Atomically mark a single-use token (e.g. the admin login challenge) as used.
// Resolves true for exactly one caller, false for every repeat / parallel use.
async function claimOnce(p) {
  if (!p || !p.jti) return false;
  await ensureTable();
  const { pool } = require('../config/db');
  const exp = p.exp ? new Date(p.exp * 1000) : new Date(Date.now() + 3600000);
  const [r] = await pool.query('INSERT IGNORE INTO auth_revocations (k, valid_after, expires_at) VALUES (?, NULL, ?)', [`jti:${p.jti}`, exp]);
  cache.set(`jti:${p.jti}`, { v: true, at: Date.now() });
  return r.affectedRows === 1;
}

async function revokeToken(p) {
  if (!p || !p.jti) return;
  await ensureTable();
  const { pool } = require('../config/db');
  const exp = p.exp ? new Date(p.exp * 1000) : new Date(Date.now() + 30 * 86400000);
  await pool.query(
    'INSERT INTO auth_revocations (k, valid_after, expires_at) VALUES (?, NULL, ?) ON DUPLICATE KEY UPDATE expires_at = VALUES(expires_at)',
    [`jti:${p.jti}`, exp],
  );
  cache.set(`jti:${p.jti}`, { v: true, at: Date.now() });
}

// Invalidate every token of this account issued up to now (password change,
// reset, deactivation, "log out of all devices").
async function revokeAll(domain, sub) {
  await ensureTable();
  const { pool } = require('../config/db');
  // Tokens issued before this millisecond die; a fresh login right after works.
  const now = Date.now();
  await pool.query(
    'INSERT INTO auth_revocations (k, valid_after, expires_at) VALUES (?, ?, NULL) ON DUPLICATE KEY UPDATE valid_after = VALUES(valid_after)',
    [`sub:${domain}:${sub}`, now],
  );
  cache.set(`sub:${domain}:${sub}`, { v: now, at: Date.now() });
}

// Housekeeping: drop expired jti entries (called from the scheduler).
async function purgeExpired() {
  try {
    await ensureTable();
    const { pool } = require('../config/db');
    await pool.query('DELETE FROM auth_revocations WHERE expires_at IS NOT NULL AND expires_at < NOW()');
  } catch (_) { /* best effort */ }
}

// CSRF token bound to one session (jti): HMAC so nothing has to be stored.
function csrfFor(p) {
  return crypto.createHmac('sha256', config.keys.csrf).update(`${p.aud || ''}:${p.sub}:${p.jti || p.iat}`).digest('base64url');
}
function csrfValid(p, given) {
  const a = Buffer.from(csrfFor(p));
  const b = Buffer.from(String(given || ''));
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

module.exports = { claimOnce, sign, verify, verifySignature, isRevoked, revokeToken, revokeAll, purgeExpired, csrfFor, csrfValid, ISSUER };

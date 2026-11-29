// Admin second factor + account protection.
//
//  • Email OTP (always available; sent to the admin's own account email)
//  • Authenticator app (TOTP, RFC 6238: 30 s, 6 digits, SHA-1) — optional.
//    Turning it ON or OFF needs an email OTP first, so someone with only the
//    password (or only a stolen session) can't change the second factor.
//  • Codes are stored only as HMAC hashes, expire in 5 min, max 5 tries,
//    single use; a new code invalidates older ones for the same purpose.
//  • Login lockout: 5 failed passwords / codes → 15 min lock.
//  • TOTP secrets are encrypted at rest (AES-256-GCM); a used TOTP step can't
//    be replayed.
const crypto = require('crypto');
const config = require('../config/env');
const { pool } = require('../config/db');

const OTP_TTL_MS = 5 * 60 * 1000;
const MAX_TRIES = 5;
// Per-IP login limits (10 / 15 min) sit in front of this, so one attacker can't
// reach 20 alone — the account lock can't be used to keep a real admin out.
const LOCK_AFTER = 20;
const LOCK_MS = 15 * 60 * 1000;

let ensured = null;
function ensure() {
  if (!ensured) {
    ensured = (async () => {
      await pool.query(`CREATE TABLE IF NOT EXISTS admin_security (
        admin_id        INT UNSIGNED NOT NULL PRIMARY KEY,
        totp_enabled    TINYINT(1)   NOT NULL DEFAULT 0,
        totp_secret_enc VARCHAR(255) NULL,
        totp_pending_enc VARCHAR(255) NULL,
        totp_last_step  BIGINT       NULL,
        failed_count    INT          NOT NULL DEFAULT 0,
        locked_until    DATETIME     NULL,
        updated_at      TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
      ) ENGINE=InnoDB`);
      await pool.query(`CREATE TABLE IF NOT EXISTS admin_otps (
        id         BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
        admin_id   INT UNSIGNED NOT NULL,
        purpose    VARCHAR(32)  NOT NULL,
        code_hash  CHAR(64)     NOT NULL,
        attempts   INT          NOT NULL DEFAULT 0,
        consumed   TINYINT(1)   NOT NULL DEFAULT 0,
        expires_at DATETIME     NOT NULL,
        created_at TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP,
        KEY idx_admin_otp (admin_id, purpose, consumed)
      ) ENGINE=InnoDB`);
    })().catch(e => { ensured = null; throw e; });
  }
  return ensured;
}

// ------------------------------------------------------------ helpers
const hmac = (s) => crypto.createHmac('sha256', config.keys.otp).update(s).digest('hex');
const safeEq = (a, b) => {
  const x = Buffer.from(String(a)); const y = Buffer.from(String(b));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
};

const KEY = () => Buffer.from(config.keys.totp, 'hex').subarray(0, 32);
function encrypt(plain) {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', KEY(), iv);
  const enc = Buffer.concat([c.update(plain, 'utf8'), c.final()]);
  return [iv, c.getAuthTag(), enc].map(b => b.toString('base64')).join('.');
}
function decrypt(s) {
  const [iv, tag, enc] = String(s).split('.').map(p => Buffer.from(p, 'base64'));
  const d = crypto.createDecipheriv('aes-256-gcm', KEY(), iv);
  d.setAuthTag(tag);
  return Buffer.concat([d.update(enc), d.final()]).toString('utf8');
}

// ------------------------------------------------------------ TOTP (RFC 6238)
const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
function base32Encode(buf) {
  let bits = 0; let value = 0; let out = '';
  for (const byte of buf) {
    value = (value << 8) | byte; bits += 8;
    while (bits >= 5) { out += B32[(value >>> (bits - 5)) & 31]; bits -= 5; }
  }
  if (bits > 0) out += B32[(value << (5 - bits)) & 31];
  return out;
}
function base32Decode(str) {
  const clean = String(str).toUpperCase().replace(/[^A-Z2-7]/g, '');
  let bits = 0; let value = 0; const out = [];
  for (const ch of clean) {
    value = (value << 5) | B32.indexOf(ch); bits += 5;
    if (bits >= 8) { out.push((value >>> (bits - 8)) & 255); bits -= 8; }
  }
  return Buffer.from(out);
}
function hotp(secretBuf, counter) {
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(BigInt(counter));
  const h = crypto.createHmac('sha1', secretBuf).update(msg).digest();
  const o = h[h.length - 1] & 15;
  const n = ((h[o] & 127) << 24) | (h[o + 1] << 16) | (h[o + 2] << 8) | h[o + 3];
  return String(n % 1e6).padStart(6, '0');
}
// Returns the matched time step (±1 step drift) or null.
function totpMatch(secretB32, code, now = Date.now()) {
  if (!/^\d{6}$/.test(String(code || ''))) return null;
  const key = base32Decode(secretB32);
  const step = Math.floor(now / 30000);
  for (const s of [step, step - 1, step + 1]) if (safeEq(hotp(key, s), code)) return s;
  return null;
}

// ------------------------------------------------------------ state
async function state(adminId) {
  await ensure();
  const [rows] = await pool.query('SELECT * FROM admin_security WHERE admin_id = ?', [adminId]);
  if (rows[0]) return rows[0];
  await pool.query('INSERT IGNORE INTO admin_security (admin_id) VALUES (?)', [adminId]);
  return { admin_id: adminId, totp_enabled: 0, failed_count: 0, locked_until: null };
}

async function isLocked(adminId) {
  await state(adminId);
  const [rows] = await pool.query(
    'SELECT (locked_until IS NOT NULL AND locked_until > UTC_TIMESTAMP()) AS l FROM admin_security WHERE admin_id = ?', [adminId],
  );
  return Boolean(rows[0] && Number(rows[0].l));
}
async function recordFailure(adminId) {
  await state(adminId);
  await pool.query(
    `UPDATE admin_security SET failed_count = failed_count + 1,
       locked_until = IF(failed_count >= ?, UTC_TIMESTAMP() + INTERVAL ? SECOND, locked_until)
     WHERE admin_id = ?`,
    [LOCK_AFTER, LOCK_MS / 1000, adminId],
  );
  await pool.query('UPDATE admin_security SET failed_count = 0 WHERE admin_id = ? AND locked_until > UTC_TIMESTAMP() AND failed_count >= ?', [adminId, LOCK_AFTER]);
}
async function clearFailures(adminId) {
  await pool.query('UPDATE admin_security SET failed_count = 0, locked_until = NULL WHERE admin_id = ?', [adminId]);
}

// ------------------------------------------------------------ email OTP
async function sendEmailCode(admin, purpose) {
  await ensure();
  const code = String(crypto.randomInt(100000, 1000000));
  await pool.query('UPDATE admin_otps SET consumed = 1 WHERE admin_id = ? AND purpose = ? AND consumed = 0', [admin.id, purpose]);
  await pool.query(
    'INSERT INTO admin_otps (admin_id, purpose, code_hash, expires_at) VALUES (?, ?, ?, UTC_TIMESTAMP() + INTERVAL ? SECOND)',
    [admin.id, purpose, hmac(`${admin.id}:${purpose}:${code}`), OTP_TTL_MS / 1000],
  );
  const what = {
    login: 'sign in to the admin portal',
    'totp-enable': 'turn ON authenticator-app verification',
    'totp-disable': 'turn OFF authenticator-app verification',
  }[purpose] || 'confirm this action';
  const { sendEmail } = require('./emailService');
  const r = await sendEmail(
    admin.email,
    'Your Yamuna Infra admin verification code',
    `Your code to ${what} is ${code}. It expires in 5 minutes. If this wasn't you, change your password now.`,
    `<p>Your code to <b>${what}</b> is</p><p style="font-size:24px;letter-spacing:4px"><b>${code}</b></p>
     <p>It expires in 5 minutes. If this wasn't you, change your admin password immediately.</p>`,
  );
  return Boolean(r && r.delivered);
}

async function checkEmailCode(adminId, purpose, code) {
  await ensure();
  const [rows] = await pool.query(
    `SELECT id, code_hash, attempts FROM admin_otps
     WHERE admin_id = ? AND purpose = ? AND consumed = 0 AND expires_at > UTC_TIMESTAMP()
     ORDER BY id DESC LIMIT 1`,
    [adminId, purpose],
  );
  const r = rows[0];
  if (!r || r.attempts >= MAX_TRIES) return false;
  if (!safeEq(r.code_hash, hmac(`${adminId}:${purpose}:${String(code || '')}`))) {
    await pool.query('UPDATE admin_otps SET attempts = attempts + 1 WHERE id = ?', [r.id]);
    return false;
  }
  // Single use even under parallel requests: only one UPDATE can win.
  const [u] = await pool.query('UPDATE admin_otps SET consumed = 1 WHERE id = ? AND consumed = 0', [r.id]);
  return u.affectedRows === 1;
}

// ------------------------------------------------------------ TOTP management
async function checkTotp(adminId, code) {
  const s = await state(adminId);
  if (!s.totp_enabled || !s.totp_secret_enc) return false;
  const step = totpMatch(decrypt(s.totp_secret_enc), code);
  if (step == null) return false;
  // Replay-proof and race-proof: a time step can be used once, by one request.
  const [u] = await pool.query(
    'UPDATE admin_security SET totp_last_step = ? WHERE admin_id = ? AND (totp_last_step IS NULL OR totp_last_step < ?)',
    [step, adminId, step],
  );
  return u.affectedRows === 1;
}

async function beginTotpSetup(admin) {
  await state(admin.id);
  const secret = base32Encode(crypto.randomBytes(20));
  await pool.query('UPDATE admin_security SET totp_pending_enc = ? WHERE admin_id = ?', [encrypt(secret), admin.id]);
  const label = encodeURIComponent(`Yamuna Infra Admin:${admin.email}`);
  return { secret, otpauthUrl: `otpauth://totp/${label}?secret=${secret}&issuer=${encodeURIComponent('Yamuna Infra Admin')}&algorithm=SHA1&digits=6&period=30` };
}

async function confirmTotpSetup(adminId, code) {
  const s = await state(adminId);
  if (!s.totp_pending_enc) return false;
  const secret = decrypt(s.totp_pending_enc);
  const step = totpMatch(secret, code);
  if (step == null) return false;
  await pool.query(
    'UPDATE admin_security SET totp_enabled = 1, totp_secret_enc = ?, totp_pending_enc = NULL, totp_last_step = ? WHERE admin_id = ?',
    [encrypt(secret), step, adminId],
  );
  return true;
}

async function disableTotp(adminId) {
  await state(adminId);
  await pool.query(
    'UPDATE admin_security SET totp_enabled = 0, totp_secret_enc = NULL, totp_pending_enc = NULL, totp_last_step = NULL WHERE admin_id = ?',
    [adminId],
  );
}

module.exports = {
  state, isLocked, recordFailure, clearFailures,
  sendEmailCode, checkEmailCode,
  checkTotp, beginTotpSetup, confirmTotpSetup, disableTotp,
  // exported for tests
  _totp: { base32Encode, base32Decode, hotp, totpMatch, encrypt, decrypt },
};

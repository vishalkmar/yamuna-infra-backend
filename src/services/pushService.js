// Firebase Cloud Messaging (HTTP v1) — phone notifications that arrive even
// when the app is closed.
//
// Setup (one time): Firebase console → Project settings → Service accounts →
// "Generate new private key". Put the whole JSON (or its base64) in the
// FIREBASE_SERVICE_ACCOUNT env var on Render. Until then every call is a
// silent no-op, so nothing else breaks.
const jwt = require('jsonwebtoken');
const { pool } = require('../config/db');

let account;
function serviceAccount() {
  if (account !== undefined) return account;
  const raw = (process.env.FIREBASE_SERVICE_ACCOUNT || '').trim();
  account = null;
  if (raw) {
    try {
      const json = raw.startsWith('{') ? raw : Buffer.from(raw, 'base64').toString('utf8');
      const a = JSON.parse(json);
      if (a.client_email && a.private_key && a.project_id) {
        a.private_key = a.private_key.replace(/\\n/g, '\n');
        account = a;
      }
    } catch (e) {
      console.warn('[push] FIREBASE_SERVICE_ACCOUNT is not valid JSON:', e.message);
    }
  }
  return account;
}

const enabled = () => !!serviceAccount();

let cached = { token: null, exp: 0 };
async function accessToken() {
  if (cached.token && Date.now() < cached.exp - 60000) return cached.token;
  const a = serviceAccount();
  const now = Math.floor(Date.now() / 1000);
  const assertion = jwt.sign({
    iss: a.client_email, scope: 'https://www.googleapis.com/auth/firebase.messaging',
    aud: 'https://oauth2.googleapis.com/token', iat: now, exp: now + 3600,
  }, a.private_key, { algorithm: 'RS256' });
  const res = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion }),
  });
  const data = await res.json();
  if (!res.ok) throw new Error(`google oauth ${res.status}: ${data.error_description || data.error}`);
  cached = { token: data.access_token, exp: Date.now() + data.expires_in * 1000 };
  return cached.token;
}

// ---- device tokens ----
let ready = null;
function ensureTable() {
  if (!ready) {
    ready = pool.query(`
      CREATE TABLE IF NOT EXISTS device_tokens (
        id         BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
        user_id    BIGINT UNSIGNED NOT NULL,
        token      VARCHAR(400)    NOT NULL,
        platform   VARCHAR(20)     NULL,
        updated_at TIMESTAMP       NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
        PRIMARY KEY (id),
        UNIQUE KEY uk_device_token (token(255)),
        KEY idx_device_user (user_id)
      ) ENGINE=InnoDB`).catch(e => { ready = null; throw e; });
  }
  return ready;
}

async function registerToken(userId, token, platform) {
  if (!token) return;
  await ensureTable();
  await pool.query(
    `INSERT INTO device_tokens (user_id, token, platform) VALUES (?, ?, ?)
     ON DUPLICATE KEY UPDATE user_id = VALUES(user_id), platform = VALUES(platform), updated_at = CURRENT_TIMESTAMP`,
    [userId, String(token).slice(0, 400), platform || null],
  );
}

async function removeToken(token) {
  await ensureTable();
  await pool.query('DELETE FROM device_tokens WHERE token = ?', [token]);
}

async function tokensFor(userIds) {
  await ensureTable();
  if (userIds === 'all') {
    const [rows] = await pool.query('SELECT token FROM device_tokens');
    return rows.map(r => r.token);
  }
  if (!userIds.length) return [];
  const [rows] = await pool.query('SELECT token FROM device_tokens WHERE user_id IN (?)', [userIds]);
  return rows.map(r => r.token);
}

async function sendOne(token, { title, body, data }) {
  const a = serviceAccount();
  const res = await fetch(`https://fcm.googleapis.com/v1/projects/${a.project_id}/messages:send`, {
    method: 'POST',
    headers: { authorization: `Bearer ${await accessToken()}`, 'content-type': 'application/json' },
    body: JSON.stringify({
      message: {
        token,
        notification: { title, body },
        data: Object.fromEntries(Object.entries(data || {}).map(([k, v]) => [k, String(v ?? '')])),
        android: { priority: 'HIGH', notification: { channel_id: 'updates-v1', sound: 'default' } },
      },
    }),
  });
  if (res.ok) return true;
  const err = await res.json().catch(() => ({}));
  const code = err?.error?.details?.find?.(d => d.errorCode)?.errorCode || err?.error?.status;
  if (code === 'UNREGISTERED' || code === 'INVALID_ARGUMENT' || res.status === 404) await removeToken(token).catch(() => {});
  return false;
}

// Push to one user, a list of users, or 'all'. Resolves { sent, total, status }.
async function push(userIds, msg) {
  if (!enabled()) return { sent: 0, total: 0, status: 'not_configured' };
  try {
    const ids = userIds === 'all' ? 'all' : [].concat(userIds).map(Number).filter(Boolean);
    const tokens = await tokensFor(ids);
    let sent = 0;
    for (const t of tokens) { if (await sendOne(t, msg)) sent += 1; }
    return { sent, total: tokens.length, status: tokens.length ? (sent ? 'sent' : 'failed') : 'no_device' };
  } catch (e) {
    console.warn('[push] failed:', e.message);
    return { sent: 0, total: 0, status: 'failed', error: e.message };
  }
}

module.exports = { push, registerToken, removeToken, enabled };

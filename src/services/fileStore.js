// Durable file storage for resident documents (booking dockets) in MySQL.
//
// Why: dockets used to be written to the server's local disk (uploads/), but
// Render's disk is ephemeral — every deploy/restart wiped them, and moving to
// a new Render service broke every old link. The database is the one durable
// store this app already has, and dockets are small PDFs, so they live there.
//
// Files are served publicly at /files/<token>/<name>, where <token> is 32
// random hex chars: unguessable, so a link works in the app's PDF viewer
// without auth headers but can't be enumerated.
const crypto = require('crypto');
const { pool } = require('../config/db');

let ready = null;
function ensureTable() {
  if (!ready) {
    ready = pool.query(`
      CREATE TABLE IF NOT EXISTS stored_files (
        id         BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
        token      CHAR(32)        NOT NULL,
        filename   VARCHAR(200)    NOT NULL,
        mime       VARCHAR(100)    NOT NULL DEFAULT 'application/octet-stream',
        size_bytes INT UNSIGNED    NOT NULL DEFAULT 0,
        data       LONGBLOB        NOT NULL,
        created_at TIMESTAMP       NOT NULL DEFAULT CURRENT_TIMESTAMP,
        PRIMARY KEY (id),
        UNIQUE KEY uk_stored_files_token (token)
      ) ENGINE=InnoDB`).catch(e => { ready = null; throw e; });
  }
  return ready;
}

function safeName(name) {
  const clean = String(name || 'document').replace(/[^a-z0-9._-]+/gi, '_').replace(/^_+|_+$/g, '').slice(0, 80);
  return clean || 'document';
}

// Store a buffer → { token, filename, path } where path is '/files/<token>/<name>'.
async function save(buffer, originalName, mime) {
  await ensureTable();
  const token = crypto.randomBytes(16).toString('hex');
  const filename = safeName(originalName);
  await pool.query(
    'INSERT INTO stored_files (token, filename, mime, size_bytes, data) VALUES (?, ?, ?, ?, ?)',
    [token, filename, mime || 'application/octet-stream', buffer.length, buffer],
  );
  return { token, filename, path: `/files/${token}/${encodeURIComponent(filename)}` };
}

async function get(token) {
  if (!/^[a-f0-9]{32}$/.test(String(token || ''))) return null;
  await ensureTable();
  const [[row]] = await pool.query(
    'SELECT filename, mime, size_bytes AS size, data, created_at AS createdAt FROM stored_files WHERE token = ? LIMIT 1',
    [token],
  );
  return row || null;
}

// Remove the stored bytes behind a /files/<token>/… URL (no-op for other URLs).
async function removeByUrl(url) {
  const m = String(url || '').match(/\/files\/([a-f0-9]{32})\//);
  if (!m) return;
  try { await ensureTable(); await pool.query('DELETE FROM stored_files WHERE token = ?', [m[1]]); } catch (_) { /* best effort */ }
}

// Public origin of this API for building absolute links. Uses the request's
// own host (behind Render's proxy, via X-Forwarded-*) so links always point at
// the server that actually holds the file, whatever APP_BASE_URL says.
function publicOrigin(req) {
  // Host as routed by Render (it only forwards requests for our own domain).
  // X-Forwarded-Host is client-controlled and deliberately ignored.
  const proto = req.protocol === 'http' && !/^(localhost|127.0.0.1)(:|$)/.test(req.get('host') || '') ? 'https' : (req.protocol || 'https');
  return `${proto}://${req.get('host') || ''}`;
}

module.exports = { save, get, removeByUrl, publicOrigin, ensureTable };

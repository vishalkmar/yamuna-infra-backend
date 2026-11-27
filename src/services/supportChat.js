// Real-time support chat between a resident and the office (WhatsApp-style).
// One conversation per resident. Messages carry text and/or attachments
// (stored durably in MySQL via fileStore). Ticks:
//   sent (✓) → delivered (✓✓ grey: the other side's app/portal received it)
//   → read (✓✓ blue: the other side opened the chat).
const { pool } = require('../config/db');
const config = require('../config/env');
const fileStore = require('./fileStore');
const realtime = require('./realtime');
const pushService = require('./pushService');

let ready = null;
function ensure() {
  if (!ready) {
    ready = pool.query(`
      CREATE TABLE IF NOT EXISTS support_messages (
        id           BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
        user_id      BIGINT UNSIGNED NOT NULL,
        sender       VARCHAR(10)     NOT NULL,
        admin_name   VARCHAR(120)    NULL,
        body         TEXT            NULL,
        attachments  TEXT            NULL,
        delivered_at DATETIME        NULL,
        read_at      DATETIME        NULL,
        created_at   TIMESTAMP       NOT NULL DEFAULT CURRENT_TIMESTAMP,
        PRIMARY KEY (id),
        KEY idx_sm_user (user_id, id),
        KEY idx_sm_unread (sender, read_at)
      ) ENGINE=InnoDB`).catch(e => { ready = null; throw e; });
  }
  return ready;
}

function shape(r) {
  let atts = [];
  try { atts = r.attachments ? JSON.parse(r.attachments) : []; } catch (_) { atts = []; }
  return {
    id: r.id, userId: r.user_id, sender: r.sender, adminName: r.admin_name, body: r.body,
    attachments: atts.map(a => ({ ...a, url: `${config.app.publicApiUrl}${a.path}` })),
    createdAt: r.created_at, deliveredAt: r.delivered_at, readAt: r.read_at,
    status: r.read_at ? 'read' : r.delivered_at ? 'delivered' : 'sent',
  };
}

async function get(id) {
  const [[r]] = await pool.query('SELECT * FROM support_messages WHERE id = ?', [id]);
  return r ? shape(r) : null;
}

async function messages(userId, { before, limit = 200 } = {}) {
  await ensure();
  const [rows] = await pool.query(
    `SELECT * FROM support_messages WHERE user_id = ? ${before ? 'AND id < ?' : ''} ORDER BY id DESC LIMIT ?`,
    before ? [userId, before, Number(limit)] : [userId, Number(limit)],
  );
  return rows.reverse().map(shape);
}

// Save + deliver one message. sender: 'user' | 'admin'.
async function send(userId, { sender, adminName, body, files }) {
  await ensure();
  const attachments = [];
  for (const f of files || []) {
    const s = await fileStore.save(f.buffer, f.originalname, f.mimetype);
    attachments.push({ name: f.originalname, path: s.path, mime: f.mimetype, size: f.size });
  }
  const text = String(body || '').trim().slice(0, 5000);
  if (!text && !attachments.length) throw Object.assign(new Error('Type a message or attach a file'), { statusCode: 400 });
  // Delivered at once if the other side is connected right now.
  const otherOnline = sender === 'user' ? realtime.stats().admins > 0 : realtime.isUserOnline(userId);
  const [r] = await pool.query(
    `INSERT INTO support_messages (user_id, sender, admin_name, body, attachments, delivered_at)
     VALUES (?, ?, ?, ?, ?, ${otherOnline ? 'NOW()' : 'NULL'})`,
    [userId, sender, sender === 'admin' ? (adminName || 'Support') : null, text || null, attachments.length ? JSON.stringify(attachments) : null],
  );
  const msg = await get(r.insertId);
  realtime.toUser(userId, { type: 'chat', data: msg });
  const [[u]] = await pool.query('SELECT name, mobile FROM users WHERE id = ?', [userId]);
  realtime.toAdmins({ type: 'chat', data: { ...msg, userName: u?.name || null, userMobile: u?.mobile || null } });

  const preview = text || `📎 ${attachments.map(a => a.name).join(', ')}`;
  if (sender === 'admin') {
    // Phone notification when the app is in the background / closed.
    pushService.push(userId, { title: `💬 ${adminName || 'Yamuna Infra Support'}`, body: preview.slice(0, 150), data: { link: 'support' } });
  }
  return msg;
}

// Mark the other side's messages as read (the reader opened the chat).
async function markRead(userId, reader) {
  await ensure();
  const from = reader === 'user' ? 'admin' : 'user';
  const [r] = await pool.query(
    `UPDATE support_messages SET read_at = NOW(), delivered_at = COALESCE(delivered_at, NOW())
     WHERE user_id = ? AND sender = ? AND read_at IS NULL`, [userId, from],
  );
  if (r.affectedRows) {
    const evt = { type: 'chat_read', data: { userId: Number(userId), reader, at: new Date().toISOString() } };
    realtime.toUser(userId, evt);
    realtime.toAdmins(evt);
  }
  return r.affectedRows;
}

// The other side came online / fetched → everything waiting is now delivered.
async function markDelivered(userId, to) {
  await ensure();
  const from = to === 'user' ? 'admin' : 'user';
  const [r] = await pool.query(
    `UPDATE support_messages SET delivered_at = NOW() WHERE user_id = ? AND sender = ? AND delivered_at IS NULL`, [userId, from],
  );
  if (r.affectedRows) {
    const evt = { type: 'chat_delivered', data: { userId: Number(userId), to, at: new Date().toISOString() } };
    realtime.toUser(userId, evt);
    realtime.toAdmins(evt);
  }
}

async function conversations({ search } = {}) {
  await ensure();
  const args = [];
  let where = '';
  if (search) { where = 'WHERE u.name LIKE ? OR u.mobile LIKE ? OR u.email LIKE ?'; args.push(`%${search}%`, `%${search}%`, `%${search}%`); }
  const [rows] = await pool.query(
    `SELECT c.user_id AS userId, u.name, u.mobile, u.email, u.profile_photo AS photo,
            c.lastId, c.unread, c.total, m.body AS lastBody, m.sender AS lastSender, m.attachments AS lastAtt,
            m.created_at AS lastAt, m.read_at AS lastReadAt, m.delivered_at AS lastDeliveredAt,
            (SELECT up.project_name FROM user_properties up WHERE up.user_id = c.user_id ORDER BY up.id LIMIT 1) AS project,
            (SELECT up.flat_no FROM user_properties up WHERE up.user_id = c.user_id ORDER BY up.id LIMIT 1) AS flatNo
     FROM (SELECT user_id, MAX(id) AS lastId, COUNT(*) AS total,
                  SUM(sender = 'user' AND read_at IS NULL) AS unread
           FROM support_messages GROUP BY user_id) c
     JOIN support_messages m ON m.id = c.lastId
     JOIN users u ON u.id = c.user_id
     ${where}
     ORDER BY c.lastId DESC LIMIT 500`, args,
  );
  return rows.map(r => ({
    ...r, unread: Number(r.unread || 0), total: Number(r.total || 0),
    lastPreview: r.lastBody || (r.lastAtt ? '📎 Attachment' : ''),
    lastStatus: r.lastReadAt ? 'read' : r.lastDeliveredAt ? 'delivered' : 'sent',
  }));
}

async function unreadForUser(userId) {
  await ensure();
  const [[r]] = await pool.query(`SELECT COUNT(*) AS n FROM support_messages WHERE user_id = ? AND sender = 'admin' AND read_at IS NULL`, [userId]);
  return Number(r.n || 0);
}
async function unreadForAdmins() {
  await ensure();
  const [[r]] = await pool.query(`SELECT COUNT(*) AS n, COUNT(DISTINCT user_id) AS chats FROM support_messages WHERE sender = 'user' AND read_at IS NULL`);
  return { messages: Number(r.n || 0), chats: Number(r.chats || 0) };
}

module.exports = { messages, send, markRead, markDelivered, conversations, unreadForUser, unreadForAdmins, ensure };

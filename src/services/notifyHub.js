// One place that delivers a customer event on every channel and keeps a
// record of it for the office:
//
//   in-app notification (bell)  → `notifications` row + live WebSocket push
//   phone notification          → Firebase (when configured)
//   email                       → branded HTML + PDF attachments
//   office record               → `customer_comms` row (+ the PDF voucher kept
//                                  in stored_files), streamed live to admins
//
// `eventKey` makes each event idempotent: the same payment / reminder / docket
// is never sent twice, even if a verify call or the scheduler repeats.
const { pool } = require('../config/db');
const config = require('../config/env');
const fileStore = require('./fileStore');
const realtime = require('./realtime');
const pushService = require('./pushService');
const { sendEmail } = require('./emailService');

let ready = null;
function ensureTable() {
  if (!ready) {
    ready = pool.query(`
      CREATE TABLE IF NOT EXISTS customer_comms (
        id            BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
        user_id       BIGINT UNSIGNED NULL,
        event         VARCHAR(40)     NOT NULL,
        event_key     VARCHAR(160)    NULL,
        title         VARCHAR(200)    NOT NULL,
        body          TEXT            NULL,
        ref_type      VARCHAR(40)     NULL,
        ref_id        VARCHAR(80)     NULL,
        amount        DECIMAL(14,2)   NULL,
        link          VARCHAR(120)    NULL,
        email_to      VARCHAR(200)    NULL,
        email_subject VARCHAR(250)    NULL,
        email_status  VARCHAR(20)     NULL,
        email_error   VARCHAR(300)    NULL,
        push_status   VARCHAR(20)     NULL,
        push_sent     INT             NOT NULL DEFAULT 0,
        inapp_id      BIGINT UNSIGNED NULL,
        recipients    INT             NOT NULL DEFAULT 1,
        attachments   TEXT            NULL,
        meta          TEXT            NULL,
        actor         VARCHAR(120)    NULL,
        created_at    TIMESTAMP       NOT NULL DEFAULT CURRENT_TIMESTAMP,
        PRIMARY KEY (id),
        UNIQUE KEY uk_comms_event_key (event_key),
        KEY idx_comms_user (user_id, created_at),
        KEY idx_comms_event (event, created_at)
      ) ENGINE=InnoDB`).catch(e => { ready = null; throw e; });
  }
  return ready;
}

async function userInfo(userId) {
  const [[u]] = await pool.query('SELECT id, name, email, mobile FROM users WHERE id = ? LIMIT 1', [userId]);
  return u || null;
}

function shapeLog(r) {
  const parse = s => { try { return s ? JSON.parse(s) : null; } catch (_) { return null; } };
  const atts = (parse(r.attachments) || []).map(a => ({ ...a, url: a.path ? `${config.app.publicApiUrl}${a.path}` : a.url }));
  return {
    id: r.id, userId: r.user_id, userName: r.userName || null, userMobile: r.userMobile || null,
    event: r.event, title: r.title, body: r.body, refType: r.ref_type, refId: r.ref_id,
    amount: r.amount != null ? Number(r.amount) : null, link: r.link,
    emailTo: r.email_to, emailSubject: r.email_subject, emailStatus: r.email_status, emailError: r.email_error,
    pushStatus: r.push_status, pushSent: r.push_sent, inappId: r.inapp_id, recipients: r.recipients,
    attachments: atts, meta: parse(r.meta), actor: r.actor, createdAt: r.created_at,
  };
}

async function getLog(id) {
  const [[r]] = await pool.query(
    `SELECT c.*, u.name AS userName, u.mobile AS userMobile FROM customer_comms c
     LEFT JOIN users u ON u.id = c.user_id WHERE c.id = ?`, [id],
  );
  return r ? shapeLog(r) : null;
}

// Deliver one event to one customer. Never throws (logs instead) so the
// action that triggered it (a payment, an upload) always succeeds.
async function dispatch(o) {
  try {
    await ensureTable();
    const user = o.userId ? await userInfo(o.userId) : null;
    if (o.userId && !user) return { skipped: 'no_user' };

    // 1) claim the event (idempotency)
    let logId;
    try {
      const [r] = await pool.query(
        `INSERT INTO customer_comms (user_id, event, event_key, title, body, ref_type, ref_id, amount, link, meta, actor)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [o.userId || null, o.event, o.eventKey || null, String(o.title).slice(0, 200), o.body || null,
         o.refType || null, o.refId != null ? String(o.refId) : null, o.amount ?? null, o.link || null,
         o.meta ? JSON.stringify(o.meta) : null, o.actor || 'system'],
      );
      logId = r.insertId;
    } catch (e) {
      if (e.code === 'ER_DUP_ENTRY') return { duplicate: true };
      throw e;
    }

    // 2) keep every attachment (voucher / receipt / docket) for the office
    const attachments = [];
    for (const a of o.attachments || []) {
      if (a.path) { attachments.push({ name: a.name, path: a.path }); continue; }
      const stored = await fileStore.save(a.content, a.name, a.contentType || 'application/pdf');
      attachments.push({ name: a.name, path: stored.path });
    }

    // 3) in-app (bell) + live socket
    let inappId = null;
    if (o.inApp !== false) {
      const [n] = await pool.query(
        `INSERT INTO notifications (user_id, title, body, category, icon, link) VALUES (?, ?, ?, ?, ?, ?)`,
        [o.userId, String(o.title).slice(0, 200), o.body || null, o.category || o.event, o.icon || '🔔', o.link || null],
      );
      inappId = n.insertId;
      realtime.toUser(o.userId, {
        type: 'notification',
        data: { id: inappId, title: o.title, body: o.body, category: o.category || o.event, icon: o.icon || '🔔', link: o.link || null, read: false, createdAt: new Date().toISOString() },
      });
    }

    // 4) phone push
    let pushRes = { status: 'skipped', sent: 0 };
    if (o.push !== false) {
      pushRes = await pushService.push(o.userId, { title: o.title, body: o.body || '', data: { link: o.link || '', notificationId: inappId || '' } });
    }

    // 5) email (with the PDFs attached)
    let emailRes = { status: 'skipped' };
    if (o.email && user?.email) {
      const files = (o.attachments || []).filter(a => a.content).map(a => ({ name: a.name, content: a.content, contentType: a.contentType || 'application/pdf' }));
      const r = await sendEmail(user.email, o.email.subject, o.email.text, o.email.html, files);
      emailRes = { status: r.delivered ? 'sent' : 'failed', error: r.delivered ? null : r.reason };
    } else if (o.email) {
      emailRes = { status: 'no_email' };
    }

    await pool.query(
      `UPDATE customer_comms SET email_to = ?, email_subject = ?, email_status = ?, email_error = ?,
         push_status = ?, push_sent = ?, inapp_id = ?, attachments = ? WHERE id = ?`,
      [o.email ? (user?.email || null) : null, o.email ? String(o.email.subject).slice(0, 250) : null, emailRes.status,
       emailRes.error ? String(emailRes.error).slice(0, 300) : null, pushRes.status, pushRes.sent || 0, inappId,
       attachments.length ? JSON.stringify(attachments) : null, logId],
    );
    const log = await getLog(logId);
    realtime.toAdmins({ type: 'activity', data: log });
    return { id: logId, log };
  } catch (e) {
    console.warn(`[notify] ${o.event} failed:`, e.message);
    return { error: e.message };
  }
}

// Same message to every active resident (site/project updates).
async function broadcast(o) {
  try {
    await ensureTable();
    let logId;
    try {
      const [r] = await pool.query(
        `INSERT INTO customer_comms (user_id, event, event_key, title, body, ref_type, ref_id, link, meta, actor)
         VALUES (NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [o.event, o.eventKey || null, String(o.title).slice(0, 200), o.body || null, o.refType || null,
         o.refId != null ? String(o.refId) : null, o.link || null, o.meta ? JSON.stringify(o.meta) : null, o.actor || 'system'],
      );
      logId = r.insertId;
    } catch (e) {
      if (e.code === 'ER_DUP_ENTRY') return { duplicate: true };
      throw e;
    }
    // o.userIds → only those residents (e.g. one project's owners); else everyone.
    const [users] = Array.isArray(o.userIds)
      ? [o.userIds.map(id => ({ id }))]
      : await pool.query('SELECT id FROM users WHERE is_active = 1');
    if (users.length) {
      await pool.query(
        'INSERT INTO notifications (user_id, title, body, category, icon, link) VALUES ?',
        [users.map(u => [u.id, String(o.title).slice(0, 200), o.body || null, o.category || o.event, o.icon || '📢', o.link || null])],
      );
      const now = new Date().toISOString();
      users.forEach(u => realtime.toUser(u.id, {
        type: 'notification',
        data: { id: `b${logId}`, title: o.title, body: o.body, category: o.category || o.event, icon: o.icon || '📢', link: o.link || null, read: false, createdAt: now },
      }));
    }
    const pushRes = await pushService.push(Array.isArray(o.userIds) ? o.userIds : 'all', { title: o.title, body: o.body || '', data: { link: o.link || '' } });
    await pool.query('UPDATE customer_comms SET recipients = ?, push_status = ?, push_sent = ? WHERE id = ?',
      [users.length, pushRes.status, pushRes.sent || 0, logId]);
    const log = await getLog(logId);
    realtime.toAdmins({ type: 'activity', data: log });
    return { id: logId, recipients: users.length };
  } catch (e) {
    console.warn(`[notify] broadcast ${o.event} failed:`, e.message);
    return { error: e.message };
  }
}

// Office-side activity only (no customer message) — e.g. "admin edited a plan".
async function activity(o) {
  return dispatch({ ...o, inApp: false, push: false, email: null });
}

// ---- admin queries ----
async function list({ userId, event, search, from, to, channel, status, page = 1, pageSize = 50 } = {}) {
  await ensureTable();
  const where = [];
  const args = [];
  if (userId) { where.push('c.user_id = ?'); args.push(userId); }
  if (event) { where.push('c.event = ?'); args.push(event); }
  if (from) { where.push('c.created_at >= ?'); args.push(`${from} 00:00:00`); }
  if (to) { where.push('c.created_at <= ?'); args.push(`${to} 23:59:59`); }
  if (channel === 'email') where.push('c.email_status IS NOT NULL');
  if (channel === 'push') where.push("c.push_status IN ('sent','failed')");
  if (channel === 'attachments') where.push('c.attachments IS NOT NULL');
  if (status === 'failed') where.push("(c.email_status = 'failed' OR c.push_status = 'failed')");
  if (search) {
    where.push('(c.title LIKE ? OR c.body LIKE ? OR c.ref_id LIKE ? OR c.meta LIKE ? OR u.name LIKE ? OR u.mobile LIKE ? OR c.email_to LIKE ?)');
    const q = `%${search}%`;
    args.push(q, q, q, q, q, q, q);
  }
  const W = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const limit = Math.min(Math.max(parseInt(pageSize, 10) || 50, 1), 500);
  const offset = (Math.max(parseInt(page, 10) || 1, 1) - 1) * limit;
  const [[{ total }]] = await pool.query(`SELECT COUNT(*) AS total FROM customer_comms c LEFT JOIN users u ON u.id = c.user_id ${W}`, args);
  const [rows] = await pool.query(
    `SELECT c.*, u.name AS userName, u.mobile AS userMobile FROM customer_comms c
     LEFT JOIN users u ON u.id = c.user_id ${W}
     ORDER BY c.created_at DESC, c.id DESC LIMIT ? OFFSET ?`, [...args, limit, offset],
  );
  return { rows: rows.map(shapeLog), total, page: Math.max(parseInt(page, 10) || 1, 1), pageSize: limit };
}

async function summary({ userId } = {}) {
  await ensureTable();
  const W = userId ? 'WHERE user_id = ?' : '';
  const args = userId ? [userId] : [];
  const [byEvent] = await pool.query(`SELECT event, COUNT(*) AS n, COALESCE(SUM(amount),0) AS amount FROM customer_comms ${W} GROUP BY event`, args);
  const [[t]] = await pool.query(
    `SELECT COUNT(*) AS total,
            SUM(email_status = 'sent') AS emailsSent, SUM(email_status = 'failed') AS emailsFailed,
            SUM(push_status = 'sent') AS pushSent, SUM(attachments IS NOT NULL) AS withAttachments,
            SUM(created_at >= CURDATE()) AS today
     FROM customer_comms ${W}`, args,
  );
  return {
    total: Number(t.total || 0), emailsSent: Number(t.emailsSent || 0), emailsFailed: Number(t.emailsFailed || 0),
    pushSent: Number(t.pushSent || 0), withAttachments: Number(t.withAttachments || 0), today: Number(t.today || 0),
    byEvent: byEvent.map(r => ({ event: r.event, count: Number(r.n), amount: Number(r.amount) })),
    pushConfigured: pushService.enabled(),
  };
}

module.exports = { dispatch, broadcast, activity, list, summary, getLog, ensureTable };

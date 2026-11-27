// Customer communications & vouchers — everything sent to residents (emails,
// in-app/push notifications, receipts, dockets) plus every app checkout, so
// the office can tally it all in one place.
const express = require('express');
const { requireAdmin } = require('../../middleware/requireAdmin');
const { pool } = require('../../config/db');
const hub = require('../../services/notifyHub');
const events = require('../../services/customerEvents');
const realtime = require('../../services/realtime');
const pushService = require('../../services/pushService');

const router = express.Router();
const wrap = fn => (req, res, next) => fn(req, res).then(data => res.json({ success: true, message: 'OK', data })).catch(next);

// GET /api/admin/comms?userId=&event=&search=&from=&to=&channel=&status=&page=&pageSize=
router.get('/', requireAdmin(), wrap(req => hub.list(req.query)));

// GET /api/admin/comms/summary?userId=
router.get('/summary', requireAdmin(), wrap(async req => ({
  ...(await hub.summary({ userId: req.query.userId })),
  live: realtime.stats(),
})));

// GET /api/admin/comms/app-payments?userId=&status=&purpose=&from=&to=&search=
// Every app checkout (food / rides / services) with Cashfree ids.
router.get('/app-payments', requireAdmin(), wrap(async req => {
  const { userId, status, purpose, from, to, search } = req.query;
  await pool.query('SELECT 1 FROM quick_orders LIMIT 1').catch(() => null);
  const where = [];
  const args = [];
  if (userId) { where.push('q.user_id = ?'); args.push(userId); }
  if (status) { where.push('q.status = ?'); args.push(status); }
  if (purpose) { where.push('q.purpose = ?'); args.push(purpose); }
  if (from) { where.push('q.created_at >= ?'); args.push(`${from} 00:00:00`); }
  if (to) { where.push('q.created_at <= ?'); args.push(`${to} 23:59:59`); }
  if (search) {
    where.push('(q.order_id LIKE ? OR q.remarks LIKE ? OR q.cf_payment_id LIKE ? OR q.bank_ref LIKE ? OR u.name LIKE ? OR u.mobile LIKE ?)');
    const s = `%${search}%`; args.push(s, s, s, s, s, s);
  }
  try {
    const [rows] = await pool.query(
      `SELECT q.order_id AS orderId, q.user_id AS userId, u.name AS userName, u.mobile AS userMobile,
              q.purpose, q.ref_id AS refId, q.amount, q.remarks, q.items, q.status,
              q.cf_payment_id AS cfPaymentId, q.bank_ref AS bankRef, q.pay_mode AS payMode,
              q.paid_at AS paidAt, q.created_at AS createdAt
       FROM quick_orders q LEFT JOIN users u ON u.id = q.user_id
       ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
       ORDER BY q.created_at DESC LIMIT 1000`, args,
    );
    return rows.map(r => {
      let items = null; try { items = r.items ? JSON.parse(r.items) : null; } catch (_) { items = null; }
      return { ...r, amount: Number(r.amount), items };
    });
  } catch (e) {
    if (e.code === 'ER_NO_SUCH_TABLE') return [];
    throw e;
  }
}));

// POST /api/admin/comms/run-reminders — send today's due reminders now
router.post('/run-reminders', requireAdmin(['superadmin', 'manager']), wrap(() => events.runDueReminders()));

// GET /api/admin/comms/status — what's configured
router.get('/status', requireAdmin(), wrap(async () => ({
  push: pushService.enabled(), live: realtime.stats(),
  email: !!(process.env.BREVO_API_KEY || process.env.SMTP_HOST),
})));

module.exports = router;

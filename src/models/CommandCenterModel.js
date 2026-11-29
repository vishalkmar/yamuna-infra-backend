// Admin Dashboard "command center": the whole system at a glance — residents,
// property money, dues, dockets, site, support, AI, notifications, services —
// in one call. Every block is independent: a missing table never breaks the
// rest (it just returns zeros).
const { pool } = require('../config/db');

const one = async (sql, args = []) => { try { const [[r]] = await pool.query(sql, args); return r || {}; } catch (_) { return {}; } };
const many = async (sql, args = []) => { try { const [r] = await pool.query(sql, args); return r; } catch (_) { return []; } };
const n = v => Number(v || 0);
const todayIST = () => new Date(Date.now() + 5.5 * 3600 * 1000).toISOString().slice(0, 10);

const CommandCenterModel = {
  async get() {
    const t = todayIST();
    const month = t.slice(0, 7);
    const [
      res, props, money, monthPay, overdue, due7, docs, site, chat, sos, ai, comms, svc, appPay, upcoming, latestPaid, activity, bookings30,
    ] = await Promise.all([
      one(`SELECT COUNT(*) AS total, SUM(is_active = 1) AS active, SUM(created_at >= DATE_SUB(?, INTERVAL 30 DAY)) AS new30,
             SUM(kyc_status = 'pending') AS kycPending FROM users`, [t]),
      one(`SELECT COUNT(*) AS properties, COUNT(DISTINCT user_id) AS owners FROM user_properties`),
      one(`SELECT COALESCE(SUM(amount),0) AS scheduled, COALESCE(SUM(CASE WHEN is_paid = 1 THEN COALESCE(paid_amount, amount) END),0) AS collected,
             COALESCE(SUM(CASE WHEN is_paid = 0 THEN amount END),0) AS outstanding, COUNT(*) AS installments, SUM(is_paid = 1) AS paidCount
           FROM property_installments`),
      one(`SELECT COALESCE(SUM(COALESCE(paid_amount, amount)),0) AS collected, COUNT(*) AS cnt FROM property_installments
           WHERE is_paid = 1 AND DATE_FORMAT(paid_at, '%Y-%m') = ?`, [month]),
      one(`SELECT COUNT(*) AS cnt, COALESCE(SUM(pi.amount),0) AS amount, COUNT(DISTINCT up.user_id) AS residents
           FROM property_installments pi JOIN user_properties up ON up.id = pi.property_id
           WHERE pi.is_paid = 0 AND pi.due_date < ?`, [t]),
      one(`SELECT COUNT(*) AS cnt, COALESCE(SUM(amount),0) AS amount FROM property_installments
           WHERE is_paid = 0 AND due_date BETWEEN ? AND DATE_ADD(?, INTERVAL 7 DAY)`, [t, t]),
      one(`SELECT (SELECT COUNT(*) FROM user_documents) AS docs,
             (SELECT COUNT(DISTINCT user_id) FROM user_documents) AS withDocket,
             (SELECT COUNT(DISTINCT user_id) FROM user_properties) AS owners`),
      one(`SELECT (SELECT COUNT(*) FROM agent_projects) AS projects,
             (SELECT COUNT(*) FROM site_updates WHERE posted_at >= DATE_SUB(?, INTERVAL 30 DAY)) AS posts30,
             (SELECT COUNT(*) FROM project_site_media) AS media`, [t]),
      one(`SELECT SUM(sender = 'user' AND read_at IS NULL) AS unread, COUNT(DISTINCT CASE WHEN sender = 'user' AND read_at IS NULL THEN user_id END) AS chats,
             SUM(created_at >= ?) AS today FROM support_messages`, [t]),
      one(`SELECT SUM(status = 'active') AS open, SUM(created_at >= DATE_SUB(?, INTERVAL 30 DAY)) AS last30 FROM sos_requests`, [t]),
      one(`SELECT (SELECT COUNT(*) FROM ai_messages WHERE role = 'user' AND created_at >= DATE_SUB(?, INTERVAL 7 DAY)) AS questions7,
             (SELECT COUNT(DISTINCT user_id) FROM ai_messages WHERE created_at >= DATE_SUB(?, INTERVAL 7 DAY)) AS users7,
             (SELECT COUNT(*) FROM ai_knowledge_sources WHERE is_active = 1) AS sources`, [t, t]),
      one(`SELECT SUM(created_at >= ?) AS today, SUM(email_status = 'sent' AND created_at >= DATE_SUB(?, INTERVAL 30 DAY)) AS emails30,
             SUM(email_status = 'failed' AND created_at >= DATE_SUB(?, INTERVAL 30 DAY)) AS failed30 FROM customer_comms`, [t, t, t]),
      one(`SELECT (SELECT COUNT(*) FROM service_providers WHERE active = 1) AS providers,
             (SELECT COUNT(*) FROM doctors) AS doctors,
             (SELECT COUNT(*) FROM service_categories) AS categories`),
      one(`SELECT COALESCE(SUM(CASE WHEN status = 'paid' THEN amount END),0) AS collected, SUM(status = 'paid') AS paid,
             SUM(status IN ('failed','cancelled')) AS failed FROM quick_orders WHERE created_at >= DATE_SUB(?, INTERVAL 30 DAY)`, [t]),
      many(`SELECT pi.id, pi.label, pi.amount, pi.due_date AS dueDate, u.id AS userId, u.name, up.project_name AS project, up.flat_no AS flatNo
            FROM property_installments pi JOIN user_properties up ON up.id = pi.property_id JOIN users u ON u.id = up.user_id
            WHERE pi.is_paid = 0 AND pi.due_date BETWEEN ? AND DATE_ADD(?, INTERVAL 7 DAY) ORDER BY pi.due_date ASC LIMIT 6`, [t, t]),
      many(`SELECT pi.id, pi.label, COALESCE(pi.paid_amount, pi.amount) AS amount, pi.paid_at AS paidAt, pi.source, u.id AS userId, u.name
            FROM property_installments pi JOIN user_properties up ON up.id = pi.property_id JOIN users u ON u.id = up.user_id
            WHERE pi.is_paid = 1 ORDER BY pi.paid_at DESC LIMIT 6`),
      many(`SELECT c.id, c.event, c.title, c.amount, c.created_at AS createdAt, c.user_id AS userId, u.name AS userName
            FROM customer_comms c LEFT JOIN users u ON u.id = c.user_id ORDER BY c.id DESC LIMIT 8`),
      many(`SELECT 'Home services' AS k, COUNT(*) AS c FROM service_bookings WHERE created_at >= DATE_SUB(?, INTERVAL 30 DAY)
            UNION ALL SELECT 'Doctor', COUNT(*) FROM healthcare_appointments WHERE created_at >= DATE_SUB(?, INTERVAL 30 DAY)
            UNION ALL SELECT 'Food', COUNT(*) FROM food_orders WHERE created_at >= DATE_SUB(?, INTERVAL 30 DAY)
            UNION ALL SELECT 'Rides', COUNT(*) FROM rides WHERE created_at >= DATE_SUB(?, INTERVAL 30 DAY)
            UNION ALL SELECT 'Wellness', COUNT(*) FROM wellness_bookings WHERE created_at >= DATE_SUB(?, INTERVAL 30 DAY)
            UNION ALL SELECT 'Mobility', COUNT(*) FROM mobility_bookings WHERE created_at >= DATE_SUB(?, INTERVAL 30 DAY)`, [t, t, t, t, t, t]),
    ]);

    const scheduled = n(money.scheduled);
    const collected = n(money.collected);
    return {
      today: t,
      residents: { total: n(res.total), active: n(res.active), new30: n(res.new30), kycPending: n(res.kycPending) },
      property: { properties: n(props.properties), owners: n(props.owners), installments: n(money.installments), paidInstallments: n(money.paidCount) },
      money: {
        scheduled, collected, outstanding: n(money.outstanding),
        collectionPct: scheduled ? Math.round((collected / scheduled) * 100) : 0,
        collectedThisMonth: n(monthPay.collected), paymentsThisMonth: n(monthPay.cnt),
        overdueAmount: n(overdue.amount), overdueCount: n(overdue.cnt), overdueResidents: n(overdue.residents),
        due7Amount: n(due7.amount), due7Count: n(due7.cnt),
      },
      dockets: { docs: n(docs.docs), withDocket: n(docs.withDocket), owners: n(docs.owners), missing: Math.max(0, n(docs.owners) - n(docs.withDocket)) },
      site: { projects: n(site.projects), posts30: n(site.posts30), media: n(site.media) },
      support: { unread: n(chat.unread), chats: n(chat.chats), today: n(chat.today) },
      sos: { open: n(sos.open), last30: n(sos.last30) },
      ai: { questions7: n(ai.questions7), users7: n(ai.users7), sources: n(ai.sources) },
      comms: { today: n(comms.today), emails30: n(comms.emails30), failed30: n(comms.failed30) },
      services: {
        providers: n(svc.providers), doctors: n(svc.doctors), categories: n(svc.categories),
        appCollected30: n(appPay.collected), appPaid30: n(appPay.paid), appFailed30: n(appPay.failed),
        bookings30: bookings30.map(b => ({ label: b.k, count: n(b.c) })), bookingsTotal30: bookings30.reduce((s, b) => s + n(b.c), 0),
      },
      upcoming: upcoming.map(r => ({ ...r, amount: n(r.amount) })),
      latestPaid: latestPaid.map(r => ({ ...r, amount: n(r.amount) })),
      activity: activity.map(r => ({ ...r, amount: r.amount != null ? n(r.amount) : null })),
    };
  },
};

module.exports = CommandCenterModel;

// Customer lifecycle events → email + PDF + in-app + push + office record.
// Each function is safe to call fire-and-forget: it never throws.
const { pool } = require('../config/db');
const config = require('../config/env');
const hub = require('./notifyHub');
const tpl = require('./emailTemplates');
const pdf = require('./invoiceService');
const fileStore = require('./fileStore');
const cashfree = require('./cashfreeService');
const PaymentPlanModel = require('../models/PaymentPlanModel');

const inr = tpl.inr;
const fdate = tpl.fdate;
const slug = s => String(s || '').replace(/[^a-z0-9]+/gi, '-').replace(/^-|-$/g, '').slice(0, 40) || 'customer';
const safe = fn => async (...a) => { try { return await fn(...a); } catch (e) { console.warn('[events]', fn.name, e.message); return { error: e.message }; } };

// Today's date in India (the DB/server may run in UTC).
function todayIST(offsetDays = 0) {
  const d = new Date(Date.now() + 5.5 * 3600 * 1000 + offsetDays * 86400000);
  return d.toISOString().slice(0, 10);
}

// ------------------------------------------------------------- account created
async function accountCreated(userId, { actor = 'admin', resend = false } = {}) {
  const AdminUserModel = require('../models/AdminUserModel');
  const user = await AdminUserModel.getById(userId);
  if (!user) return { skipped: 'no_user' };
  const props = [];
  for (const p of user.properties || []) {
    const d = await pdf.buildStatementData(p.id);
    if (d) props.push(d);
  }
  const mail = tpl.welcome({ user, properties: props });
  const file = await pdf.accountPdfBuffer(user, props.map(p => p.ctx.propertyId));
  const first = props[0]?.ctx;
  return hub.dispatch({
    userId, event: 'account_created', eventKey: resend ? null : `welcome:${userId}`,
    title: 'Welcome to Shri Yamuna Infra 🙏',
    body: first
      ? `Your account is ready. ${tpl.propName(first)} and its payment schedule are in Payments. Details also sent to your email.`
      : 'Your account is ready. Your property and payment details will appear here.',
    icon: '🏡', category: 'account', link: first ? `payment:${first.propertyId}` : 'profile',
    refType: 'user', refId: userId,
    meta: {
      properties: props.map(({ ctx, summary, plan }) => ({
        propertyId: ctx.propertyId, name: tpl.propName(ctx), agreementValue: summary.totalAgreementValue,
        installments: summary.installments.length, downpayment: plan ? Number(plan.downpayment) : null,
        firstDue: plan?.firstDueDate || null, lastDue: plan?.endDate || null,
      })),
    },
    email: mail,
    attachments: [{ name: `Yamuna-Infra-Account-${slug(user.name)}.pdf`, content: file }],
    actor,
  });
}

// ------------------------------------------------------------- installment paid
// Receipt data + PDF for one paid installment (used for the email and for
// on-demand downloads in the app).
async function buildInstallmentReceipt(installmentId, source) {
  const inst = await PaymentPlanModel.getInstallmentById(installmentId);
  if (!inst || !inst.is_paid) return null;
  if (!source) source = inst.source === 'online' ? 'online' : 'cash';
  const ctx = await PaymentPlanModel.getContext(inst.property_id);
  if (!ctx) return null;
  const summary = await PaymentPlanModel.getSummary(inst.property_id);
  const paid = Number(inst.paid_amount ?? inst.amount);
  const online = source === 'online';
  const cf = online && inst.txn_id ? await cashfree.fetchPaymentDetails(inst.txn_id) : null;
  const paidAt = cf?.paidAt || inst.paid_at || new Date();
  const receiptNo = `YI-INS-${inst.id}`;
  const next = summary.nextDue;

  const payment = [
    ['Receipt no.', receiptNo],
    ['Order ID', online ? inst.txn_id : null],
    ['Transaction / reference ID', !online ? inst.txn_id : (cf?.cfPaymentId || null)],
    ['Bank reference (UTR)', cf?.bankReference],
    ['Payment mode', cf ? [cf.mode, cf.instrument].filter(Boolean).join(' · ') : inst.method],
    ['Paid via', online ? 'Yamuna Infra app (Cashfree)' : 'Office counter'],
    ['Status', cf?.status || 'SUCCESS'],
    ['Paid on', pdf.fdatetime(paidAt)],
    ['Recorded by', inst.recorded_by],
  ];
  const balance = [
    ['Agreement value', inr(summary.totalAgreementValue)],
    ['Total paid till date', inr(summary.totalPaid)],
    ['Outstanding', inr(summary.outstanding)],
    ['Installments left', String(summary.pendingCount)],
    ['Next due', next ? `${inr(next.amount)} · ${next.label} · ${fdate(next.dueDate)}` : 'Nothing due — all clear'],
  ];
  const items = [{ description: `${inst.label} (installment #${inst.seq})`, detail: `Due ${fdate(inst.due_date)} · ${tpl.propName(ctx)}`, amount: paid }];
  const r = {
    receiptNo, title: 'Installment Payment Receipt', paidAt, amount: paid,
    resident: { name: ctx.residentName, email: ctx.residentEmail, mobile: ctx.residentMobile },
    property: ctx, items, payment, balance,
  };
  const file = await pdf.receiptPdfBuffer(r);
  return { inst, ctx, summary, paid, online, cf, receiptNo, r, file };
}

async function installmentPaid(installmentId, { source = 'online', actor } = {}) {
  const built = await buildInstallmentReceipt(installmentId, source);
  if (!built) return { skipped: 'not_paid' };
  const { inst, ctx, summary, paid, online, cf, receiptNo, r, file } = built;
  return hub.dispatch({
    userId: ctx.userId, event: 'payment_received',
    // Online: one receipt per Cashfree order (verify + webhook may both fire).
    // Office: per payment time, so un-pay → pay again sends a fresh receipt.
    eventKey: `paid:inst:${inst.id}:${online && inst.txn_id ? inst.txn_id : String(inst.paid_at || '').slice(0, 19)}`,
    title: `Payment received — ${inr(paid)}`,
    body: `${inst.label} for ${tpl.propName(ctx)} is paid. Receipt ${receiptNo} is in your email.`,
    icon: '✅', category: 'payment', link: `payment:${ctx.propertyId}`,
    refType: 'installment', refId: inst.id, amount: paid,
    meta: {
      receiptNo, propertyId: ctx.propertyId, property: tpl.propName(ctx), installment: inst.label, seq: inst.seq,
      dueDate: inst.due_date, orderId: online ? inst.txn_id : null, txnId: inst.txn_id, method: inst.method, source,
      cashfree: cf, outstandingAfter: summary.outstanding, paidTillDate: summary.totalPaid,
    },
    email: tpl.paymentReceipt(r),
    attachments: [{ name: `Receipt-${receiptNo}.pdf`, content: file }],
    actor: actor || (online ? 'app' : 'admin'),
  });
}

// ------------------------------------------------------------- app bookings paid
const PURPOSE = { food: 'Food order', ride: 'Cab ride', service: 'Service booking' };
async function quickPaid(userId, orderId, raw) {
  const [[u]] = await pool.query('SELECT id, name, email, mobile FROM users WHERE id = ?', [userId]);
  if (!u) return { skipped: 'no_user' };
  const order = await quickOrder(orderId);
  const purpose = order?.purpose || (String(orderId).split('-')[2] || 'service');
  const amount = Number(raw?.order_amount || order?.amount || 0);
  const cf = await cashfree.fetchPaymentDetails(orderId);
  const paidAt = cf?.paidAt || new Date();
  const label = PURPOSE[purpose] || 'Booking';
  let items = order?.items?.length
    ? order.items.map(i => ({ description: `${i.qty ? `${i.qty} × ` : ''}${String(i.name || '').slice(0, 120)}`, detail: i.detail ? String(i.detail).slice(0, 200) : null, amount: Number(i.amount ?? (Number(i.price || 0) * Number(i.qty || 1))) }))
    : null;
  // Line items come from the app; only print them if they add up to what the
  // gateway actually charged — otherwise a single line with the real amount.
  if (items && Math.abs(items.reduce((t, i) => t + (Number(i.amount) || 0), 0) - amount) > 1) items = null;
  if (!items) items = [{ description: label, detail: order?.remarks || raw?.order_note || null, amount }];
  const receiptNo = `YI-${purpose.slice(0, 3).toUpperCase()}-${String(orderId).split('-').pop()}`;
  const payment = [
    ['Receipt no.', receiptNo],
    ['Order ID', orderId],
    ['Cashfree order ID', raw?.cf_order_id != null ? String(raw.cf_order_id) : null],
    ['Transaction ID (Cashfree payment)', cf?.cfPaymentId],
    ['Bank reference (UTR)', cf?.bankReference],
    ['Booking reference', order?.refId ? `#${order.refId}` : null],
    ['Payment mode', cf ? [cf.mode, cf.instrument].filter(Boolean).join(' · ') : 'Online'],
    ['Status', cf?.status || raw?.order_status || 'PAID'],
    ['Paid on', pdf.fdatetime(paidAt)],
    ['Note', order?.remarks || raw?.order_note],
  ];
  const r = {
    receiptNo, title: `${label} — Payment Receipt`, paidAt, amount,
    resident: { name: u.name, email: u.email, mobile: u.mobile }, items, payment,
  };
  await markQuickOrder(orderId, 'paid', cf);
  const file = await pdf.receiptPdfBuffer(r);
  return hub.dispatch({
    userId, event: 'app_payment', eventKey: `paid:quick:${orderId}`,
    title: `${label} paid — ${inr(amount)}`,
    body: `${order?.remarks || label} · receipt ${receiptNo} sent to your email.`,
    icon: purpose === 'food' ? '🍲' : purpose === 'ride' ? '🚕' : '🧾', category: 'payment',
    link: purpose === 'food' ? 'food' : purpose === 'ride' ? 'transport' : 'services',
    refType: purpose, refId: order?.refId || orderId, amount,
    meta: { receiptNo, orderId, purpose, refId: order?.refId || null, remarks: order?.remarks || raw?.order_note || null, items: order?.items || null, cashfree: cf, cfOrderId: raw?.cf_order_id || null },
    email: tpl.paymentReceipt(r),
    attachments: [{ name: `Receipt-${receiptNo}.pdf`, content: file }],
    actor: 'app',
  });
}

// Every app checkout is recorded (created → paid/failed) so the office can
// reconcile all transactions, not only the successful ones.
let qoReady = null;
function ensureQuickOrders() {
  if (!qoReady) {
    qoReady = pool.query(`
      CREATE TABLE IF NOT EXISTS quick_orders (
        order_id      VARCHAR(80)     NOT NULL,
        user_id       BIGINT UNSIGNED NOT NULL,
        purpose       VARCHAR(30)     NOT NULL,
        ref_id        VARCHAR(40)     NULL,
        amount        DECIMAL(12,2)   NOT NULL,
        remarks       VARCHAR(250)    NULL,
        items         TEXT            NULL,
        status        VARCHAR(20)     NOT NULL DEFAULT 'created',
        cf_payment_id VARCHAR(60)     NULL,
        bank_ref      VARCHAR(80)     NULL,
        pay_mode      VARCHAR(60)     NULL,
        paid_at       DATETIME        NULL,
        created_at    TIMESTAMP       NOT NULL DEFAULT CURRENT_TIMESTAMP,
        PRIMARY KEY (order_id),
        KEY idx_qo_user (user_id, created_at)
      ) ENGINE=InnoDB`).catch(e => { qoReady = null; throw e; });
  }
  return qoReady;
}
async function recordQuickOrder({ orderId, userId, purpose, refId, amount, remarks, items, kind }) {
  try {
    await ensureQuickOrders();
    await require('../utils/ensureColumns').ensureColumns('quick_orders', { kind: 'VARCHAR(20) NULL' });
    await pool.query(
      'INSERT INTO quick_orders (order_id, user_id, purpose, kind, ref_id, amount, remarks, items) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      [orderId, userId, purpose, kind || null, refId != null ? String(refId) : null, amount, remarks ? String(remarks).slice(0, 250) : null,
       Array.isArray(items) && items.length ? JSON.stringify(items.slice(0, 50)) : null],
    );
  } catch (e) { console.warn('[events] recordQuickOrder', e.message); }
}
async function quickOrder(orderId) {
  try {
    await ensureQuickOrders();
    const [[r]] = await pool.query('SELECT * FROM quick_orders WHERE order_id = ?', [orderId]);
    if (!r) return null;
    let items = null; try { items = r.items ? JSON.parse(r.items) : null; } catch (_) { items = null; }
    return { purpose: r.purpose, refId: r.ref_id, amount: Number(r.amount), remarks: r.remarks, items, status: r.status };
  } catch (_) { return null; }
}
async function markQuickOrder(orderId, status, cf) {
  try {
    await ensureQuickOrders();
    await pool.query(
      `UPDATE quick_orders SET status = ?, cf_payment_id = COALESCE(?, cf_payment_id), bank_ref = COALESCE(?, bank_ref),
         pay_mode = COALESCE(?, pay_mode), paid_at = COALESCE(paid_at, ?) WHERE order_id = ?`,
      [status, cf?.cfPaymentId || null, cf?.bankReference || null, cf ? [cf.mode, cf.instrument].filter(Boolean).join(' · ') : null,
       status === 'paid' ? new Date(cf?.paidAt || Date.now()) : null, orderId],
    );
  } catch (_) { /* best effort */ }
}

// ------------------------------------------------------------- docket uploaded
async function docketUploaded(userId, { title, url, actor }) {
  const m = String(url || '').match(/\/files\/([a-f0-9]{32})\//);
  const f = m ? await fileStore.get(m[1]) : null;
  const [[u]] = await pool.query('SELECT name FROM users WHERE id = ?', [userId]);
  const downloadUrl = m ? `${config.app.publicApiUrl}${String(url).replace(/^https?:\/\/[^/]+/, '')}?dl=1` : url;
  return hub.dispatch({
    userId, event: 'docket_uploaded', eventKey: `docket:${m ? m[1] : url}`,
    title: 'Your booking docket is ready 📄',
    body: `"${title}" has been shared by the office. Tap to open Booking Docket and download it.`,
    icon: '📄', category: 'document', link: 'docket',
    refType: 'docket', refId: m ? m[1] : null,
    meta: { title, url },
    email: tpl.docketUploaded({ name: u?.name, title, downloadUrl }),
    attachments: f
      ? [{ name: f.filename.toLowerCase().endsWith('.pdf') ? f.filename : `${f.filename}.pdf`, content: f.data, contentType: f.mime, path: `/files/${m[1]}/${encodeURIComponent(f.filename)}` }]
      : [],
    actor: actor || 'admin',
  });
}

// ------------------------------------------------------------- site / construction updates
async function siteUpdate({ kind, id, title, description, actor, projectId }) {
  let userIds; let projectName = null;
  if (projectId) {
    const PS = require('../models/ProjectSiteModel');
    userIds = await PS.residentIds(projectId);
    projectName = await PS.projectName(projectId);
    if (!userIds.length) return { skipped: 'no_residents' };
  }
  const where = projectName ? `${projectName}: ` : '';
  const isMedia = kind === 'image' || kind === 'media';
  return hub.broadcast({
    event: 'site_update', eventKey: `site:${projectId || 'all'}:${kind}:${id}`, userIds,
    title: isMedia ? `📸 ${where}${title || 'New photo from the site'}` : `🏗️ ${where}${title || 'New site update'}`,
    body: isMedia ? 'See the latest progress in Site Overview.' : (description || 'See what’s new in Site Overview.'),
    icon: isMedia ? '📸' : '🏗️', category: 'site', link: projectId ? `site:${projectId}` : 'site',
    refType: `site_${kind}`, refId: id, meta: { kind, title, description, projectId: projectId || null, project: projectName }, actor: actor || 'admin',
  });
}

async function constructionUpdate(propertyId, { id, title, description, actor }) {
  const [[o]] = await pool.query('SELECT user_id AS userId FROM user_properties WHERE id = ?', [propertyId]);
  if (!o) return { skipped: 'no_owner' };
  return hub.dispatch({
    userId: o.userId, event: 'construction_update', eventKey: `construction:${id}`,
    title: `🏗️ ${title || 'New construction update'}`, body: description || 'See the latest progress on your property.',
    icon: '🏗️', category: 'construction', link: `construction:${propertyId}`,
    refType: 'construction_update', refId: id, actor: actor || 'admin',
  });
}

// ------------------------------------------------------------- personal reminder set
const REMINDER_ICON = { medicine: '💊', payment: '💳', service: '🧹', darshan: '🛕', booking: '📅', other: '⏰' };
function to12h(t) {
  const [h, m] = String(t || '08:00').split(':').map(Number);
  return `${((h + 11) % 12) + 1}:${String(m || 0).padStart(2, '0')} ${h >= 12 ? 'PM' : 'AM'}`;
}
const DAY_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
function repeatText(repeat, days, date) {
  if (repeat === 'once') return date ? `once on ${date}` : 'once';
  if (repeat === 'weekdays') return 'Mon–Fri';
  if (repeat === 'weekends') return 'Sat & Sun';
  if (repeat === 'custom' && days && days.length && days.length < 7) return `every ${days.map(d => DAY_NAMES[d]).join(', ')}`;
  return 'every day';
}
async function reminderSet(userId, { id, title, note, category, timeLabel, times, repeat, days, date }) {
  const icon = REMINDER_ICON[category] || '⏰';
  const at = (times && times.length ? times : [timeLabel]).map(to12h).join(', ');
  const when = repeatText(repeat, days, date);
  const [[u]] = await pool.query('SELECT name FROM users WHERE id = ?', [userId]);
  const html = tpl.layout({
    preheader: `${title} — ${when} at ${at}`,
    heading: `${icon} Reminder set`,
    intro: `Dear ${String(u?.name || 'Resident').replace(/[<>&]/g, '')}, you have set a reminder in the Yamuna Infra app.`,
    body: tpl.kvTable('', [['Reminder', title], ['Note', note], ['Time', at], ['Repeats', when], ['Type', category]])
      + '<p style="font-size:13px;color:#475569;line-height:1.7">Your phone will ring like an alarm at this time, even if the app is closed. You can remove it any time from Profile → Reminders.</p>',
  });
  return hub.dispatch({
    userId, event: 'reminder_set', eventKey: `reminder:${id}`,
    title: `${icon} Reminder set: ${title}`, body: `Rings ${when} at ${at}${note ? ` · ${note}` : ''}.`,
    icon, category: 'reminder', link: 'reminders', refType: 'reminder', refId: id,
    meta: { title, note, category, times: times || [timeLabel], repeat: when },
    email: { subject: `Reminder set — ${title} at ${at}`, html, text: `Reminder set: ${title}, ${when} at ${at}.` },
  });
}

// ------------------------------------------------------------- due reminders
// 3, 2, 1 days before and on the due date; once more the day after it is
// missed (with the late fee that now applies). eventKey = one per day each.
async function runDueReminders() {
  const today = todayIST();
  const [rows] = await pool.query(
    `SELECT pi.id, pi.property_id AS propertyId, pi.label, pi.amount, pi.due_date AS dueDate,
            DATEDIFF(pi.due_date, ?) AS daysLeft
     FROM property_installments pi
     JOIN user_properties up ON up.id = pi.property_id
     JOIN users u ON u.id = up.user_id
     WHERE pi.is_paid = 0 AND pi.due_date IS NOT NULL AND u.is_active = 1
       AND pi.due_date BETWEEN DATE_SUB(?, INTERVAL 1 DAY) AND DATE_ADD(?, INTERVAL 3 DAY)`,
    [today, today, today],
  );
  let sent = 0;
  for (const r of rows) {
    const res = await dueReminder(r, Number(r.daysLeft), today);
    if (res && res.id) sent += 1;
  }
  return { checked: rows.length, sent, date: today };
}

async function dueReminder(r, daysLeft, today) {
  const ctx = await PaymentPlanModel.getContext(r.propertyId);
  if (!ctx) return null;
  const plan = await PaymentPlanModel.getPlan(r.propertyId);
  const amount = Number(r.amount);
  const lateFee = plan && plan.lateFeeEnabled
    ? (plan.lateFeeType === 'percent' ? Math.round(Number(plan.lateFeeValue) * amount) / 100 : Number(plan.lateFeeValue)) : 0;
  const inst = { label: r.label, amount, dueDate: r.dueDate };
  const due = String(r.dueDate).slice(0, 10);

  if (daysLeft < 0) {
    return hub.dispatch({
      userId: ctx.userId, event: 'payment_overdue', eventKey: `overdue:${r.id}:${due}`,
      title: `Overdue: ${inr(amount)} — ${r.label}`,
      body: lateFee
        ? `This installment was due ${fdate(due)}. Pay now to stop a late fee of ${inr(lateFee)} (${tpl.lateRule(plan)}).`
        : `This installment was due ${fdate(due)}. Please pay as soon as possible.`,
      icon: '⚠️', category: 'payment', link: `payment:${ctx.propertyId}`,
      refType: 'installment', refId: r.id, amount,
      meta: { propertyId: ctx.propertyId, dueDate: due, lateFee, daysLeft },
      email: tpl.dueReminder({ name: ctx.residentName, ctx, inst, daysLeft: 0, plan, lateFeeIfMissed: lateFee }),
    });
  }
  const when = daysLeft === 0 ? 'today' : daysLeft === 1 ? 'tomorrow' : `in ${daysLeft} days`;
  return hub.dispatch({
    userId: ctx.userId, event: 'due_reminder', eventKey: `due:${r.id}:${due}:${today}`,
    title: daysLeft === 0 ? `Due today: ${inr(amount)}` : `${daysLeft} day${daysLeft === 1 ? '' : 's'} left: ${inr(amount)} due ${when}`,
    body: `${r.label} for ${tpl.propName(ctx)} is due ${fdate(due)}.${lateFee ? ` Pay on time to avoid a ${inr(lateFee)} late fee.` : ''}`,
    icon: '⏰', category: 'payment', link: `payment:${ctx.propertyId}`,
    refType: 'installment', refId: r.id, amount,
    meta: { propertyId: ctx.propertyId, dueDate: due, daysLeft, lateFee },
    email: tpl.dueReminder({ name: ctx.residentName, ctx, inst, daysLeft, plan, lateFeeIfMissed: lateFee }),
  });
}

// Runs inside the API process: checks every hour, sends from 9 AM IST.
// eventKeys make repeats harmless (one reminder per installment per day).
function startScheduler() {
  const tick = async () => {
    const hourIST = new Date(Date.now() + 5.5 * 3600 * 1000).getUTCHours();
    if (hourIST < 9) return;
    try {
      const r = await runDueReminders();
      if (r.sent) console.log(`[reminders] ${r.date}: ${r.sent}/${r.checked} reminder(s) sent`);
    } catch (e) { console.warn('[reminders] failed:', e.message); }
  };
  setTimeout(tick, 60 * 1000);
  setInterval(tick, 60 * 60 * 1000);
}

module.exports = {
  accountCreated: safe(accountCreated),
  installmentPaid: safe(installmentPaid),
  quickPaid: safe(quickPaid),
  docketUploaded: safe(docketUploaded),
  siteUpdate: safe(siteUpdate),
  constructionUpdate: safe(constructionUpdate),
  reminderSet: safe(reminderSet),
  buildInstallmentReceipt,
  runDueReminders,
  startScheduler,
  recordQuickOrder,
  markQuickOrder,
  todayIST,
};

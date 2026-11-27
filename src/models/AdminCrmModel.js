// Resident CRM read-models for the admin portal: a per-resident financial and
// activity roll-up (Users & Residents dashboard), a flat installment ledger
// (collections / dues tracking), a full 360° view of one resident, and the
// booking-docket register. Read-only: no schema changes, everything is derived
// from the tables the app and the payment-plan module already write.
const { pool } = require('../config/db');
const PaymentPlanModel = require('./PaymentPlanModel');
const AdminUserModel = require('./AdminUserModel');

// Business dates are Indian dates, whatever timezone the server runs in.
function todayIST() {
  return new Date(Date.now() + 330 * 60000).toISOString().slice(0, 10);
}
function iso(d) { return d ? String(d).slice(0, 10) : null; }
function num(n) { return Number(n || 0); }
function round2(n) { return Math.round(Number(n) * 100) / 100; }
function daysBetween(aStr, bStr) {
  const [ay, am, ad] = String(aStr).slice(0, 10).split('-').map(Number);
  const [by, bm, bd] = String(bStr).slice(0, 10).split('-').map(Number);
  return Math.floor((Date.UTC(ay, am - 1, ad) - Date.UTC(by, bm - 1, bd)) / 86400000);
}
function monthKey(d) { return d ? String(d).slice(0, 7) : null; }

// Swallow "table doesn't exist" so a module that was never migrated on some
// environment can't take the whole CRM page down.
async function safeQuery(sql, params = []) {
  try { const [rows] = await pool.query(sql, params); return rows; } catch (e) {
    if (e && (e.code === 'ER_NO_SUCH_TABLE' || e.code === 'ER_BAD_FIELD_ERROR')) return [];
    throw e;
  }
}

// Late fee that would apply to one unpaid installment today (mirrors
// PaymentPlanModel.getSummary so the CRM and the resident's app agree).
function lateFeeFor(inst, plan, today) {
  if (!plan || !plan.late_fee_enabled || inst.is_paid || !inst.due_date) return 0;
  const value = num(plan.late_fee_value);
  if (value <= 0) return 0;
  const overdueDays = daysBetween(today, inst.due_date);
  if (overdueDays <= num(plan.late_fee_grace_days)) return 0;
  return plan.late_fee_type === 'percent' ? round2((value / 100) * num(inst.amount)) : round2(value);
}

const ACTIVITY_SOURCES = [
  ['service', 'service_bookings', 'created_at'],
  ['meal', 'meal_orders', 'created_at'],
  ['food', 'food_orders', 'created_at'],
  ['appointment', 'healthcare_appointments', 'created_at'],
  ['medicine', 'medicine_orders', 'created_at'],
  ['mobility', 'mobility_bookings', 'created_at'],
  ['wellness', 'wellness_bookings', 'created_at'],
  ['amenity', 'amenity_bookings', 'created_at'],
  ['darshan', 'darshan_bookings', 'created_at'],
  ['ride', 'rides', 'created_at'],
  ['visitor', 'visitor_passes', 'created_at'],
  ['sos', 'sos_requests', 'created_at'],
];

const AdminCrmModel = {
  // ---------------------------------------------------------------------------
  // Overview: one enriched row per resident + the flat installment ledger.
  // The UI filters/aggregates client-side so every stat reflects the filters.
  // ---------------------------------------------------------------------------
  async overview() {
    const today = todayIST();
    const thisMonth = today.slice(0, 7);

    const [users, props, plans, insts, docs, contacts, rewards, redemptions] = await Promise.all([
      safeQuery(`SELECT u.id, u.name, u.mobile, u.email, u.profile_photo AS profilePhoto, u.is_active AS isActive,
                        u.created_source AS createdSource, u.kyc_status AS kycStatus, u.created_at AS createdAt,
                        u.admin_notes AS adminNotes, p.city, p.state
                   FROM users u LEFT JOIN user_profiles p ON p.user_id = u.id`),
      safeQuery(`SELECT id, user_id AS userId, label, project_name AS projectName, tower, flat_no AS flatNo,
                        property_type AS propertyType, area_sqft AS areaSqft, work_status AS workStatus,
                        work_percent AS workPercent, created_at AS createdAt
                   FROM user_properties`),
      safeQuery(`SELECT * FROM property_payment_plans`),
      safeQuery(`SELECT id, property_id, seq, label, amount, due_date, is_paid, paid_at, paid_amount, method, source, txn_id, recorded_by
                   FROM property_installments ORDER BY due_date ASC, seq ASC`),
      safeQuery(`SELECT user_id AS userId, COUNT(*) AS n, MAX(created_at) AS latest
                   FROM user_documents WHERE kind = 'booking_docket' GROUP BY user_id`),
      safeQuery(`SELECT user_id AS userId, COUNT(*) AS n FROM emergency_contacts GROUP BY user_id`),
      safeQuery(`SELECT user_id AS userId, points FROM reward_accounts`),
      safeQuery(`SELECT user_id AS userId, COUNT(*) AS n FROM reward_redemptions GROUP BY user_id`),
    ]);

    // Activity counts per resident across every booking/order module.
    const activityRows = await Promise.all(ACTIVITY_SOURCES.map(([kind, table, col]) =>
      safeQuery(`SELECT user_id AS userId, COUNT(*) AS n, MAX(${col}) AS latest,
                        SUM(CASE WHEN ${col} >= CURDATE() - INTERVAL 30 DAY THEN 1 ELSE 0 END) AS recent
                   FROM ${table} GROUP BY user_id`).then(rows => rows.map(r => ({ ...r, kind })))));
    const openSos = await safeQuery(`SELECT user_id AS userId, COUNT(*) AS n FROM sos_requests
                                      WHERE status IN ('active','dispatched') GROUP BY user_id`);

    const by = (rows, key = 'userId') => rows.reduce((m, r) => { m.set(String(r[key]), r); return m; }, new Map());
    const docsBy = by(docs);
    const contactsBy = by(contacts);
    const rewardsBy = by(rewards);
    const redBy = by(redemptions);
    const openSosBy = by(openSos);
    const planBy = new Map(plans.map(p => [String(p.property_id), p]));
    const propsByUser = new Map();
    const propById = new Map();
    for (const p of props) {
      propById.set(String(p.id), p);
      if (!propsByUser.has(String(p.userId))) propsByUser.set(String(p.userId), []);
      propsByUser.get(String(p.userId)).push(p);
    }
    const activityBy = new Map();
    for (const list of activityRows) {
      for (const r of list) {
        const k = String(r.userId);
        if (!activityBy.has(k)) activityBy.set(k, { total: 0, recent: 0, latest: null, byKind: {} });
        const a = activityBy.get(k);
        a.total += num(r.n); a.recent += num(r.recent);
        a.byKind[r.kind] = num(r.n);
        if (r.latest && (!a.latest || r.latest > a.latest)) a.latest = r.latest;
      }
    }
    const userById = new Map(users.map(u => [String(u.id), u]));

    // Flat installment ledger with status + who it belongs to.
    const installments = [];
    const instByProp = new Map();
    for (const i of insts) {
      const prop = propById.get(String(i.property_id));
      if (!prop) continue;
      const user = userById.get(String(prop.userId));
      const plan = planBy.get(String(i.property_id));
      const due = iso(i.due_date);
      const paidAt = iso(i.paid_at);
      let status = 'upcoming';
      if (i.is_paid) status = 'paid';
      else if (due && due < today) status = 'overdue';
      else if (due && daysBetween(due, today) <= 7) status = 'due_soon';
      const row = {
        id: i.id,
        propertyId: i.property_id,
        userId: prop.userId,
        residentName: user?.name || null,
        residentMobile: user?.mobile || null,
        residentEmail: user?.email || null,
        property: [prop.label || prop.propertyType || 'Property', prop.flatNo].filter(Boolean).join(' · '),
        projectName: prop.projectName,
        tower: prop.tower,
        seq: i.seq,
        label: i.label,
        isDownpayment: Number(i.seq) === 0,
        amount: num(i.amount),
        dueDate: due,
        isPaid: !!i.is_paid,
        paidAt,
        paidAmount: i.paid_amount != null ? num(i.paid_amount) : null,
        method: i.method,
        source: i.source,
        txnId: i.txn_id,
        recordedBy: i.recorded_by,
        status,
        overdueDays: status === 'overdue' ? daysBetween(today, due) : 0,
        daysToDue: !i.is_paid && due ? daysBetween(due, today) : null,
        lateFee: lateFeeFor(i, plan, today),
      };
      installments.push(row);
      if (!instByProp.has(String(i.property_id))) instByProp.set(String(i.property_id), []);
      instByProp.get(String(i.property_id)).push(row);
    }

    const residents = users.map(u => {
      const k = String(u.id);
      const myProps = propsByUser.get(k) || [];
      let agreementTotal = 0; let downpaymentTotal = 0; let planCount = 0;
      const mine = [];
      for (const p of myProps) {
        const plan = planBy.get(String(p.id));
        if (plan) { planCount += 1; agreementTotal += num(plan.total_amount); downpaymentTotal += num(plan.downpayment); }
        mine.push(...(instByProp.get(String(p.id)) || []));
      }
      const paid = mine.filter(i => i.isPaid);
      const unpaid = mine.filter(i => !i.isPaid);
      const overdue = unpaid.filter(i => i.status === 'overdue');
      const paidTotal = round2(paid.reduce((s, i) => s + (i.paidAmount ?? i.amount), 0));
      // Without a plan row, the schedule itself is the agreement.
      if (!planCount && mine.length) agreementTotal = mine.reduce((s, i) => s + i.amount, 0);
      const outstanding = round2(unpaid.reduce((s, i) => s + i.amount, 0));
      const next = unpaid.filter(i => i.dueDate).sort((a, b) => (a.dueDate < b.dueDate ? -1 : 1))[0] || null;
      const nextUpcoming = unpaid.filter(i => i.dueDate && i.dueDate >= today).sort((a, b) => (a.dueDate < b.dueDate ? -1 : 1))[0] || null;
      const lastPaid = paid.filter(i => i.paidAt).sort((a, b) => (a.paidAt < b.paidAt ? 1 : -1))[0] || null;
      const dueThisMonth = unpaid.filter(i => monthKey(i.dueDate) === thisMonth);
      const paidThisMonth = paid.filter(i => monthKey(i.paidAt) === thisMonth);
      const lateFees = round2(unpaid.reduce((s, i) => s + i.lateFee, 0));
      const act = activityBy.get(k) || { total: 0, recent: 0, latest: null, byKind: {} };

      let paymentStatus = 'no_plan';
      if (mine.length) {
        if (!unpaid.length) paymentStatus = 'completed';
        else if (overdue.length) paymentStatus = 'overdue';
        else if (nextUpcoming && nextUpcoming.daysToDue <= 7) paymentStatus = 'due_soon';
        else paymentStatus = 'on_track';
      }
      const lastActivityAt = [act.latest, lastPaid?.paidAt, docsBy.get(k)?.latest].filter(Boolean).sort().pop() || null;

      return {
        id: u.id,
        name: u.name,
        mobile: u.mobile,
        email: u.email,
        profilePhoto: u.profilePhoto,
        isActive: !!u.isActive,
        createdSource: u.createdSource,
        kycStatus: u.kycStatus,
        createdAt: u.createdAt,
        city: u.city,
        state: u.state,
        hasNotes: !!(u.adminNotes && String(u.adminNotes).trim()),
        propertyCount: myProps.length,
        projects: [...new Set(myProps.map(p => p.projectName).filter(Boolean))],
        towers: [...new Set(myProps.map(p => p.tower).filter(Boolean))],
        propertyTypes: [...new Set(myProps.map(p => p.propertyType).filter(Boolean))],
        units: myProps.map(p => [p.label, p.flatNo].filter(Boolean).join(' · ')).filter(Boolean),
        constructionPct: myProps.length ? Math.round(myProps.reduce((s, p) => s + (p.workStatus === 'completed' ? 100 : num(p.workPercent)), 0) / myProps.length) : null,
        planCount,
        agreementTotal: round2(agreementTotal),
        downpaymentTotal: round2(downpaymentTotal),
        paidTotal,
        outstanding,
        progressPct: agreementTotal > 0 ? Math.min(100, Math.round((paidTotal / agreementTotal) * 100)) : 0,
        installmentCount: mine.filter(i => !i.isDownpayment).length,
        paidCount: paid.filter(i => !i.isDownpayment).length,
        pendingCount: unpaid.length,
        overdueCount: overdue.length,
        overdueAmount: round2(overdue.reduce((s, i) => s + i.amount, 0)),
        maxOverdueDays: overdue.reduce((m, i) => Math.max(m, i.overdueDays), 0),
        lateFees,
        nextDueDate: next?.dueDate || null,
        nextDueAmount: next?.amount ?? null,
        nextDueLabel: next?.label || null,
        nextUpcomingDate: nextUpcoming?.dueDate || null,
        daysToNextDue: nextUpcoming ? nextUpcoming.daysToDue : null,
        dueThisMonthAmount: round2(dueThisMonth.reduce((s, i) => s + i.amount, 0)),
        dueThisMonthCount: dueThisMonth.length,
        paidThisMonthAmount: round2(paidThisMonth.reduce((s, i) => s + (i.paidAmount ?? i.amount), 0)),
        lastPaidAt: lastPaid?.paidAt || null,
        lastPaidAmount: lastPaid ? (lastPaid.paidAmount ?? lastPaid.amount) : null,
        lastPaidMethod: lastPaid?.method || null,
        paymentStatus,
        docketCount: num(docsBy.get(k)?.n),
        lastDocketAt: docsBy.get(k)?.latest || null,
        emergencyContacts: num(contactsBy.get(k)?.n),
        rewardPoints: rewardsBy.get(k) ? num(rewardsBy.get(k).points) : 0,
        redemptions: num(redBy.get(k)?.n),
        bookingCount: act.total - num(act.byKind.sos),
        recentBookings: act.recent,
        activityByKind: act.byKind,
        sosCount: num(act.byKind.sos),
        openSos: num(openSosBy.get(k)?.n),
        lastActivityAt,
      };
    });

    return { today, residents, installments };
  },

  // ---------------------------------------------------------------------------
  // 360° view of one resident.
  // ---------------------------------------------------------------------------
  async resident360(userId) {
    const user = await AdminUserModel.getById(userId);
    if (!user) return null;
    const today = todayIST();

    const properties = [];
    for (const p of user.properties || []) {
      const s = await PaymentPlanModel.getSummary(p.id);
      properties.push({
        ...p,
        plan: s.plan,
        installments: s.installments,
        totals: {
          agreement: s.totalAgreementValue, paid: s.totalPaid, outstanding: s.outstanding,
          installmentOutstanding: s.installmentOutstanding, lateCharges: s.lateCharges,
          totalPayable: s.totalPayable, pendingCount: s.pendingCount, progressPct: s.progressPct,
          overdueCount: s.overdue.length, overdueAmount: round2(s.overdue.reduce((a, i) => a + i.amount, 0)),
          paidCount: s.paid.length, nextDue: s.nextDue,
        },
      });
    }

    const [docs, activity, reward, redemptions, sos, notifications, chats, orders] = await Promise.all([
      safeQuery(`SELECT id, title, file_url AS url, kind, created_at AS createdAt FROM user_documents
                  WHERE user_id = ? ORDER BY created_at DESC`, [userId]),
      AdminUserModel.activity(userId).catch(() => []),
      safeQuery(`SELECT points FROM reward_accounts WHERE user_id = ? LIMIT 1`, [userId]),
      safeQuery(`SELECT id, offer_title AS title, points_spent AS points, status, created_at AS createdAt
                   FROM reward_redemptions WHERE user_id = ? ORDER BY created_at DESC LIMIT 50`, [userId]),
      safeQuery(`SELECT id, request_code AS code, status, notes, created_at AS createdAt
                   FROM sos_requests WHERE user_id = ? ORDER BY created_at DESC LIMIT 50`, [userId]),
      safeQuery(`SELECT COUNT(*) AS total, SUM(read_at IS NULL) AS unread FROM notifications WHERE user_id = ?`, [userId]),
      safeQuery(`SELECT COUNT(*) AS n, MAX(created_at) AS latest FROM ai_messages WHERE user_id = ? AND role = 'user'`, [userId]),
      safeQuery(`SELECT COALESCE(SUM(total),0) AS spend, COUNT(*) AS n FROM food_orders WHERE user_id = ? AND status <> 'cancelled'`, [userId]),
    ]);

    // Unified money timeline: every paid installment (receipt/voucher) and
    // every scheduled due, newest first.
    const ledger = [];
    for (const p of properties) {
      const unit = [p.label || p.propertyType || 'Property', p.flatNo].filter(Boolean).join(' · ');
      for (const i of p.installments) {
        ledger.push({
          id: i.id, propertyId: p.id, property: unit, label: i.label, amount: i.amount,
          dueDate: i.dueDate, status: i.status, isPaid: i.isPaid, paidAt: i.paidAt,
          paidAmount: i.paidAmount, method: i.method, source: i.source, txnId: i.txnId,
          receiptNo: i.isPaid ? (i.txnId || `INST-${i.id}`) : null,
          lateFee: i.lateFee || 0,
          overdueDays: i.status === 'overdue' && i.dueDate ? daysBetween(today, i.dueDate) : 0,
        });
      }
    }

    const all = ledger;
    const paid = all.filter(i => i.isPaid);
    const unpaid = all.filter(i => !i.isPaid);
    const byMethod = {};
    for (const i of paid) { const m = i.method || 'Cash'; byMethod[m] = round2((byMethod[m] || 0) + (i.paidAmount ?? i.amount)); }
    const monthly = {};
    for (const i of paid) { const m = monthKey(i.paidAt); if (m) monthly[m] = round2((monthly[m] || 0) + (i.paidAmount ?? i.amount)); }
    const forecast = {};
    for (const i of unpaid) { const m = monthKey(i.dueDate); if (m) forecast[m] = round2((forecast[m] || 0) + i.amount); }
    const onTimePaid = paid.filter(i => i.dueDate && i.paidAt && i.paidAt <= i.dueDate).length;
    const lateCounted = paid.filter(i => i.dueDate && i.paidAt).length;

    const agreement = properties.reduce((s, p) => s + num(p.totals.agreement), 0);
    const paidTotal = properties.reduce((s, p) => s + num(p.totals.paid), 0);
    const outstanding = properties.reduce((s, p) => s + num(p.totals.outstanding), 0);
    const nextDue = unpaid.filter(i => i.dueDate).sort((a, b) => (a.dueDate < b.dueDate ? -1 : 1))[0] || null;

    const summary = {
      agreement: round2(agreement),
      paid: round2(paidTotal),
      outstanding: round2(outstanding),
      downpayment: round2(properties.reduce((s, p) => s + num(p.plan?.downpayment), 0)),
      progressPct: agreement > 0 ? Math.min(100, Math.round((paidTotal / agreement) * 100)) : 0,
      lateCharges: round2(properties.reduce((s, p) => s + num(p.totals.lateCharges), 0)),
      totalInstallments: all.filter(i => i.label !== 'Down payment').length,
      paidInstallments: paid.filter(i => i.label !== 'Down payment').length,
      pendingInstallments: unpaid.length,
      overdueCount: unpaid.filter(i => i.status === 'overdue').length,
      overdueAmount: round2(unpaid.filter(i => i.status === 'overdue').reduce((s, i) => s + i.amount, 0)),
      maxOverdueDays: unpaid.reduce((m, i) => Math.max(m, i.overdueDays || 0), 0),
      nextDue,
      dueThisMonth: round2(unpaid.filter(i => monthKey(i.dueDate) === today.slice(0, 7)).reduce((s, i) => s + i.amount, 0)),
      lastPayment: paid.filter(i => i.paidAt).sort((a, b) => (a.paidAt < b.paidAt ? 1 : -1))[0] || null,
      onTimeRate: lateCounted ? Math.round((onTimePaid / lateCounted) * 100) : null,
      planEndDate: properties.map(p => p.plan?.endDate).filter(Boolean).sort().pop() || null,
      byMethod,
      monthlyCollections: Object.entries(monthly).sort().map(([month, amount]) => ({ month, amount })),
      forecast: Object.entries(forecast).sort().slice(0, 12).map(([month, amount]) => ({ month, amount })),
    };

    const activityByKind = {};
    for (const a of activity) activityByKind[a.kind] = (activityByKind[a.kind] || 0) + 1;

    // A single chronological story of the resident.
    const timeline = [
      { at: user.createdAt, type: 'account', title: `Account created (${user.createdSource || 'admin'})` },
      ...docs.map(d => ({ at: d.createdAt, type: 'docket', title: `Docket uploaded: ${d.title}` })),
      ...paid.map(i => ({ at: i.paidAt, type: 'payment', title: `Paid ${i.label} — ₹${Number(i.paidAmount ?? i.amount).toLocaleString('en-IN')} (${i.method || 'Cash'})`, property: i.property })),
      ...activity.map(a => ({ at: a.createdAt, type: a.kind, title: `${a.kind}: ${a.label || ''}`.trim(), status: a.status })),
      ...redemptions.map(r => ({ at: r.createdAt, type: 'reward', title: `Redeemed ${r.title} (${r.points} pts)`, status: r.status })),
    ].filter(e => e.at).sort((a, b) => (String(a.at) < String(b.at) ? 1 : -1)).slice(0, 150);

    return {
      today,
      user,
      properties,
      summary,
      ledger: ledger.sort((a, b) => ((a.dueDate || '') < (b.dueDate || '') ? -1 : 1)),
      documents: docs,
      activity,
      activityByKind,
      rewards: { points: reward[0] ? num(reward[0].points) : 0, redemptions },
      sos,
      notifications: { total: num(notifications[0]?.total), unread: num(notifications[0]?.unread) },
      ai: { questions: num(chats[0]?.n), lastAt: chats[0]?.latest || null },
      foodSpend: num(orders[0]?.spend),
      timeline,
    };
  },

  // ---------------------------------------------------------------------------
  // Property booking book + payments: one row per booked property (who, which
  // flat/floor, plan terms, first/last payment, dues, docket) plus the flat
  // installment ledger, online payment attempts, and agent bookings that have
  // not been converted into a resident property yet.
  // ---------------------------------------------------------------------------
  async propertyBook() {
    const base = await this.overview();
    const today = base.today;
    const [props, plans, orders, agentBookings, docs] = await Promise.all([
      safeQuery(`SELECT up.id, up.user_id AS userId, up.label, up.project_name AS projectName, up.tower, up.flat_no AS flatNo,
                        up.floor, up.area_sqft AS areaSqft, up.property_type AS propertyType, up.city, up.state,
                        up.work_status AS workStatus, up.work_percent AS workPercent, up.work_target_date AS workTargetDate,
                        up.notes, up.created_at AS createdAt,
                        u.name AS residentName, u.mobile AS residentMobile, u.email AS residentEmail, u.is_active AS isActive
                   FROM user_properties up JOIN users u ON u.id = up.user_id`),
      safeQuery(`SELECT * FROM property_payment_plans`),
      safeQuery(`SELECT o.id, o.property_id AS propertyId, o.installment_id AS installmentId, o.user_id AS userId, o.order_id AS orderId,
                        o.amount, o.status, o.paid_at AS paidAt, o.created_at AS createdAt, u.name AS residentName, u.mobile AS residentMobile,
                        pi.label AS installmentLabel
                   FROM property_payment_orders o LEFT JOIN users u ON u.id = o.user_id
                   LEFT JOIN property_installments pi ON pi.id = o.installment_id
                  ORDER BY o.created_at DESC`),
      safeQuery(`SELECT b.id, b.agent_id AS agentId, a.name AS agentName, b.buyer_name AS buyerName, b.buyer_phone AS buyerPhone,
                        b.buyer_email AS buyerEmail, b.deal_value AS dealValue, b.booking_amount AS bookingAmount, b.status,
                        b.linked_user_id AS linkedUserId, b.linked_property_id AS linkedPropertyId, b.created_at AS createdAt,
                        b.approved_at AS approvedAt, un.unit_no AS unitNo, un.floor AS unitFloor, un.unit_type AS unitType,
                        un.area_sqft AS unitArea, p.name AS projectName
                   FROM agent_bookings b LEFT JOIN agents a ON a.id = b.agent_id
                   LEFT JOIN units un ON un.id = b.unit_id LEFT JOIN agent_projects p ON p.id = b.project_id
                  ORDER BY b.created_at DESC`),
      safeQuery(`SELECT user_id AS userId, COUNT(*) AS n, MAX(created_at) AS latest FROM user_documents
                  WHERE kind = 'booking_docket' GROUP BY user_id`),
    ]);
    const planBy = new Map(plans.map(p => [String(p.property_id), p]));
    const agentByProp = new Map(agentBookings.filter(b => b.linkedPropertyId).map(b => [String(b.linkedPropertyId), b]));
    const docsBy = new Map(docs.map(d => [String(d.userId), d]));
    const instBy = new Map();
    for (const i of base.installments) {
      const k = String(i.propertyId);
      if (!instBy.has(k)) instBy.set(k, []);
      instBy.get(k).push(i);
    }
    const ordersBy = new Map();
    for (const o of orders) {
      const k = String(o.propertyId);
      ordersBy.set(k, (ordersBy.get(k) || 0) + 1);
    }

    const properties = props.map(p => {
      const plan = planBy.get(String(p.id));
      const list = instBy.get(String(p.id)) || [];
      const paid = list.filter(i => i.isPaid);
      const unpaid = list.filter(i => !i.isPaid);
      const overdue = unpaid.filter(i => i.status === 'overdue');
      const byPaidAt = paid.filter(i => i.paidAt).sort((a, b) => (a.paidAt < b.paidAt ? -1 : 1));
      const firstInstallmentPaid = byPaidAt.find(i => !i.isDownpayment) || null;
      const next = unpaid.filter(i => i.dueDate).sort((a, b) => (a.dueDate < b.dueDate ? -1 : 1))[0] || null;
      const agreement = plan ? num(plan.total_amount) : list.reduce((s, i) => s + i.amount, 0);
      const paidTotal = round2(paid.reduce((s, i) => s + (i.paidAmount ?? i.amount), 0));
      const count = plan ? num(plan.installment_count) : list.filter(i => !i.isDownpayment).length;
      const gap = plan ? (num(plan.gap_months) || 1) : 1;
      const ag = agentByProp.get(String(p.id)) || (/agent booking #(\d+)/i.test(p.notes || '') ? agentBookings.find(b => String(b.id) === (p.notes.match(/agent booking #(\d+)/i) || [])[1]) : null);
      let status = 'no_plan';
      if (list.length) {
        if (!unpaid.length) status = 'completed';
        else if (overdue.length) status = 'overdue';
        else if (next && next.daysToDue != null && next.daysToDue <= 7) status = 'due_soon';
        else status = 'on_track';
      }
      return {
        id: p.id,
        userId: p.userId,
        residentName: p.residentName,
        residentMobile: p.residentMobile,
        residentEmail: p.residentEmail,
        residentActive: !!p.isActive,
        label: p.label,
        projectName: p.projectName,
        tower: p.tower,
        flatNo: p.flatNo,
        floor: p.floor,
        areaSqft: p.areaSqft != null ? num(p.areaSqft) : null,
        propertyType: p.propertyType,
        city: p.city,
        bookedAt: iso(plan?.start_date) || iso(ag?.approvedAt) || iso(p.createdAt),
        createdAt: p.createdAt,
        source: ag ? 'agent' : 'admin',
        agentName: ag?.agentName || null,
        agentBookingId: ag?.id || null,
        dealValue: ag ? num(ag.dealValue) : null,
        hasPlan: !!plan || list.length > 0,
        agreement: round2(agreement),
        downpayment: plan ? num(plan.downpayment) : round2(list.filter(i => i.isDownpayment).reduce((s, i) => s + i.amount, 0)),
        // The generated schedule is the truth (the plan row can be stale after edits).
        installmentAmount: list.find(i => !i.isDownpayment)?.amount ?? (plan ? num(plan.installment_amount) : null),
        installmentCount: list.length ? list.filter(i => !i.isDownpayment).length : count,
        frequency: plan?.frequency || null,
        gapMonths: gap,
        tenureMonths: (list.length ? list.filter(i => !i.isDownpayment).length : count) * gap || null,
        firstDueDate: iso(plan?.first_due_date) || (list.find(i => !i.isDownpayment)?.dueDate ?? null),
        endDate: iso(plan?.end_date) || (list.length ? list[list.length - 1].dueDate : null),
        lateFeeEnabled: !!plan?.late_fee_enabled,
        firstPaymentAt: byPaidAt[0]?.paidAt || null,
        firstInstallmentPaidAt: firstInstallmentPaid?.paidAt || null,
        lastPaymentAt: byPaidAt.length ? byPaidAt[byPaidAt.length - 1].paidAt : null,
        lastPaymentAmount: byPaidAt.length ? (byPaidAt[byPaidAt.length - 1].paidAmount ?? byPaidAt[byPaidAt.length - 1].amount) : null,
        lastPaymentMethod: byPaidAt.length ? (byPaidAt[byPaidAt.length - 1].method || 'Cash') : null,
        paid: paidTotal,
        outstanding: round2(unpaid.reduce((s, i) => s + i.amount, 0)),
        progressPct: agreement > 0 ? Math.min(100, Math.round((paidTotal / agreement) * 100)) : 0,
        paidCount: paid.filter(i => !i.isDownpayment).length,
        pendingCount: unpaid.length,
        overdueCount: overdue.length,
        overdueAmount: round2(overdue.reduce((s, i) => s + i.amount, 0)),
        maxOverdueDays: overdue.reduce((m, i) => Math.max(m, i.overdueDays), 0),
        lateFees: round2(unpaid.reduce((s, i) => s + i.lateFee, 0)),
        nextDueDate: next?.dueDate || null,
        nextDueAmount: next?.amount ?? null,
        status,
        docketCount: num(docsBy.get(String(p.userId))?.n),
        workStatus: p.workStatus,
        workPercent: p.workStatus === 'completed' ? 100 : num(p.workPercent),
        onlineAttempts: ordersBy.get(String(p.id)) || 0,
      };
    });

    // Agent bookings with no resident property yet — the sales pipeline end.
    const pendingAgentBookings = agentBookings.filter(b => !b.linkedPropertyId).map(b => ({
      id: b.id, agentName: b.agentName, buyerName: b.buyerName, buyerPhone: b.buyerPhone, buyerEmail: b.buyerEmail,
      projectName: b.projectName, unitNo: b.unitNo, floor: b.unitFloor, unitType: b.unitType, areaSqft: b.unitArea != null ? num(b.unitArea) : null,
      dealValue: num(b.dealValue), bookingAmount: num(b.bookingAmount), status: b.status, createdAt: b.createdAt, approvedAt: b.approvedAt,
    }));

    return {
      today,
      properties,
      installments: base.installments,
      orders: orders.map(o => ({ ...o, amount: num(o.amount) })),
      pendingAgentBookings,
    };
  },

  // ---------------------------------------------------------------------------
  // Booking-docket register: every document + every resident's coverage.
  // ---------------------------------------------------------------------------
  async dockets() {
    const [documents, residents] = await Promise.all([
      safeQuery(`SELECT d.id, d.user_id AS userId, d.title, d.file_url AS url, d.kind, d.created_at AS createdAt,
                        u.name AS residentName, u.email AS residentEmail, u.mobile AS residentMobile, u.is_active AS isActive
                   FROM user_documents d JOIN users u ON u.id = d.user_id
                  ORDER BY d.created_at DESC, d.id DESC`),
      safeQuery(`SELECT u.id, u.name, u.email, u.mobile, u.is_active AS isActive, u.created_at AS createdAt,
                        u.created_source AS createdSource,
                        (SELECT COUNT(*) FROM user_documents d WHERE d.user_id = u.id AND d.kind = 'booking_docket') AS docketCount,
                        (SELECT COUNT(*) FROM user_documents d WHERE d.user_id = u.id) AS documentCount,
                        (SELECT MAX(created_at) FROM user_documents d WHERE d.user_id = u.id) AS lastUploadAt,
                        (SELECT MIN(created_at) FROM user_documents d WHERE d.user_id = u.id) AS firstUploadAt,
                        (SELECT COUNT(*) FROM user_properties p WHERE p.user_id = u.id) AS propertyCount,
                        (SELECT GROUP_CONCAT(DISTINCT p.project_name SEPARATOR ', ') FROM user_properties p WHERE p.user_id = u.id) AS projects,
                        (SELECT GROUP_CONCAT(DISTINCT p.tower SEPARATOR ', ') FROM user_properties p WHERE p.user_id = u.id) AS towers
                   FROM users u ORDER BY u.name ASC, u.id ASC`),
    ]);
    return {
      today: todayIST(),
      documents: documents.map(d => ({
        ...d,
        isActive: !!d.isActive,
        fileType: /\.pdf(\?|$)/i.test(d.url || '') ? 'pdf' : /\.(png|jpe?g|webp|gif)(\?|$)/i.test(d.url || '') ? 'image' : 'other',
        storage: /\/uploads\/documents\//.test(d.url || '') ? 'server' : /cloudinary/.test(d.url || '') ? 'cloudinary' : 'external',
      })),
      residents: residents.map(r => ({
        ...r,
        isActive: !!r.isActive,
        docketCount: num(r.docketCount),
        documentCount: num(r.documentCount),
        propertyCount: num(r.propertyCount),
      })),
    };
  },
};

module.exports = AdminCrmModel;

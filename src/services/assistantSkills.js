// Assistant "skills": understand what the resident is asking for (any
// language — English, Hindi, Hinglish, casual/slang) and fetch THEIR data as
// rich cards the app renders inside the chat (tables, lists, download and
// book buttons), plus a text summary the LLM uses to write the reply.
//
// Only ever runs for req.user.sub (the signed-in resident).
const { pool } = require('../config/db');
const PaymentPlanModel = require('../models/PaymentPlanModel');
const guide = require('./appGuide');

const inr = n => '₹' + Number(n || 0).toLocaleString('en-IN', { maximumFractionDigits: 2 });
const d10 = v => (v ? String(v).slice(0, 10) : null);
const fmt = v => {
  if (!v) return '—';
  const d = new Date(`${String(v).slice(0, 10)}T00:00:00Z`);
  return isNaN(d) ? String(v) : d.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'UTC' });
};
const todayIST = () => new Date(Date.now() + 5.5 * 3600 * 1000).toISOString().slice(0, 10);
const addDays = (iso, n) => { const d = new Date(`${iso}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const daysBetween = (a, b) => Math.round((new Date(`${a}T00:00:00Z`) - new Date(`${b}T00:00:00Z`)) / 86400000);
const norm = s => ` ${String(s || '').toLowerCase().replace(/[?!.,;:'"]/g, ' ').replace(/\s+/g, ' ')} `;
const has = (q, words) => words.some(w => q.includes(w));

// ---------------------------------------------------------------- intents
const KW = {
  next_due: ['next due', 'next installment', 'next kist', 'agli kist', 'agla kist', 'agli emi', 'next emi', 'agla payment', 'next payment', 'kab dena', 'kab bharna', 'kab pay', 'due date', 'upcoming payment', 'अगली किस्त', 'अगला भुगतान', 'कब देना'],
  plan: ['kitni kist', 'kitne kist', 'kitni installment', 'total installment', 'how many installment', 'installments', 'kistein', 'kiste', 'emi kitni', 'kitne emi', 'last installment', 'last kist', 'aakhri kist', 'akhri kist', 'first installment', 'pehli kist', 'start kab', 'kab start', 'shuru kab', 'kab shuru', 'payment plan', 'plan kya', 'schedule', 'kitne mahine', 'tenure', 'कितनी किस्त', 'आखिरी किस्त', 'पहली किस्त', 'शुरू'],
  property: ['my property', 'meri property', 'mera property', 'property overview', 'property details', 'property ka', 'mera flat', 'meri flat', 'mera ghar', 'mera plot', 'my flat', 'my unit', 'unit details', 'overview', 'kitna paid', 'kitna diya', 'agreement value', 'total price', 'meri sampatti', 'मेरी प्रॉपर्टी', 'मेरा फ्लैट', 'मेरा घर', 'संपत्ति'],
  pending: ['pending', 'baaki', 'baki', 'bakaya', 'outstanding', 'overdue', 'late fee', 'penalty', 'kitna dena', 'kitna paisa', 'kitna bacha', 'remaining', 'due amount', 'kitna due', 'बाकी', 'बकाया', 'देर'],
  dockets: ['docket', 'doket', 'docet', 'document', 'agreement', 'kagaz', 'kaagaz', 'papers', 'allotment letter', 'डॉकेट', 'दस्तावेज़', 'कागज'],
  transactions: ['transaction', 'transection', 'transcation', 'txn', 'payment history', 'paid kab', 'kab pay kiya', 'kab bhara', 'receipt', 'reciept', 'voucher', 'vaucher', 'rasid', 'raseed', 'us din', 'uss din', 'lenden', 'len den', 'लेन-देन', 'रसीद', 'वाउचर', 'भुगतान इतिहास'],
  bookings: ['my booking', 'meri booking', 'mera booking', 'meri bookings', 'my bookings', 'booking status', 'booked', 'bookings', 'order status', 'mera order', 'mere order', 'meri appointment', 'my appointment', 'मेरी बुकिंग'],
};
const BOOK_VERB = ['book', 'booking', 'chahiye', 'chaiye', 'chahie', 'bulao', 'bula do', 'bulana', 'karwana', 'krwana', 'karwa do', 'appointment', 'lagwana', 'mangwana', 'mangao', 'order', 'need', 'want', 'reserve', 'dikhao', 'list', 'बुक', 'चाहिए', 'बुलाओ', 'मंगवाना'];
const TARGETS = {
  doctor: ['doctor', 'daktar', 'docter', 'physician', 'clinic', 'checkup', 'consult', 'bimar', 'tabiyat', 'bukhar', 'fever', 'डॉक्टर'],
  maintenance: ['plumber', 'electrician', 'bijli wala', 'nal ', 'leak', 'carpenter', 'mistri', 'ac repair', 'ac service', 'painter', 'paint', 'pest', 'ro service', 'water purifier', 'maintenance', 'repair', 'मरम्मत', 'प्लंबर', 'बिजली'],
  cleaning: ['cleaning', 'safai', 'saaf', 'jhadu', 'pocha', 'सफाई'],
  cook: ['cook', 'rasoiya', 'maharaj', 'khana banane', 'bawarchi', 'रसोइया'],
  housekeeping: ['maid', 'kaamwali', 'kamwali', 'bai ', 'housekeeping', 'domestic help', 'naukrani'],
  attendant: ['attendant', 'caretaker', 'nurse', 'care taker'],
  wellness: ['massage', 'malish', 'maalish', 'spa', 'yoga', 'therapy', 'ayurveda', 'panchakarma', 'मालिश', 'योग'],
  mobility: ['wheelchair', 'walker', 'crutch', 'commode', 'hospital bed', 'mobility', 'व्हीलचेयर'],
  food: ['food', 'khana mangwa', 'khana order', 'menu', 'nashta', 'tiffin', 'thali', 'खाना'],
  cab: ['cab', 'taxi', 'auto ', 'ride', 'gaadi', 'gadi', 'कैब', 'टैक्सी'],
};
const SERVICE_TRADES = { plumber: ['plumber', 'nal ', 'leak', 'tap', 'pipe', 'toilet', 'flush'], electrician: ['electrician', 'bijli', 'switch', 'fan', 'light', 'mcb', 'wiring'], carpenter: ['carpenter', 'mistri', 'darwaza', 'door', 'lock', 'furniture'], 'ac & appliance repair': ['ac ', 'fridge', 'washing', 'geyser', 'appliance'], painter: ['painter', 'paint', 'deewar', 'seepage'], 'pest control': ['pest', 'cockroach', 'keede', 'termite', 'deemak', 'mosquito', 'machhar'], 'ro & water purifier': ['ro ', 'water purifier', 'filter'] };

function detect(question) {
  const q = norm(question);
  let intents = Object.entries(KW).filter(([, words]) => has(q, words)).map(([k]) => k);
  // "booking docket" is a document, not a list of service bookings
  if (intents.includes('dockets') && q.includes('booking docket') && !q.includes('bookings')) intents = intents.filter(i => i !== 'bookings');
  // generic personal money words → pending/next due
  if (!intents.length && has(q, [' kist', 'installment', ' emi', 'किस्त']) && has(q, [' meri', ' mera', ' my ', 'मेरी'])) intents.push('next_due');
  let target = null;
  for (const [k, words] of Object.entries(TARGETS)) { if (has(q, words)) { target = k; break; } }
  const wantsBook = target && (has(q, BOOK_VERB) || guide.HOW.test(question) || /\b(karna|krna|hai|he)\b/.test(q));
  if (wantsBook && !intents.includes('bookings')) intents.push('book');
  return { intents: [...new Set(intents)].slice(0, 3), target, q };
}

// ---------------------------------------------------------------- dates
const MONTHS = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12, january: 1, february: 2, march: 3, april: 4, june: 6, july: 7, august: 8, september: 9, sept: 9, october: 10, november: 11, december: 12 };
function dateRange(question) {
  const q = norm(question);
  const t = todayIST();
  if (has(q, [' aaj', ' today', ' आज'])) return { from: t, to: t, label: 'today' };
  if (has(q, [' kal ', ' yesterday', ' कल'])) { const y = addDays(t, -1); return { from: y, to: y, label: 'yesterday' }; }
  if (has(q, [' parso', ' परसों'])) { const y = addDays(t, -2); return { from: y, to: y, label: 'day before yesterday' }; }
  if (has(q, ['last week', 'pichle hafte', 'pichhle hafte', 'is hafte', 'this week'])) return { from: addDays(t, -7), to: t, label: 'last 7 days' };
  if (has(q, ['this month', 'is mahine', 'iss mahine', 'is month'])) return { from: `${t.slice(0, 7)}-01`, to: t, label: 'this month' };
  if (has(q, ['last month', 'pichle mahine', 'pichhle mahine'])) {
    const d = new Date(`${t.slice(0, 7)}-01T00:00:00Z`); d.setUTCMonth(d.getUTCMonth() - 1);
    const from = d.toISOString().slice(0, 10); const e = new Date(d); e.setUTCMonth(e.getUTCMonth() + 1); e.setUTCDate(0);
    return { from, to: e.toISOString().slice(0, 10), label: 'last month' };
  }
  let m = q.match(/\b(\d{4})-(\d{1,2})-(\d{1,2})\b/);
  if (m) { const iso = `${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}`; return { from: iso, to: iso, label: iso }; }
  m = q.match(/\b(\d{1,2})[/-](\d{1,2})(?:[/-](\d{2,4}))?\b/);
  if (m) {
    const y = m[3] ? (m[3].length === 2 ? `20${m[3]}` : m[3]) : t.slice(0, 4);
    const iso = `${y}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`;
    return { from: iso, to: iso, label: iso };
  }
  m = q.match(/\b(\d{1,2})\s*(?:st|nd|rd|th)?\s*([a-z]{3,9})\b/) || q.match(/\b([a-z]{3,9})\s*(\d{1,2})\b/);
  if (m) {
    const [day, mon] = /^\d/.test(m[1]) ? [m[1], m[2]] : [m[2], m[1]];
    const mm = MONTHS[mon];
    if (mm) {
      let y = Number(t.slice(0, 4));
      let iso = `${y}-${String(mm).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
      if (iso > t) { y -= 1; iso = `${y}-${String(mm).padStart(2, '0')}-${String(day).padStart(2, '0')}`; }
      return { from: iso, to: iso, label: iso };
    }
  }
  for (const [name, mm] of Object.entries(MONTHS)) {
    if (name.length > 3 && q.includes(` ${name}`)) {
      let y = Number(t.slice(0, 4));
      if (mm > Number(t.slice(5, 7))) y -= 1;
      const from = `${y}-${String(mm).padStart(2, '0')}-01`;
      const e = new Date(`${from}T00:00:00Z`); e.setUTCMonth(e.getUTCMonth() + 1); e.setUTCDate(0);
      return { from, to: e.toISOString().slice(0, 10), label: name };
    }
  }
  return null;
}

// ---------------------------------------------------------------- data
async function properties(userId) {
  const [rows] = await pool.query(
    `SELECT id, label, project_name AS projectName, tower, flat_no AS flatNo, floor, area_sqft AS areaSqft,
            property_type AS propertyType, city, work_status AS workStatus, work_percent AS workPercent
     FROM user_properties WHERE user_id = ? ORDER BY id ASC LIMIT 5`, [userId],
  );
  return rows;
}
const propName = p => [p.projectName, p.tower && `Tower ${p.tower}`, p.flatNo && `Unit ${p.flatNo}`].filter(Boolean).join(' · ') || p.label || `Property #${p.id}`;
const STATUS_TONE = { paid: 'green', due: 'amber', overdue: 'red', upcoming: 'slate' };

async function cardsFor(intent, userId, ctx) {
  const out = { cards: [], facts: [] };
  const push = (card, fact) => { if (card) out.cards.push(card); if (fact) out.facts.push(fact); };

  if (['next_due', 'plan', 'property', 'pending'].includes(intent)) {
    const props = await properties(userId);
    if (!props.length) { push({ title: 'No property linked yet', subtitle: 'Please contact the office (Support chat).', actions: [{ label: 'Open Support Chat', link: 'support' }] }, 'The resident has no property linked yet.'); return out; }
    for (const p of props) {
      let s = null;
      try { s = await PaymentPlanModel.getSummary(p.id); } catch (_) { s = null; }
      const name = propName(p);
      const payLink = `payment:${p.id}`;
      if (!s || !s.installments.length) {
        push({ title: name, subtitle: 'Payment plan not set up yet', kv: [['Type', p.propertyType], ['Floor', p.floor], ['Construction', `${p.workPercent || 0}% done`]], actions: [{ label: 'Open Payments', link: payLink }] }, `${name}: no payment plan yet.`);
        continue;
      }
      const t = todayIST();
      const plan = s.plan || {};
      const first = s.installments[0];
      const last = s.installments[s.installments.length - 1];
      const nd = s.nextDue;
      if (intent === 'next_due') {
        const left = nd && nd.dueDate ? daysBetween(nd.dueDate, t) : null;
        push({
          title: 'Next installment', subtitle: name, icon: 'calendar',
          kv: nd ? [['Installment', `${nd.label} (#${nd.seq})`], ['Amount', inr(nd.amount)], ['Due date', fmt(nd.dueDate)],
            ['Status', left == null ? null : left < 0 ? `${-left} days overdue` : left === 0 ? 'Due today' : `${left} days left`],
            ['Late fee if missed', plan.lateFeeEnabled ? (plan.lateFeeType === 'percent' ? `${plan.lateFeeValue}% after ${plan.lateFeeGraceDays} day(s)` : `${inr(plan.lateFeeValue)} after ${plan.lateFeeGraceDays} day(s)`) : null]]
            : [['Status', 'Nothing due — all installments paid 🎉']],
          actions: nd ? [{ label: `Pay ${inr(nd.amount)}`, link: payLink }] : [{ label: 'Open Payments', link: payLink }],
        }, nd ? `${name}: next installment "${nd.label}" ${inr(nd.amount)} due ${nd.dueDate} (${left < 0 ? `${-left} days overdue` : `${left} days left`}).` : `${name}: nothing due.`);
      }
      if (intent === 'plan') {
        push({
          title: 'Payment plan', subtitle: name, icon: 'list',
          kv: [['Agreement value', inr(s.totalAgreementValue)], ['Down payment', plan.downpayment != null ? inr(plan.downpayment) : null],
            ['Total installments', String(s.installments.length)], ['Paid', `${s.paid.length} · ${inr(s.totalPaid)}`],
            ['Pending', `${s.pendingCount} · ${inr(s.installmentOutstanding)}`],
            ['Plan start', fmt(plan.startDate || first.dueDate)], ['First installment', `${fmt(first.dueDate)} · ${inr(first.amount)}`],
            ['Last installment', `${fmt(last.dueDate)} · ${inr(last.amount)}`], ['Every', plan.frequency || null],
            ['EMI amount', plan.installmentAmount ? inr(plan.installmentAmount) : null]],
          items: s.installments.filter(i => !i.isPaid).slice(0, 6).map(i => ({ title: `${i.label} (#${i.seq})`, sub: fmt(i.dueDate), right: inr(i.amount), badge: i.status, tone: STATUS_TONE[i.status] })),
          itemsTitle: 'Upcoming installments',
          actions: [{ label: 'Open Payments', link: payLink }, { label: 'Download statement', download: `/api/payment-plan/property/${p.id}/statement.pdf`, filename: `Statement ${name}` }],
        }, `${name}: ${s.installments.length} installments in total (${s.paid.length} paid, ${s.pendingCount} pending); plan start ${plan.startDate || first.dueDate}; first ${first.dueDate} ${inr(first.amount)}; last ${last.dueDate} ${inr(last.amount)}; agreement ${inr(s.totalAgreementValue)}; paid ${inr(s.totalPaid)}; outstanding ${inr(s.outstanding)}.`);
      }
      if (intent === 'property') {
        push({
          title: name, subtitle: [p.propertyType, p.city].filter(Boolean).join(' · '), icon: 'home',
          kv: [['Project', p.projectName], ['Tower / Unit', [p.tower, p.flatNo].filter(Boolean).join(' / ')], ['Floor', p.floor], ['Area', p.areaSqft ? `${Number(p.areaSqft).toLocaleString('en-IN')} sq.ft` : null],
            ['Construction', p.workStatus === 'completed' ? 'Completed' : `${p.workPercent || 0}% done`],
            ['Agreement value', inr(s.totalAgreementValue)], ['Paid', `${inr(s.totalPaid)} (${s.progressPct}%)`], ['Outstanding', inr(s.outstanding)],
            ['Next due', nd ? `${inr(nd.amount)} · ${fmt(nd.dueDate)}` : 'Nothing due'], ['Overdue', s.overdue.length ? `${s.overdue.length} · ${inr(s.overdue.reduce((a, i) => a + i.amount, 0))}` : 'None']],
          actions: [{ label: 'Payments', link: payLink }, { label: 'Site Overview', link: 'site' }, { label: 'Progress', link: `construction:${p.id}` }],
        }, `${name}: agreement ${inr(s.totalAgreementValue)}, paid ${inr(s.totalPaid)} (${s.progressPct}%), outstanding ${inr(s.outstanding)}, construction ${p.workPercent || 0}%, next due ${nd ? `${inr(nd.amount)} on ${nd.dueDate}` : 'none'}.`);
      }
      if (intent === 'pending') {
        const pend = s.installments.filter(i => !i.isPaid);
        push({
          title: 'Pending payments', subtitle: name, icon: 'alert-circle',
          kv: [['Total pending', inr(s.installmentOutstanding)], ['Overdue', s.overdue.length ? `${s.overdue.length} · ${inr(s.overdue.reduce((a, i) => a + i.amount, 0))}` : 'None'], ['Late charges', s.lateCharges ? inr(s.lateCharges) : null], ['Total payable now', inr(s.totalPayable)]],
          items: pend.slice(0, 8).map(i => ({ title: `${i.label} (#${i.seq})`, sub: `${fmt(i.dueDate)}${i.lateFee ? ` · late fee ${inr(i.lateFee)}` : ''}`, right: inr(i.amount), badge: i.status, tone: STATUS_TONE[i.status] })),
          itemsTitle: pend.length > 8 ? `First 8 of ${pend.length}` : null,
          actions: [{ label: 'Pay now', link: payLink }],
        }, `${name}: pending ${inr(s.installmentOutstanding)} across ${pend.length} installment(s); overdue ${s.overdue.length}; late charges ${inr(s.lateCharges)}.`);
      }
    }
    return out;
  }

  if (intent === 'dockets') {
    const [docs] = await pool.query('SELECT id, title, file_url AS url, kind, created_at AS createdAt FROM user_documents WHERE user_id = ? ORDER BY created_at DESC LIMIT 20', [userId]);
    push({
      title: docs.length ? 'Your booking documents' : 'No documents yet', icon: 'file-text',
      subtitle: docs.length ? 'Tap Download to save the PDF on your phone' : 'The office has not uploaded your booking docket yet.',
      items: docs.map(d => ({ title: d.title, sub: fmt(d.createdAt), actions: [{ label: 'Download', download: d.url, filename: d.title }] })),
      actions: [{ label: 'Open Booking Docket', link: 'docket' }],
    }, docs.length ? `${docs.length} document(s): ${docs.map(d => `${d.title} (${d10(d.createdAt)})`).join('; ')}.` : 'No documents uploaded yet.');
    return out;
  }

  if (intent === 'transactions') {
    const range = dateRange(ctx.question);
    const from = range ? range.from : addDays(todayIST(), -90);
    const to = range ? range.to : todayIST();
    const rows = [];
    try {
      const [qo] = await pool.query(
        `SELECT order_id, purpose, remarks, amount, status, paid_at, created_at FROM quick_orders
         WHERE user_id = ? AND DATE(COALESCE(paid_at, created_at)) BETWEEN ? AND ? ORDER BY created_at DESC LIMIT 30`, [userId, from, to],
      );
      qo.forEach(r => rows.push({ when: r.paid_at || r.created_at, title: r.remarks || `${r.purpose} booking`, amount: Number(r.amount), status: r.status, kind: 'Service', receipt: r.status === 'paid' ? `/api/my/receipts/${encodeURIComponent(r.order_id)}.pdf` : null, ref: r.order_id }));
    } catch (_) { /* table may not exist */ }
    const [inst] = await pool.query(
      `SELECT pi.id, pi.label, pi.seq, COALESCE(pi.paid_amount, pi.amount) AS amount, pi.paid_at, pi.method, pi.txn_id, up.project_name, up.flat_no
       FROM property_installments pi JOIN user_properties up ON up.id = pi.property_id
       WHERE up.user_id = ? AND pi.is_paid = 1 AND DATE(pi.paid_at) BETWEEN ? AND ? ORDER BY pi.paid_at DESC LIMIT 30`, [userId, from, to],
    );
    inst.forEach(r => rows.push({ when: r.paid_at, title: `${r.label} (#${r.seq}) · ${[r.project_name, r.flat_no].filter(Boolean).join(' ')}`, amount: Number(r.amount), status: 'paid', kind: 'Installment', receipt: `/api/payment-plan/installment/${r.id}/receipt.pdf`, ref: r.txn_id || r.method }));
    try {
      const [att] = await pool.query(
        `SELECT o.order_id, o.amount, o.status, o.created_at, i.label FROM property_payment_orders o LEFT JOIN property_installments i ON i.id = o.installment_id
         WHERE o.user_id = ? AND o.status <> 'paid' AND DATE(o.created_at) BETWEEN ? AND ? ORDER BY o.created_at DESC LIMIT 20`, [userId, from, to],
      );
      att.forEach(r => rows.push({ when: r.created_at, title: `${r.label || 'Installment'} — online attempt`, amount: Number(r.amount), status: r.status, kind: 'Installment', receipt: null, ref: r.order_id }));
    } catch (_) { /* optional */ }
    rows.sort((a, b) => (String(a.when) < String(b.when) ? 1 : -1));
    const label = range ? range.label : 'last 90 days';
    const PAY = { paid: ['Paid', 'green'], created: ['Pending', 'amber'], failed: ['Failed', 'red'], cancelled: ['Expired', 'slate'] };
    push({
      title: `Transactions — ${label}`, icon: 'credit-card',
      subtitle: rows.length ? `${rows.length} found · paid ${inr(rows.filter(r => r.status === 'paid').reduce((a, r) => a + r.amount, 0))}` : 'No transactions in this period',
      items: rows.slice(0, 12).map(r => ({
        title: r.title, sub: `${r.kind} · ${new Date(String(r.when).replace(' ', 'T')).toLocaleString('en-IN', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' })}${r.ref ? ` · ${r.ref}` : ''}`,
        right: inr(r.amount), badge: (PAY[r.status] || [r.status])[0], tone: (PAY[r.status] || [0, 'slate'])[1],
        actions: r.receipt ? [{ label: 'Receipt', download: r.receipt, filename: `Receipt ${r.ref || ''}` }] : [],
      })),
      actions: [{ label: 'All service transactions', link: 'transactions' }, { label: 'Installment transactions', link: 'payment' }],
    }, rows.length ? `Transactions (${label}): ${rows.slice(0, 12).map(r => `${d10(r.when)} ${r.title} ${inr(r.amount)} ${r.status}`).join('; ')}.` : `No transactions found for ${label}.`);
    return out;
  }

  if (intent === 'bookings') {
    const lists = await Promise.all([
      pool.query(`SELECT 'Home service' AS k, COALESCE(c.name,'Service') AS t, sb.start_date AS d, sb.status FROM service_bookings sb LEFT JOIN service_categories c ON c.id = sb.category_id WHERE sb.user_id = ? ORDER BY sb.created_at DESC LIMIT 10`, [userId]).then(r => r[0]).catch(() => []),
      pool.query(`SELECT 'Doctor' AS k, CONCAT('Dr. ', d.name) AS t, a.scheduled_at AS d, a.status FROM healthcare_appointments a LEFT JOIN doctors d ON d.id = a.doctor_id WHERE a.user_id = ? ORDER BY a.created_at DESC LIMIT 10`, [userId]).then(r => r[0]).catch(() => []),
      pool.query(`SELECT 'Wellness' AS k, t.name AS t, wb.visit_date AS d, wb.status FROM wellness_bookings wb LEFT JOIN wellness_therapies t ON t.id = wb.therapy_id WHERE wb.user_id = ? ORDER BY wb.created_at DESC LIMIT 10`, [userId]).then(r => r[0]).catch(() => []),
      pool.query(`SELECT 'Food' AS k, 'Food order' AS t, created_at AS d, status FROM food_orders WHERE user_id = ? ORDER BY created_at DESC LIMIT 10`, [userId]).then(r => r[0]).catch(() => []),
      pool.query(`SELECT 'Mobility' AS k, a.name AS t, mb.start_date AS d, mb.status FROM mobility_bookings mb LEFT JOIN mobility_aids a ON a.id = mb.aid_id WHERE mb.user_id = ? ORDER BY mb.created_at DESC LIMIT 10`, [userId]).then(r => r[0]).catch(() => []),
      pool.query(`SELECT 'Ride' AS k, CONCAT(pickup_name, ' → ', drop_name) AS t, created_at AS d, status FROM rides WHERE user_id = ? ORDER BY created_at DESC LIMIT 10`, [userId]).then(r => r[0]).catch(() => []),
      pool.query(`SELECT 'Darshan' AS k, COALESCE(group_name, 'Darshan') AS t, visit_date AS d, status FROM darshan_bookings WHERE user_id = ? ORDER BY created_at DESC LIMIT 10`, [userId]).then(r => r[0]).catch(() => []),
    ]);
    const all = lists.flat().sort((a, b) => (String(a.d) < String(b.d) ? 1 : -1)).slice(0, 12);
    push({
      title: all.length ? 'Your bookings' : 'No bookings yet', icon: 'bookmark',
      items: all.map(b => ({ title: b.t, sub: `${b.k} · ${fmt(b.d)}`, badge: String(b.status || '').replace(/_/g, ' '), tone: /cancel|fail/.test(b.status) ? 'red' : /complete|deliver|done/.test(b.status) ? 'green' : 'amber' })),
      actions: [{ label: 'Open My Bookings', link: 'mybookings' }],
    }, all.length ? `Recent bookings: ${all.map(b => `${b.k} ${b.t} ${d10(b.d)} (${b.status})`).join('; ')}.` : 'No bookings yet.');
    return out;
  }

  if (intent === 'book') {
    const target = ctx.target;
    const HealthcareModel = require('../models/HealthcareModel');
    const ServiceModel = require('../models/ServiceModel');
    if (target === 'doctor') {
      const docs = await HealthcareModel.listDoctors({}).catch(() => []);
      push({
        title: 'Doctors you can book', icon: 'activity', subtitle: 'Tap Book — it opens right here in the chat',
        items: docs.slice(0, 8).map(d => ({ title: d.name, sub: [d.specialty, d.experienceYears && `${d.experienceYears} yrs`, d.rating && `★ ${d.rating}`].filter(Boolean).join(' · '), right: d.fee != null ? inr(d.fee) : null, actions: [{ label: 'Book', book: { type: 'doctor', data: d } }] })),
        actions: [{ label: 'All doctors', link: 'healthcare' }],
      }, `Doctors: ${docs.slice(0, 8).map(d => `${d.name} (${d.specialty}, fee ${inr(d.fee)})`).join('; ') || 'none listed'}.`);
    } else if (['maintenance', 'cleaning', 'cook', 'housekeeping', 'attendant'].includes(target)) {
      let providers = await ServiceModel.listProviders({ categoryCode: target }).catch(() => []);
      if (target === 'maintenance') {
        const trade = Object.entries(SERVICE_TRADES).find(([, w]) => has(ctx.q, w));
        if (trade) providers = providers.filter(p => p.name.toLowerCase().includes(trade[0].split(' ')[0])) .concat(providers.filter(p => !p.name.toLowerCase().includes(trade[0].split(' ')[0])));
      }
      const LABEL = { maintenance: 'Maintenance & Repairs', cleaning: 'Home Cleaning', cook: 'Book a Cook', housekeeping: 'Housekeeping', attendant: 'Attendant' };
      push({
        title: `${LABEL[target]} — book here`, icon: 'tool', subtitle: 'Tap Book — it opens right here in the chat',
        items: providers.slice(0, 8).map(p => ({
          title: p.name, sub: [p.tagline, p.offerings?.length && `${p.offerings.length} services`].filter(Boolean).join(' · '), right: p.priceFrom ? `from ${inr(p.priceFrom)}` : null,
          actions: [{ label: 'Book', book: { type: 'service', category: target, categoryLabel: LABEL[target], data: p } }],
          details: (p.offerings || []).slice(0, 6).map(o => `${o.name} — ${inr(o.price)}${o.unit ? ` ${o.unit}` : ''}`),
        })),
        actions: [{ label: `Open ${LABEL[target]}`, link: target }],
      }, `${LABEL[target]} options: ${providers.slice(0, 8).map(p => `${p.name} from ${inr(p.priceFrom)}${p.offerings?.length ? ` [${p.offerings.slice(0, 4).map(o => `${o.name} ${inr(o.price)}`).join(', ')}]` : ''}`).join('; ') || 'none listed'}.`);
    } else if (target === 'wellness') {
      const WellnessModel = require('../models/WellnessModel');
      const th = await WellnessModel.listTherapies().catch(() => []);
      push({ title: 'Wellness & spa', icon: 'sun', subtitle: 'Tap Book — it opens right here in the chat', items: th.slice(0, 8).map(t => ({ title: t.name, sub: t.description ? String(t.description).slice(0, 80) : null, right: t.price != null ? inr(t.price) : null, actions: [{ label: 'Book', book: { type: 'wellness', data: t } }] })), actions: [{ label: 'Open Wellness', link: 'wellness' }] },
        `Wellness: ${th.slice(0, 8).map(t => `${t.name} ${inr(t.price)}`).join('; ')}.`);
    } else if (target === 'mobility') {
      const MobilityModel = require('../models/MobilityModel');
      const aids = await MobilityModel.listAids({}).catch(() => []);
      push({ title: 'Mobility aids', icon: 'truck', subtitle: 'Tap Book — it opens right here in the chat', items: aids.slice(0, 8).map(a => ({ title: a.name, sub: [a.rentPerDay && `Rent ${inr(a.rentPerDay)}/day`, a.buyPrice && `Buy ${inr(a.buyPrice)}`].filter(Boolean).join(' · '), actions: [{ label: 'Book', book: { type: 'mobility', data: a } }] })), actions: [{ label: 'Open Mobility Aid', link: 'mobility' }] },
        `Mobility aids: ${aids.slice(0, 8).map(a => `${a.name} rent ${inr(a.rentPerDay)}/day`).join('; ')}.`);
    } else if (target === 'food') {
      const MealModel = require('../models/MealModel');
      const cats = await MealModel.listFoodCategories().catch(() => []);
      push({ title: 'Order food', icon: 'shopping-bag', items: cats.slice(0, 8).map(c => ({ title: c.name, sub: c.itemCount ? `${c.itemCount} items` : null })), actions: [{ label: 'Open menu', link: 'food' }] }, `Food categories: ${cats.map(c => c.name).join(', ')}.`);
    } else if (target === 'cab') {
      push({ title: 'Book a cab / auto', icon: 'navigation', subtitle: 'Set pickup & drop to see fares', actions: [{ label: 'Open Darshan & Transport', link: 'transport' }] }, 'Cabs are booked from Services ▸ Darshan.');
    }
    return out;
  }
  return out;
}

// Main entry: returns { cards, context (for the LLM), intents }.
async function run(userId, question) {
  const { intents, target, q } = detect(question);
  const topics = guide.match(question);
  const cards = [];
  const facts = [];
  for (const intent of intents) {
    try {
      const r = await cardsFor(intent, userId, { question, target, q });
      cards.push(...r.cards);
      facts.push(...r.facts);
    } catch (e) { console.warn('[assistant] skill', intent, e.message); }
  }
  // how-to topics → a guide card with the right screen button (skip if a
  // data card for the same thing is already shown)
  if (topics.length) {
    cards.push({
      title: topics[0].title, icon: 'help-circle', steps: topics[0].steps,
      actions: topics.map(t => ({ label: t.linkLabel, link: t.link })),
    });
  }
  return {
    intents, topics: topics.map(t => t.id), cards: cards.slice(0, 6),
    context: [
      facts.length ? `RESIDENT DATA SHOWN AS CARDS:\n${facts.join('\n')}` : '',
      topics.length ? `APP GUIDE (exact steps in this app):\n${guide.asText(topics)}` : '',
    ].filter(Boolean).join('\n\n'),
  };
}

module.exports = { run, detect, dateRange };

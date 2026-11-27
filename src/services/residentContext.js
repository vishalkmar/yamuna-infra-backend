// Personal context for the signed-in resident, so the Vrindavan Companion can
// answer "meri agli kist kab hai?", "kitna baaki hai?", "mera docket kahan hai?"
// from that resident's OWN records. Only ever built for req.user.sub — never
// for a user id taken from the request body — so one resident can't read
// another's data through the chatbot.
const { pool } = require('../config/db');
const PaymentPlanModel = require('../models/PaymentPlanModel');

const PERSONAL = [
  'my ', 'mine', 'mera', 'meri', 'mere', 'mujhe', 'humara', 'hamara', 'मेरा', 'मेरी', 'मेरे', 'मुझे',
  'kist', 'किस्त', 'installment', 'emi', 'due', 'payment', 'pay ', 'paid', 'baki', 'baaki', 'बाकी', 'outstanding',
  'late fee', 'penalty', 'statement', 'receipt', 'invoice', 'paisa', 'paise', 'पैसे', 'amount',
  'property', 'flat', 'plot', 'unit', 'tower', 'possession', 'construction', 'kaam', 'progress',
  'docket', 'document', 'agreement', 'booking', 'order', 'appointment', 'points', 'reward', 'voucher',
];

function wantsPersonal(question) {
  const q = ` ${String(question || '').toLowerCase()} `;
  return PERSONAL.some(k => q.includes(k));
}

function inr(n) {
  return `Rs ${Number(n || 0).toLocaleString('en-IN')}`;
}

// Build a compact, model-friendly text block. Returns '' if nothing useful.
async function build(userId) {
  if (!userId) return '';
  const [[user]] = await pool.query(
    'SELECT id, name, mobile, email FROM users WHERE id = ? LIMIT 1', [userId],
  );
  if (!user) return '';

  const lines = [`Resident: ${user.name || 'Resident'} (mobile ${user.mobile || '-'})`];

  const [props] = await pool.query(
    `SELECT id, label, project_name AS projectName, tower, flat_no AS flatNo, property_type AS propertyType,
            work_status AS workStatus, work_percent AS workPercent, work_target_date AS workTargetDate
       FROM user_properties WHERE user_id = ? ORDER BY id ASC LIMIT 5`, [userId],
  );
  for (const p of props) {
    const name = [p.label || p.propertyType || 'Property', p.flatNo, p.tower && `Tower ${p.tower}`, p.projectName]
      .filter(Boolean).join(', ');
    lines.push(`Property #${p.id}: ${name}. Construction: ${p.workStatus === 'completed' ? 'completed' : `${p.workPercent || 0}% done${p.workTargetDate ? `, target ${String(p.workTargetDate).slice(0, 10)}` : ''}`}.`);
    try {
      const s = await PaymentPlanModel.getSummary(p.id);
      if (!s.installments.length) { lines.push('  Payment plan: not set up yet.'); continue; }
      lines.push(`  Agreement value ${inr(s.totalAgreementValue)}; paid ${inr(s.totalPaid)} (${s.progressPct}%); outstanding ${inr(s.outstanding)}; ${s.pendingCount} installment(s) pending.`);
      if (s.nextDue) lines.push(`  Next due: ${s.nextDue.label}, ${inr(s.nextDue.amount)} on ${s.nextDue.dueDate || 'date not set'}.`);
      if (s.overdue.length) {
        const amt = s.overdue.reduce((a, i) => a + i.amount, 0);
        lines.push(`  OVERDUE: ${s.overdue.length} installment(s) totalling ${inr(amt)} (oldest due ${s.overdue[0].dueDate}).`);
      }
      if (s.lateCharges > 0) lines.push(`  Late charges accrued: ${inr(s.lateCharges)}.`);
      const lastPaid = s.paid.filter(i => i.paidAt).sort((a, b) => (a.paidAt < b.paidAt ? 1 : -1))[0];
      if (lastPaid) lines.push(`  Last payment: ${inr(lastPaid.paidAmount ?? lastPaid.amount)} on ${lastPaid.paidAt} (${lastPaid.method || 'Cash'}).`);
    } catch (_) { /* plan tables optional */ }
  }
  if (!props.length) lines.push('No property is linked to this account yet.');

  const [[docs]] = await pool.query(
    `SELECT COUNT(*) AS n, MAX(created_at) AS latest FROM user_documents WHERE user_id = ?`, [userId],
  );
  lines.push(docs.n
    ? `Booking dockets/documents: ${docs.n} (latest uploaded ${String(docs.latest).slice(0, 10)}); open them in the app's Documents section.`
    : 'Booking dockets: none uploaded yet.');

  try {
    const [[pts]] = await pool.query('SELECT points FROM reward_accounts WHERE user_id = ? LIMIT 1', [userId]);
    if (pts) lines.push(`Reward points balance: ${pts.points}.`);
  } catch (_) { /* optional */ }

  // Upcoming bookings across modules (next 30 days).
  try {
    const [up] = await pool.query(
      `SELECT * FROM (
         SELECT 'Darshan' AS kind, visit_date AS d, status FROM darshan_bookings WHERE user_id = ? AND visit_date >= CURDATE()
         UNION ALL SELECT 'Amenity', booking_date, status FROM amenity_bookings WHERE user_id = ? AND booking_date >= CURDATE()
         UNION ALL SELECT 'Wellness', visit_date, status FROM wellness_bookings WHERE user_id = ? AND visit_date >= CURDATE()
         UNION ALL SELECT 'Doctor', DATE(scheduled_at), status FROM healthcare_appointments WHERE user_id = ? AND scheduled_at >= CURDATE()
       ) x WHERE status NOT IN ('cancelled','completed') ORDER BY d ASC LIMIT 5`,
      [userId, userId, userId, userId],
    );
    if (up.length) lines.push(`Upcoming bookings: ${up.map(b => `${b.kind} on ${String(b.d).slice(0, 10)} (${b.status})`).join('; ')}.`);
  } catch (_) { /* optional */ }

  return lines.join('\n');
}

module.exports = { build, wantsPersonal };

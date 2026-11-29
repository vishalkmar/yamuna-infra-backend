// Resident's own trail: every service booking (with what was booked, payment
// status and the receipt) and every app transaction — /api/my/*.
const express = require('express');
const { requireAuth, requireAuthOrTicket } = require('../middleware/auth');
const { pool } = require('../config/db');
const config = require('../config/env');
const pdf = require('../services/invoiceService');
const events = require('../services/customerEvents');
const cashfree = require('../services/cashfreeService');

const router = express.Router();
// Receipt PDFs open in the phone's downloader, which can't send headers →
// they accept a short download ticket in the URL; everything else needs the header.
router.use((req, res, next) => (/\.pdf$/i.test(req.path) ? requireAuthOrTicket : requireAuth)(req, res, next));
const wrap = fn => (req, res, next) => fn(req, res).then(data => res.json({ success: true, message: 'OK', data })).catch(next);

const d10 = v => (v ? String(v).slice(0, 10) : null);
const money = v => (v == null || v === '' ? null : Number(v));

// One query per booking type; a missing table/column never breaks the list.
const SOURCES = [
  ['service', `SELECT sb.id, 'service' AS kind, COALESCE(c.name,'Home service') AS title, p.name AS subtitle,
      sb.start_date AS date, sb.preferred_time AS slot, sb.status, sb.created_at AS createdAt, NULL AS amount,
      sb.frequency, sb.persons, sb.meals, sb.diet_type AS diet, sb.special_notes AS notes, sb.gender_pref AS genderPref
    FROM service_bookings sb LEFT JOIN service_categories c ON c.id = sb.category_id
    LEFT JOIN service_providers p ON p.id = sb.provider_id WHERE sb.user_id = ?`],
  ['appointment', `SELECT a.id, 'appointment' AS kind, CONCAT('Doctor · ', d.name) AS title, d.specialty AS subtitle,
      a.scheduled_at AS date, a.time_slot AS slot, a.status, a.created_at AS createdAt, d.fee AS amount,
      a.appointment_code AS code, a.consultation_type AS consultType, a.patient_name AS patient, a.patient_age AS age, a.symptoms AS notes
    FROM healthcare_appointments a LEFT JOIN doctors d ON d.id = a.doctor_id WHERE a.user_id = ?`],
  ['mobility', `SELECT mb.id, 'mobility' AS kind, CONCAT('Mobility aid · ', a.name) AS title, mb.mode AS subtitle,
      mb.start_date AS date, NULL AS slot, mb.status, mb.created_at AS createdAt, mb.total AS amount,
      mb.days, mb.with_attendant AS attendant, mb.delivery_note AS notes
    FROM mobility_bookings mb LEFT JOIN mobility_aids a ON a.id = mb.aid_id WHERE mb.user_id = ?`],
  ['wellness', `SELECT wb.id, 'wellness' AS kind, CONCAT('Wellness · ', t.name) AS title, CONCAT(wb.duration_min, ' min') AS subtitle,
      wb.visit_date AS date, wb.time_slot AS slot, wb.status, wb.created_at AS createdAt, t.price AS amount,
      wb.therapist_gender AS genderPref, wb.health_note AS notes
    FROM wellness_bookings wb LEFT JOIN wellness_therapies t ON t.id = wb.therapy_id WHERE wb.user_id = ?`],
  ['food', `SELECT f.id, 'food' AS kind, 'Food order' AS title,
      (SELECT GROUP_CONCAT(CONCAT(i.qty, '× ', i.name) SEPARATOR ', ') FROM food_order_items i WHERE i.order_id = f.id) AS subtitle,
      DATE(f.created_at) AS date, NULL AS slot, f.status, f.created_at AS createdAt, f.total AS amount, f.delivery_note AS notes
    FROM food_orders f WHERE f.user_id = ?`],
  ['meal', `SELECT m.id, 'meal' AS kind, 'Meal / tiffin' AS title, m.meal_types AS subtitle,
      m.meal_date AS date, NULL AS slot, m.status, m.created_at AS createdAt, NULL AS amount,
      m.persons, m.diet_type AS diet, m.delivery_note AS notes
    FROM meal_orders m WHERE m.user_id = ?`],
  ['ride', `SELECT r.id, 'ride' AS kind, CONCAT('Ride · ', COALESCE(v.label, 'Cab')) AS title, CONCAT(r.pickup_name, ' → ', r.drop_name) AS subtitle,
      DATE(r.created_at) AS date, NULL AS slot, r.status, r.created_at AS createdAt, r.fare AS amount,
      r.ride_code AS code, r.distance_km AS km
    FROM rides r LEFT JOIN vehicle_types v ON v.id = r.vehicle_type_id WHERE r.user_id = ?`],
  ['darshan', `SELECT b.id, 'darshan' AS kind, 'Darshan & transport' AS title, b.group_name AS subtitle,
      b.visit_date AS date, b.visit_time_slot AS slot, b.status, b.created_at AS createdAt, NULL AS amount,
      b.booking_code AS code, b.persons, b.senior_citizens AS seniors, b.transport_type AS transport, b.special_puja AS puja
    FROM darshan_bookings b WHERE b.user_id = ?`],
  ['amenity', `SELECT ab.id, 'amenity' AS kind, CONCAT('Amenity · ', a.name) AS title, ab.occasion AS subtitle,
      ab.booking_date AS date, ab.time_slot AS slot, ab.status, ab.created_at AS createdAt, NULL AS amount,
      ab.booking_code AS code, ab.guest_count AS guests
    FROM amenity_bookings ab LEFT JOIN amenities a ON a.id = ab.amenity_id WHERE ab.user_id = ?`],
  ['medicine', `SELECT mo.id, 'medicine' AS kind, 'Medicine order' AS title, mo.items AS subtitle,
      DATE(mo.created_at) AS date, NULL AS slot, mo.status, mo.created_at AS createdAt, NULL AS amount, mo.delivery_note AS notes
    FROM medicine_orders mo WHERE mo.user_id = ?`],
];

const LABELS = {
  code: 'Booking code', slot: 'Time slot', frequency: 'How often', persons: 'Persons', meals: 'Meals', diet: 'Diet',
  notes: 'Notes', genderPref: 'Staff preference', consultType: 'Consultation', patient: 'Patient', age: 'Age',
  days: 'Days', attendant: 'Trained attendant', km: 'Distance (km)', seniors: 'Senior citizens', transport: 'Transport',
  puja: 'Special puja', guests: 'Guests',
};

// Which payment belongs to which booking (kind + ref, or older rows by remarks).
function paymentKind(q) {
  if (q.kind) return q.kind;
  if (q.purpose === 'food' || q.purpose === 'ride') return q.purpose;
  const r = String(q.remarks || '');
  if (/^Consultation/i.test(r)) return 'appointment';
  if (/^Mobility/i.test(r)) return 'mobility';
  if (/^Wellness/i.test(r)) return 'wellness';
  return 'service';
}

async function quickOrders(userId) {
  try {
    const [rows] = await pool.query(
      `SELECT q.*, c.attachments AS receiptAtt FROM quick_orders q
       LEFT JOIN customer_comms c ON c.event_key = CONCAT('paid:quick:', q.order_id)
       WHERE q.user_id = ? ORDER BY q.created_at DESC LIMIT 500`, [userId],
    );
    return rows.map(q => {
      let items = null; try { items = q.items ? JSON.parse(q.items) : null; } catch (_) { items = null; }
      let receipt = null;
      try { const a = q.receiptAtt ? JSON.parse(q.receiptAtt)[0] : null; if (a) receipt = `${config.app.publicApiUrl}${a.path}`; } catch (_) { receipt = null; }
      return {
        orderId: q.order_id, kind: paymentKind(q), purpose: q.purpose, refId: q.ref_id, amount: Number(q.amount),
        remarks: q.remarks, items, status: q.status, cfPaymentId: q.cf_payment_id, bankRef: q.bank_ref, payMode: q.pay_mode,
        paidAt: q.paid_at, createdAt: q.created_at, receiptUrl: receipt,
      };
    });
  } catch (e) {
    if (e.code === 'ER_NO_SUCH_TABLE') return [];
    throw e;
  }
}

// GET /api/my/bookings
router.get('/bookings', wrap(async req => {
  const uid = req.user.sub;
  const lists = await Promise.all(SOURCES.map(([, sql]) => pool.query(`${sql} ORDER BY createdAt DESC LIMIT 100`, [uid]).then(r => r[0]).catch(() => [])));
  const pays = await quickOrders(uid);
  const out = [];
  for (const rows of lists) {
    for (const r of rows) {
      const mine = pays.filter(p => p.kind === r.kind && String(p.refId) === String(r.id));
      const pay = mine.find(p => p.status === 'paid') || mine[0] || null;
      const details = Object.entries(LABELS)
        .filter(([k]) => r[k] != null && r[k] !== '')
        .map(([k, label]) => [label, k === 'attendant' ? (r[k] ? 'Yes' : 'No') : String(r[k])]);
      out.push({
        key: `${r.kind}-${r.id}`, kind: r.kind, id: r.id, code: r.code || null, title: r.title, subtitle: r.subtitle || null,
        date: d10(r.date), slot: r.slot || null, status: r.status, createdAt: r.createdAt,
        amount: money(pay ? pay.amount : r.amount), details,
        payment: pay ? {
          orderId: pay.orderId, status: pay.status, amount: pay.amount, paidAt: pay.paidAt, mode: pay.payMode,
          cfPaymentId: pay.cfPaymentId, bankRef: pay.bankRef, receiptUrl: pay.status === 'paid' ? (pay.receiptUrl || `/api/my/receipts/${encodeURIComponent(pay.orderId)}.pdf`) : null,
        } : null,
      });
    }
  }
  out.sort((a, b) => (String(a.createdAt) < String(b.createdAt) ? 1 : -1));
  return out;
}));

// GET /api/my/transactions — every app checkout (paid / pending / failed)
router.get('/transactions', wrap(async req => {
  const rows = await quickOrders(req.user.sub);
  return rows.map(r => ({ ...r, receiptUrl: r.status === 'paid' ? (r.receiptUrl || `/api/my/receipts/${encodeURIComponent(r.orderId)}.pdf`) : null }));
}));

// GET /api/my/receipts/:orderId.pdf — receipt for a paid app checkout
// (regenerated on demand for payments made before receipts were emailed).
router.get('/receipts/:orderId.pdf', async (req, res, next) => {
  try {
    const orderId = req.params.orderId;
    const m = String(orderId).match(/^YIQ-(\d+)-/);
    if (!m || Number(m[1]) !== Number(req.user.sub)) return res.status(404).json({ success: false, message: 'Receipt not found' });
    const [[q]] = await pool.query('SELECT * FROM quick_orders WHERE order_id = ? AND user_id = ?', [orderId, req.user.sub]);
    if (!q || q.status !== 'paid') {
      // not marked yet? ask Cashfree once
      const raw = await cashfree.fetchOrder(orderId).catch(() => null);
      if (!raw || cashfree.mapOrderStatus(raw.order_status) !== 'paid') return res.status(404).json({ success: false, message: 'This payment is not completed' });
      events.quickPaid(req.user.sub, orderId, raw);
    }
    const [[u]] = await pool.query('SELECT name, email, mobile FROM users WHERE id = ?', [req.user.sub]);
    const cf = await cashfree.fetchPaymentDetails(orderId);
    let items = null; try { items = q && q.items ? JSON.parse(q.items) : null; } catch (_) { items = null; }
    const amount = Number(q ? q.amount : 0);
    const receiptNo = `YI-${String(q?.purpose || 'svc').slice(0, 3).toUpperCase()}-${String(orderId).split('-').pop()}`;
    const buf = await pdf.receiptPdfBuffer({
      receiptNo, title: 'Payment Receipt', paidAt: cf?.paidAt || q?.paid_at || new Date(), amount,
      resident: { name: u?.name, email: u?.email, mobile: u?.mobile },
      items: items && items.length
        ? items.map(i => ({ description: `${i.qty ? `${i.qty} × ` : ''}${i.name}`, amount: Number(i.amount ?? (Number(i.price || 0) * Number(i.qty || 1))) }))
        : [{ description: q?.remarks || 'App booking', amount }],
      payment: [['Receipt no.', receiptNo], ['Order ID', orderId], ['Transaction ID (Cashfree payment)', cf?.cfPaymentId || q?.cf_payment_id],
        ['Bank reference (UTR)', cf?.bankReference || q?.bank_ref], ['Payment mode', cf ? [cf.mode, cf.instrument].filter(Boolean).join(' · ') : q?.pay_mode],
        ['Status', 'PAID'], ['Paid on', pdf.fdatetime(cf?.paidAt || q?.paid_at || new Date())]],
    });
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="Receipt-${receiptNo}.pdf"`);
    return res.end(buf);
  } catch (e) { return next(e); }
});

module.exports = router;

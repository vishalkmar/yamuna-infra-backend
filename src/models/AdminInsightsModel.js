// Module dashboards for the admin portal (Services, Food, Healthcare, Mobility,
// Wellness & Spiritual, Temples, Transport, Amenities).
//
// Every module returns the same shape so ONE dashboard component renders them
// all:
//   records  — every booking/order normalised to
//              { id, code, kind, userId, residentName, residentMobile, item,
//                category, amount, status, serviceDate, createdAt, ...dims }
//   catalog  — what admins have set up (counts the app is showing right now)
//   lists    — module extras (top items, upcoming festivals, blackouts…)
//   statuses — the module's status vocabulary, in lifecycle order
// KPIs, filters and charts are computed in the browser from `records`, so every
// number on screen always matches the active filters.
const { pool } = require('../config/db');

async function q(sql, params = []) {
  try { const [rows] = await pool.query(sql, params); return rows; } catch (e) {
    if (e && (e.code === 'ER_NO_SUCH_TABLE' || e.code === 'ER_BAD_FIELD_ERROR')) return [];
    throw e;
  }
}
async function one(sql, params = []) { return (await q(sql, params))[0] || {}; }
const n = v => Number(v || 0);

const USER_COLS = 'u.name AS residentName, u.mobile AS residentMobile';

const MODULES = {
  services: {
    title: 'Services & Providers',
    statuses: ['booked', 'active', 'completed', 'cancelled'],
    dims: [['frequency', 'Frequency'], ['genderPref', 'Gender preference']],
    async records() {
      return q(`SELECT sb.id, CONCAT('SRV-', sb.id) AS code, 'service' AS kind, sb.user_id AS userId, ${USER_COLS},
                       COALESCE(sp.name, 'Any provider') AS item, COALESCE(c.name, 'Service') AS category,
                       sp.price_from AS amount, sb.status, sb.start_date AS serviceDate, sb.created_at AS createdAt,
                       sb.frequency, sb.gender_pref AS genderPref, sb.persons, sb.preferred_time AS slot
                  FROM service_bookings sb
                  LEFT JOIN users u ON u.id = sb.user_id
                  LEFT JOIN service_categories c ON c.id = sb.category_id
                  LEFT JOIN service_providers sp ON sp.id = sb.provider_id
                 ORDER BY sb.created_at DESC`);
    },
    async catalog() {
      const c = await one(`SELECT COUNT(*) AS total, SUM(is_active = 1) AS active FROM service_categories`);
      const p = await one(`SELECT COUNT(*) AS total, SUM(active = 1) AS active, SUM(featured = 1) AS featured,
                                  ROUND(AVG(rating), 1) AS rating, MIN(price_from) AS minPrice FROM service_providers`);
      const o = await one(`SELECT COUNT(*) AS total, SUM(is_active = 1) AS active FROM provider_offerings`);
      const e = await one(`SELECT COUNT(*) AS n, GROUP_CONCAT(c.name SEPARATOR ', ') AS names FROM service_categories c
                             WHERE c.is_active = 1 AND NOT EXISTS (SELECT 1 FROM service_providers p WHERE p.category_id = c.id AND p.active = 1)`);
      return [
        { label: 'Categories live', value: `${n(c.active)} / ${n(c.total)}` },
        { label: 'Providers live', value: `${n(p.active)} / ${n(p.total)}` },
        { label: 'Featured providers', value: n(p.featured) },
        { label: 'Offerings live', value: `${n(o.active)} / ${n(o.total)}` },
        { label: 'Avg provider rating', value: p.rating ? `★ ${p.rating}` : '—' },
        { label: 'Lowest price from', value: p.minPrice != null ? `₹${n(p.minPrice).toLocaleString('en-IN')}` : '—' },
        { label: n(e.n) ? `No provider: ${e.names}` : 'Categories without provider', value: n(e.n), tone: n(e.n) ? 'warn' : undefined },
      ];
    },
    async lists() {
      return {
        'Providers by category': await q(`SELECT c.name AS label, COUNT(p.id) AS value FROM service_categories c
                                            LEFT JOIN service_providers p ON p.category_id = c.id AND p.active = 1
                                           GROUP BY c.id ORDER BY value DESC`),
      };
    },
  },

  food: {
    title: 'Food Ordering',
    statuses: ['placed', 'preparing', 'out_for_delivery', 'delivered', 'active', 'paused', 'cancelled'],
    dims: [['kind', 'Order type'], ['dietType', 'Diet']],
    async records() {
      const orders = await q(`SELECT o.id, CONCAT('FO-', o.id) AS code, 'food_order' AS kind, o.user_id AS userId, ${USER_COLS},
                                     COALESCE((SELECT GROUP_CONCAT(CONCAT(i.name, ' ×', i.qty) SEPARATOR ', ') FROM food_order_items i WHERE i.order_id = o.id), 'Order') AS item,
                                     COALESCE((SELECT fc.name FROM food_order_items i JOIN food_items fi ON fi.id = i.item_id JOIN food_categories fc ON fc.id = fi.category_id WHERE i.order_id = o.id LIMIT 1), 'Food') AS category,
                                     o.total AS amount, o.status, DATE(o.created_at) AS serviceDate, o.created_at AS createdAt,
                                     (SELECT COALESCE(SUM(i.qty), 0) FROM food_order_items i WHERE i.order_id = o.id) AS qty,
                                     NULL AS dietType
                                FROM food_orders o LEFT JOIN users u ON u.id = o.user_id`);
      const meals = await q(`SELECT m.id, CONCAT('ML-', m.id) AS code, 'meal' AS kind, m.user_id AS userId, ${USER_COLS},
                                    CONCAT('Meal: ', m.meal_types) AS item, 'Daily meals' AS category, NULL AS amount,
                                    m.status, m.meal_date AS serviceDate, m.created_at AS createdAt, m.persons AS qty, m.diet_type AS dietType
                               FROM meal_orders m LEFT JOIN users u ON u.id = m.user_id`);
      const tiffin = await q(`SELECT s.id, CONCAT('TF-', s.id) AS code, 'tiffin' AS kind, s.user_id AS userId, ${USER_COLS},
                                     COALESCE(tp.name, CONCAT('Tiffin (', s.plan, ')')) AS item, 'Tiffin subscription' AS category,
                                     tp.price AS amount, s.status, s.start_date AS serviceDate, s.created_at AS createdAt,
                                     s.persons AS qty, s.diet_type AS dietType, s.next_renewal AS nextRenewal
                                FROM meal_subscriptions s LEFT JOIN users u ON u.id = s.user_id
                                LEFT JOIN tiffin_plans tp ON tp.id = s.plan_id`);
      return [...orders, ...meals, ...tiffin].sort((a, b) => (String(a.createdAt) < String(b.createdAt) ? 1 : -1));
    },
    async catalog() {
      const c = await one(`SELECT COUNT(*) AS total, SUM(is_active = 1) AS active FROM food_categories`);
      const i = await one(`SELECT COUNT(*) AS total, SUM(is_active = 1 AND sold_out = 0) AS live, SUM(sold_out = 1) AS soldOut,
                                  SUM(is_veg = 1) AS veg, ROUND(AVG(price)) AS avgPrice FROM food_items`);
      const t = await one(`SELECT COUNT(*) AS total, SUM(is_active = 1) AS active FROM tiffin_plans`);
      const e = await one(`SELECT COUNT(*) AS n, GROUP_CONCAT(c.name SEPARATOR ', ') AS names FROM food_categories c
                             WHERE c.is_active = 1 AND NOT EXISTS (SELECT 1 FROM food_items i WHERE i.category_id = c.id AND i.is_active = 1)`);
      return [
        { label: 'Categories live', value: `${n(c.active)} / ${n(c.total)}` },
        { label: 'Items available', value: `${n(i.live)} / ${n(i.total)}` },
        { label: 'Sold out', value: n(i.soldOut), tone: n(i.soldOut) ? 'warn' : undefined },
        { label: 'Veg items', value: n(i.total) ? `${Math.round((n(i.veg) / n(i.total)) * 100)}%` : '—' },
        { label: 'Avg item price', value: i.avgPrice != null ? `₹${n(i.avgPrice).toLocaleString('en-IN')}` : '—' },
        { label: 'Tiffin plans live', value: `${n(t.active)} / ${n(t.total)}` },
        { label: n(e.n) ? `Empty in app: ${e.names}` : 'Empty categories', value: n(e.n), tone: n(e.n) ? 'warn' : undefined },
      ];
    },
    async lists() {
      return {
        'Top items (qty sold)': await q(`SELECT i.name AS label, SUM(i.qty) AS value, SUM(i.qty * i.price) AS amount
                                           FROM food_order_items i JOIN food_orders o ON o.id = i.order_id AND o.status <> 'cancelled'
                                          GROUP BY i.name ORDER BY value DESC LIMIT 10`),
        'Items per category': await q(`SELECT c.name AS label, COUNT(i.id) AS value FROM food_categories c
                                         LEFT JOIN food_items i ON i.category_id = c.id AND i.is_active = 1
                                        GROUP BY c.id ORDER BY value DESC`),
      };
    },
  },

  healthcare: {
    title: 'Doctors & Healthcare',
    statuses: ['booked', 'placed', 'out_for_delivery', 'completed', 'delivered', 'no_show', 'cancelled'],
    dims: [['kind', 'Type'], ['consultationType', 'Consultation']],
    async records() {
      const appts = await q(`SELECT a.id, a.appointment_code AS code, 'appointment' AS kind, a.user_id AS userId, ${USER_COLS},
                                    COALESCE(d.name, 'Doctor') AS item, COALESCE(sp.name, d.specialty, 'General') AS category,
                                    d.fee AS amount, a.status, DATE(a.scheduled_at) AS serviceDate, a.created_at AS createdAt,
                                    a.consultation_type AS consultationType, a.patient_name AS patient, a.time_slot AS slot
                               FROM healthcare_appointments a LEFT JOIN users u ON u.id = a.user_id
                               LEFT JOIN doctors d ON d.id = a.doctor_id LEFT JOIN specialties sp ON sp.id = d.specialty_id`);
      const meds = await q(`SELECT m.id, CONCAT('MED-', m.id) AS code, 'medicine' AS kind, m.user_id AS userId, ${USER_COLS},
                                   m.items AS item, 'Medicine delivery' AS category, NULL AS amount, m.status,
                                   DATE(m.created_at) AS serviceDate, m.created_at AS createdAt, NULL AS consultationType
                              FROM medicine_orders m LEFT JOIN users u ON u.id = m.user_id`);
      return [...appts, ...meds].sort((a, b) => (String(a.createdAt) < String(b.createdAt) ? 1 : -1));
    },
    async catalog() {
      const d = await one(`SELECT COUNT(*) AS total, SUM(active = 1) AS active, ROUND(AVG(fee)) AS fee,
                                  ROUND(AVG(rating), 1) AS rating, ROUND(AVG(experience_years)) AS exp FROM doctors`);
      const s = await one(`SELECT COUNT(*) AS total, SUM(is_active = 1) AS active FROM specialties`);
      return [
        { label: 'Doctors live', value: `${n(d.active)} / ${n(d.total)}` },
        { label: 'Specialties live', value: `${n(s.active)} / ${n(s.total)}` },
        { label: 'Avg consultation fee', value: d.fee != null ? `₹${n(d.fee).toLocaleString('en-IN')}` : '—' },
        { label: 'Avg doctor rating', value: d.rating ? `★ ${d.rating}` : '—' },
        { label: 'Avg experience', value: d.exp != null ? `${d.exp} yrs` : '—' },
      ];
    },
    async lists() {
      return {
        'Doctors per specialty': await q(`SELECT COALESCE(sp.name, d.specialty, 'General') AS label, COUNT(*) AS value
                                            FROM doctors d LEFT JOIN specialties sp ON sp.id = d.specialty_id
                                           WHERE d.active = 1 GROUP BY label ORDER BY value DESC`),
      };
    },
  },

  mobility: {
    title: 'Mobility Aids',
    statuses: ['requested', 'confirmed', 'active', 'returned', 'cancelled'],
    dims: [['mode', 'Rent / Buy'], ['attendant', 'Attendant']],
    async records() {
      return q(`SELECT b.id, CONCAT('MOB-', b.id) AS code, 'mobility' AS kind, b.user_id AS userId, ${USER_COLS},
                       COALESCE(a.name, 'Aid') AS item, COALESCE(mc.name, a.category, 'Equipment') AS category,
                       b.total AS amount, b.status, b.start_date AS serviceDate, b.created_at AS createdAt,
                       b.mode, IF(b.with_attendant = 1, 'With attendant', 'No attendant') AS attendant, b.days
                  FROM mobility_bookings b LEFT JOIN users u ON u.id = b.user_id
                  LEFT JOIN mobility_aids a ON a.id = b.aid_id LEFT JOIN mobility_categories mc ON mc.id = a.category_id
                 ORDER BY b.created_at DESC`);
    },
    async catalog() {
      const a = await one(`SELECT COUNT(*) AS total, SUM(active = 1) AS active, SUM(attendant_available = 1) AS attendant,
                                  ROUND(AVG(rent_per_day)) AS rent, SUM(buy_price > 0) AS buyable FROM mobility_aids`);
      const c = await one(`SELECT COUNT(*) AS total, SUM(is_active = 1) AS active FROM mobility_categories`);
      return [
        { label: 'Aids live', value: `${n(a.active)} / ${n(a.total)}` },
        { label: 'Categories live', value: `${n(c.active)} / ${n(c.total)}` },
        { label: 'With attendant option', value: n(a.attendant) },
        { label: 'Available to buy', value: n(a.buyable) },
        { label: 'Avg rent / day', value: a.rent != null ? `₹${n(a.rent).toLocaleString('en-IN')}` : '—' },
      ];
    },
    async lists() {
      return {
        'Aids per category': await q(`SELECT COALESCE(mc.name, a.category, 'Other') AS label, COUNT(*) AS value
                                        FROM mobility_aids a LEFT JOIN mobility_categories mc ON mc.id = a.category_id
                                       WHERE a.active = 1 GROUP BY label ORDER BY value DESC`),
      };
    },
  },

  wellness: {
    title: 'Wellness & Spiritual',
    statuses: ['booked', 'completed', 'cancelled'],
    dims: [['therapistGender', 'Therapist'], ['duration', 'Duration']],
    async records() {
      return q(`SELECT b.id, CONCAT('WEL-', b.id) AS code, 'wellness' AS kind, b.user_id AS userId, ${USER_COLS},
                       COALESCE(t.name, 'Therapy') AS item, COALESCE(wc.name, t.category, 'Wellness') AS category,
                       t.price AS amount, b.status, b.visit_date AS serviceDate, b.created_at AS createdAt,
                       b.therapist_gender AS therapistGender, CONCAT(COALESCE(b.duration_min, t.duration_min, 0), ' min') AS duration,
                       b.time_slot AS slot
                  FROM wellness_bookings b LEFT JOIN users u ON u.id = b.user_id
                  LEFT JOIN wellness_therapies t ON t.id = b.therapy_id LEFT JOIN wellness_categories wc ON wc.id = t.category_id
                 ORDER BY b.created_at DESC`);
    },
    async catalog() {
      const t = await one(`SELECT COUNT(*) AS total, SUM(active = 1) AS active, SUM(is_package = 1) AS packages,
                                  ROUND(AVG(price)) AS price FROM wellness_therapies`);
      const c = await one(`SELECT COUNT(*) AS total, SUM(is_active = 1) AS active FROM wellness_categories`);
      const s = await one(`SELECT COUNT(*) AS total, SUM(is_active = 1) AS active, ROUND(AVG(price)) AS price FROM spiritual_services`);
      return [
        { label: 'Therapies live', value: `${n(t.active)} / ${n(t.total)}` },
        { label: 'Categories live', value: `${n(c.active)} / ${n(c.total)}` },
        { label: 'Packages', value: n(t.packages) },
        { label: 'Avg therapy price', value: t.price != null ? `₹${n(t.price).toLocaleString('en-IN')}` : '—' },
        { label: 'Spiritual services live', value: `${n(s.active)} / ${n(s.total)}` },
        { label: 'Avg puja/seva price', value: s.price != null ? `₹${n(s.price).toLocaleString('en-IN')}` : '—' },
      ];
    },
    async lists() {
      return {
        'Therapies per category': await q(`SELECT COALESCE(wc.name, t.category, 'Other') AS label, COUNT(*) AS value
                                             FROM wellness_therapies t LEFT JOIN wellness_categories wc ON wc.id = t.category_id
                                            WHERE t.active = 1 GROUP BY label ORDER BY value DESC`),
        'Spiritual services': await q(`SELECT name AS label, price AS value FROM spiritual_services WHERE is_active = 1 ORDER BY sort_order, id`),
      };
    },
  },

  temples: {
    title: 'Temple Directory & Darshan',
    statuses: ['booked', 'completed', 'cancelled'],
    dims: [['transport', 'Transport'], ['vip', 'VIP']],
    async records() {
      return q(`SELECT b.id, b.booking_code AS code, 'darshan' AS kind, b.user_id AS userId, ${USER_COLS},
                       COALESCE((SELECT GROUP_CONCAT(t.name SEPARATOR ', ') FROM darshan_booking_temples bt
                                  JOIN temples t ON t.id = bt.temple_id WHERE bt.booking_id = b.id), b.group_name, 'Darshan') AS item,
                       COALESCE(b.transport_type, 'Self') AS category, NULL AS amount, b.status,
                       b.visit_date AS serviceDate, b.created_at AS createdAt,
                       b.persons, b.senior_citizens AS seniors, IF(b.is_vip = 1, 'VIP', 'Regular') AS vip,
                       COALESCE(b.transport_type, 'Self') AS transport, b.visit_time_slot AS slot, b.special_puja AS puja
                  FROM darshan_bookings b LEFT JOIN users u ON u.id = b.user_id
                 ORDER BY b.created_at DESC`);
    },
    async catalog() {
      const t = await one(`SELECT COUNT(*) AS total, SUM(active = 1) AS active, SUM(featured = 1) AS featured,
                                  SUM(vip_available = 1) AS vip, SUM(crowd_status IN ('high','very_high')) AS crowded FROM temples`);
      const f = await one(`SELECT SUM(festival_date BETWEEN CURDATE() AND CURDATE() + INTERVAL 30 DAY) AS next30,
                                  SUM(festival_date >= CURDATE()) AS upcoming FROM temple_festivals WHERE active = 1`);
      return [
        { label: 'Temples live', value: `${n(t.active)} / ${n(t.total)}` },
        { label: 'Featured temples', value: n(t.featured) },
        { label: 'VIP darshan available', value: n(t.vip) },
        { label: 'High crowd right now', value: n(t.crowded), tone: n(t.crowded) ? 'warn' : undefined },
        { label: 'Festivals in next 30 days', value: n(f.next30) },
        { label: 'Upcoming festivals', value: n(f.upcoming) },
      ];
    },
    async lists() {
      return {
        'Upcoming festivals': await q(`SELECT CONCAT_WS(' · ', f.name, t.name) AS label, f.festival_date AS value
                                         FROM temple_festivals f LEFT JOIN temples t ON t.id = f.temple_id
                                        WHERE f.active = 1 AND f.festival_date >= CURDATE() ORDER BY f.festival_date LIMIT 10`),
        'Crowd status (live)': await q(`SELECT name AS label, crowd_status AS value FROM temples WHERE active = 1 ORDER BY sort_order, id`),
      };
    },
  },

  transport: {
    title: 'Transport (Cabs)',
    statuses: ['requested', 'confirmed', 'ongoing', 'completed', 'cancelled'],
    dims: [['distanceBand', 'Distance']],
    async records() {
      return q(`SELECT r.id, r.ride_code AS code, 'ride' AS kind, r.user_id AS userId, ${USER_COLS},
                       CONCAT(COALESCE(r.pickup_name, '?'), ' → ', COALESCE(r.drop_name, '?')) AS item,
                       COALESCE(v.label, 'Cab') AS category, r.fare AS amount, r.status,
                       DATE(r.created_at) AS serviceDate, r.created_at AS createdAt, r.distance_km AS distanceKm,
                       CASE WHEN r.distance_km IS NULL THEN 'Unknown' WHEN r.distance_km < 5 THEN '< 5 km'
                            WHEN r.distance_km < 15 THEN '5–15 km' WHEN r.distance_km < 50 THEN '15–50 km' ELSE '50+ km' END AS distanceBand
                  FROM rides r LEFT JOIN users u ON u.id = r.user_id LEFT JOIN vehicle_types v ON v.id = r.vehicle_type_id
                 ORDER BY r.created_at DESC`);
    },
    async catalog() {
      const v = await one(`SELECT COUNT(*) AS total, SUM(is_active = 1) AS active, MIN(base_fare) AS base, ROUND(AVG(per_km), 1) AS perKm FROM vehicle_types`);
      const p = await one(`SELECT COUNT(*) AS total, SUM(is_active = 1) AS active, SUM(is_temple = 1) AS temples FROM transport_places`);
      const f = await one(`SELECT surge_multiplier AS surge, min_fare AS minFare, night_charge AS night FROM fare_rules ORDER BY id LIMIT 1`);
      return [
        { label: 'Vehicle types live', value: `${n(v.active)} / ${n(v.total)}` },
        { label: 'Places live', value: `${n(p.active)} / ${n(p.total)}` },
        { label: 'Temple destinations', value: n(p.temples) },
        { label: 'Lowest base fare', value: v.base != null ? `₹${n(v.base).toLocaleString('en-IN')}` : '—' },
        { label: 'Avg per km', value: v.perKm != null ? `₹${v.perKm}` : '—' },
        { label: 'Surge / min fare', value: f.surge != null ? `${f.surge}× · ₹${n(f.minFare)}` : '—' },
      ];
    },
    async lists() {
      return {
        'Popular drops': await q(`SELECT drop_name AS label, COUNT(*) AS value FROM rides WHERE drop_name IS NOT NULL
                                   GROUP BY drop_name ORDER BY value DESC LIMIT 8`),
      };
    },
  },

  amenities: {
    title: 'Amenities & Clubhouse',
    statuses: ['booked', 'completed', 'cancelled'],
    dims: [['occasion', 'Occasion'], ['guestBand', 'Guests']],
    async records() {
      return q(`SELECT b.id, b.booking_code AS code, 'amenity' AS kind, b.user_id AS userId, ${USER_COLS},
                       COALESCE(a.name, 'Amenity') AS item, COALESCE(c.name, 'Facility') AS category,
                       (COALESCE(a.hourly_rate, 0) + COALESCE(a.deposit, 0)) AS amount, b.status,
                       b.booking_date AS serviceDate, b.created_at AS createdAt, b.time_slot AS slot,
                       COALESCE(NULLIF(b.occasion, ''), 'Not specified') AS occasion, b.guest_count AS guests,
                       CASE WHEN b.guest_count IS NULL OR b.guest_count = 0 THEN 'Not specified' WHEN b.guest_count <= 10 THEN '1–10'
                            WHEN b.guest_count <= 50 THEN '11–50' ELSE '50+' END AS guestBand
                  FROM amenity_bookings b LEFT JOIN users u ON u.id = b.user_id
                  LEFT JOIN amenities a ON a.id = b.amenity_id LEFT JOIN amenity_categories c ON c.id = a.category_id
                 ORDER BY b.created_at DESC`);
    },
    async catalog() {
      const a = await one(`SELECT COUNT(*) AS total, SUM(active = 1) AS active, SUM(capacity) AS capacity, ROUND(AVG(hourly_rate)) AS rate FROM amenities`);
      const c = await one(`SELECT COUNT(*) AS total, SUM(is_active = 1) AS active FROM amenity_categories`);
      const b = await one(`SELECT COUNT(*) AS upcoming FROM amenity_blackouts WHERE blackout_date >= CURDATE()`);
      return [
        { label: 'Facilities live', value: `${n(a.active)} / ${n(a.total)}` },
        { label: 'Categories live', value: `${n(c.active)} / ${n(c.total)}` },
        { label: 'Total capacity', value: n(a.capacity).toLocaleString('en-IN') },
        { label: 'Avg hourly rate', value: a.rate != null ? `₹${n(a.rate).toLocaleString('en-IN')}` : '—' },
        { label: 'Upcoming blackout days', value: n(b.upcoming), tone: n(b.upcoming) ? 'warn' : undefined },
      ];
    },
    async lists() {
      return {
        'Upcoming blackouts': await q(`SELECT CONCAT_WS(' · ', a.name, NULLIF(b.reason, '')) AS label, b.blackout_date AS value
                                         FROM amenity_blackouts b JOIN amenities a ON a.id = b.amenity_id
                                        WHERE b.blackout_date >= CURDATE() ORDER BY b.blackout_date LIMIT 10`),
      };
    },
  },
};

const AdminInsightsModel = {
  modules: Object.keys(MODULES),
  has(key) { return Object.prototype.hasOwnProperty.call(MODULES, key); },
  async get(key) {
    const m = MODULES[key];
    const [records, catalog, lists] = await Promise.all([m.records(), m.catalog(), m.lists()]);
    return {
      module: key,
      title: m.title,
      statuses: m.statuses,
      dims: m.dims.map(([field, label]) => ({ field, label })),
      today: new Date(Date.now() + 330 * 60000).toISOString().slice(0, 10),
      records: records.map(r => ({ ...r, amount: r.amount == null ? null : Number(r.amount) })),
      catalog,
      lists,
    };
  },
};

module.exports = AdminInsightsModel;

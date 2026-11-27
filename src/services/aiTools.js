// Live "tools" the AI can call to answer from REAL-TIME data (Module A15).
// Each tool maps to a read-only GET API; run() fetches current data directly
// from the model (no storage, no side effects — call & reply). The bot uses
// these when the user's question matches a tool's keywords.
const TempleModel = require('../models/TempleModel');
const HealthcareModel = require('../models/HealthcareModel');
const MealModel = require('../models/MealModel');
const TransportModel = require('../models/TransportModel');
const CommunityModel = require('../models/CommunityModel');
const WellnessModel = require('../models/WellnessModel');
const MobilityModel = require('../models/MobilityModel');
const RewardModel = require('../models/RewardModel');
const { pool } = require('../config/db');

// Small direct reads for data that has no public model method.
async function q(sql, params = []) { const [rows] = await pool.query(sql, params); return rows; }

const TOOLS = [
  { name: 'temples', route: 'GET /api/temples', keywords: ['temple', 'mandir', 'मंदिर', 'aarti', 'आरती', 'darshan', 'दर्शन', 'banke', 'bihari', 'prem mandir', 'iskcon', 'radha raman', 'crowd', 'bheed', 'भीड़', 'timing', 'khulta'], run: () => TempleModel.listTemples() },
  { name: 'festivals', route: 'GET /api/temples/:id/festivals', keywords: ['festival', 'त्योहार', 'tyohar', 'utsav', 'उत्सव', 'janmashtami', 'radhashtami', 'holi', 'होली', 'ekadashi', 'purnima', 'teej', 'kartik', 'diwali'],
    run: () => q(`SELECT f.name, f.festival_date AS date, f.significance, t.name AS temple
                   FROM temple_festivals f LEFT JOIN temples t ON t.id = f.temple_id
                  WHERE f.active = 1 AND f.festival_date >= CURDATE() - INTERVAL 1 DAY
                  ORDER BY f.festival_date ASC LIMIT 12`) },
  { name: 'doctors', route: 'GET /api/healthcare/doctors', keywords: ['doctor', 'डॉक्टर', 'daktar', 'physician', 'clinic', 'consult', 'cardio', 'pediatric', 'appointment', 'bimar', 'बीमार', 'fever', 'bukhar', 'बुखार', 'dard', 'दर्द', 'health', 'tabiyat', 'medicine', 'dawai', 'दवाई'], run: () => HealthcareModel.listDoctors({}) },
  { name: 'emergency', route: 'GET /api/sos/config', keywords: ['emergency', 'इमरजेंसी', 'sos', 'ambulance', 'एम्बुलेंस', 'police', 'fire', 'help number', 'helpline', 'urgent', 'accident'],
    run: async () => ({
      sos: (await q('SELECT sos_phone AS sosPhone FROM sos_config LIMIT 1'))[0] || null,
      services: await q('SELECT name, phone FROM emergency_services ORDER BY sort_order ASC, id ASC LIMIT 15'),
    }) },
  { name: 'food_menu', route: 'GET /api/meal/food/categories', keywords: ['food', 'खाना', 'khana', 'menu', 'eat', 'meal', 'breakfast', 'nashta', 'नाश्ता', 'lunch', 'dinner', 'order food', 'bhojan', 'भोजन', 'thali'], run: () => MealModel.listFoodCategories() },
  { name: 'tiffin_plans', route: 'GET /api/meal/tiffin/plans', keywords: ['tiffin', 'टिफिन', 'subscription', 'monthly food', 'satvik', 'jain'], run: () => MealModel.listTiffinPlans() },
  { name: 'home_services', route: 'GET /api/services', keywords: ['service', 'सेवा', 'cleaning', 'safai', 'सफाई', 'cook', 'maid', 'housekeeping', 'attendant', 'caretaker', 'plumber', 'electrician', 'nurse', 'helper'],
    run: () => q(`SELECT c.name AS category, p.name AS provider, p.tagline, p.gender, p.rating, p.price_from AS priceFrom
                   FROM service_providers p JOIN service_categories c ON c.id = p.category_id
                  WHERE p.active = 1 AND c.is_active = 1 ORDER BY c.sort_order, p.featured DESC, p.rating DESC LIMIT 20`) },
  { name: 'transport', route: 'GET /api/transport/vehicles', keywords: ['cab', 'कैब', 'taxi', 'टैक्सी', 'auto', 'ride', 'transport', 'gaadi', 'गाड़ी', 'car', 'bus', 'fare', 'kiraya', 'किराया', 'vehicle', 'shuttle'], run: () => TransportModel.listVehicles() },
  { name: 'places', route: 'GET /api/transport/places', keywords: ['place', 'jagah', 'जगह', 'pickup', 'drop', 'ghumne', 'घूमने', 'sightseeing', 'kahan jaye'],
    run: () => q('SELECT name, area, is_temple AS isTemple FROM transport_places WHERE is_active = 1 ORDER BY sort_order, id LIMIT 20') },
  { name: 'amenities', route: 'GET /api/amenities', keywords: ['amenity', 'amenities', 'clubhouse', 'club', 'hall', 'pool', 'court', 'lawn', 'gym', 'book facility', 'party'], run: () => CommunityModel.listAmenities() },
  { name: 'wellness', route: 'GET /api/wellness/therapies', keywords: ['wellness', 'spa', 'massage', 'maalish', 'मालिश', 'yoga', 'योग', 'meditation', 'dhyan', 'ध्यान', 'therapy', 'ayurveda', 'आयुर्वेद', 'panchakarma'], run: () => WellnessModel.listTherapies() },
  { name: 'spiritual', route: 'GET /api/spiritual/services', keywords: ['puja', 'पूजा', 'pooja', 'seva', 'havan', 'हवन', 'pandit', 'पंडित', 'rudrabhishek', 'satyanarayan', 'katha', 'कथा', 'paath'], run: () => WellnessModel.listSpiritualServices() },
  { name: 'mobility', route: 'GET /api/mobility/equipment', keywords: ['wheelchair', 'व्हीलचेयर', 'walker', 'mobility', 'scooter', 'crutch', 'commode', 'hospital bed'], run: () => MobilityModel.listAids({}) },
  { name: 'rewards', route: 'GET /api/rewards/offers', keywords: ['reward', 'points', 'offer', 'redeem', 'voucher', 'cashback', 'coupon'], run: () => RewardModel.listOffers() },
  { name: 'announcements', route: 'GET /api/community/announcements', keywords: ['announcement', 'notice', 'सूचना', 'suchna', 'maintenance', 'water supply', 'paani', 'bijli', 'बिजली', 'news'], run: () => CommunityModel.listAnnouncements() },
  { name: 'events', route: 'GET /api/community/events', keywords: ['event', 'events', 'कार्यक्रम', 'karyakram', 'celebration', 'workshop', 'satsang', 'सत्संग', 'kirtan', 'bhajan'], run: () => CommunityModel.listEvents() },
  { name: 'site_progress', route: 'GET /api/site', keywords: ['site', 'construction', 'nirman', 'निर्माण', 'progress', 'possession', 'kab milega', 'handover', 'project update'],
    run: async () => ({
      overview: (await q('SELECT title, address, progress_percent AS progressPercent, progress_note AS note, updated_at AS updatedAt FROM site_overview LIMIT 1'))[0] || null,
      latestUpdates: await q('SELECT title, LEFT(description, 200) AS description, posted_at AS postedAt FROM site_updates ORDER BY posted_at DESC LIMIT 4'),
    }) },
];

// Pick tools whose keywords appear in the question (max `limit`).
function matchTools(question, limit = 3) {
  const q = String(question || '').toLowerCase();
  const scored = TOOLS
    .map(t => ({ t, score: t.keywords.reduce((s, k) => s + (q.includes(k) ? 1 : 0), 0) }))
    .filter(x => x.score > 0)
    .sort((a, b) => b.score - a.score);
  return scored.slice(0, limit).map(x => x.t);
}

// Run matched tools and return a compact LIVE-DATA context block (or '').
async function gather(question) {
  const tools = matchTools(question);
  if (!tools.length) return { text: '', used: [] };
  const blocks = [];
  const used = [];
  const results = await Promise.allSettled(tools.map(t => t.run()));
  results.forEach((r, i) => {
    if (r.status !== 'fulfilled') return; // skip a failing tool
    const t = tools[i];
    // Drop image/url noise so more real facts fit in the budget.
    const json = JSON.stringify(r.value, (k, v) => (/(image|url|photo|icon)/i.test(k) ? undefined : v)).slice(0, 2500);
    blocks.push(`# ${t.name} (live, ${t.route})\n${json}`);
    used.push(t.name);
  });
  return { text: blocks.join('\n\n'), used };
}

module.exports = { TOOLS, matchTools, gather };

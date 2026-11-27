// Maintenance & Repairs catalog (Services ▸ Maintenance in the app).
// Created once, automatically, the first time the app asks for maintenance
// services — only if the category does not exist yet, so anything the office
// edits later in Admin ▸ Services & Providers is never overwritten.
// Each trade is a "provider" and its jobs are offerings with starting rates.
const { pool } = require('../config/db');

const CATALOG = [
  {
    name: 'Plumber', tagline: 'Leaks, taps, toilets, fittings & tanks', exp: 8, from: 199,
    offerings: [
      ['Tap / faucet repair or replacement', 'Leaking or broken tap, spare parts extra', 199, 'per tap'],
      ['Leakage fixing', 'Pipe / joint leak under sink or in bathroom', 299, 'per visit'],
      ['Toilet flush / cistern repair', 'Flush not working, running water', 249, 'per job'],
      ['Wash-basin / sink installation', 'Fit new basin or kitchen sink', 499, 'per unit'],
      ['Blockage clearing', 'Drain, sink or toilet choke removal', 349, 'per job'],
      ['Water tank cleaning', 'Overhead / underground tank (up to 1000 L)', 899, 'per tank'],
    ],
  },
  {
    name: 'Electrician', tagline: 'Switches, fans, lights, MCB & wiring', exp: 10, from: 149,
    offerings: [
      ['Switch / socket repair', 'Replace or repair a switch or socket', 149, 'per point'],
      ['Ceiling fan installation', 'Fit a new fan or replace old one', 249, 'per fan'],
      ['Light / tube-light fitting', 'Install LED, tube or decorative light', 199, 'per light'],
      ['MCB / fuse repair', 'Tripping MCB, fuse change, DB check', 299, 'per job'],
      ['Inverter / UPS installation', 'Install inverter with battery connection', 599, 'per unit'],
      ['Wiring inspection', 'Full flat safety check & report', 399, 'per visit'],
    ],
  },
  {
    name: 'Carpenter', tagline: 'Doors, locks, furniture & fittings', exp: 12, from: 199,
    offerings: [
      ['Door lock / hinge repair', 'Fix or replace lock, handle or hinge', 249, 'per door'],
      ['Furniture repair', 'Bed, sofa, table or chair repair', 399, 'per item'],
      ['Curtain rod / shelf installation', 'Drill & fit rods, shelves or frames', 199, 'per item'],
      ['Bed / wardrobe assembly', 'Assemble flat-pack furniture', 699, 'per item'],
      ['Kitchen cabinet repair', 'Channels, hinges, shutters alignment', 349, 'per job'],
    ],
  },
  {
    name: 'AC & Appliance Repair', tagline: 'AC, washing machine, fridge, geyser', exp: 9, from: 299,
    offerings: [
      ['AC service (split / window)', 'Filter, coil & drain cleaning', 499, 'per AC'],
      ['AC gas refill', 'Leak check + gas top-up', 2499, 'per AC'],
      ['AC installation / uninstallation', 'Split AC fitting with standard kit', 1299, 'per AC'],
      ['Washing machine repair', 'Inspection + minor repair, parts extra', 349, 'per visit'],
      ['Refrigerator repair', 'Inspection + minor repair, parts extra', 399, 'per visit'],
      ['Geyser repair / installation', 'Element, thermostat or new fitting', 299, 'per job'],
    ],
  },
  {
    name: 'Painter', tagline: 'Touch-ups, full rooms & waterproofing', exp: 11, from: 999,
    offerings: [
      ['Wall touch-up', 'Patch & paint marks or small areas', 999, 'per room'],
      ['Full room painting', 'Two coats, premium emulsion (paint included)', 4999, 'per room'],
      ['Seepage / damp treatment', 'Treat & repaint damp patches', 1499, 'per area'],
      ['Terrace / bathroom waterproofing', 'Coating with warranty', 35, 'per sq.ft'],
    ],
  },
  {
    name: 'Pest Control', tagline: 'Cockroach, termite, mosquito & more', exp: 7, from: 699,
    offerings: [
      ['Cockroach & ant treatment', 'Gel + spray, kitchen & bathrooms', 899, 'per flat'],
      ['Termite treatment', 'Drill-fill-seal, wood & walls', 2499, 'per flat'],
      ['Mosquito control', 'Indoor + balcony fogging', 699, 'per visit'],
      ['Bed-bug treatment', 'Two-visit treatment', 1499, 'per flat'],
    ],
  },
  {
    name: 'RO & Water Purifier', tagline: 'Service, filter change, installation', exp: 6, from: 399,
    offerings: [
      ['RO service', 'Cleaning + checks', 399, 'per visit'],
      ['Filter / membrane change', 'Genuine filters, price incl. parts', 999, 'per set'],
      ['RO installation', 'Wall mount + connections', 499, 'per unit'],
    ],
  },
];

let ensured = null;
function ensureMaintenanceCatalog() {
  if (!ensured) {
    ensured = (async () => {
      const [[cat]] = await pool.query("SELECT id FROM service_categories WHERE code = 'maintenance' LIMIT 1");
      if (cat) return;
      const [c] = await pool.query(
        "INSERT INTO service_categories (code, name, icon, is_active, sort_order) VALUES ('maintenance', 'Maintenance & Repairs', '🛠️', 1, 50)",
      );
      for (const [i, p] of CATALOG.entries()) {
        const [r] = await pool.query(
          `INSERT INTO service_providers (category_id, name, tagline, phone, gender, rating, experience_years, price_from, active, featured, sort_order)
           VALUES (?, ?, ?, '', 'any', 4.6, ?, ?, 1, 0, ?)`,
          [c.insertId, p.name, p.tagline, p.exp, p.from, i],
        );
        for (const [j, o] of p.offerings.entries()) {
          await pool.query(
            'INSERT INTO provider_offerings (provider_id, name, description, price, unit, is_active, sort_order) VALUES (?, ?, ?, ?, ?, 1, ?)',
            [r.insertId, o[0], o[1], o[2], o[3], j],
          );
        }
      }
      console.log('[services] Maintenance & Repairs catalog created');
    })().catch(e => { ensured = null; throw e; });
  }
  return ensured;
}

module.exports = { ensureMaintenanceCatalog, CATALOG };

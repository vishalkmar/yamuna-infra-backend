// Add missing columns on first use (additive only; never drops or alters data).
// Lets new optional fields ship without a manual migration step on Render.
const { pool } = require('../config/db');

const done = new Map();
function ensureColumns(table, columns) {
  if (!done.has(table)) {
    done.set(table, (async () => {
      const [rows] = await pool.query(
        'SELECT COLUMN_NAME AS c FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ?', [table],
      );
      const have = new Set(rows.map(r => r.c));
      for (const [name, ddl] of Object.entries(columns)) {
        if (!have.has(name)) await pool.query(`ALTER TABLE \`${table}\` ADD COLUMN \`${name}\` ${ddl}`);
      }
    })().catch(e => { done.delete(table); throw e; }));
  }
  return done.get(table);
}

module.exports = { ensureColumns };

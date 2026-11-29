const { pool } = require('../config/db');

// OTPs are stored only as an HMAC hash (see authService.hashCode). The `code`
// column was VARCHAR(10) for plain codes; widen it once so a hash fits.
let widened = null;
function ensureHashColumn() {
  if (!widened) {
    widened = (async () => {
      const [rows] = await pool.query(
        `SELECT CHARACTER_MAXIMUM_LENGTH AS len FROM information_schema.COLUMNS
         WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'otps' AND COLUMN_NAME = 'code'`,
      );
      if (rows[0] && Number(rows[0].len) < 64) await pool.query('ALTER TABLE otps MODIFY COLUMN code VARCHAR(64) NOT NULL');
    })().catch(e => { widened = null; throw e; });
  }
  return widened;
}

const OtpModel = {
  // A new code always replaces the old ones for that identifier.
  // Expiry is computed by MySQL (NOW() + ttl) so it is compared in the same
  // clock/time zone as findLatestActive's NOW().
  async create({ mobile, code, ttlSeconds = 300 }) {
    await ensureHashColumn();
    await pool.query('UPDATE otps SET consumed = 1 WHERE mobile = ? AND consumed = 0', [mobile]);
    await pool.query(
      'INSERT INTO otps (mobile, code, expires_at, consumed) VALUES (?, ?, NOW() + INTERVAL ? SECOND, 0)',
      [mobile, code, Number(ttlSeconds) || 300],
    );
  },

  async findLatestActive(mobile) {
    const [rows] = await pool.query(
      `SELECT id, code, expires_at, attempts
       FROM otps
       WHERE mobile = ? AND consumed = 0 AND expires_at > NOW()
       ORDER BY id DESC LIMIT 1`,
      [mobile],
    );
    return rows[0] || null;
  },

  async incrementAttempts(id) {
    await pool.query('UPDATE otps SET attempts = attempts + 1 WHERE id = ?', [id]);
  },

  // Reserve one of the 5 tries atomically (parallel guesses can't exceed 5).
  async claimAttempt(id) {
    const [r] = await pool.query('UPDATE otps SET attempts = attempts + 1 WHERE id = ? AND attempts < 5', [id]);
    return r.affectedRows === 1;
  },

  // Single use: the UPDATE only succeeds once, so two parallel verifies of the
  // same code can't both log in.
  async markConsumed(id) {
    const [r] = await pool.query('UPDATE otps SET consumed = 1 WHERE id = ? AND consumed = 0', [id]);
    return r && r.affectedRows !== undefined ? r.affectedRows > 0 : true;
  },
};

module.exports = OtpModel;

const { pool } = require('../config/db');
const { ensureColumns } = require('../utils/ensureColumns');
const ensureReminderCols = () => ensureColumns('medication_reminders', {
  note: 'VARCHAR(300) NULL', category: 'VARCHAR(30) NULL',
  // Alarm-clock fields: on/off, repeat rule, several times a day, one-off date.
  enabled: 'TINYINT(1) NOT NULL DEFAULT 1', repeat_mode: "VARCHAR(12) NOT NULL DEFAULT 'daily'",
  days: 'VARCHAR(20) NULL', times: 'VARCHAR(400) NULL', once_date: 'DATE NULL',
});
const DAYS_FOR = { daily: [0, 1, 2, 3, 4, 5, 6], weekdays: [1, 2, 3, 4, 5], weekends: [0, 6] };
function cleanTimes(times, fallback) {
  const list = (Array.isArray(times) && times.length ? times : [fallback]).filter(t => /^\d{2}:\d{2}$/.test(String(t)));
  return [...new Set(list)].sort().slice(0, 12);
}
function reminderRow(rm) {
  const repeat = ['once', 'daily', 'weekdays', 'weekends', 'custom'].includes(rm.repeat) ? rm.repeat : 'daily';
  const days = repeat === 'custom' ? [...new Set((rm.days || []).map(Number).filter(d => d >= 0 && d <= 6))].sort() : (DAYS_FOR[repeat] || []);
  const times = cleanTimes(rm.times, rm.timeLabel || '08:00');
  return { repeat, days: repeat === 'custom' && !days.length ? DAYS_FOR.daily : days, times };
}

const CompanionModel = {
  // ---- Wellness check-ins ----
  async addCheckin(c) {
    const [r] = await pool.query(
      `INSERT INTO companion_checkins (user_id, mood_score, health_note, activities, pain_level)
       VALUES (?, ?, ?, ?, ?)`,
      [c.userId, c.moodScore, c.healthNote || null, (c.activities || []).join(',') || null, c.painLevel ?? null],
    );
    return { id: r.insertId };
  },

  async listCheckins(userId, limit = 14) {
    const [rows] = await pool.query(
      `SELECT id, mood_score AS moodScore, health_note AS healthNote, activities,
              pain_level AS painLevel, created_at AS createdAt
       FROM companion_checkins WHERE user_id = ? ORDER BY created_at DESC, id DESC LIMIT ?`,
      [userId, limit],
    );
    return rows.map(r => ({ ...r, activities: r.activities ? r.activities.split(',') : [] }));
  },

  // ---- Medication reminders ----
  async addReminder(rm) {
    await ensureReminderCols();
    const x = reminderRow(rm);
    const [r] = await pool.query(
      `INSERT INTO medication_reminders (user_id, medicine, dosage, note, category, time_label, times, repeat_mode, days, once_date, enabled)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)`,
      [rm.userId, rm.medicine, rm.dosage ? String(rm.dosage).slice(0, 80) : null, rm.note || null, rm.category || 'other',
       x.times[0], JSON.stringify(x.times), x.repeat, x.days.join(','), x.repeat === 'once' && rm.date ? rm.date : null],
    );
    return { id: r.insertId, ...x };
  },

  async updateReminder(userId, id, rm) {
    await ensureReminderCols();
    const x = reminderRow(rm);
    const [r] = await pool.query(
      `UPDATE medication_reminders SET medicine = ?, note = ?, dosage = ?, category = ?, time_label = ?, times = ?, repeat_mode = ?, days = ?,
         once_date = ?, enabled = COALESCE(?, enabled) WHERE id = ? AND user_id = ? AND active = 1`,
      [rm.medicine, rm.note || null, rm.note ? String(rm.note).slice(0, 80) : null, rm.category || 'other', x.times[0], JSON.stringify(x.times),
       x.repeat, x.days.join(','), x.repeat === 'once' && rm.date ? rm.date : null,
       rm.enabled == null ? null : (rm.enabled ? 1 : 0), id, userId],
    );
    return r.affectedRows > 0;
  },

  async setReminderEnabled(userId, id, enabled) {
    await ensureReminderCols();
    const [r] = await pool.query('UPDATE medication_reminders SET enabled = ? WHERE id = ? AND user_id = ? AND active = 1', [enabled ? 1 : 0, id, userId]);
    return r.affectedRows > 0;
  },

  async listReminders(userId) {
    await ensureReminderCols();
    const [rows] = await pool.query(
      `SELECT id, medicine, dosage, note, category, time_label AS timeLabel, times, repeat_mode AS \`repeat\`, days,
              DATE_FORMAT(once_date, '%Y-%m-%d') AS date, enabled, active, created_at AS createdAt
       FROM medication_reminders WHERE user_id = ? AND active = 1 ORDER BY time_label ASC`,
      [userId],
    );
    return rows.map(r => {
      let times = null; try { times = r.times ? JSON.parse(r.times) : null; } catch (_) { times = null; }
      return {
        ...r, active: !!r.active, enabled: r.enabled == null ? true : !!r.enabled,
        title: r.medicine, note: r.note || r.dosage || null, category: r.category || 'medicine',
        times: times && times.length ? times : [r.timeLabel], repeat: r.repeat || 'daily',
        days: r.days ? r.days.split(',').filter(Boolean).map(Number) : [0, 1, 2, 3, 4, 5, 6],
      };
    });
  },

  async deactivateReminder(userId, reminderId) {
    const [r] = await pool.query(
      `UPDATE medication_reminders SET active = 0 WHERE id = ? AND user_id = ?`,
      [reminderId, userId],
    );
    return r.affectedRows > 0;
  },

  // ---- AI chat ----
  async addMessage(userId, role, content) {
    const [r] = await pool.query(
      `INSERT INTO ai_messages (user_id, role, content) VALUES (?, ?, ?)`,
      // Column is VARCHAR(1000); a long LLM reply must not fail the whole chat
      // request after the answer was already generated.
      [userId, role, String(content ?? '').slice(0, 1000)],
    );
    return r.insertId;
  },

  async listMessages(userId, limit = 50) {
    const [rows] = await pool.query(
      `SELECT id, role, content, created_at AS createdAt
       FROM ai_messages WHERE user_id = ? ORDER BY id ASC LIMIT ?`,
      [userId, limit],
    );
    return rows;
  },
};

module.exports = CompanionModel;

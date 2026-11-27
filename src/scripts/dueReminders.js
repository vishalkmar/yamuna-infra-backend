// Payment reminders — also run automatically inside the API every hour
// (see customerEvents.startScheduler). Manual run: node src/scripts/dueReminders.js
require('dotenv').config();
const { pool } = require('../config/db');
const { runDueReminders } = require('../services/customerEvents');

runDueReminders()
  .then(r => { console.log('[reminders]', r); return pool.end(); })
  .catch(err => { console.error('[reminders] fatal:', err.message); process.exit(1); });

const express = require('express');
const { requireAdmin } = require('../../middleware/requireAdmin');
const ctrl = require('../../controllers/adminStatsController');

const router = express.Router();

router.get('/overview', requireAdmin(), ctrl.overview);
router.get('/timeseries', requireAdmin(), ctrl.timeseries);
router.get('/activity', requireAdmin(), ctrl.activity);
// Whole system at a glance (Dashboard)
router.get('/command-center', requireAdmin(), (req, res, next) => require('../../models/CommandCenterModel').get()
  .then(data => res.json({ success: true, message: 'OK', data })).catch(next));

module.exports = router;

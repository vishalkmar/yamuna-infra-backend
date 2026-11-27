// Read-only CRM & dashboard endpoints (any authenticated admin).
const express = require('express');
const { requireAdmin } = require('../../middleware/requireAdmin');
const ctrl = require('../../controllers/adminCrmController');

const crm = express.Router();
crm.get('/overview', requireAdmin(), ctrl.overview);
crm.get('/residents/:id', requireAdmin(), ctrl.resident);
crm.get('/dockets', requireAdmin(), ctrl.dockets);
crm.get('/property-book', requireAdmin(), ctrl.propertyBook);

const insights = express.Router();
insights.get('/:module', requireAdmin(), ctrl.insights);

module.exports = { crm, insights };

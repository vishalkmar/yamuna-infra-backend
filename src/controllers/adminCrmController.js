const asyncHandler = require('../utils/asyncHandler');
const { success } = require('../utils/response');
const AppError = require('../utils/AppError');
const CRM = require('../models/AdminCrmModel');
const Insights = require('../models/AdminInsightsModel');

// GET /api/admin/crm/overview — every resident's financial + activity roll-up
// and the flat installment ledger (Users & Residents dashboard).
exports.overview = asyncHandler(async (req, res) => success(res, await CRM.overview()));

// GET /api/admin/crm/residents/:id — 360° view of one resident.
exports.resident = asyncHandler(async (req, res) => {
  const data = await CRM.resident360(req.params.id);
  if (!data) throw new AppError('Resident not found', 404);
  return success(res, data);
});

// GET /api/admin/crm/dockets — booking-docket register + coverage.
exports.dockets = asyncHandler(async (req, res) => success(res, await CRM.dockets()));

// GET /api/admin/insights/:module — module dashboard dataset.
exports.insights = asyncHandler(async (req, res) => {
  const key = req.params.module;
  if (!Insights.has(key)) throw new AppError(`Unknown module '${key}'. Use one of: ${Insights.modules.join(', ')}`, 404);
  return success(res, await Insights.get(key));
});

// GET /api/admin/crm/property-book — property bookings + payments dataset
// (Payments & Transactions and Property Bookings dashboards).
exports.propertyBook = asyncHandler(async (req, res) => success(res, await CRM.propertyBook()));

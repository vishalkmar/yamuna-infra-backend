const asyncHandler = require('../utils/asyncHandler');
const { success } = require('../utils/response');
const AppError = require('../utils/AppError');
const M = require('../models/AdminAuditModel');

// ---------- Audit log ----------
exports.list = asyncHandler(async (req, res) => {
  const { adminId, entity, action, from, to, page, pageSize } = req.query;
  return success(res, await M.list({ adminId, entity, action, from, to, page, pageSize }));
});

// ---------- Admin team ----------
exports.listAdmins = asyncHandler(async (req, res) => success(res, await M.listAdmins()));

exports.createAdmin = asyncHandler(async (req, res) => {
  const r = await M.createAdmin(req.body);
  if (r.conflict) throw new AppError('An admin with that email already exists', 409);
  return success(res, r, 'Admin created', 201);
});

exports.updateAdmin = asyncHandler(async (req, res) => {
  // Prevent an admin from locking themselves out (deactivating own account).
  if (Number(req.params.id) === Number(req.admin.sub) && req.body.isActive === false) {
    throw new AppError('You cannot deactivate your own account', 400);
  }
  // Never leave the portal without an active superadmin.
  if (req.body.role !== 'superadmin' || req.body.isActive === false) {
    const { pool } = require('../config/db');
    const [[t]] = await pool.query("SELECT role, is_active FROM admins WHERE id = ?", [req.params.id]);
    if (t && t.role === 'superadmin' && t.is_active) {
      const [[c]] = await pool.query("SELECT COUNT(*) AS n FROM admins WHERE role = 'superadmin' AND is_active = 1");
      if (Number(c.n) <= 1) throw new AppError('This is the only active superadmin — add another superadmin first.', 400);
    }
  }
  const ok = await M.updateAdmin(req.params.id, req.body);
  if (!ok) throw new AppError('Admin not found', 404);
  // Password reset, deactivation or a role change ends that admin's sessions.
  await require('../services/authSessions').revokeAll('admin', Number(req.params.id));
  return success(res, { id: Number(req.params.id) }, 'Admin updated');
});

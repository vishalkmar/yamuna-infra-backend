const asyncHandler = require('../utils/asyncHandler');
const { success } = require('../utils/response');
const authService = require('../services/authService');

exports.sendOtp = asyncHandler(async (req, res) => {
  const { mobile } = req.body;
  const data = await authService.sendOtp(mobile);
  return success(res, data, 'If this number is registered, a code has been sent.');
});

exports.verifyOtp = asyncHandler(async (req, res) => {
  const { mobile, otp } = req.body;
  const data = await authService.verifyOtp(mobile, otp);
  return success(res, data, 'Login successful');
});

exports.sendEmailOtp = asyncHandler(async (req, res) => {
  const { email } = req.body;
  const data = await authService.sendEmailOtp(email);
  return success(res, data, 'If this email is registered, a code has been sent.');
});

exports.verifyEmailOtp = asyncHandler(async (req, res) => {
  const { email, otp } = req.body;
  const data = await authService.verifyEmailOtp(email, otp);
  return success(res, data, 'Login successful');
});

// POST /api/auth/logout — this device only
exports.logout = asyncHandler(async (req, res) => {
  await require('../services/authSessions').revokeToken(req.user);
  return success(res, { loggedOut: true }, 'Logged out');
});

// POST /api/auth/logout-all — every device
exports.logoutAll = asyncHandler(async (req, res) => {
  await require('../services/authSessions').revokeAll('user', req.user.sub);
  return success(res, { loggedOut: true }, 'Logged out of all devices');
});

// GET /api/auth/download-ticket — 2-minute token for one PDF download link
exports.downloadTicket = asyncHandler(async (req, res) => {
  const ticket = require('../services/authSessions').sign('user', { sub: req.user.sub, purpose: 'dl' }, { expiresIn: 120 });
  return success(res, { ticket, expiresInSeconds: 120 });
});

exports.me = asyncHandler(async (req, res) => {
  return success(res, { user: req.user });
});

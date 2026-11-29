const asyncHandler = require('../utils/asyncHandler');
const { success } = require('../utils/response');
const adminAuthService = require('../services/adminAuthService');
const sessions = require('../services/authSessions');
const cookie = require('../utils/sessionCookie');
const { ADMIN_COOKIE, signAdminToken } = require('../middleware/requireAdmin');

function startSession(res, s) {
  cookie.set(res, ADMIN_COOKIE, s.token, Math.max(0, s.payload.exp * 1000 - Date.now()));
  // The token is also returned so the page can keep it IN MEMORY (never in
  // localStorage) when the browser blocks the cookie.
  return { token: s.token, csrfToken: s.csrfToken, admin: s.admin, expiresAt: s.payload.exp * 1000 };
}

// POST /api/admin/auth/login  — step 1: password
exports.login = asyncHandler(async (req, res) => {
  const data = await adminAuthService.login(req.body.email, req.body.password);
  return success(res, data, data.method === 'totp' ? 'Enter the code from your authenticator app' : 'A verification code was sent to your email');
});

// POST /api/admin/auth/verify — step 2: second factor
exports.verify = asyncHandler(async (req, res) => {
  const s = await adminAuthService.verify(req.body.challenge, req.body.code, req.body.method);
  return success(res, startSession(res, s), 'Login successful');
});

// POST /api/admin/auth/login/email-code — send an email code instead of TOTP
exports.sendLoginEmail = asyncHandler(async (req, res) => {
  await adminAuthService.sendLoginEmail(req.body.challenge);
  return success(res, { sent: true }, 'A verification code was sent to your email');
});

// GET /api/admin/auth/me
exports.me = asyncHandler(async (req, res) => {
  const admin = await adminAuthService.me(req.admin.sub);
  return success(res, { ...admin, csrfToken: sessions.csrfFor(req.admin), expiresAt: req.admin.exp * 1000 });
});

// POST /api/admin/auth/logout
exports.logout = asyncHandler(async (req, res) => {
  await sessions.revokeToken(req.admin);
  cookie.clear(res, ADMIN_COOKIE);
  return success(res, { loggedOut: true }, 'Logged out');
});

// POST /api/admin/auth/logout-all — end every session of this admin
exports.logoutAll = asyncHandler(async (req, res) => {
  await sessions.revokeAll('admin', req.admin.sub);
  cookie.clear(res, ADMIN_COOKIE);
  return success(res, { loggedOut: true }, 'Logged out of all devices');
});

// GET /api/admin/auth/ws-ticket — 60-second ticket for the live WebSocket
exports.wsTicket = asyncHandler(async (req, res) => {
  const ticket = signAdminToken({ sub: req.admin.sub, role: req.admin.role, purpose: 'ws' }, { expiresIn: 60 });
  return success(res, { ticket });
});

// POST /api/admin/auth/change-password — ends all other sessions
exports.changePassword = asyncHandler(async (req, res) => {
  const { currentPassword, newPassword } = req.body;
  await adminAuthService.changePassword(req.admin, currentPassword, newPassword);
  const admin = await adminAuthService.me(req.admin.sub);
  const token = signAdminToken({ sub: admin.id, role: admin.role, name: admin.name, amr: req.admin.amr });
  const payload = await sessions.verify('admin', token);
  const data = startSession(res, { token, payload, csrfToken: sessions.csrfFor(payload), admin: adminAuthService.publicAdmin(admin) });
  return success(res, { changed: true, ...data }, 'Password changed. Other devices were signed out.');
});

// ---- Authenticator app (TOTP). Each change needs an emailed code first.
exports.mfaEmailCode = asyncHandler(async (req, res) => {
  await adminAuthService.requestMfaChangeCode(req.admin.sub, req.body.purpose);
  return success(res, { sent: true }, 'A verification code was sent to your email');
});
exports.totpSetup = asyncHandler(async (req, res) => {
  const data = await adminAuthService.startTotpSetup(req.admin.sub, req.body.emailCode);
  return success(res, data, 'Scan the QR code in your authenticator app');
});
exports.totpConfirm = asyncHandler(async (req, res) => {
  const data = await adminAuthService.confirmTotpSetup(req.admin.sub, req.body.code);
  return success(res, data, 'Authenticator app enabled');
});
exports.totpDisable = asyncHandler(async (req, res) => {
  const data = await adminAuthService.disableTotp(req.admin.sub, req.body.emailCode, req.body.code);
  return success(res, data, 'Authenticator app disabled');
});

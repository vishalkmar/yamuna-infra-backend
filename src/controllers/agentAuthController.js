const asyncHandler = require('../utils/asyncHandler');
const { success } = require('../utils/response');
const agentAuthService = require('../services/agentAuthService');
const sessions = require('../services/authSessions');
const cookie = require('../utils/sessionCookie');
const { AGENT_COOKIE } = require('../middleware/requireAgent');

// POST /api/agent/auth/register
exports.register = asyncHandler(async (req, res) => {
  const data = await agentAuthService.register(req.body);
  return success(res, data, 'Registration received — pending admin approval', 201);
});

// POST /api/agent/auth/login
exports.login = asyncHandler(async (req, res) => {
  const { email, password } = req.body;
  const { token, payload, csrfToken, agent } = await agentAuthService.login(email, password);
  cookie.set(res, AGENT_COOKIE, token, Math.max(0, payload.exp * 1000 - Date.now()));
  return success(res, { token, csrfToken, agent, expiresAt: payload.exp * 1000 }, 'Login successful');
});

// GET /api/agent/auth/me
exports.me = asyncHandler(async (req, res) => {
  const agent = await agentAuthService.me(req.agent.sub);
  return success(res, { ...agent, csrfToken: sessions.csrfFor(req.agent) });
});

// POST /api/agent/auth/logout
exports.logout = asyncHandler(async (req, res) => {
  await sessions.revokeToken(req.agent);
  cookie.clear(res, AGENT_COOKIE);
  return success(res, { loggedOut: true }, 'Logged out');
});

// POST /api/agent/auth/change-password — signs out every session
exports.changePassword = asyncHandler(async (req, res) => {
  const { currentPassword, newPassword } = req.body;
  const data = await agentAuthService.changePassword(req.agent.sub, currentPassword, newPassword);
  cookie.clear(res, AGENT_COOKIE);
  return success(res, { ...data, reLogin: true }, 'Password changed. Please sign in again.');
});

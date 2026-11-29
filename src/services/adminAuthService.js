// Admin portal sign-in: password → second factor → session.
//
//   1. POST /login {email,password}   → { mfaRequired, method, challenge }
//      (challenge = 5-minute token that can do nothing except finish step 2)
//   2. POST /verify {challenge, code} → session (httpOnly cookie + in-memory token + CSRF)
//
// Every failure says the same thing, so nothing reveals whether an email is an
// admin, whether the account is locked, or which factor failed.
const bcrypt = require('bcryptjs');
const AdminModel = require('../models/AdminModel');
const AppError = require('../utils/AppError');
const sessions = require('./authSessions');
const mfa = require('./adminMfa');
const { signAdminToken } = require('../middleware/requireAdmin');

const GENERIC = 'Invalid email or password';
const BAD_CODE = 'Invalid or expired code';
// Compared against when the email is unknown, so timing matches a real check.
const DUMMY_HASH = '$2a$10$CwTycUXWue0Thq9StjUM0uJ8.ZpQTxkC6r1Ce.TO1WZo9oHrL3j2u';

function publicAdmin(row) {
  return { id: row.id, name: row.name, email: row.email, role: row.role };
}

async function login(email, password) {
  const admin = await AdminModel.findByEmail(String(email).toLowerCase().trim());
  const ok = await bcrypt.compare(String(password), admin ? admin.password_hash : DUMMY_HASH);
  if (!admin || !admin.is_active) throw new AppError(GENERIC, 401);
  if (await mfa.isLocked(admin.id)) throw new AppError(GENERIC, 401);
  if (!ok) { await mfa.recordFailure(admin.id); throw new AppError(GENERIC, 401); }

  const st = await mfa.state(admin.id);
  const method = st.totp_enabled ? 'totp' : 'email';
  if (method === 'email') {
    const sent = await mfa.sendEmailCode(admin, 'login');
    if (!sent) throw new AppError('Could not send the verification email. Please try again.', 502);
  }
  const challenge = signAdminToken({ sub: admin.id, mfa: 'pending', method }, { expiresIn: '5m' });
  return { mfaRequired: true, method, challenge };
}

async function readChallenge(challenge) {
  let p;
  try { p = await sessions.verify('admin', challenge); } catch (_) { p = null; }
  if (!p || p.mfa !== 'pending') throw new AppError('Your sign-in expired. Please start again.', 401);
  const admin = await AdminModel.findById(p.sub);
  if (!admin || !admin.is_active) throw new AppError('Your sign-in expired. Please start again.', 401);
  return { p, admin };
}

// Switch a TOTP login to an emailed code (lost phone etc.).
async function sendLoginEmail(challenge) {
  const { admin } = await readChallenge(challenge);
  if (await mfa.isLocked(admin.id)) throw new AppError(BAD_CODE, 401);
  await mfa.sendEmailCode(admin, 'login');
  return { sent: true };
}

async function verify(challenge, code, method) {
  const { p, admin } = await readChallenge(challenge);
  if (await mfa.isLocked(admin.id)) throw new AppError(BAD_CODE, 401);
  const use = method === 'email' ? 'email' : p.method;
  const ok = use === 'totp' ? await mfa.checkTotp(admin.id, code) : await mfa.checkEmailCode(admin.id, 'login', code);
  if (!ok) { await mfa.recordFailure(admin.id); throw new AppError(BAD_CODE, 401); }
  // The challenge is single use: exactly one request can turn it into a session
  // (the code checks themselves are also atomic).
  if (!(await sessions.claimOnce(p))) throw new AppError('Your sign-in expired. Please start again.', 401);
  await mfa.clearFailures(admin.id);
  await AdminModel.touchLastLogin(admin.id);
  const token = signAdminToken({ sub: admin.id, role: admin.role, name: admin.name, amr: use });
  const payload = await sessions.verify('admin', token);
  return { token, csrfToken: sessions.csrfFor(payload), admin: publicAdmin(admin), payload };
}

async function me(adminId) {
  const admin = await AdminModel.findById(adminId);
  if (!admin || !admin.is_active) throw new AppError('Session expired. Please sign in again.', 401);
  const st = await mfa.state(adminId);
  return { ...admin, totpEnabled: Boolean(st.totp_enabled) };
}

async function changePassword(adminPayload, currentPassword, newPassword) {
  const row = await AdminModel.findByIdWithHash(adminPayload.sub);
  if (!row) throw new AppError('Session expired. Please sign in again.', 401);
  const ok = await bcrypt.compare(currentPassword, row.password_hash);
  if (!ok) throw new AppError('Current password is incorrect', 400);
  if (currentPassword === newPassword) throw new AppError('New password must be different', 400);
  const hash = await bcrypt.hash(newPassword, 12);
  await AdminModel.updatePasswordHash(adminPayload.sub, hash);
  // Every other session (other browsers, a stolen token) ends now.
  await sessions.revokeAll('admin', adminPayload.sub);
  return { changed: true };
}

// ---- Authenticator app: each change needs an email code to the admin's own mail.
async function requestMfaChangeCode(adminId, purpose) {
  const admin = await AdminModel.findById(adminId);
  const sent = await mfa.sendEmailCode(admin, purpose);
  if (!sent) throw new AppError('Could not send the verification email. Please try again.', 502);
  return { sent: true };
}

async function startTotpSetup(adminId, emailCode) {
  if (!(await mfa.checkEmailCode(adminId, 'totp-enable', emailCode))) throw new AppError(BAD_CODE, 400);
  const admin = await AdminModel.findById(adminId);
  return mfa.beginTotpSetup(admin);
}

async function confirmTotpSetup(adminId, totpCode) {
  if (!(await mfa.confirmTotpSetup(adminId, totpCode))) throw new AppError('That code did not match. Check the time on your phone and try again.', 400);
  return { enabled: true };
}

async function disableTotp(adminId, emailCode, totpCode) {
  if (!(await mfa.checkEmailCode(adminId, 'totp-disable', emailCode))) throw new AppError(BAD_CODE, 400);
  if (!(await mfa.checkTotp(adminId, totpCode))) throw new AppError(BAD_CODE, 400);
  await mfa.disableTotp(adminId);
  return { enabled: false };
}

module.exports = {
  login, sendLoginEmail, verify, me, changePassword,
  requestMfaChangeCode, startTotpSetup, confirmTotpSetup, disableTotp, publicAdmin,
};

const crypto = require('crypto');
const config = require('../config/env');
const OtpModel = require('../models/OtpModel');
const UserModel = require('../models/UserModel');
const AppError = require('../utils/AppError');
const { signToken } = require('../middleware/auth');
const { sendSms } = require('./smsService');
const { sendEmail } = require('./emailService');

function generateOtp() {
  const max = 10 ** config.otp.length;
  const min = 10 ** (config.otp.length - 1);
  return String(crypto.randomInt(min, max));
}

// ---------- App-store review account ----------
// A store reviewer can't read our inbox or receive our SMS, so the one account
// named in DEMO_LOGIN_* accepts a fixed code. Everything else about the login
// is unchanged: the resident must still exist and be active, and the fixed code
// is rejected for every other identifier. Unset DEMO_LOGIN_OTP to disable.
function demoEnabled() {
  return Boolean(config.demoLogin.otp);
}
// The fixed review code is a guessable target: after 10 wrong tries in an hour
// the review account stops accepting it until the hour is over.
const demoFails = { n: 0, since: 0 };
function demoLocked() {
  if (Date.now() - demoFails.since > 3600000) { demoFails.n = 0; demoFails.since = Date.now(); }
  return demoFails.n >= 10;
}
function demoTry(submitted) {
  if (demoLocked()) return false;
  const ok = codeMatches(submitted, config.demoLogin.otp);
  if (!ok) demoFails.n += 1;
  return ok;
}
function isDemoEmail(id) {
  return demoEnabled() && Boolean(config.demoLogin.email) && id === config.demoLogin.email;
}
function isDemoMobile(mobile) {
  return demoEnabled() && Boolean(config.demoLogin.mobile) && mobile === config.demoLogin.mobile;
}
// OTPs are kept only as HMAC(server key, identifier:code): a database leak
// doesn't reveal live codes, and a code for one account is useless for another.
function hashCode(identifier, code) {
  return crypto.createHmac('sha256', (config.keys && config.keys.otp) || config.jwt.secret)
    .update(`${identifier}:${String(code)}`).digest('hex');
}

// Timing-safe compare so a code can't be guessed byte by byte.
function codeMatches(submitted, expected) {
  const a = Buffer.from(String(submitted));
  const b = Buffer.from(String(expected));
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

// Shared tail of a successful login: refresh the booking link and mint a token.
async function finalizeLogin(user, extraClaim) {
  const synced = await UserModel.syncPrimaryBookingId(user.id);
  if (synced) user.primary_booking_id = synced;
  const token = signToken({ sub: user.id, ...extraClaim });
  return {
    token,
    user: {
      id: user.id,
      mobile: user.mobile,
      name: user.name,
      email: user.email,
      bookingId: user.primary_booking_id,
    },
  };
}

// One answer for every failure, so an attacker learns nothing about which
// accounts exist or why a code failed.
const BAD_CODE = 'Code is invalid, expired or not requested. Please request a new one.';
const SENT = { sent: true, expiresInSeconds: null };

function assertLoginable(user) {
  if (!user) throw new AppError(BAD_CODE, 400);
  if (user.is_active === 0) throw new AppError('Your account is inactive. Please contact the office.', 403);
}

async function issueCode(identifier, deliver) {
  const code = generateOtp();
  await OtpModel.create({ mobile: identifier, code: hashCode(identifier, code), ttlSeconds: config.otp.ttlSeconds });
  return deliver(code);
}

// Shared verify: latest unexpired code, ≤5 tries, timing-safe, single use.
async function checkCode(identifier, submittedCode) {
  const record = await OtpModel.findLatestActive(identifier);
  if (!record || record.attempts >= 5) throw new AppError(BAD_CODE, 400);
  // Each guess uses up one of 5 tries before it is checked (race-safe).
  if (OtpModel.claimAttempt && !(await OtpModel.claimAttempt(record.id))) throw new AppError(BAD_CODE, 400);
  if (!codeMatches(hashCode(identifier, submittedCode), record.code)) {
    if (!OtpModel.claimAttempt) await OtpModel.incrementAttempts(record.id);
    throw new AppError(BAD_CODE, 400);
  }
  const won = await OtpModel.markConsumed(record.id);
  if (won === false) throw new AppError(BAD_CODE, 400); // already used (race)
}

// Residents are created by the admin portal — only a known, active account
// actually receives a code, but the reply is identical either way.
async function sendOtp(mobile) {
  const ok = { ...SENT, expiresInSeconds: config.otp.ttlSeconds };
  const user = await UserModel.findByMobile(mobile);
  if (!user || user.is_active === 0) return ok;
  if (isDemoMobile(mobile)) return ok; // review account: the code is fixed
  await issueCode(mobile, code => sendSms(mobile, `Your Yamuna Infra OTP is ${code}. It will expire in 5 minutes. Do not share it with anyone.`));
  return ok;
}

async function verifyOtp(mobile, submittedCode) {
  if (isDemoMobile(mobile) && demoTry(submittedCode)) {
    const demoUser = await UserModel.findByMobile(mobile);
    assertLoginable(demoUser);
    return finalizeLogin(demoUser, { mobile: demoUser.mobile });
  }
  await checkCode(mobile, submittedCode);
  const user = await UserModel.findByMobile(mobile);
  assertLoginable(user);
  return finalizeLogin(user, { mobile: user.mobile });
}

// ---------- Email OTP — the otps.mobile column doubles as a generic identifier.
async function sendEmailOtp(email) {
  const id = String(email).toLowerCase().trim();
  const ok = { ...SENT, expiresInSeconds: config.otp.ttlSeconds };
  const user = await UserModel.findByEmail(id);
  if (!user || user.is_active === 0) return ok;
  if (isDemoEmail(id)) return ok;

  const result = await issueCode(id, code => sendEmail(
    id,
    'Your Yamuna Infra login code',
    `Your OTP is ${code}. It expires in 5 minutes. Never share this code with anyone.`,
    `<p>Your Yamuna Infra OTP is <b style="font-size:20px">${code}</b>.</p><p>It expires in 5 minutes. Never share this code with anyone — our staff will never ask for it.</p>`,
  ));
  // Same answer even if delivery failed — a different reply here would tell
  // an attacker the account exists. The failure is logged for the office.
  if (!result || !result.delivered) console.warn('[auth] email OTP not delivered -', result && result.reason);
  return ok;
}

async function verifyEmailOtp(email, submittedCode) {
  const id = String(email).toLowerCase().trim();
  if (isDemoEmail(id) && demoTry(submittedCode)) {
    const demoUser = await UserModel.findByEmail(id);
    assertLoginable(demoUser);
    return finalizeLogin(demoUser, { email: demoUser.email });
  }
  await checkCode(id, submittedCode);
  const user = await UserModel.findByEmail(id);
  assertLoginable(user);
  return finalizeLogin(user, { email: user.email });
}

module.exports = { sendOtp, verifyOtp, sendEmailOtp, verifyEmailOtp, hashCode };

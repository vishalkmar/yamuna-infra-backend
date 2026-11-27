// One-off online payments for app bookings that are not property installments:
// food orders, cab rides and home-service bookings (Cashfree, sandbox or live).
//
// The Cashfree order id embeds the resident's id (YIQ-<userId>-<purpose>-<ts>),
// so verify can check ownership without a separate orders table, and Cashfree
// itself is the source of truth for the amount and the PAID status.
const asyncHandler = require('../utils/asyncHandler');
const { success } = require('../utils/response');
const AppError = require('../utils/AppError');
const { pool } = require('../config/db');
const config = require('../config/env');
const cashfree = require('../services/cashfreeService');
const page = require('../services/checkoutPage');
const UserModel = require('../models/UserModel');
const events = require('../services/customerEvents');

const MAX_AMOUNT = 200000; // guard against a tampered client sending a huge amount

// Server-side amount where we can derive it; otherwise the client's figure.
async function amountFor(userId, purpose, refId, clientAmount) {
  if (purpose === 'ride' && refId) {
    const [[ride]] = await pool.query('SELECT fare FROM rides WHERE id = ? AND user_id = ? LIMIT 1', [refId, userId]);
    if (!ride) throw new AppError('Ride not found', 404);
    return Number(ride.fare);
  }
  return Number(clientAmount);
}

// POST /api/payment/quick/initiate  { purpose, amount, refId?, remarks? }
exports.initiate = asyncHandler(async (req, res) => {
  const { purpose, refId, remarks } = req.body;
  const amount = Math.round((await amountFor(req.user.sub, purpose, refId, req.body.amount)) * 100) / 100;
  if (!(amount >= 1 && amount <= MAX_AMOUNT)) throw new AppError(`Amount must be between ₹1 and ₹${MAX_AMOUNT.toLocaleString('en-IN')}`, 400);
  if (!config.cashfree.appId || !config.cashfree.secretKey) throw new AppError('Online payments are not configured on the server', 503);

  const user = await UserModel.findById(req.user.sub);
  if (!user || !user.mobile) throw new AppError('Add a mobile number to your profile to pay online', 400);
  const orderId = `YIQ-${req.user.sub}-${purpose}${refId ? `-${refId}` : ''}-${Date.now()}`;
  let order;
  try {
    order = await cashfree.createOrder({
      orderId, amount,
      customer: { id: user.id, phone: user.mobile, name: user.name, email: user.email },
      returnUrl: page.returnUrl(req), notifyUrl: page.notifyUrl(req),
      note: (remarks || purpose).slice(0, 190),
    });
  } catch (e) {
    throw new AppError(`Cashfree order failed: ${e.message}`, 502);
  }
  await events.recordQuickOrder({ orderId, userId: req.user.sub, purpose, refId, amount, remarks, items: req.body.items, kind: req.body.kind || (purpose === 'service' ? null : purpose) });
  return success(res, {
    orderId,
    paymentSessionId: order.paymentSessionId,
    paymentLink: page.checkoutUrl(req, { orderId, sessionId: order.paymentSessionId, env: config.cashfree.env }),
    amount, currency: 'INR', status: 'created', environment: config.cashfree.env,
  }, 'Payment order created');
});

// POST /api/payment/quick/verify  { orderId }
exports.verify = asyncHandler(async (req, res) => {
  const { orderId } = req.body;
  const m = String(orderId || '').match(/^YIQ-(\d+)-/);
  if (!m) throw new AppError('Order not found', 404);
  if (Number(m[1]) !== Number(req.user.sub)) throw new AppError('Not your order', 403);
  let raw;
  try {
    raw = await cashfree.fetchOrder(orderId);
  } catch (e) {
    throw new AppError(`Could not verify with Cashfree: ${e.message}`, 502);
  }
  const status = cashfree.mapOrderStatus(raw?.order_status);
  // Receipt email + notification once (idempotent per order id).
  if (status === 'paid') events.quickPaid(req.user.sub, orderId, raw);
  else if (status === 'failed' || status === 'cancelled') events.markQuickOrder(orderId, status);
  return success(res, {
    orderId, status, amount: Number(raw?.order_amount || 0), receiptCode: status === 'paid' ? orderId : null,
  }, status === 'paid' ? 'Payment verified' : 'Payment not yet paid');
});

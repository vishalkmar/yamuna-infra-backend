const asyncHandler = require('../utils/asyncHandler');
const { success } = require('../utils/response');
const AppError = require('../utils/AppError');
const PaymentPlanModel = require('../models/PaymentPlanModel');
const UserModel = require('../models/UserModel');
const cashfree = require('../services/cashfreeService');
const config = require('../config/env');
const events = require('../services/customerEvents');
const { streamStatementPdf } = require('../services/invoiceService');

async function assertOwner(req, propertyId) {
  if (!(await PaymentPlanModel.userOwnsProperty(req.user.sub, Number(propertyId)))) {
    throw new AppError('Property not found', 404);
  }
}

// GET /api/payment-plan/my
exports.myProperties = asyncHandler(async (req, res) => {
  return success(res, await PaymentPlanModel.listMyProperties(req.user.sub));
});

// GET /api/payment-plan/property/:propertyId/schedule
exports.schedule = asyncHandler(async (req, res) => {
  await assertOwner(req, req.params.propertyId);
  return success(res, await PaymentPlanModel.getSchedule(req.params.propertyId));
});

// GET /api/payment-plan/property/:propertyId/history
exports.history = asyncHandler(async (req, res) => {
  await assertOwner(req, req.params.propertyId);
  return success(res, await PaymentPlanModel.getHistory(req.params.propertyId, {
    search: req.query.search, method: req.query.method,
  }));
});

// GET /api/payment-plan/property/:propertyId/ledger
exports.ledger = asyncHandler(async (req, res) => {
  await assertOwner(req, req.params.propertyId);
  const ctx = await PaymentPlanModel.getContext(req.params.propertyId);
  const ledger = await PaymentPlanModel.getLedger(req.params.propertyId);
  return success(res, {
    property: { id: ctx.propertyId, label: ctx.label, flatNo: ctx.flatNo, projectName: ctx.projectName },
    ...ledger,
  });
});

// GET /api/payment-plan/property/:propertyId/statement.pdf  (token via header or ?token=)
exports.statement = asyncHandler(async (req, res) => {
  await assertOwner(req, req.params.propertyId);
  await streamStatementPdf(res, req.params.propertyId);
});

// POST /api/payment-plan/installment/:installmentId/initiate  (online — Cashfree)
exports.initiate = asyncHandler(async (req, res) => {
  const inst = await PaymentPlanModel.getInstallmentById(req.params.installmentId);
  if (!inst) throw new AppError('Installment not found', 404);
  await assertOwner(req, inst.property_id);
  if (inst.is_paid) throw new AppError('This installment is already paid', 409);

  const amount = Number(inst.amount) + Number(inst.late_fee || 0);
  const user = await UserModel.findById(req.user.sub);
  const orderId = `YIP-${inst.property_id}-${inst.id}-${Date.now()}`;
  // Built from this request's host: APP_BASE_URL may be stale/localhost, and
  // Cashfree rejects non-https return URLs.
  const page = require('../services/checkoutPage');
  const returnUrl = page.returnUrl(req);
  const notifyUrl = page.notifyUrl(req);

  let environment = config.cashfree.env;
  let paymentSessionId = null;
  let paymentLink = null;
  let cashfreeOrderId = null;

  if (config.cashfree.appId && config.cashfree.secretKey) {
    try {
      const order = await cashfree.createOrder({
        orderId, amount,
        customer: { id: user.id, phone: user.mobile, name: user.name, email: user.email },
        returnUrl, notifyUrl, note: inst.label,
      });
      cashfreeOrderId = order.cashfreeOrderId;
      paymentSessionId = order.paymentSessionId;
      // v3 returns no hosted URL — open our SDK launcher page in the WebView.
      paymentLink = order.paymentLink || page.checkoutUrl(req, { orderId, sessionId: order.paymentSessionId, env: environment });
    } catch (e) {
      throw new AppError(`Cashfree order failed: ${e.message}`, 502);
    }
  } else {
    environment = 'sandbox';
    paymentLink = `${config.app.baseUrl}/api/payment/sandbox-checkout?order_id=${orderId}`;
    paymentSessionId = `DEV-SESSION-${orderId}`;
  }

  await PaymentPlanModel.createOrder({
    propertyId: inst.property_id, installmentId: inst.id, userId: req.user.sub,
    orderId, cashfreeOrderId, paymentSessionId, paymentLink, amount,
  });

  return success(res, {
    orderId, paymentSessionId, paymentLink, amount, currency: 'INR', status: 'created', environment,
  }, 'Payment order created');
});

// POST /api/payment-plan/verify  { orderId }
exports.verify = asyncHandler(async (req, res) => {
  const order = await PaymentPlanModel.findOrder(req.body.orderId);
  if (!order) throw new AppError('Order not found', 404);
  if (order.user_id !== req.user.sub) throw new AppError('Not your order', 403);

  if (config.env === 'production' && !(config.cashfree.appId && config.cashfree.secretKey && order.cashfree_order_id)) {
    throw new AppError('Payment could not be verified. Please contact the office.', 409);
  }
  let cfStatus = 'PAID';
  if (config.cashfree.appId && config.cashfree.secretKey && order.cashfree_order_id) {
    try {
      const raw = await cashfree.fetchOrder(order.order_id);
      cfStatus = raw?.order_status || 'CREATED';
    } catch (e) {
      throw new AppError(`Could not verify with Cashfree: ${e.message}`, 502);
    }
  }
  const status = cashfree.mapOrderStatus(cfStatus);
  await PaymentPlanModel.setOrderStatus(order.order_id, status);

  if (status === 'paid' && order.installment_id) {
    const already = await PaymentPlanModel.getInstallmentById(order.installment_id);
    if (already && !already.is_paid) {
      await PaymentPlanModel.markPaid(order.installment_id, {
        method: 'Cashfree', source: 'online', txnId: order.order_id, recordedBy: 'app',
        amount: Number(order.amount),
      });
      events.installmentPaid(order.installment_id, { source: 'online', actor: 'app' });
    }
  }

  return success(res, { orderId: order.order_id, status },
    status === 'paid' ? 'Payment verified' : 'Payment not yet paid');
});

module.exports = exports;

// GET /api/payment-plan/property/:propertyId/transactions
// Every online payment attempt for this property's installments (paid,
// pending, failed / expired) — kept separate from service-booking payments.
// Attempts stuck in "pending" for a few minutes are re-checked with Cashfree.
exports.transactions = asyncHandler(async (req, res) => {
  await assertOwner(req, req.params.propertyId);
  const { pool } = require('../config/db');
  const load = async () => {
    const [rows] = await pool.query(
      `SELECT o.order_id AS orderId, o.installment_id AS installmentId, o.amount, o.status, o.paid_at AS paidAt,
              o.created_at AS createdAt, i.label, i.seq, i.due_date AS dueDate, i.is_paid AS installmentPaid,
              i.txn_id AS txnId, i.method
       FROM property_payment_orders o LEFT JOIN property_installments i ON i.id = o.installment_id
       WHERE o.property_id = ? AND o.user_id = ?
       ORDER BY o.created_at DESC, o.id DESC LIMIT 300`,
      [req.params.propertyId, req.user.sub],
    );
    return rows;
  };
  let rows = await load();

  // settle a few stale "created" attempts (closed checkout, failed bank…)
  const stale = rows.filter(r => r.status === 'created' && Date.now() - new Date(String(r.createdAt).replace(' ', 'T')).getTime() > 3 * 60 * 1000).slice(0, 5);
  if (stale.length && config.cashfree.appId) {
    for (const r of stale) {
      try {
        const raw = await cashfree.fetchOrder(r.orderId);
        const st = cashfree.mapOrderStatus(raw?.order_status);
        if (st === 'paid' && r.installmentId) {
          const inst = await PaymentPlanModel.getInstallmentById(r.installmentId);
          await PaymentPlanModel.setOrderStatus(r.orderId, 'paid');
          if (inst && !inst.is_paid) {
            await PaymentPlanModel.markPaid(r.installmentId, { method: 'Cashfree', source: 'online', txnId: r.orderId, recordedBy: 'app', amount: Number(r.amount) });
            events.installmentPaid(r.installmentId, { source: 'online', actor: 'app' });
          }
        } else if (st !== 'created') {
          await PaymentPlanModel.setOrderStatus(r.orderId, st);
        } else if (raw?.order_expiry_time && new Date(raw.order_expiry_time) < new Date()) {
          await PaymentPlanModel.setOrderStatus(r.orderId, 'cancelled');
        }
      } catch (_) { /* leave as is */ }
    }
    rows = await load();
  }

  return success(res, rows.map(r => ({
    ...r, amount: Number(r.amount),
    // receipt only for the attempt that actually paid the installment
    receiptUrl: r.status === 'paid' && r.installmentId && r.txnId === r.orderId
      ? `/api/payment-plan/installment/${r.installmentId}/receipt.pdf` : null,
  })));
});

// GET /api/payment-plan/installment/:installmentId/receipt.pdf — receipt PDF
exports.receipt = asyncHandler(async (req, res) => {
  const inst = await PaymentPlanModel.getInstallmentById(req.params.installmentId);
  if (!inst) throw new AppError('Receipt not found', 404);
  await assertOwner(req, inst.property_id);
  const built = await events.buildInstallmentReceipt(inst.id);
  if (!built) throw new AppError('This installment is not paid yet', 404);
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `attachment; filename="Receipt-${built.receiptNo}.pdf"`);
  return res.end(built.file);
});

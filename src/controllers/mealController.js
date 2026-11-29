const asyncHandler = require('../utils/asyncHandler');
const { success } = require('../utils/response');
const AppError = require('../utils/AppError');
const MealModel = require('../models/MealModel');
const { validateMealDate, normalizeMealTypes, nextRenewalDate } = require('../utils/meal');

// GET /api/meal/menu/:date
exports.getMenu = asyncHandler(async (req, res) => {
  const dietType = req.query.dietType ? String(req.query.dietType) : undefined;
  const menu = await MealModel.getMenu({ dietType });
  return success(res, { date: req.params.date, items: menu });
});

// GET /api/meal/tiffin/plans  (admin-managed tiffin plans — Task 6)
exports.tiffinPlans = asyncHandler(async (req, res) => {
  return success(res, await MealModel.listTiffinPlans());
});

// ---------- Food app (Module A5) — resident-facing ----------
// GET /api/meal/food/categories
exports.foodCategories = asyncHandler(async (req, res) => {
  return success(res, await MealModel.listFoodCategories());
});

// GET /api/meal/food/categories/:id/items
exports.foodItems = asyncHandler(async (req, res) => {
  return success(res, await MealModel.listFoodItems(req.params.id));
});

// GET /api/food/items?category=CODE  (app alias — items by category code)
exports.foodItemsByCode = asyncHandler(async (req, res) => {
  const code = req.query.category ? String(req.query.category) : '';
  const categoryId = await MealModel.foodCategoryByCode(code);
  if (!categoryId) return success(res, []);
  return success(res, await MealModel.listFoodItems(categoryId));
});

// GET /api/food/orders  (app alias — my food orders)
exports.foodOrders = asyncHandler(async (req, res) => {
  return success(res, await MealModel.listMyFoodOrders(req.user.sub));
});

// POST /api/meal/food/order  { items:[{itemId,qty}], deliveryNote }
exports.placeFoodOrder = asyncHandler(async (req, res) => {
  const { items, deliveryNote } = req.body;
  const order = await MealModel.placeFoodOrder(req.user.sub, items, deliveryNote);
  // Tie the payment to this order so "My bookings" shows it as paid.
  if (req.body.paymentOrderId && order && order.id) {
    const { pool } = require('../config/db');
    // Only a payment that covers this order's server-computed total may be
    // linked to it, and the receipt lines are rebuilt from the real order.
    const [[q]] = await pool.query("SELECT amount FROM quick_orders WHERE order_id = ? AND user_id = ? AND (ref_id IS NULL OR ref_id = '')", [req.body.paymentOrderId, req.user.sub]);
    if (q && Number(q.amount) + 0.009 >= Number(order.total)) {
      const [lines] = await pool.query(
        'SELECT name, qty, price, qty * price AS amount FROM food_order_items WHERE order_id = ?',
        [order.id],
      ).catch(() => [[]]);
      await pool.query("UPDATE quick_orders SET ref_id = ?, kind = 'food', items = COALESCE(?, items) WHERE order_id = ? AND user_id = ?",
        [String(order.id), lines.length ? JSON.stringify(lines) : null, req.body.paymentOrderId, req.user.sub]).catch(() => {});
    } else if (q) {
      console.warn('[food] payment', req.body.paymentOrderId, 'does not cover order', order.id, '- not linked');
    }
  }
  return success(res, order, 'Order placed', 201);
});

// POST /api/meal/order
exports.placeOrder = asyncHandler(async (req, res) => {
  const { mealDate, mealType, dietType, persons, deliveryNote } = req.body;

  const dc = validateMealDate(mealDate);
  if (!dc.ok) throw new AppError(dc.reason, 400);

  const mealTypes = normalizeMealTypes(mealType);
  if (mealTypes.length === 0) throw new AppError('Select at least one meal', 400);

  const order = await MealModel.placeOrder({
    userId: req.user.sub, mealDate, mealTypes, dietType, persons, deliveryNote,
  });

  const prasadamOnly = mealTypes.length === 1 && mealTypes[0] === 'prasadam';
  const message = prasadamOnly
    ? 'Prasadam delivery scheduled. 🙏'
    : `Meal order placed for ${mealDate}! You'll get a delivery-time update soon.`;

  return success(res, { ...order, mealTypes }, message, 201);
});

// GET /api/meal/orders
exports.listOrders = asyncHandler(async (req, res) => {
  const list = await MealModel.listOrders(req.user.sub);
  return success(res, list);
});

// POST /api/meal/subscribe
exports.subscribe = asyncHandler(async (req, res) => {
  const { plan, dietType, persons, startDate } = req.body;

  const dc = validateMealDate(startDate);
  if (!dc.ok) throw new AppError(dc.reason, 400);

  const nextRenewal = nextRenewalDate(plan, startDate);
  const sub = await MealModel.subscribe({
    userId: req.user.sub, plan, dietType, persons, startDate, nextRenewal,
  });

  return success(res, sub, `${plan[0].toUpperCase()}${plan.slice(1)} tiffin subscription activated from ${startDate}.`, 201);
});

// GET /api/meal/subscriptions
exports.listSubscriptions = asyncHandler(async (req, res) => {
  const list = await MealModel.listSubscriptions(req.user.sub);
  return success(res, list);
});

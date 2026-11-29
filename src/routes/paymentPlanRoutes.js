const express = require('express');
const { requireAuth, requireAuthOrTicket } = require('../middleware/auth');
const ctrl = require('../controllers/paymentPlanController');

const router = express.Router();

// PDF links opened by the device browser use a short download ticket.
const authHeaderOrQuery = requireAuthOrTicket;

router.get('/my', requireAuth, ctrl.myProperties);
router.get('/property/:propertyId/schedule', requireAuth, ctrl.schedule);
router.get('/property/:propertyId/history', requireAuth, ctrl.history);
router.get('/property/:propertyId/ledger', requireAuth, ctrl.ledger);
router.get('/property/:propertyId/transactions', requireAuth, ctrl.transactions); // online payment attempts
router.get('/installment/:installmentId/receipt.pdf', authHeaderOrQuery, ctrl.receipt);
router.get('/property/:propertyId/statement.pdf', authHeaderOrQuery, ctrl.statement);

router.post('/installment/:installmentId/initiate', requireAuth, ctrl.initiate);
router.post('/verify', requireAuth, ctrl.verify);

module.exports = router;

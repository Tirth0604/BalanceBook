'use strict';

const express = require('express');
const { requireAuth } = require('../middleware/authMiddleware');

const router = express.Router();

function paymentUnavailable(_req, res) {
  return res.status(410).json({
    success: false,
    error: {
      code: 'ONLINE_PAYMENT_DISABLED',
      message: 'BalanceBook records payments made outside the app. In-app payments are unavailable.',
    },
  });
}

router.get('/key', paymentUnavailable);
router.post('/order', requireAuth, paymentUnavailable);
router.post('/verify', requireAuth, paymentUnavailable);

module.exports = router;
module.exports.paymentUnavailable = paymentUnavailable;

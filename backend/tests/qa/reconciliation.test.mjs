import assert from 'node:assert/strict'
import { test } from 'node:test'
import { reconcile } from '../../scripts/reconcile-online-settlements.mjs'

const row = { id: 'settlement-1', paymentId: 'payment-1', orderId: 'order-1', amountMinor: 1250, currency: 'INR', receiverId: 'member-1', status: 'completed' }
const payment = { id: 'payment-1', orderId: 'order-1', amountMinor: 1250, currency: 'INR', status: 'captured', refundedMinor: 0, transfers: [{ status: 'settled', recipientAccountId: 'account-1', amountMinor: 1250, currency: 'INR', reversedMinor: 0 }] }
const accounts = { 'member-1': 'account-1' }

test('an exact completed, captured, disbursed payment reconciles', () => {
  const result = reconcile([row], [payment], accounts)
  assert.equal(result.reconciled, 1)
  assert.equal(result.exceptions, 0)
})

test('capture alone and refunded or duplicated rows do not reconcile', () => {
  const result = reconcile([row, { ...row, id: 'settlement-2' }], [{ ...payment, refundedMinor: 1250, transfers: [] }, { ...payment, id: 'payment-2' }], accounts)
  assert.equal(result.reconciled, 0)
  assert.equal(result.unmatchedProviderPayments, 1)
  for (const entry of result.results) assert.deepEqual(entry.issues, ['DUPLICATE_LEDGER_PAYMENT', 'REFUND_OR_MISSING_REFUND_DATA', 'RECIPIENT_DISBURSEMENT_UNVERIFIED'])
})

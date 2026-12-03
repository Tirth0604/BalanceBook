import { readFile } from 'node:fs/promises'
import { pathToFileURL } from 'node:url'

export function reconcile(ledger, payments, recipientAccounts) {
  const paymentById = new Map()
  for (const payment of payments) {
    if (!payment.id || paymentById.has(payment.id)) throw new Error('Provider export contains a missing or duplicate payment ID')
    paymentById.set(payment.id, payment)
  }
  const ledgerCounts = new Map()
  for (const row of ledger) {
    ledgerCounts.set(row.paymentId, (ledgerCounts.get(row.paymentId) || 0) + 1)
  }

  const results = ledger.map((row) => {
    const issues = []
    const payment = paymentById.get(row.paymentId)
    if (!row.paymentId) issues.push('MISSING_LEDGER_PAYMENT_ID')
    else if (ledgerCounts.get(row.paymentId) > 1) issues.push('DUPLICATE_LEDGER_PAYMENT')
    if (!payment) issues.push('PAYMENT_NOT_IN_EXPORT')
    else {
      if (payment.orderId !== row.orderId || !row.orderId) issues.push('ORDER_MISMATCH')
      if (payment.amountMinor !== row.amountMinor || !Number.isSafeInteger(row.amountMinor) || row.amountMinor <= 0) issues.push('AMOUNT_MISMATCH')
      if (!/^[A-Z]{3}$/.test(row.currency) || payment.currency !== row.currency) issues.push('CURRENCY_MISMATCH')
      if (payment.status !== 'captured') issues.push('CAPTURE_UNVERIFIED')
      if (payment.refundedMinor !== 0) issues.push('REFUND_OR_MISSING_REFUND_DATA')
      const accountId = Object.hasOwn(recipientAccounts, row.receiverId) ? recipientAccounts[row.receiverId] : undefined
      if (!accountId || !Array.isArray(payment.transfers) || !payment.transfers.some((transfer) =>
        transfer.status === 'settled' && transfer.recipientAccountId === accountId
        && transfer.amountMinor === row.amountMinor && transfer.currency === row.currency && transfer.reversedMinor === 0
      )) issues.push('RECIPIENT_DISBURSEMENT_UNVERIFIED')
    }
    if (row.status !== 'completed') issues.push('LEDGER_NOT_COMPLETED')
    return { settlementId: row.id, issues }
  })

  // Use a provider export scoped to this integration and the full matching time window.
  const unmatchedProviderPayments = payments.filter(({ id }) => !ledgerCounts.has(id)).length
  const reconciled = results.filter(({ issues }) => !issues.length).length
  return { ledgerRows: ledger.length, providerRows: payments.length, reconciled, exceptions: ledger.length - reconciled, unmatchedProviderPayments, results }
}

async function run([ledgerPath, providerPath, accountsPath]) {
  if (!ledgerPath || !providerPath || !accountsPath) {
    throw new Error('Usage: node scripts/reconcile-online-settlements.mjs ledger.json provider.json recipient-accounts.json')
  }
  const [ledger, payments, accounts] = await Promise.all([ledgerPath, providerPath, accountsPath].map(async (file) => JSON.parse(await readFile(file, 'utf8'))))
  if (!Array.isArray(ledger) || !Array.isArray(payments) || !accounts || typeof accounts !== 'object' || Array.isArray(accounts)) {
    throw new Error('Expected ledger and provider arrays and a recipient-account mapping')
  }
  const report = reconcile(ledger, payments, accounts)
  process.stdout.write(`${JSON.stringify(report, null, 2)}\n`)
  if (report.exceptions || report.unmatchedProviderPayments) process.exitCode = 2
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  run(process.argv.slice(2)).catch(() => {
    console.error('Reconciliation failed. Check the three input paths, JSON shapes, and unique provider payment IDs.')
    process.exitCode = 1
  })
}

# Staging and release verification

Use separate Vercel, backend and MongoDB staging resources connected to the candidate branch. Configure Vercel Preview, or set `BALANCEBOOK_STAGING=1` for a different staging builder. Set `VITE_API_BASE_URL` to the staging backend HTTPS origin plus `/api/v1` and `VITE_SOCKET_URL` to the same origin. Set the backend's `CORS_ORIGINS` to the exact staging frontend origin. Use isolated staging data, separate session secrets and a MongoDB replica set. Confirm logins and refresh cookies in the actual browser since cross-site cookie blocking can differ from localhost. Use staging frontend and backend origins under the same site when possible.

Verify that the frontend and backend deployments show the same candidate commit and that requests from staging resolve to the staging backend. Run login, refresh, registration and email verification, password reset, group and invitation flows, expense add/edit/delete and receipts, manual settlement with receiver confirmation, budgets, recurring expenses, notifications, analytics, settings and the responsive page matrix with synthetic users. Verify database isolation and rollback before promoting the candidate.

## Historical Razorpay settlements

Rotate the exposed credential in the owning Razorpay account and mode. Confirm the retired key is revoked and check whether any other authorized integration still uses it. Store replacement credentials only in a managed secret store if another authorized integration needs them. BalanceBook's current release candidate has no online checkout and needs no Razorpay key.

Obtain authorized, read-only exports from the BalanceBook ledger and the matching Razorpay account and mode. Use one complete time range and scope provider payments to BalanceBook. Keep the source data in a restricted location.

From `backend`, run `node scripts/reconcile-online-settlements.mjs ledger.json provider.json recipient-accounts.json`. Prepare the three JSON files with the following fields in minor units.

| Input | Structure |
| --- | --- |
| `ledger.json` | Array of `{id, paymentId, orderId, amountMinor, currency, receiverId, status}`. Include incomplete and completed historical Razorpay settlement records. |
| `provider.json` | Array of `{id, orderId, amountMinor, currency, status, refundedMinor, transfers}`. Each transfer is `{status, recipientAccountId, amountMinor, currency, reversedMinor}`. Normalize `settled` only from authoritative final recipient-disbursement evidence. |
| `recipient-accounts.json` | Object mapping verified ledger receiver IDs to provider recipient account IDs. |

Exit code `0` means the supplied exports match without detected exceptions. Exit code `2` means the report contains discrepancies or unmatched provider payments. Exit code `1` means inputs were invalid or unavailable. The script compares export records without making network requests, editing ledger entries or moving funds. Keep the release on hold while exceptions and the completeness of the exports are under review.

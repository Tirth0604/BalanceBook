# BalanceBook

A group expense and settlement application built with React, Express and MongoDB. Members record shared expenses, split them by equal amounts, fixed amounts or percentages, and see who owes whom.

## The core engineering problem

All calculations use integer minor units. The split algorithm allocates rounding remainders so each expense is fully accounted for. Balances are derived from expenses and confirmed settlements, and each group ledger must sum to zero.

| Area | Where to look |
| --- | --- |
| Money and settlement algorithms | [backend/src/algorithms](backend/src/algorithms) |
| Backend verification | [backend tests](backend/tests) |
| API contract | [API documentation](docs/03-api-contract.md) |
| React interface | [frontend](frontend) |

## Local development

Start MongoDB with `docker compose up -d` from the repository root. The Compose file sets up a replica set for transactions. Configure the backend with local settings and use synthetic data for development.

In separate terminals, run `npm ci` and `npm run dev` inside `backend` and `frontend`. The API listens on port 5000 and the web app opens on port 5173.

## Checks

Run `npm test` inside `backend` for backend tests and `npm run build` inside `frontend` for the frontend build. Start with the split tests and confirm that individual shares sum to the original amount.

This is a coursework team project. The design and team materials are in the [project documentation](docs).

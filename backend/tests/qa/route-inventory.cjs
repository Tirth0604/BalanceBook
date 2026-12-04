'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { performance } = require('node:perf_hooks');
const request = require('supertest');

process.env.NODE_ENV = 'test';
process.env.MONGODB_URI = 'mongodb://127.0.0.1:27017/qa-placeholder';
process.env.JWT_ACCESS_SECRET = randomUUID();
process.env.JWT_REFRESH_SECRET = randomUUID();
process.env.RAZORPAY_KEY_ID = 'rzp_test_local_fixture_only';
process.env.RAZORPAY_KEY_SECRET = randomUUID();
const app = require('../../src/app');
const config = require('../../src/config/env');
const { requireAuth } = require('../../src/middleware/authMiddleware');
const routes = path.resolve(__dirname, '../../src/routes');
const manifest = fs.readFileSync(path.join(routes, 'index.js'), 'utf8');
const mounts = [...manifest.matchAll(/\['([^']+)', '\.\/([^']+)', (?:true|false)\]/g)].map(([, base, file]) => [base, file, 'default']);
mounts.push(['/groups', 'expenseRoutes', 'groupScoped'], ['/insights', 'insightRoutes', 'personal']);

async function main() {
  const rows = [];
  for (const [base, file, exportName] of mounts) {
    const routerModule = require(path.join(routes, file));
    const router = exportName === 'default' ? routerModule : routerModule[exportName];
    let guard = false;
    for (const layer of router.stack) {
      if (layer.handle === requireAuth) guard = true;
      if (!layer.route) continue;
      const protectedRoute = guard || layer.route.stack.some((handler) => handler.handle === requireAuth);
      for (const method of Object.keys(layer.route.methods)) {
        const endpoint = `${config.API_PREFIX}${base}${layer.route.path === '/' ? '' : layer.route.path}`;
        const started = performance.now();
        let gate = null;
        if (protectedRoute) {
          const fixtureUrl = endpoint.replace(/:[A-Za-z][A-Za-z\d]*/g, '000000000000000000000001');
          const response = await request(app)[method](fixtureUrl);
          gate = { expected: 401, status: response.status, errorCode: response.body.error?.code, durationMs: Math.round(performance.now() - started) };
        }
        rows.push({ method: method.toUpperCase(), endpoint, router: `backend/src/routes/${file}.js`, protected: protectedRoute, gate });
      }
    }
  }
  for (const endpoint of ['/health', '/api']) {
    const started = performance.now();
    const response = await request(app).get(endpoint);
    rows.push({ method: 'GET', endpoint, router: 'backend/src/app.js', protected: false, gate: { expected: 200, status: response.status, durationMs: Math.round(performance.now() - started) } });
  }
  process.stdout.write(JSON.stringify(rows, null, 2));
  process.exitCode = rows.some(({ gate }) => gate && gate.expected !== gate.status) ? 1 : 0;
}

main().catch((error) => { console.error(error.message); process.exitCode = 1; });

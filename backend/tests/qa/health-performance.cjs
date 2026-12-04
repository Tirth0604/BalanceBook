'use strict';

const { createServer } = require('node:http');
const { randomUUID } = require('node:crypto');
const { performance } = require('node:perf_hooks');

process.env.NODE_ENV = 'test';
process.env.MONGODB_URI = 'mongodb://127.0.0.1:27017/qa-placeholder';
process.env.JWT_ACCESS_SECRET = randomUUID();
process.env.JWT_REFRESH_SECRET = randomUUID();
const app = require('../../src/app');

async function main() {
  const server = createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const endpoint = `http://127.0.0.1:${server.address().port}/health`;
  const results = [];
  try {
    await (await fetch(endpoint)).json();
    for (const clients of [10, 50, 100, 500]) {
      const attemptsPerClient = 5;
      const latencies = [];
      let errors = 0;
      const errorTypes = {};
      function recordError(type) {
        errors++;
        errorTypes[type] = (errorTypes[type] || 0) + 1;
      }
      const memoryBefore = process.memoryUsage().rss;
      const cpuStart = process.cpuUsage();
      const started = performance.now();
      await Promise.all(Array.from({ length: clients }, async () => {
        for (let attempt = 0; attempt < attemptsPerClient; attempt++) {
          const requestStarted = performance.now();
          try {
            const response = await fetch(endpoint, { signal: AbortSignal.timeout(10000) });
            const body = await response.json();
            if (response.status !== 200 || !body.success) recordError(`HTTP ${response.status}`);
          } catch (error) { recordError(error.cause?.code || error.code || error.name); }
          latencies.push(performance.now() - requestStarted);
        }
      }));
      const cpu = process.cpuUsage(cpuStart);
      const elapsed = performance.now() - started;
      latencies.sort((a, b) => a - b);
      const percentile = (value) => Math.round(latencies[Math.ceil(latencies.length * value) - 1] * 100) / 100;
      results.push({ clients, requests: latencies.length, errors, errorTypes, p50Ms: percentile(0.50), p95Ms: percentile(0.95), p99Ms: percentile(0.99), requestsPerSecond: Math.round(latencies.length / (elapsed / 1000)), processCpuMs: (cpu.user + cpu.system) / 1000, rssBeforeBytes: memoryBefore, rssAfterBytes: process.memoryUsage().rss });
    }
    console.log(JSON.stringify(results, null, 2));
  } finally { server.close(); }
}

main().catch((error) => { console.error(error.message); process.exitCode = 1; });

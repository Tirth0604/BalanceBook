'use strict';

const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { createServer } = require('node:http');
const { test } = require('node:test');

process.env.NODE_ENV = 'production';
process.env.MONGODB_URI = 'mongodb://127.0.0.1:27017/qa-placeholder';
process.env.JWT_ACCESS_SECRET = randomUUID();
process.env.JWT_REFRESH_SECRET = randomUUID();
process.env.USE_TRANSACTIONS = 'true';
process.env.CORS_ORIGINS = 'https://balancebook.example.invalid';

const { MongoMemoryServer, MongoMemoryReplSet } = require('mongodb-memory-server');
const request = require('supertest');
const app = require('../../src/app');
const db = require('../../src/config/db');
const Settlement = require('../../src/models/Settlement');
const { attachSocket } = require('../../src/sockets/hub');

test('production CORS only grants credentialed access to configured origins', async () => {
  const allowed = await request(app).get('/health').set('Origin', process.env.CORS_ORIGINS);
  assert.equal(allowed.headers['access-control-allow-origin'], process.env.CORS_ORIGINS);
  assert.equal(allowed.headers['access-control-allow-credentials'], 'true');
  for (const origin of ['https://unrelated.vercel.app', 'http://localhost:5173']) {
    const denied = await request(app).get('/health').set('Origin', origin);
    assert.equal(denied.headers['access-control-allow-origin'], undefined);
  }
});

test('production Socket.IO applies the same allowed origin list', async () => {
  const server = createServer(app);
  const socket = attachSocket(server);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    const handshake = '/socket.io/?EIO=4&transport=polling';
    const allowed = await request(server).get(handshake).set('Origin', process.env.CORS_ORIGINS);
    assert.equal(allowed.status, 200);
    const denied = await request(server).get(handshake).set('Origin', 'https://unrelated.vercel.app');
    assert.equal(denied.status, 403);
  } finally {
    await socket.close();
  }
});

test('production refuses a standalone database and installs the replay index on a replica set', async () => {
  const standalone = await MongoMemoryServer.create();
  try {
    await assert.rejects(db.connectDatabase(standalone.getUri()), /requires MongoDB transactions/);
    assert.equal(db.mongoose.connection.readyState, 0);
  } finally {
    await standalone.stop();
  }
  const replica = await MongoMemoryReplSet.create({ replSet: { count: 1 } });
  try {
    await db.connectDatabase(replica.getUri());
    assert.equal(db.supportsTransactions(), true);
    const indexes = await Settlement.collection.indexes();
    assert.ok(indexes.some((index) => index.unique && index.key.idempotencyKey === 1));
  } finally {
    await db.disconnectDatabase();
    await replica.stop();
  }
});

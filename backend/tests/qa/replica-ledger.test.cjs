'use strict';

const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { test } = require('node:test');
process.env.NODE_ENV = 'test';
process.env.MONGODB_URI = 'mongodb://127.0.0.1:27017/qa-placeholder';
process.env.MONGODB_DB_NAME = 'balancebook_isolated_qa';
process.env.USE_TRANSACTIONS = 'true';
process.env.JWT_ACCESS_SECRET = randomUUID();
process.env.JWT_REFRESH_SECRET = randomUUID();

const request = require('supertest');
const { MongoMemoryReplSet } = require('mongodb-memory-server');
const app = require('../../src/app');
const db = require('../../src/config/db');
const { signAccessToken } = require('../../src/middleware/authMiddleware');
const User = require('../../src/models/User');
const Group = require('../../src/models/Group');
const Expense = require('../../src/models/Expense');
const Settlement = require('../../src/models/Settlement');
const ExpenseAuditLog = require('../../src/models/ExpenseAuditLog');

test('DB-LEDGER: three-member INR ledger, partial manual confirmation and final zero balance on a replica set', async () => {
  const replica = await MongoMemoryReplSet.create({ replSet: { count: 1 } });
  try {
    await db.connectDatabase(replica.getUri());
    assert.equal(db.supportsTransactions(), true);
    const users = await Promise.all(['alice', 'bob', 'carol'].map((name) => User.create({ name, email: `${name}@example.invalid`, password: randomUUID() })));
    const ids = users.map((user) => String(user._id));
    const group = await Group.create({ name: 'QA ledger', baseCurrency: 'INR', createdBy: ids[0], members: ids.map((userId, index) => ({ userId, status: 'active', role: index === 0 ? 'admin' : 'member' })) });
    const route = `/api/v1/groups/${group._id}`;
    const reject = function (response, expected) { assert.equal(response.status, expected, `${response.body.error?.code || ''} ${response.body.error?.message || ''}`); return response.body.data; };
    const auth = (index) => ({ Authorization: `Bearer ${signAccessToken(users[index])}` });
    const states = [];

    async function balances(label, expected) {
      const response = reject(await request(app).get(`${route}/balances`).set(auth(0)), 200);
      const lookup = new Map(response.map((row) => [row.user.id, row.netMinor]));
      const result = ids.map((id) => lookup.get(id));
      assert.deepEqual(result, expected);
      const rows = await Settlement.find({ groupId: group._id }, { _id: 0, amountMinor: 1, status: 1 }).lean();
      states.push({ label, balances: result, settlements: rows });
    }

    await balances('before expenses', [0, 0, 0]);
    for (const [index, total] of ['1200.00', '600.00', '300.00'].entries()) {
      reject(await request(app).post(`${route}/expenses`).set(auth(index)).send({ title: `Expense ${index + 1}`, category: 'food', amount: total, currency: 'INR', paidBy: ids[index], splitType: 'equal', participants: ids.map((userId) => ({ userId })) }), 201);
    }
    const expenseRows = await Expense.find({ groupId: group._id }).sort('title').lean();
    assert.deepEqual(expenseRows.map((row) => row.totalMinor), [120000, 60000, 30000]);
    expenseRows.forEach((row) => assert.ok(row.participants.every((participant) => participant.shareMinor === row.totalMinor / 3)));
    assert.equal(await ExpenseAuditLog.countDocuments({ expenseId: { $in: expenseRows.map((row) => row._id) } }), 3);
    await balances('expenses posted', [50000, -10000, -40000]);
    const plan = reject(await request(app).get(`${route}/settlements/suggested`).set(auth(0)), 200);
    assert.deepEqual(plan.transactions.map((row) => [ids.indexOf(row.from.id), ids.indexOf(row.to.id), row.amountMinor]).sort(), [[1, 0, 10000], [2, 0, 40000]]);

    async function pay(index, amount, expectedBefore, expectedAfter) {
      const response = reject(await request(app).post('/api/v1/settlements').set(auth(index)).send({ groupId: String(group._id), payerId: ids[index], receiverId: ids[0], amount, paymentMethod: 'cash' }), 201);
      assert.equal(response.status, 'awaiting_confirmation');
      await balances(`awaiting ${amount}`, expectedBefore);
      reject(await request(app).post(`/api/v1/settlements/${response.id}/confirm`).set(auth(0)).send({}), 200);
      await balances(`confirmed ${amount}`, expectedAfter);
    }
    await pay(2, '150.00', [50000, -10000, -40000], [35000, -10000, -25000]);
    await pay(2, '250.00', [35000, -10000, -25000], [10000, -10000, 0]);
    const finalBody = { groupId: String(group._id), payerId: ids[1], receiverId: ids[0], amount: '100.00', paymentMethod: 'cash' };
    const recorded = await Promise.all(['final-cash-1', 'final-cash-2'].map((key) => Promise.resolve(request(app)
      .post('/api/v1/settlements').set(auth(1)).set('X-Idempotency-Key', key).send(finalBody))));
    assert.ok(recorded.every((result) => result.status === 201));
    const replay = await request(app).post('/api/v1/settlements').set(auth(1)).set('X-Idempotency-Key', 'final-cash-1').send(finalBody);
    assert.equal(replay.status, 200);
    assert.equal(replay.body.data.id, recorded[0].body.data.id);
    const confirmations = await Promise.all(recorded.map(({ body }) => Promise.resolve(request(app)
      .post(`/api/v1/settlements/${body.data.id}/confirm`).set(auth(0)).send({}))));
    assert.deepEqual(confirmations.map((response) => response.status).sort(), [200, 422]);
    await balances('after concurrent final confirmations', [0, 0, 0]);
    assert.equal(await Settlement.countDocuments({ groupId: group._id, amountMinor: 10000, status: 'completed' }), 1);
    const finalPlan = reject(await request(app).get(`${route}/settlements/suggested`).set(auth(0)), 200);
    assert.equal(finalPlan.transactions.length, 0);

    console.log(JSON.stringify({ id: 'DB-LEDGER', transactionSupport: true, insertedExpenseTotals: expenseRows.map((row) => row.totalMinor), states, paymentMethod: 'cash-only' }));
  } finally {
    await db.disconnectDatabase();
    await replica.stop();
  }
});

test('DB-ROLLBACK: the replica-set transaction wrapper rolls back an inserted marker after an exception', async () => {
  const replica = await MongoMemoryReplSet.create({ replSet: { count: 1 } });
  try {
    await db.connectDatabase(replica.getUri());
    assert.equal(db.supportsTransactions(), true);
    const marker = db.mongoose.connection.collection('qa_rollback_probe');
    const before = await marker.countDocuments();
    await assert.rejects(db.withTransaction(async ({ session }) => {
      await marker.insertOne({ synthetic: true }, { session });
      throw new Error('intentional rollback probe');
    }), /intentional rollback probe/);
    assert.equal(await marker.countDocuments(), before);
    console.log(JSON.stringify({ id: 'DB-ROLLBACK', before, after: await marker.countDocuments(), transactionSupport: true }));
  } finally {
    await db.disconnectDatabase();
    await replica.stop();
  }
});

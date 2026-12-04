'use strict';

process.env.USE_TRANSACTIONS = 'false';

const { MongoMemoryServer } = require('mongodb-memory-server');
const request = require('supertest');
const app = require('../../src/app');
const db = require('../../src/config/db');
const { signAccessToken } = require('../../src/middleware/authMiddleware');
const User = require('../../src/models/User');
const Settlement = require('../../src/models/Settlement');

let mongod;
let viewer;

beforeAll(async () => {
  mongod = await MongoMemoryServer.create();
  await db.connectDatabase(mongod.getUri());
  viewer = await User.create({ name: 'Payment QA', email: 'payment-qa@example.invalid', password: 'TestPassword123!' });
});

afterAll(async () => {
  await db.disconnectDatabase();
  if (mongod) await mongod.stop();
});

test.each([
  ['get', '/razorpay/key'],
  ['post', '/razorpay/order'],
  ['post', '/razorpay/verify'],
  ['post', '/settlements/razorpay/create-order'],
  ['post', '/settlements/razorpay/verify'],
  ['post', '/settlements/razorpay/webhook'],
])('%s %s rejects the retired online payment flow', async (method, route) => {
  const before = await Settlement.countDocuments();
  const response = await request(app)[method](`/api/v1${route}`).set('Authorization', `Bearer ${signAccessToken(viewer)}`);
  expect(response.status).toBe(410);
  expect(response.body).toMatchObject({ success: false, error: { code: 'ONLINE_PAYMENT_DISABLED' } });
  expect(await Settlement.countDocuments()).toBe(before);
});

test('a historical unconfirmed online settlement cannot be manually confirmed', async () => {
  const payer = await User.create({ name: 'Historical Payer', email: 'payer-qa@example.invalid', password: 'TestPassword123!' });
  const groupId = new db.mongoose.Types.ObjectId();
  const settlement = await Settlement.create({ groupId, payerId: payer._id, receiverId: viewer._id, initiatedBy: payer._id, currency: 'INR', amountMinor: 5000, paymentMethod: 'razorpay' });
  const response = await request(app).post(`/api/v1/settlements/${settlement.id}/confirm`).set('Authorization', `Bearer ${signAccessToken(viewer)}`);
  expect(response.status).toBe(409);
  expect((await Settlement.findById(settlement.id)).status).toBe('awaiting_confirmation');
});

'use strict';

const mongoose = require('mongoose');
const dns = require('dns');
const config = require('./env');
const ApiError = require('../utils/ApiError');
const Settlement = require('../models/Settlement');

try {
  if (config.MONGODB_URI && config.MONGODB_URI.startsWith('mongodb+srv://')) {
    dns.setServers(['8.8.8.8', '1.1.1.1']);
  }
} catch (_) {}

mongoose.set('strictQuery', true);

let transactionsAvailable = false;

/**
 * A standalone mongod rejects transactions. Test and development can use the local
 * fallback. Production startup requires the probe to succeed.
 */
async function detectTransactionSupport() {
  if (!config.USE_TRANSACTIONS) return false;
  const session = await mongoose.startSession();
  try {
    // An empty transaction commits even on a standalone mongod, so the probe has to write.
    // On a standalone the write inside the session throws "Transaction numbers are only
    // allowed on a replica set member or mongos", which is exactly what we are detecting.
    const probe = mongoose.connection.collection('__balancebook_txn_probe');
    await session.withTransaction(async () => {
      await probe.insertOne({ probedAt: new Date() }, { session });
    });
    await probe.drop().catch(() => {});
    return true;
  } catch (error) {
    if (config.isDevelopment || config.isTest) {
      // eslint-disable-next-line no-console
      console.warn(`[db] transactions unavailable (${error.codeName || error.code}); running single-document writes`);
    }
    return false;
  } finally {
    await session.endSession();
  }
}

async function connectDatabase(uri = config.MONGODB_URI) {
  const connection = await mongoose.connect(uri, {
    serverSelectionTimeoutMS: 10000,
    maxPoolSize: 20,
    dbName: config.MONGODB_DB_NAME,
    autoIndex: !config.isProduction,
  });
  transactionsAvailable = await detectTransactionSupport();
  if (config.isProduction) {
    try {
      if (!transactionsAvailable) {
        throw new Error('Production requires MongoDB transactions. Enable USE_TRANSACTIONS and connect to a replica set or sharded cluster.');
      }
      await Settlement.createIndexes();
    } catch (error) {
      await disconnectDatabase();
      throw error;
    }
  }
  return connection;
}

async function disconnectDatabase() {
  await mongoose.disconnect();
  transactionsAvailable = false;
}

function supportsTransactions() {
  return transactionsAvailable;
}

/**
 * Runs `work({ session })`, inside a real transaction when the deployment supports one.
 * `work` must pass the session through to every query it issues.
 */
async function withTransaction(work) {
  if (!transactionsAvailable) {
    if (config.isProduction) throw new ApiError(503, 'TRANSACTIONS_UNAVAILABLE', 'Database transactions are unavailable');
    return work({ session: null });
  }
  const session = await mongoose.startSession();
  try {
    let result;
    await session.withTransaction(async () => {
      result = await work({ session });
    });
    return result;
  } finally {
    await session.endSession();
  }
}

module.exports = {
  connectDatabase,
  disconnectDatabase,
  withTransaction,
  supportsTransactions,
  mongoose,
};

'use strict';

const config = require('./env');

function isOriginAllowed(origin) {
  if (!origin || config.CORS_ORIGINS.includes(origin)) return true;
  if (config.isProduction) return false;
  return origin === config.CLIENT_URL
    || /^https:\/\/([a-zA-Z0-9-]+\.)*vercel\.app$/.test(origin)
    || /^http:\/\/(localhost|127\.0\.0\.1|192\.168\.\d+\.\d+|10\.\d+\.\d+\.\d+|172\.(1[6-9]|2\d|3[01])\.\d+\.\d+)(:\d+)?$/.test(origin);
}

module.exports = { isOriginAllowed };

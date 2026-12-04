'use strict';

const config = require('../config/env');

function groupInvitationUrl(code) {
  const url = new URL('/join', config.CLIENT_URL);
  url.searchParams.set('code', code);
  return url.href;
}

module.exports = { groupInvitationUrl };

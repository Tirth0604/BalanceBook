'use strict';

/**
 * Currency conversion for the ledger. A rate is captured at write time and stored on the
 * expense, so historical balances never drift when rates change later.
 */

const { MoneyError, assertMinor, currency } = require('../utils/money');

/**
 * Convert integer minor units of one currency into integer minor units of another.
 * `rate` means "1 unit of `from` = rate units of `to`".
 */
function convert(minorAmount, from, to, rate = 1) {
  assertMinor(minorAmount);
  const source = currency(from);
  const target = currency(to);
  if (!Number.isFinite(rate) || rate <= 0) {
    throw new MoneyError('INVALID_RATE', `Exchange rate must be a positive finite number, got ${rate}`);
  }
  if (source.code === target.code && rate === 1) return minorAmount;

  const [coefficient, exponent = '0'] = String(rate).split('e');
  const [whole, fractional = ''] = coefficient.split('.');
  const power = Number(exponent) - fractional.length + target.decimals - source.decimals;
  const numerator = BigInt(Math.abs(minorAmount)) * BigInt(whole + fractional) * 10n ** BigInt(Math.max(0, power));
  const denominator = 10n ** BigInt(Math.max(0, -power));
  const rounded = (2n * numerator + denominator) / (2n * denominator);
  return assertMinor(Number(minorAmount < 0 ? -rounded : rounded));
}

/** Identity-safe helper used when a group and expense share one currency. */
function sameCurrency(a, b) {
  return String(a || '').toUpperCase() === String(b || '').toUpperCase();
}

module.exports = { convert, sameCurrency };

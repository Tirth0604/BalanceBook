'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const { performance } = require('node:perf_hooks');
const { splitEqual, splitExact, splitPercentage } = require('../../src/algorithms/splitter');
const { computeNetBalances } = require('../../src/algorithms/balanceCalculator');
const { convert } = require('../../src/algorithms/currency');
const { greedySettlement } = require('../../src/algorithms/greedySettlement');
const { minimumSettlement } = require('../../src/algorithms/minimumSettlement');
const money = require('../../src/utils/money');

const ids = ['c', 'a', 'b'];
function decimal(minor) {
  const value = BigInt(minor);
  return `${value / 100n}.${String(value % 100n).padStart(2, '0')}`;
}

function referenceAllocation(total, weights) {
  const sum = weights.reduce((result, weight) => result + BigInt(weight), 0n);
  const rows = weights.map((weight, index) => {
    const product = BigInt(total) * BigInt(weight);
    return { id: ids[index], index, quotient: product / sum, remainder: product % sum };
  });
  const output = rows.map((row) => row.quotient);
  const shortfall = Number(BigInt(total) - output.reduce((a, b) => a + b, 0n));
  rows.sort((a, b) => a.remainder === b.remainder ? a.id.localeCompare(b.id) : a.remainder > b.remainder ? -1 : 1);
  for (const row of rows.slice(0, shortfall)) output[row.index]++;
  return output.map(Number);
}

function optimalCount(positions) {
  const unsettled = positions.filter((position) => position !== 0n);
  if (unsettled.length === 0) return 0;
  const [first, ...rest] = unsettled;
  let best = Infinity;
  rest.forEach((position, index) => {
    if ((first < 0n) === (position < 0n)) return;
    const next = [...rest];
    next[index] += first;
    best = Math.min(best, 1 + optimalCount(next));
  });
  return best;
}

function validatePlan(rows, plan) {
  const positions = new Map(rows.map(({ userId, netMinor }) => [userId, BigInt(netMinor)]));
  for (const transfer of plan.transactions) {
    const amount = BigInt(transfer.amountMinor);
    assert.ok(amount > 0n && transfer.fromId !== transfer.toId);
    assert.ok(positions.get(transfer.fromId) <= -amount);
    assert.ok(positions.get(transfer.toId) >= amount);
    positions.set(transfer.fromId, positions.get(transfer.fromId) + amount);
    positions.set(transfer.toId, positions.get(transfer.toId) - amount);
  }
  assert.ok([...positions.values()].every((value) => value === 0n));
}

test('FIN-RANDOM: 10,000 deterministic split, parser, ledger and solver scenarios', () => {
  const seed = 0x5eedba11;
  let state = seed;
  function draw(maximum) {
    state = (Math.imul(1664525, state) + 1013904223) >>> 0;
    return state % maximum;
  }
  const started = performance.now();
  const failures = [];
  const counts = {};
  for (let index = 0; index < 10000; index++) {
    const scenario = index % 10;
    const amount = 1 + draw(50000000);
    const candidate = 1 + draw(9998);
    const middle = 1 + draw(9999 - candidate);
    const weights = [candidate, middle, 10000 - candidate - middle];
    const entries = weights.map((weight, i) => ({ userId: ids[i], percentage: decimal(weight) }));
    counts[scenario] = (counts[scenario] || 0) + 1;
    try {
      if (scenario === 0) assert.deepEqual(splitEqual(amount, ids).map((row) => row.shareMinor), referenceAllocation(amount, [1, 1, 1]));
      if (scenario === 1 || scenario === 9) {
        const total = scenario === 9 ? Number.MAX_SAFE_INTEGER - amount : amount;
        assert.deepEqual(splitPercentage(total, entries).map((row) => row.shareMinor), referenceAllocation(total, weights));
      }
      if (scenario === 2 || scenario === 3) {
        const expected = referenceAllocation(amount, [1, 1, 1]);
        const exact = expected.map((share, i) => ({ userId: ids[i], share: decimal(share) }));
        if (scenario === 2) assert.deepEqual(splitExact(amount, exact, 'INR').map((row) => row.shareMinor), expected);
        else assert.throws(() => splitExact(amount + 1, exact, 'INR'), { code: 'SHARE_SUM_MISMATCH' });
      }
      if (scenario === 4) assert.throws(() => splitEqual(amount, ['a', 'a']), { code: 'DUPLICATE_PARTICIPANT' });
      if (scenario === 5) assert.throws(() => splitPercentage(amount, [{ userId: 'a', percentage: '99.99' }]), { code: 'PERCENTAGE_SUM_INVALID' });
      if (scenario === 6) assert.throws(() => money.toMinor(`${decimal(amount)}1`, 'INR'), { code: 'MONEY_PRECISION' });
      if (scenario === 7) {
        const shares = referenceAllocation(amount, [1, 1, 1]);
        const paid = Math.floor(shares[1] / 2);
        const expense = { paidBy: 'c', groupAmountMinor: amount, participants: ids.map((userId, i) => ({ userId, shareMinor: shares[i] })) };
        const completion = { payerId: 'a', receiverId: 'c', amountMinor: paid };
        const ledger = computeNetBalances({ memberIds: ids, expenses: [expense, { ...expense, isDeleted: true }], settlements: [{ ...completion, status: 'completed' }, { ...completion, status: 'disputed' }] });
        assert.deepEqual(ledger.map((row) => row.netMinor), [-shares[1] + paid, shares[2] === 0 ? 0 : -shares[2], amount - shares[0] - paid]);
        assert.equal(ledger.reduce((acc, row) => acc + BigInt(row.netMinor), 0n), 0n);
      }
      if (scenario === 8) {
        const first = 1 + draw(60);
        const second = 1 + draw(60);
        const third = 1 + draw(first + second - 1);
        const values = [-first, -second, third, first + second - third];
        const rows = values.map((netMinor, i) => ({ userId: `user-${index}-${i}`, netMinor }));
        const greedy = greedySettlement(rows);
        const minimum = minimumSettlement(rows);
        validatePlan(rows, greedy);
        validatePlan(rows, minimum);
        assert.ok(greedy.transactionCount <= rows.length - 1);
        assert.equal(minimum.transactionCount, optimalCount(values.map(BigInt)));
      }
    } catch (error) {
      if (failures.length < 10) console.log(`FIN-RANDOM seed=${seed} index=${index} scenario=${scenario} amount=${amount} weights=${weights} ${error.code || ''} ${error.message}`);
      failures.push(index);
    }
  }
  console.log(JSON.stringify({ id: 'FIN-RANDOM', seed, scenarioCounts: counts, total: 10000, passed: 10000 - failures.length, failed: failures.length, failureIndices: failures, durationMs: Math.round(performance.now() - started) }));
  assert.equal(failures.length, 0);
});

test('FIN-EQUAL: mandated exact equal shares and deterministic ties', () => {
  const vectors = [[90000, [30000, 30000, 30000]], [10000, [3333, 3334, 3333]], [1000, [333, 334, 333]], [1, [0, 1]], [10001, [5000, 5001]], [50000, [50000]]];
  for (const [total, shares] of vectors) {
    assert.deepEqual(splitEqual(total, ids.slice(0, shares.length)).map((row) => row.shareMinor), shares);
  }
});

test('FIN-FX: decimal half rounds away from zero', () => {
  assert.equal(convert(50, 'USD', 'INR', 0.29), 15);
});

test('FIN-ACC: overflow in exported ledger totals is rejected instead of losing pennies', () => {
  const maximum = Number.MAX_SAFE_INTEGER;
  const expenses = [[maximum, maximum], [2, 1]].map(([total, ownShare]) => ({
    paidBy: 'a', groupAmountMinor: total, participants: [{ userId: 'a', shareMinor: ownShare }, { userId: 'b', shareMinor: total - ownShare }],
  }));
  assert.throws(() => computeNetBalances({ memberIds: ['a', 'b'], expenses }), { code: 'AMOUNT_OUT_OF_RANGE' });
});

test('FIN-PARSE: malformed decimal is rejected', () => {
  assert.throws(() => money.toMinor('.', 'INR'));
});

test('FIN-JPY: frontend and backend support the same currency precisions', async () => {
  const client = await import('../../../frontend/src/lib/money.js');
  for (const code of Object.keys(money.CURRENCIES)) {
    const input = code === 'JPY' ? '100' : '1.00';
    assert.equal(client.toMinor(input, code), 100, code);
    assert.equal(money.toMinor(input, code), 100, code);
  }
});

test('FIN-SOLVER: exact search at 11 and 12 and greedy fallback at 13', () => {
  for (const count of [11, 12, 13]) {
    const rows = Array.from({ length: count }, (_, index) => ({ userId: `threshold-${index}`, netMinor: index === 0 ? count - 1 : -1 }));
    const plan = minimumSettlement(rows);
    validatePlan(rows, plan);
    assert.equal(plan.transactionCount, count - 1);
    assert.equal(plan.algorithm, count === 13 ? 'greedy' : 'minimum');
    if (count === 13) assert.equal(plan.fallbackReason, 'GROUP_TOO_LARGE');
  }
});

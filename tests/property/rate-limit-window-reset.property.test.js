// Property 14: A new window always resets the count for that visitor.
// **Validates: Requirements 5.7** (requirements.md numbering: 5.9)
//
// The store uses an injected clock and an in-memory stand-in for rate_limit_hits (same pattern as
// tests/pg-rate-limit-store.test.js). For a random window length, random hits for a key in window k,
// then a clock moved to any time in window k+j (j >= 1), the next hit is counted from 1 and its
// resetTime is the end of that new window. Later hits in the new window count up from there.
const { test } = require('node:test');
const assert = require('node:assert');
const { createPgStore } = require('../../backend/middleware/pgRateLimitStore');
const { property } = require('../support/random');

const createTablePool = () => {
  const rows = new Map(); // `${limiter}|${key}|${windowStartMs}` -> hits
  const id = (l, k, w) => `${l}|${k}|${w.getTime()}`;
  return {
    rows,
    async query(sql, params) {
      const [limiter, second, third] = params;
      if (sql.startsWith('INSERT')) {
        if (second.length > 255) throw new Error('value too long for type character varying(255)');
        const k = id(limiter, second, third);
        rows.set(k, (rows.get(k) || 0) + 1);
        return { rows: [{ hits: rows.get(k) }] };
      }
      if (sql.startsWith('UPDATE')) {
        const k = id(limiter, second, third);
        if (rows.has(k)) rows.set(k, Math.max(rows.get(k) - 1, 0));
        return { rows: [] };
      }
      if (sql.includes('key = $2')) {
        for (const k of [...rows.keys()]) if (k.startsWith(`${limiter}|${second}|`)) rows.delete(k);
        return { rows: [] };
      }
      for (const k of [...rows.keys()]) {
        const [l, , w] = k.split('|');
        if (l === limiter && Number(w) < second.getTime()) rows.delete(k);
      }
      return { rows: [] };
    },
  };
};

const randomKey = (rnd) => {
  const kind = rnd.int(0, 3);
  if (kind === 0) return `${rnd.int(1, 255)}.${rnd.int(0, 255)}.${rnd.int(0, 255)}.${rnd.int(1, 254)}`;
  if (kind === 1) return `2001:db8::${rnd.int(0, 0xffff).toString(16)}`;
  if (kind === 2) return rnd.string({ minLength: 1, maxLength: 20 });
  return `${'k'.repeat(rnd.int(250, 300))}${rnd.int(0, 9)}`; // around the 255-char hashing limit
};

// Window lengths from 1 ms to 2 hours, weighted toward common values.
const randomWindowMs = (rnd) => rnd.pick([
  1, rnd.int(2, 999), 1000, 60000, 15 * 60000, rnd.int(1000, 2 * 3600000),
]);

// A time inside window `index`; edges (first and last ms) are picked often.
const timeInWindow = (rnd, windowMs, index) => {
  const offset = rnd.pick([0, windowMs - 1, rnd.int(0, windowMs - 1)]);
  return index * windowMs + offset;
};

test('Property 14: a hit in a later window starts at 1 with resetTime at that window\'s end', async () => {
  await property('window reset', async (rnd) => {
    const pool = createTablePool();
    const windowMs = randomWindowMs(rnd);
    let clock = 0;
    const store = createPgStore({
      limiterName: 'general', pool, now: () => clock, random: () => rnd.next(), log: () => {},
    });
    store.init({ windowMs });

    const key = randomKey(rnd);
    const k = rnd.int(0, 100000);
    const priorHits = rnd.int(1, 30);
    // Hits at random times inside window k, in time order.
    const times = Array.from({ length: priorHits }, () => timeInWindow(rnd, windowMs, k)).sort((a, b) => a - b);
    for (let i = 0; i < priorHits; i += 1) {
      clock = times[i];
      const r = await store.increment(key);
      assert.strictEqual(r.totalHits, i + 1, `window ${k} hit ${i + 1}`);
    }

    const j = rnd.pick([1, 1, rnd.int(2, 5), rnd.int(6, 1000)]);
    clock = timeInWindow(rnd, windowMs, k + j);
    const expectedReset = (k + j + 1) * windowMs;
    const first = await store.increment(key);
    assert.strictEqual(first.totalHits, 1,
      `windowMs=${windowMs} k=${k} j=${j} priorHits=${priorHits} clock=${clock}`);
    assert.strictEqual(first.resetTime.getTime(), expectedReset);

    // Further hits in the new window count up from 1, not from the old window's total.
    const more = rnd.int(0, 5);
    for (let i = 0; i < more; i += 1) {
      const r = await store.increment(key);
      assert.strictEqual(r.totalHits, i + 2);
      assert.strictEqual(r.resetTime.getTime(), expectedReset);
    }
  });
});

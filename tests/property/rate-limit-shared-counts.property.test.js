// Property 13: Shared store counts are consistent across independent limiter instances.
// **Validates: Requirements 5.6** (requirements.md numbering: 5.8)
//
// Several stores built independently with the same limiterName share one in-memory stand-in for
// rate_limit_hits (same pattern as tests/pg-rate-limit-store.test.js). For any random interleaving
// of increments across instances and keys, sequential or concurrent, the count each key reaches
// equals the number of hits sent for it, and the combined (max+1)th hit is the first one over the
// limit no matter which instance receives it.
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

const WINDOW = 60000;

const randomKey = (rnd) => {
  const kind = rnd.int(0, 3);
  if (kind === 0) return `${rnd.int(1, 255)}.${rnd.int(0, 255)}.${rnd.int(0, 255)}.${rnd.int(1, 254)}`;
  if (kind === 1) return `2001:db8::${rnd.int(0, 0xffff).toString(16)}`;
  if (kind === 2) return rnd.string({ minLength: 1, maxLength: 20 });
  return `${'k'.repeat(rnd.int(250, 300))}${rnd.int(0, 9)}`; // around the 255-char hashing limit
};

test('Property 13: independent stores with one limiterName share counts per key', async () => {
  await property('shared store counts', async (rnd) => {
    const pool = createTablePool();
    // Fixed clock inside one window, placed anywhere in that window.
    const nowMs = rnd.int(0, 1000) * WINDOW + rnd.int(0, WINDOW - 1);
    const max = rnd.int(1, 10);
    const instanceCount = rnd.int(2, 5);
    const opts = { limiterName: 'general', pool, now: () => nowMs, random: () => rnd.next(), log: () => {} };
    const stores = Array.from({ length: instanceCount }, () => createPgStore(opts));
    stores.forEach((s) => s.init({ windowMs: WINDOW }));
    // A store under another limiter name on the same pool must not see these hits.
    const other = createPgStore({ ...opts, limiterName: 'lookup' });
    other.init({ windowMs: WINDOW });

    const keys = [...new Set(Array.from({ length: rnd.int(1, 4) }, () => randomKey(rnd)))];
    const expected = new Map(keys.map((k) => [k, 0]));
    const seen = new Map(keys.map((k) => [k, []])); // totalHits values returned per key
    const firstLimitedAt = new Map(); // key -> combined hit number of the first result over max

    const steps = rnd.int(1, 40);
    for (let s = 0; s < steps; s += 1) {
      // A batch of 1..4 hits sent at once, each to a random instance and key.
      const batch = Array.from({ length: rnd.int(1, 4) }, () => ({
        store: rnd.pick(stores),
        key: rnd.pick(keys),
      }));
      const results = await Promise.all(batch.map(({ store, key }) => store.increment(key)));
      batch.forEach(({ key }, i) => {
        expected.set(key, expected.get(key) + 1);
        const { totalHits, resetTime } = results[i];
        seen.get(key).push(totalHits);
        assert.strictEqual(resetTime.getTime(), Math.floor(nowMs / WINDOW) * WINDOW + WINDOW);
        if (totalHits > max && !firstLimitedAt.has(key)) firstLimitedAt.set(key, totalHits);
      });
    }

    for (const key of keys) {
      const n = expected.get(key);
      // Every hit got a distinct count, and together they are exactly 1..n.
      const sorted = [...seen.get(key)].sort((a, b) => a - b);
      assert.deepStrictEqual(sorted, Array.from({ length: n }, (_, i) => i + 1), `key ${key}`);
      // The next hit through any instance reports n + 1.
      const probe = rnd.pick(stores);
      assert.strictEqual((await probe.increment(key)).totalHits, n + 1, `key ${key}`);
      // The combined (max+1)th hit is the first one limited, whichever instance took it.
      if (n > max) assert.strictEqual(firstLimitedAt.get(key), max + 1, `key ${key}`);
      else assert.ok(!firstLimitedAt.has(key), `key ${key}`);
      // The other limiter name starts from zero.
      assert.strictEqual((await other.increment(key)).totalHits, 1, `key ${key}`);
    }
  });
});

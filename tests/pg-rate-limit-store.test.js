// Unit tests for backend/middleware/pgRateLimitStore.js (task 4.2).
// The pool here is a small in-memory stand-in for rate_limit_hits that answers the store's four
// statements, so the store's own window, key and fail-open logic is what gets tested.
const { test } = require('node:test');
const assert = require('node:assert');
const { rateLimit } = require('express-rate-limit');
const { createPgStore, MAX_KEY_LENGTH } = require('../backend/middleware/pgRateLimitStore');

const createTablePool = () => {
  const rows = new Map(); // `${limiter}|${key}|${windowStartMs}` -> hits
  const calls = [];
  const id = (l, k, w) => `${l}|${k}|${w.getTime()}`;
  return {
    rows,
    calls,
    async query(sql, params) {
      calls.push({ sql, params });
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

test('increment counts hits in one window with a single upsert per hit', async () => {
  const pool = createTablePool();
  const store = createPgStore({ limiterName: 'general', pool, now: () => 125000, random: () => 0.5 });
  store.init({ windowMs: WINDOW });
  const first = await store.increment('1.2.3.4');
  const second = await store.increment('1.2.3.4');
  assert.strictEqual(first.totalHits, 1);
  assert.strictEqual(second.totalHits, 2);
  assert.strictEqual(second.resetTime.getTime(), 180000);
  assert.strictEqual(pool.calls.length, 2);
  assert.match(pool.calls[0].sql, /ON CONFLICT[\s\S]*DO UPDATE[\s\S]*RETURNING hits/);
  assert.strictEqual(pool.calls[0].params[2].getTime(), 120000);
});

test('a hit after the window boundary starts a new count at 1', async () => {
  const pool = createTablePool();
  let clock = 119999;
  const store = createPgStore({ limiterName: 'general', pool, now: () => clock, random: () => 0.5 });
  store.init({ windowMs: WINDOW });
  await store.increment('k');
  await store.increment('k');
  clock = 120000;
  const next = await store.increment('k');
  assert.strictEqual(next.totalHits, 1);
  assert.strictEqual(next.resetTime.getTime(), 180000);
});

test('two stores with the same limiter name share counts; different names do not', async () => {
  const pool = createTablePool();
  const opts = { pool, now: () => 1000, random: () => 0.5 };
  const a = createPgStore({ limiterName: 'general', ...opts });
  const b = createPgStore({ limiterName: 'general', ...opts });
  const other = createPgStore({ limiterName: 'lookup', ...opts });
  [a, b, other].forEach((s) => s.init({ windowMs: WINDOW }));
  await a.increment('k');
  assert.strictEqual((await b.increment('k')).totalHits, 2);
  assert.strictEqual((await other.increment('k')).totalHits, 1);
});

test('a failing query fails open and logs no secret', async () => {
  const logs = [];
  const secret = 'hunter2-secret';
  const pool = { query: async () => { throw new Error(`connect failed postgres://u:${secret}@db/x ${secret}`); } };
  const prev = process.env.DATABASE_URL;
  process.env.DATABASE_URL = `postgres://u:${secret}@db/x`;
  try {
    const store = createPgStore({ limiterName: 'general', pool, now: () => 0, log: (m) => logs.push(m) });
    store.init({ windowMs: WINDOW });
    const result = await store.increment('k');
    await store.decrement('k');
    await store.resetKey('k');
    assert.strictEqual(result.totalHits, 1);
    assert.strictEqual(result.resetTime.getTime(), WINDOW);
    assert.strictEqual(logs.length, 3);
    for (const line of logs) assert.ok(!line.includes(secret), line);
  } finally {
    if (prev === undefined) delete process.env.DATABASE_URL; else process.env.DATABASE_URL = prev;
  }
});

test('cleanup runs only when random() is below 1 in 100', async () => {
  const pool = createTablePool();
  let roll = 0.5;
  const store = createPgStore({ limiterName: 'general', pool, now: () => 10 * 3600000, random: () => roll });
  store.init({ windowMs: WINDOW });
  await store.increment('k');
  assert.ok(!pool.calls.some((c) => c.sql.startsWith('DELETE')));
  roll = 0.001;
  await store.increment('k');
  const cleanup = pool.calls.filter((c) => c.sql.startsWith('DELETE'));
  assert.strictEqual(cleanup.length, 1);
  assert.strictEqual(cleanup[0].params[1].getTime(), 9 * 3600000);
});

test('decrement and resetKey adjust the current count', async () => {
  const pool = createTablePool();
  const store = createPgStore({ limiterName: 'general', pool, now: () => 0, random: () => 0.5 });
  store.init({ windowMs: WINDOW });
  await store.increment('k');
  await store.increment('k');
  await store.decrement('k');
  assert.strictEqual((await store.increment('k')).totalHits, 2);
  await store.resetKey('k');
  assert.strictEqual((await store.increment('k')).totalHits, 1);
});

test('keys longer than 255 characters are hashed and stay distinct', async () => {
  const pool = createTablePool();
  const store = createPgStore({ limiterName: 'general', pool, now: () => 0, random: () => 0.5 });
  store.init({ windowMs: WINDOW });
  const longA = 'a'.repeat(300);
  const longB = `${'a'.repeat(299)}b`;
  assert.strictEqual((await store.increment(longA)).totalHits, 1);
  assert.strictEqual((await store.increment(longB)).totalHits, 1);
  assert.strictEqual((await store.increment(longA)).totalHits, 2);
  for (const c of pool.calls) assert.ok(c.params[1].length <= MAX_KEY_LENGTH);
});

test('invalid limiter names are rejected', () => {
  assert.throws(() => createPgStore({ pool: {} }), TypeError);
  assert.throws(() => createPgStore({ limiterName: 'x'.repeat(51), pool: {} }), TypeError);
});

test('express-rate-limit accepts the store and two limiters on one request', async () => {
  const pool = createTablePool();
  const errors = [];
  const origError = console.error;
  console.error = (...a) => errors.push(a.join(' '));
  try {
    const limiters = ['general', 'lookup'].map((name) => rateLimit({
      windowMs: WINDOW,
      limit: 1,
      standardHeaders: 'draft-7',
      legacyHeaders: false,
      store: createPgStore({ limiterName: name, pool, random: () => 0.5 }),
    }));
    const run = (mw, req) => new Promise((resolve) => {
      const res = {
        statusCode: 200,
        headers: {},
        headersSent: false,
        setHeader(n, v) { this.headers[n.toLowerCase()] = v; },
        getHeader(n) { return this.headers[n.toLowerCase()]; },
        status(c) { this.statusCode = c; return this; },
        send() { resolve({ limited: true, res: this }); return this; },
        json() { resolve({ limited: true, res: this }); return this; },
        end() { resolve({ limited: true, res: this }); return this; },
        on() {},
      };
      mw(req, res, () => resolve({ limited: false, res }));
    });
    const makeReq = () => ({ ip: '10.0.0.1', headers: {}, app: { get: () => false }, method: 'GET', url: '/' });
    const req = makeReq();
    const r1 = await run(limiters[0], req);
    const r2 = await run(limiters[1], req);
    assert.strictEqual(r1.limited, false);
    assert.strictEqual(r2.limited, false);
    assert.ok(r1.res.headers.ratelimit);
    const r3 = await run(limiters[0], makeReq());
    assert.strictEqual(r3.limited, true);
    assert.strictEqual(r3.res.statusCode, 429);
    assert.ok(!errors.some((e) => /ERR_ERL_/.test(e)), errors.join('\n'));
  } finally {
    console.error = origError;
  }
});

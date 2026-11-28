// Task 4.3: the limiters in backend/middleware/security.js count in Postgres (rate_limit_hits).
// Requirements 5.2, 5.3, 5.4, 5.8, 8.3. Uses the .env database (run npm run db:migrate:rate-limit
// first). Every visitor is a fresh documentation-range IPv6 /56, so reruns inside a window start
// clean, and every row a test writes is deleted in after().
//
// Task 4.4 checklist -> test that covers it (S = tests/pg-rate-limit-store.test.js, W = this file):
//   (N+1)th request gets 429 RATE_LIMITED ........ W "the 4th request gets RATE_LIMITED", S "express-rate-limit accepts the store"
//   exactly N requests are allowed (5.3) ......... W "the 4th request gets RATE_LIMITED", W "a limit of 1 allows exactly one request"
//   two limiter instances share the count ........ W "two limiter sets on the same database", S "two stores with the same limiter name"
//   concurrent hits are counted atomically ....... W "concurrent increments from two stores"
//   a new window starts at 1 ..................... S "a hit after the window boundary", W "a new window on the real table starts at 1"
//   store error fails open and logs no secret .... W "an unreachable database lets requests through", S "a failing query fails open"
//   /api/health is never limited ................. W "GET /api/health is never limited", W "a limit of 1 allows exactly one request"
//   RateLimit headers on limited routes .......... W "the 4th request gets RATE_LIMITED with RateLimit headers"
//   separate limiter names do not share counts ... W "general, lookup and students count under their own limiter_name", S "two stores ..."
//   Vercel always uses the Postgres store ........ W "store choice"
//   decrement never goes below 0 ................. W "decrement on the real table stops at 0"
'use strict';

// Set before backend/app.js loads: production picks the Postgres store, the config check stays off.
process.env.NODE_ENV = 'production';
process.env.RATE_LIMIT_MAX = '3';
delete process.env.VERCEL;
delete process.env.RATE_LIMIT_STORE;

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const express = require('express');
const { Pool } = require('pg');
const { ipKeyGenerator } = require('express-rate-limit');
const { createLimiters, resolveStoreKind } = require('../backend/middleware/security');
const { createPgStore } = require('../backend/middleware/pgRateLimitStore');
const app = require('../backend/app');
const db = require('../backend/db/connection');

const usedKeys = new Set();
// A visitor IP plus the key the limiters store for it (IPv6 is grouped by /56).
const visitor = () => {
  const hex = () => crypto.randomBytes(2).toString('hex');
  const ip = `2001:db8:${hex()}:${hex()}::1`;
  const key = ipKeyGenerator(ip);
  usedKeys.add(key);
  return { ip, key };
};
const hitsFor = async (key) => Object.fromEntries((await db.pool.query(
  'SELECT limiter_name, SUM(hits)::int AS hits FROM rate_limit_hits WHERE key = $1 GROUP BY limiter_name', [key]
)).rows.map((r) => [r.limiter_name, r.hits]));

// Serves an app on a free port; requests carry the visitor IP in X-Forwarded-For.
const serve = (handler) => new Promise((resolve) => {
  const server = handler.listen(0, '127.0.0.1', () => {
    const base = `http://127.0.0.1:${server.address().port}`;
    resolve({
      send: (ip, route, method = 'GET') => fetch(`${base}${route}`, { method, headers: { 'X-Forwarded-For': ip } }),
      close: () => new Promise((r) => server.close(r)),
    });
  });
});

// The three limiters mounted like backend/app.js mounts them, with stub routes, so no student or
// college row is ever created.
const miniApp = (limiters) => {
  const mini = express();
  mini.set('trust proxy', 1);
  mini.get('/api/health', (req, res) => res.json({ ok: true }));
  mini.use('/api', limiters.general);
  mini.use('/api/lookup', limiters.lookup, (req, res) => res.json({ ok: true }));
  mini.post('/api/students', limiters.students, (req, res) => res.status(201).json({ ok: true }));
  mini.use('/api', (req, res) => res.json({ ok: true }));
  return mini;
};

test.after(async () => {
  await db.pool.query('DELETE FROM rate_limit_hits WHERE key = ANY($1)', [[...usedKeys]]).catch(() => {});
  await db.pool.end();
});

test('store choice: Vercel always uses Postgres, production defaults to it, development to memory', () => {
  assert.equal(resolveStoreKind({ VERCEL: '1' }), 'postgres');
  assert.equal(resolveStoreKind({ VERCEL: '1', RATE_LIMIT_STORE: 'memory' }), 'postgres', 'memory must be ignored on Vercel');
  assert.equal(resolveStoreKind({ NODE_ENV: 'production' }), 'postgres');
  assert.equal(resolveStoreKind({ NODE_ENV: 'production', RATE_LIMIT_STORE: ' Memory ' }), 'memory');
  assert.equal(resolveStoreKind({ NODE_ENV: 'development' }), 'memory');
  assert.equal(resolveStoreKind({}), 'memory');
  assert.equal(resolveStoreKind({ RATE_LIMIT_STORE: 'postgres' }), 'postgres');
  assert.equal(resolveStoreKind({ NODE_ENV: 'production', RATE_LIMIT_STORE: 'redis' }), 'postgres', 'unknown values fall back to the default');
});

test('backend/app.js: the general limiter counts in rate_limit_hits and the 4th request gets RATE_LIMITED with RateLimit headers', async () => {
  const server = await serve(app);
  try {
    const { ip, key } = visitor();
    const statuses = [];
    let last;
    for (let i = 0; i < 4; i += 1) {
      last = await server.send(ip, '/api/no-such-route');
      statuses.push(last.status);
      if (i < 3) assert.ok(last.headers.get('ratelimit'), 'RateLimit header missing on an allowed request');
    }
    assert.deepEqual(statuses, [404, 404, 404, 429]);
    assert.deepEqual(await last.json(), {
      success: false, error: 'Too many requests. Please wait a moment and try again.', code: 'RATE_LIMITED',
    });
    // draft-7 header names, unchanged; no legacy X-RateLimit-* headers.
    assert.match(last.headers.get('ratelimit'), /limit=3, remaining=0, reset=\d+/);
    assert.match(last.headers.get('ratelimit-policy'), /^3;w=900$/);
    assert.equal(last.headers.get('x-ratelimit-limit'), null);
    assert.deepEqual(await hitsFor(key), { general: 4 });
  } finally { await server.close(); }
});

test('backend/app.js: GET /api/health is never limited and writes no row', async () => {
  const server = await serve(app);
  try {
    const { ip, key } = visitor();
    for (let i = 0; i < 8; i += 1) {
      const res = await server.send(ip, '/api/health');
      assert.equal(res.status, 200, `health call ${i + 1}`);
      assert.equal(res.headers.get('ratelimit'), null, 'health carries no RateLimit header');
    }
    assert.deepEqual(await hitsFor(key), {});
    // The same visitor is still limited on other routes after the health calls.
    for (let i = 0; i < 3; i += 1) assert.equal((await server.send(ip, '/api/no-such-route')).status, 404);
    assert.equal((await server.send(ip, '/api/no-such-route')).status, 429);
  } finally { await server.close(); }
});

test('general, lookup and students count under their own limiter_name and limit separately', async () => {
  const limiters = createLimiters({
    env: { NODE_ENV: 'production', RATE_LIMIT_MAX: '100', RATE_LIMIT_LOOKUP_MAX: '2', RATE_LIMIT_STUDENTS_MAX: '1' },
  });
  const server = await serve(miniApp(limiters));
  try {
    const { ip, key } = visitor();
    const lookups = [];
    for (let i = 0; i < 3; i += 1) lookups.push((await server.send(ip, '/api/lookup/college')).status);
    assert.deepEqual(lookups, [200, 200, 429]);
    const students = [];
    for (let i = 0; i < 2; i += 1) students.push((await server.send(ip, '/api/students', 'POST')).status);
    assert.deepEqual(students, [201, 429]);
    // GET on the students path is only counted by the general limiter.
    assert.equal((await server.send(ip, '/api/students')).status, 200);
    // The lookup and students limits do not block the other routes.
    assert.equal((await server.send(ip, '/api/colleges')).status, 200);
    assert.deepEqual(await hitsFor(key), { general: 7, lookup: 3, students: 2 });
  } finally { await server.close(); }
});

test('two limiter sets on the same database share one count, as two Vercel instances would', async () => {
  const env = { NODE_ENV: 'production', RATE_LIMIT_MAX: '3' };
  const a = await serve(miniApp(createLimiters({ env })));
  const b = await serve(miniApp(createLimiters({ env })));
  try {
    const { ip, key } = visitor();
    const statuses = [];
    for (const server of [a, b, a, b]) statuses.push((await server.send(ip, '/api/colleges')).status);
    assert.deepEqual(statuses, [200, 200, 200, 429]);
    // Another visitor is not affected.
    assert.equal((await b.send(visitor().ip, '/api/colleges')).status, 200);
    assert.deepEqual(await hitsFor(key), { general: 4 });
  } finally { await a.close(); await b.close(); }
});

test('an unreachable database lets requests through quickly (fail open) and logs no password', async () => {
  const bad = new Pool({ connectionString: 'postgres://u:s3cretpw@127.0.0.1:1/x', connectionTimeoutMillis: 2000 });
  // The store keeps the console.error it saw when it was created, so replace it first.
  const logged = [];
  const original = console.error;
  console.error = (...args) => { logged.push(args.join(' ')); };
  const limiters = createLimiters({ env: { NODE_ENV: 'production', RATE_LIMIT_MAX: '1' }, pool: bad });
  const server = await serve(miniApp(limiters));
  try {
    const { ip } = visitor();
    const started = Date.now();
    for (let i = 0; i < 3; i += 1) assert.equal((await server.send(ip, '/api/colleges')).status, 200, `call ${i + 1}`);
    assert.ok(Date.now() - started < 6000, 'fail open should not wait on the database');
    assert.ok(logged.some((l) => /Rate limit store \(general\) increment failed/.test(l)), 'failure not logged');
    assert.equal(logged.some((l) => l.includes('s3cretpw')), false, 'password logged');
  } finally {
    console.error = original;
    await server.close();
    await bad.end();
  }
});

test('development servers keep counting in memory, so the limit still applies without a database', async () => {
  const limiters = createLimiters({ env: { NODE_ENV: 'development', RATE_LIMIT_MAX: '2' }, pool: { query: () => assert.fail('the database was used') } });
  const server = await serve(miniApp(limiters));
  try {
    const { ip, key } = visitor();
    const statuses = [];
    for (let i = 0; i < 3; i += 1) statuses.push((await server.send(ip, '/api/colleges')).status);
    assert.deepEqual(statuses, [200, 200, 429]);
    assert.deepEqual(await hitsFor(key), {});
  } finally { await server.close(); }
});

// --- Task 4.4: edge cases not covered above (Requirements 5.2, 5.3, 5.4, 5.6, 5.7) ---

// A store on the real table with a fixed clock and no random cleanup.
const realStore = (limiterName, now = Date.now) => {
  const store = createPgStore({ limiterName, pool: db.pool, now, random: () => 0.5 });
  store.init({ windowMs: 60000 });
  return store;
};

test('a limit of 1 allows exactly one request, and /api/health still answers after the visitor is limited', async () => {
  const server = await serve(miniApp(createLimiters({ env: { NODE_ENV: 'production', RATE_LIMIT_MAX: '1' } })));
  try {
    const { ip, key } = visitor();
    const first = await server.send(ip, '/api/colleges');
    assert.equal(first.status, 200);
    assert.match(first.headers.get('ratelimit'), /limit=1, remaining=0/);
    const second = await server.send(ip, '/api/colleges');
    assert.equal(second.status, 429);
    assert.equal((await second.json()).code, 'RATE_LIMITED');
    const health = await server.send(ip, '/api/health');
    assert.equal(health.status, 200);
    assert.equal(health.headers.get('ratelimit'), null);
    assert.deepEqual(await hitsFor(key), { general: 2 });
  } finally { await server.close(); }
});

test('a new window on the real table starts at 1 and leaves the old window row alone', async () => {
  const boundary = Math.floor(Date.now() / 60000) * 60000;
  let clock = boundary - 1;
  const store = realStore('t44-window', () => clock);
  const { key } = visitor();
  assert.equal((await store.increment(key)).totalHits, 1);
  assert.equal((await store.increment(key)).totalHits, 2);
  clock = boundary;
  const next = await store.increment(key);
  assert.equal(next.totalHits, 1);
  assert.equal(next.resetTime.getTime(), boundary + 60000);
  const rows = (await db.pool.query(
    'SELECT window_start, hits FROM rate_limit_hits WHERE limiter_name = $1 AND key = $2 ORDER BY window_start',
    ['t44-window', key],
  )).rows.map((r) => [r.window_start.getTime(), r.hits]);
  assert.deepEqual(rows, [[boundary - 60000, 2], [boundary, 1]]);
});

test('concurrent increments from two stores on the real table are counted atomically', async () => {
  const now = () => 1_700_000_000_000;
  const a = realStore('t44-atomic', now);
  const b = realStore('t44-atomic', now);
  const { key } = visitor();
  const results = await Promise.all(Array.from({ length: 20 }, (_, i) => (i % 2 ? a : b).increment(key)));
  const totals = results.map((r) => r.totalHits).sort((x, y) => x - y);
  assert.deepEqual(totals, Array.from({ length: 20 }, (_, i) => i + 1), 'every hit must see a distinct count');
  assert.deepEqual(await hitsFor(key), { 't44-atomic': 20 });
});

test('decrement on the real table stops at 0 and never creates a row', async () => {
  const store = realStore('t44-decrement', () => 1_700_000_000_000);
  const { key } = visitor();
  await store.decrement(key);
  assert.deepEqual(await hitsFor(key), {}, 'decrement without a hit created a row');
  await store.increment(key);
  await store.decrement(key);
  await store.decrement(key);
  assert.deepEqual(await hitsFor(key), { 't44-decrement': 0 });
  assert.equal((await store.increment(key)).totalHits, 1);
});

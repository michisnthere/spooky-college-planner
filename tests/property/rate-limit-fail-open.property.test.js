// Feature: vercel-clerk-accounts, Property 12: A failing rate-limit store always fails open
// without leaking secrets.
// **Validates: Requirements 5.5** (numbered 5.7 in requirements.md)
//
// Drives createPgStore from backend/middleware/pgRateLimitStore.js with a fake pool whose query
// fails in random ways. Error messages embed a fake DATABASE_URL, its password and user name, and
// other postgres:// URLs with their own passwords. The redactor reads process.env.DATABASE_URL at
// call time, so each case sets it to the generated URL and the original value is restored after.
// No database is used.
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const { rateLimit } = require('express-rate-limit');
const { property } = require('../support/random');
const { createPgStore } = require('../../backend/middleware/pgRateLimitStore');

const PASSWORD_CHARS = [
  ...'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789',
  ...'-_.~!*\'()@:/?#[]$&+,;=%^"<>{}|\\`',
  'é', 'ñ', 'ß', 'Ω', 'ж', '中', '🎓',
];

function genSecret(rnd) {
  let out = '';
  for (let i = rnd.int(10, 32); i > 0; i -= 1) out += rnd.pick(PASSWORD_CHARS);
  return out;
}

function genUser(rnd) {
  return `u_${rnd.string({ minLength: 6, maxLength: 16, spaces: false, unicode: false })}`;
}

function genUrl(rnd, user, password) {
  const scheme = rnd.pick(['postgres', 'postgresql', 'POSTGRES']);
  const host = rnd.pick([
    `ep-${rnd.int(100, 999)}-pooler.us-east-2.aws.neon.tech`,
    'localhost',
    `db${rnd.int(1, 99)}.example.com`,
  ]);
  const port = rnd.bool() ? `:${rnd.int(1024, 65535)}` : '';
  const query = rnd.pick(['', '?sslmode=require', '?sslmode=verify-full&channel_binding=require']);
  return `${scheme}://${encodeURIComponent(user)}:${encodeURIComponent(password)}@${host}${port}/neondb${query}`;
}

// One generated case: the DATABASE_URL credentials, a foreign URL, and the thrown value.
function genCase(rnd) {
  const user = genUser(rnd);
  const password = genSecret(rnd);
  const url = genUrl(rnd, user, password);
  const foreignPassword = genSecret(rnd);
  const foreignUrl = genUrl(rnd, genUser(rnd), foreignPassword);

  const pieces = [
    () => rnd.pick(['password authentication failed for user', 'connect ECONNREFUSED 127.0.0.1:5432',
      'Connection terminated unexpectedly', 'timeout exceeded when trying to connect', 'error:']),
    () => password,
    () => encodeURIComponent(password),
    () => `"${password}"`,
    () => user,
    () => url,
    () => foreignUrl,
    () => rnd.string({ maxLength: 10 }),
  ];
  // Always one raw password; the rest is random.
  const parts = [password];
  for (let i = rnd.int(0, 6); i > 0; i -= 1) parts.push(rnd.pick(pieces)());
  const message = rnd.shuffle(parts).join(rnd.pick([' ', ': ', '\n']));

  const kind = rnd.pick(['error', 'error', 'codeOnly', 'string', 'nullish', 'syncThrow', 'badResult']);
  return { user, password, url, foreignPassword, foreignUrl, message, kind };
}

// Fake pool. Every query fails in the way the case asks for.
function failingPool(c, calls) {
  return {
    query(sql, params) {
      calls.push({ sql, params });
      switch (c.kind) {
        case 'error': {
          const error = new Error(c.message);
          error.code = '28P01';
          return Promise.reject(error);
        }
        case 'codeOnly': return Promise.reject(Object.assign(Object.create(null), { code: 'ECONNRESET' }));
        case 'string': return Promise.reject(c.message);
        case 'nullish': return Promise.reject(undefined);
        case 'syncThrow': throw new Error(c.message);
        case 'badResult': return Promise.resolve({ rows: [] }); // rows[0] missing: TypeError
        default: throw new Error(`unknown kind ${c.kind}`);
      }
    },
  };
}

function assertNoSecret(logged, c) {
  const detail = `\nkind=${c.kind}\nmessage=${JSON.stringify(c.message)}\nlog=${JSON.stringify(logged)}`;
  assert.ok(!logged.includes(c.password), `log contains the DATABASE_URL password${detail}`);
  assert.ok(!logged.includes(encodeURIComponent(c.password)), `log contains the encoded password${detail}`);
  assert.ok(!logged.includes(c.url), `log contains DATABASE_URL${detail}`);
  assert.ok(!logged.includes(c.foreignUrl), `log contains a foreign connection URL${detail}`);
  assert.ok(!logged.includes(encodeURIComponent(c.foreignPassword)), `log contains a foreign URL password${detail}`);
}

async function withDatabaseUrl(url, fn) {
  const saved = process.env.DATABASE_URL;
  process.env.DATABASE_URL = url;
  try {
    return await fn();
  } finally {
    if (saved === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = saved;
  }
}

test('Property 12: increment on a failing store never rejects, stays under the limit, logs no secret', async () => {
  await property('failing store fails open without leaking secrets', async (rnd) => {
    const c = genCase(rnd);
    const calls = [];
    const logs = [];
    const nowMs = rnd.int(0, 2 ** 40);
    const windowMs = rnd.int(1, 3600) * 1000;
    const store = createPgStore({
      limiterName: rnd.pick(['general', 'lookup', 'students']),
      pool: failingPool(c, calls),
      now: () => nowMs,
      random: () => rnd.next(), // cleanup may run; it fails too and must also stay quiet
      log: (...args) => logs.push(args.map(String).join(' ')),
    });
    store.init({ windowMs });
    const key = rnd.pick(['127.0.0.1', '::1', `user_${rnd.int(1, 9999)}`, 'x'.repeat(rnd.int(1, 400))]);
    const limit = rnd.int(1, 1000);

    const result = await withDatabaseUrl(c.url, () => store.increment(key));

    assert.ok(calls.length >= 1, 'the store never queried the pool');
    assert.ok(Number.isInteger(result.totalHits), `totalHits is not an integer: ${result.totalHits}`);
    assert.ok(result.totalHits >= 1, `express-rate-limit rejects totalHits below 1, got ${result.totalHits}`);
    assert.ok(result.totalHits <= limit, `totalHits ${result.totalHits} would block at limit ${limit}`);
    const windowStart = Math.floor(nowMs / windowMs) * windowMs;
    assert.ok(result.resetTime instanceof Date, 'resetTime is not a Date');
    assert.equal(result.resetTime.getTime(), windowStart + windowMs);

    assert.ok(logs.length >= 1, 'the failure was not logged');
    assertNoSecret(logs.join('\n'), c);
  }, { runs: 500 });
});

// Same property through a real express-rate-limit limiter: no request is ever blocked or errored.
const serve = (app) => new Promise((resolve) => {
  const server = app.listen(0, '127.0.0.1', () => {
    const base = `http://127.0.0.1:${server.address().port}`;
    resolve({ base, close: () => new Promise((r) => server.close(r)) });
  });
});

test('Property 12: a limiter on a failing store lets every request through', async () => {
  await property('limiter on failing store never blocks', async (rnd) => {
    const c = genCase(rnd);
    const logs = [];
    const limit = rnd.int(1, 3);
    const limiter = rateLimit({
      windowMs: 60 * 1000,
      limit,
      standardHeaders: 'draft-7',
      legacyHeaders: false,
      store: createPgStore({
        limiterName: 'general',
        pool: failingPool(c, []),
        random: () => 1, // no cleanup
        log: (...args) => logs.push(args.map(String).join(' ')),
      }),
    });
    const app = express();
    app.use(limiter);
    app.get('/x', (req, res) => res.json({ ok: true }));

    const { base, close } = await serve(app);
    try {
      await withDatabaseUrl(c.url, async () => {
        for (let i = 0; i < limit + 2; i += 1) {
          const res = await fetch(`${base}/x`);
          await res.text();
          assert.equal(res.status, 200, `request ${i + 1} with limit ${limit} got ${res.status}`);
        }
      });
    } finally {
      await close();
    }
    assertNoSecret(logs.join('\n'), c);
  }, { runs: 40 });
});

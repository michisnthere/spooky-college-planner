// Task 4.6, Property 10: limited responses always carry the same RateLimit header names.
// Validates: Requirements 5.3 (requirements.md 5.5: the standard RateLimit headers keep their names).
//
// For a random limiter (general, lookup or students), a random limit N, a random store (memory, or
// the Postgres store over an in-memory stand-in for rate_limit_hits), a random IPv4 or IPv6 visitor
// and 1 to N+5 requests, every response, allowed or limited, carries exactly the draft-7 names
// RateLimit and RateLimit-Policy and no legacy X-RateLimit-* header. No real database is used.
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const { property } = require('../support/random');
const { createLimiters, resolveStoreKind } = require('../../backend/middleware/security');

// Same stand-in as tests/pg-rate-limit-store.test.js: answers the store's four statements.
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

// The header names every limited route must send, as before this feature (draft-7, no legacy).
const EXPECTED_NAMES = ['ratelimit', 'ratelimit-policy'];
const rateLimitNames = (headers) =>
  [...headers.keys()].filter((name) => /^(x-)?ratelimit/i.test(name)).map((n) => n.toLowerCase()).sort();

const LIMITERS = {
  general: { maxVar: 'RATE_LIMIT_MAX', windowVar: 'RATE_LIMIT_WINDOW_MS', method: 'GET', route: '/api/colleges' },
  lookup: { maxVar: 'RATE_LIMIT_LOOKUP_MAX', windowVar: 'RATE_LIMIT_WINDOW_MS', method: 'GET', route: '/api/lookup/college' },
  students: { maxVar: 'RATE_LIMIT_STUDENTS_MAX', windowVar: 'RATE_LIMIT_STUDENTS_WINDOW_MS', method: 'POST', route: '/api/students' },
};

// Store choices: each env resolves to the store kind named next to it.
const STORE_ENVS = [
  { env: {}, kind: 'memory' },
  { env: { NODE_ENV: 'development' }, kind: 'memory' },
  { env: { NODE_ENV: 'production', RATE_LIMIT_STORE: 'memory' }, kind: 'memory' },
  { env: { NODE_ENV: 'production' }, kind: 'postgres' },
  { env: { RATE_LIMIT_STORE: 'postgres' }, kind: 'postgres' },
  { env: { VERCEL: '1' }, kind: 'postgres' },
];

const randomIp = (rnd) => {
  if (rnd.bool()) return [10, rnd.int(0, 255), rnd.int(0, 255), rnd.int(1, 254)].join('.');
  const hex = () => rnd.int(0, 0xffff).toString(16);
  return `2001:db8:${hex()}:${hex()}::${hex()}`;
};

// Mounts the one limiter under test like backend/app.js does, with a stub route behind it.
const miniApp = (limiterName, limiter) => {
  const app = express();
  app.set('trust proxy', 1);
  const { method, route } = LIMITERS[limiterName];
  app[method.toLowerCase()](route, limiter, (req, res) => res.json({ ok: true }));
  return app;
};

const serve = (app) => new Promise((resolve) => {
  const server = app.listen(0, '127.0.0.1', () => {
    const base = `http://127.0.0.1:${server.address().port}`;
    resolve({
      send: (ip, route, method) => fetch(`${base}${route}`, { method, headers: { 'X-Forwarded-For': ip } }),
      close: () => new Promise((r) => { server.closeAllConnections?.(); server.close(r); }),
    });
  });
});

test('Property 10: every response on a limited route carries the same RateLimit header names', async () => {
  const warn = console.warn;
  console.warn = () => {}; // createLimiters warns when VERCEL=1 meets RATE_LIMIT_STORE=memory
  try {
    await property('rate limit header names', async (rnd) => {
      const limiterName = rnd.pick(Object.keys(LIMITERS));
      const { maxVar, windowVar, method, route } = LIMITERS[limiterName];
      const max = rnd.int(1, 8);
      const choice = rnd.pick(STORE_ENVS);
      // Windows of hours, so a fixed-window boundary is not crossed mid-case.
      const windowMs = rnd.int(1, 24) * 60 * 60 * 1000;
      const env = { ...choice.env, [maxVar]: String(max), [windowVar]: String(windowMs) };
      assert.equal(resolveStoreKind(env), choice.kind);

      const pool = createTablePool();
      const limiters = createLimiters({ env, pool });
      const server = await serve(miniApp(limiterName, limiters[limiterName]));
      try {
        const ip = randomIp(rnd);
        const count = rnd.int(1, max + 5);
        for (let i = 1; i <= count; i += 1) {
          const res = await server.send(ip, route, method);
          const where = `${limiterName} (${choice.kind}, limit ${max}) request ${i} of ${count}`;
          assert.equal(res.status, i <= max ? 200 : 429, `${where}: status`);
          assert.deepEqual(rateLimitNames(res.headers), EXPECTED_NAMES, `${where}: header names`);
          assert.match(res.headers.get('ratelimit'), new RegExp(`^limit=${max}, remaining=\\d+, reset=\\d+$`), where);
          assert.equal(res.headers.get('ratelimit-policy'), `${max};w=${windowMs / 1000}`, where);
          const body = await res.json();
          if (res.status === 429) assert.equal(body.code, 'RATE_LIMITED', where);
        }
        // The Postgres store really counted in the stand-in table; the memory store never touched it.
        const stored = [...pool.rows.values()].reduce((a, b) => a + b, 0);
        assert.equal(stored, choice.kind === 'postgres' ? count : 0, `${limiterName}: stored hits`);
      } finally {
        await server.close();
      }
    });
  } finally {
    console.warn = warn;
  }
});

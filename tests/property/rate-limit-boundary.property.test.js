// vercel-clerk-accounts task 4.5: property test for the limit boundary.
// Property 9: Rate limit boundary is enforced per visitor key.
// For any visitor key and any configured max N (1-10) and window, N requests from that key all
// succeed and the (N+1)th request in the same window answers 429 with
// { success: false, code: 'RATE_LIMITED' }.
// **Validates: Requirements 5.2**
// Run with: node --test tests/property/rate-limit-boundary.property.test.js
//
// Uses the seeded property() helper (tests/support/random.js). Set PBT_SEED to replay a failure.
// The limiters come from createLimiters() in backend/middleware/security.js with the Postgres
// store, so the real handler, key generator and pgRateLimitStore are exercised. The pool is an
// in-memory stand-in for rate_limit_hits (copied from tests/pg-rate-limit-store.test.js), so no
// database is needed. Requests go through a real Express app with trust proxy on, and the
// visitor key is the X-Forwarded-For address.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const { property } = require('../support/random');
const { createLimiters } = require('../../backend/middleware/security');

// In-memory rate_limit_hits that answers the store's four statements.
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

// Which env variables configure each limiter's max and window.
const LIMITERS = {
  general: { max: 'RATE_LIMIT_MAX', window: 'RATE_LIMIT_WINDOW_MS' },
  lookup: { max: 'RATE_LIMIT_LOOKUP_MAX', window: 'RATE_LIMIT_WINDOW_MS' },
  students: { max: 'RATE_LIMIT_STUDENTS_MAX', window: 'RATE_LIMIT_STUDENTS_WINDOW_MS' },
};

const HOUR = 60 * 60 * 1000;

// Random visitor address. IPv6 addresses differ in the first 56 bits from each other (see
// otherVisitor), since ipKeyGenerator groups IPv6 by /56.
const randomIpv4 = (rnd) => [rnd.int(1, 223), rnd.int(0, 255), rnd.int(0, 255), rnd.int(1, 254)].join('.');
const hex = (rnd) => rnd.int(0, 0xffff).toString(16);
const randomIpv6 = (rnd) => `2001:${hex(rnd)}:${hex(rnd)}:${hex(rnd)}:${hex(rnd)}:${hex(rnd)}:${hex(rnd)}:${hex(rnd)}`;
const randomVisitor = (rnd) => (rnd.bool() ? randomIpv4(rnd) : randomIpv6(rnd));
// A second visitor whose key differs from the first.
const otherVisitor = (ip) => (ip.includes(':')
  ? ip.replace(/^2001:/, '2002:')
  : ip.replace(/^(\d+)\./, (_, a) => `${(Number(a) % 223) + 1}.`));

// One server for the whole run. Each case swaps in fresh limiters through `current`.
let current = null;
const app = express();
app.set('trust proxy', true);
app.use((req, res, next) => current(req, res, next));
app.get('/probe', (req, res) => res.json({ success: true }));

test('Property 9: rate limit boundary is enforced per visitor key', async (t) => {
  const server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const base = `http://127.0.0.1:${server.address().port}/probe`;
  const hit = async (ip) => {
    const res = await fetch(base, { headers: { 'X-Forwarded-For': ip } });
    return { status: res.status, body: await res.json() };
  };

  await property('limit boundary per visitor key', async (rnd) => {
    const name = rnd.pick(Object.keys(LIMITERS));
    const max = rnd.int(1, 10);
    // Windows of 1-24 hours, so one case (a few ms) does not cross a window boundary.
    const windowMs = rnd.int(1, 24) * HOUR;
    const pool = createTablePool();
    const env = {
      RATE_LIMIT_STORE: 'postgres',
      [LIMITERS[name].max]: String(max),
      [LIMITERS[name].window]: String(windowMs),
    };
    current = createLimiters({ env, pool })[name];
    const visitor = randomVisitor(rnd);
    const context = `limiter=${name} max=${max} windowMs=${windowMs} visitor=${visitor}`;

    for (let i = 1; i <= max; i += 1) {
      const r = await hit(visitor);
      assert.equal(r.status, 200, `request ${i} of ${max} should pass (${context})`);
      assert.deepEqual(r.body, { success: true }, context);
    }
    const over = await hit(visitor);
    assert.equal(over.status, 429, `request ${max + 1} should be limited (${context})`);
    assert.equal(over.body.success, false, context);
    assert.equal(over.body.code, 'RATE_LIMITED', context);

    // The count lives in the store under this limiter's name.
    const counted = [...pool.rows.entries()].filter(([k]) => k.startsWith(`${name}|`));
    assert.ok(counted.length >= 1, `no rate_limit_hits row for ${name} (${context})`);

    // The limit is per visitor key: another visitor still gets its own first request.
    const other = otherVisitor(visitor);
    const fresh = await hit(other);
    assert.equal(fresh.status, 200, `other visitor ${other} should not share the count (${context})`);
  }, { runs: 100 });
});

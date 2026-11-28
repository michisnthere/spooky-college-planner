// vercel-clerk-accounts task 4.7: property test for GET /api/health under rate limiting.
//
// Property 11: `/api/health` is never rate limited.
// For any number of requests (1 to 500) sent rapidly from the same visitor key to
// GET /api/health, none of them returns 429.
// **Validates: Requirements 5.4** (requirements.md numbers this criterion 5.6)
//
// Uses the real backend/app.js with a low RATE_LIMIT_MAX and the in-memory store
// (RATE_LIMIT_STORE=memory, VERCEL unset), so no database is needed. The env-file loader is
// stubbed so local .env files cannot fill in values. Every request comes from 127.0.0.1, which is
// one visitor key. A control request to an unknown /api path checks that the general limiter is
// active in the same app, so the property is not passing just because limiting is off.
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const path = require('node:path');

const { property } = require('../support/random');

const ROOT = path.join(__dirname, '..', '..');
const ENV_KEYS = [
  'VERCEL', 'NODE_ENV', 'RATE_LIMIT_STORE', 'RATE_LIMIT_MAX', 'RATE_LIMIT_WINDOW_MS',
  'RATE_LIMIT_LOOKUP_MAX', 'RATE_LIMIT_STUDENTS_MAX', 'RATE_LIMIT_STUDENTS_WINDOW_MS',
];

// Stub the env-file loader before anything in backend/ is required.
require(path.join(ROOT, 'backend', 'config', 'env')).loadEnv = () => [];

// ---- HTTP helpers ---------------------------------------------------------------------------

const startServer = async (app) => {
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return {
    port: server.address().port,
    close: () => new Promise((resolve) => server.close(resolve)),
  };
};

const agent = new http.Agent({ keepAlive: true, maxSockets: 64 });

const get = (port, reqPath) => new Promise((resolve, reject) => {
  const req = http.request({ host: '127.0.0.1', port, path: reqPath, method: 'GET', agent }, (res) => {
    let body = '';
    res.setEncoding('utf8');
    res.on('data', (chunk) => { body += chunk; });
    res.on('end', () => resolve({ status: res.statusCode, body }));
  });
  req.on('error', reject);
  req.end();
});

// Sends `count` requests to reqPath in random-sized concurrent batches; returns all statuses.
const burst = async (rnd, port, reqPath, count) => {
  const statuses = [];
  let sent = 0;
  while (sent < count) {
    const size = Math.min(count - sent, rnd.int(1, 50));
    const results = await Promise.all(Array.from({ length: size }, () => get(port, reqPath)));
    statuses.push(...results.map((r) => r.status));
    sent += size;
  }
  return statuses;
};

// GET /api/health with an optional random query string (still the same route).
const healthPath = (rnd) => (rnd.bool(0.3)
  ? `/api/health?${encodeURIComponent(rnd.string({ minLength: 1, maxLength: 6, spaces: false }))}=${encodeURIComponent(rnd.string({ maxLength: 8 }))}`
  : '/api/health');

// ---- Property 11 ----------------------------------------------------------------------------

test('Property 11: GET /api/health never returns 429 from backend/app.js', async () => {
  const saved = Object.fromEntries(ENV_KEYS.map((key) => [key, process.env[key]]));
  const appPath = require.resolve(path.join(ROOT, 'backend', 'app'));
  try {
    await property('health never rate limited', async (rnd) => {
      for (const key of ENV_KEYS) delete process.env[key];
      const max = rnd.int(1, 5);
      Object.assign(process.env, {
        RATE_LIMIT_STORE: 'memory',
        RATE_LIMIT_MAX: String(max),
        RATE_LIMIT_WINDOW_MS: String(15 * 60 * 1000),
      });
      if (rnd.bool()) process.env.NODE_ENV = 'development';

      // app.js reads the env when it is required, so build a fresh app (and fresh counts).
      delete require.cache[appPath];
      const app = require(appPath);
      const server = await startServer(app);
      try {
        const count = rnd.int(1, 500);
        // Half the cases exhaust the general limiter first, so health is hit while the
        // visitor is already over the limit.
        const exhaustFirst = rnd.bool();
        const control = async () => {
          const statuses = await burst(rnd, server.port, '/api/no-such-route', max + 1);
          assert.ok(statuses.includes(429),
            `control: /api/no-such-route should hit 429 after ${max} requests, got ${statuses.join(',')}`);
        };

        if (exhaustFirst) await control();
        const statuses = [];
        for (let sent = 0; sent < count;) {
          const size = Math.min(count - sent, rnd.int(1, 50));
          const batch = await Promise.all(Array.from({ length: size }, () => get(server.port, healthPath(rnd))));
          statuses.push(...batch.map((r) => r.status));
          sent += size;
        }
        if (!exhaustFirst) await control();

        const limited = statuses.filter((s) => s === 429).length;
        assert.equal(limited, 0,
          `${limited} of ${count} health requests got 429 (RATE_LIMIT_MAX=${max}, exhaustFirst=${exhaustFirst})`);
        assert.ok(statuses.every((s) => s === 200),
          `every health request should be 200, got ${[...new Set(statuses)].join(',')}`);
      } finally {
        await server.close();
      }
    }, { runs: 40 });
  } finally {
    agent.destroy();
    delete require.cache[appPath];
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});

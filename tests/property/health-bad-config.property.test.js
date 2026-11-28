// vercel-clerk-accounts task 1.10: property test for GET /api/health under bad configuration.
//
// Property 4: `/api/health` is always 200 regardless of configuration.
// For any combination of missing/invalid DATABASE_URL and missing Clerk keys, GET /api/health
// answers status 200.
// **Validates: Requirements 2.5**
//
// Two layers are checked, both without a database connection:
// 1. createConfigCheck(env) mounted in front of a health route, rebuilt for every random config.
// 2. The real backend/app.js with VERCEL=1, re-required for every random config (app.js reads the
//    env when it is required). The env-file loader is stubbed so local .env files cannot fill in
//    values. The health route never queries the database, and pg's Pool only connects on a query.
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const path = require('node:path');
const express = require('express');

const { property } = require('../support/random');

const ROOT = path.join(__dirname, '..', '..');
const CONFIG_KEYS = ['VERCEL', 'NODE_ENV', 'DATABASE_URL', 'CLERK_SECRET_KEY', 'CLERK_PUBLISHABLE_KEY', 'ALLOW_LOCAL_DATABASE_URL'];

// Stub the env-file loader before anything in backend/ is required.
require(path.join(ROOT, 'backend', 'config', 'env')).loadEnv = () => [];
const { createConfigCheck } = require(path.join(ROOT, 'backend', 'middleware', 'configCheck'));
const { checkDatabaseUrl } = require(path.join(ROOT, 'backend', 'db', 'startupChecks'));

// ---- Generators -----------------------------------------------------------------------------

const ABSENT = Symbol('absent');

const credentials = (rnd) => {
  const user = rnd.string({ minLength: 1, maxLength: 8, spaces: false, unicode: false });
  const pass = `password${rnd.string({ minLength: 0, maxLength: 8, spaces: false, unicode: false })}`;
  return `${user}:${pass}`;
};

// A DATABASE_URL value that checkDatabaseUrl rejects on Vercel: absent, blank, unparsable,
// host-less or naming a local host.
const badDatabaseUrl = (rnd) => {
  const kind = rnd.pick(['absent', 'empty', 'blank', 'garbage', 'nohost', 'localhost']);
  switch (kind) {
    case 'absent': return ABSENT;
    case 'empty': return '';
    case 'blank': return rnd.pick([' ', '\t', '   ', ' \t ']);
    case 'garbage': return `not a url ${rnd.string({ maxLength: 16 })}`;
    case 'nohost': return rnd.pick(['postgresql://', 'postgres://', 'postgresql:///neondb']);
    default: {
      const host = rnd.caseVariant(rnd.pick(['localhost', '127.0.0.1', '[::1]']));
      const port = rnd.bool() ? `:${rnd.int(1, 65535)}` : '';
      return rnd.padded(`postgresql://${credentials(rnd)}@${host}${port}/neondb`);
    }
  }
};

const goodDatabaseUrl = (rnd) =>
  `postgresql://${credentials(rnd)}@ep-${rnd.string({ minLength: 3, maxLength: 8, spaces: false, unicode: false, digits: false }).toLowerCase()}-pooler.us-east-2.aws.neon.tech/neondb?sslmode=require`;

const clerkValue = (rnd, prefix) =>
  rnd.pick([ABSENT, '', ' ', '\t', `${prefix}_${rnd.string({ minLength: 8, maxLength: 20, spaces: false, unicode: false })}`]);

const isPresent = (value) => typeof value === 'string' && value.trim() !== '';

// A configuration with at least one problem: a bad DATABASE_URL, a missing Clerk key, or both.
const badConfig = (rnd) => {
  for (;;) {
    const config = {
      DATABASE_URL: rnd.bool(0.7) ? badDatabaseUrl(rnd) : goodDatabaseUrl(rnd),
      CLERK_SECRET_KEY: clerkValue(rnd, 'sk_test'),
      CLERK_PUBLISHABLE_KEY: clerkValue(rnd, 'pk_test'),
      NODE_ENV: rnd.pick([ABSENT, 'production', 'development']),
      ALLOW_LOCAL_DATABASE_URL: rnd.pick([ABSENT, ABSENT, 'true']),
    };
    const dbBad = config.DATABASE_URL === ABSENT || !checkDatabaseUrl({ DATABASE_URL: config.DATABASE_URL }).ok;
    const clerkBad = !isPresent(config.CLERK_SECRET_KEY) || !isPresent(config.CLERK_PUBLISHABLE_KEY);
    if (dbBad || clerkBad) return config;
  }
};

const toEnv = (config) => {
  const env = {};
  for (const [key, value] of Object.entries(config)) if (value !== ABSENT) env[key] = value;
  return env;
};

// GET /api/health with an optional random query string and optional Authorization header.
const randomHealthRequest = (rnd) => {
  const query = rnd.bool() ? `?${encodeURIComponent(rnd.string({ minLength: 1, maxLength: 6, spaces: false }))}=${encodeURIComponent(rnd.string({ maxLength: 10 }))}` : '';
  const headers = rnd.bool(0.3) ? { Authorization: `Bearer ${rnd.string({ minLength: 5, maxLength: 20, spaces: false, unicode: false })}` } : {};
  return { path: `/api/health${query}`, headers };
};

// ---- HTTP helpers ---------------------------------------------------------------------------

// One server for the whole test; each case swaps in the app it wants to exercise.
const startDispatcher = async () => {
  let current = (req, res) => { res.statusCode = 500; res.end(); };
  const server = http.createServer((req, res) => current(req, res));
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return {
    use(app) { current = app; },
    port: server.address().port,
    close: () => new Promise((resolve) => server.close(resolve)),
  };
};

const get = (port, { path: reqPath, headers }) => new Promise((resolve, reject) => {
  const req = http.request({ host: '127.0.0.1', port, path: reqPath, method: 'GET', headers, agent: false }, (res) => {
    let body = '';
    res.setEncoding('utf8');
    res.on('data', (chunk) => { body += chunk; });
    res.on('end', () => resolve({ status: res.statusCode, body }));
  });
  req.on('error', reject);
  req.end();
});

const describe = (config, request) =>
  JSON.stringify({ ...Object.fromEntries(Object.entries(config).map(([k, v]) => [k, v === ABSENT ? '<absent>' : v])), request });

// ---- Property 4 -----------------------------------------------------------------------------

test('Property 4: createConfigCheck lets GET /api/health through with 200 under any bad config', async () => {
  const dispatcher = await startDispatcher();
  try {
    await property('health 200 behind createConfigCheck', async (rnd) => {
      const config = badConfig(rnd);
      const logs = [];
      const app = express();
      app.use('/api', createConfigCheck(toEnv(config), { log: (m) => logs.push(m) }));
      app.get('/api/health', (req, res) => res.json({ status: 'Server is running' }));
      dispatcher.use(app);

      const request = randomHealthRequest(rnd);
      const res = await get(dispatcher.port, request);
      assert.equal(res.status, 200, `expected 200 for ${describe(config, request)}, got ${res.status} ${res.body}`);
      assert.equal(JSON.parse(res.body).status, 'Server is running');
      assert.deepEqual(logs, [], 'the health check logs no config error');
    }, { runs: 200 });
  } finally {
    await dispatcher.close();
  }
});

test('Property 4: backend/app.js with VERCEL=1 answers GET /api/health with 200 under any bad config', async () => {
  const saved = Object.fromEntries(CONFIG_KEYS.map((key) => [key, process.env[key]]));
  const appPath = require.resolve(path.join(ROOT, 'backend', 'app'));
  const dispatcher = await startDispatcher();
  try {
    await property('health 200 from backend/app.js on Vercel', async (rnd) => {
      const config = badConfig(rnd);
      for (const key of CONFIG_KEYS) delete process.env[key];
      Object.assign(process.env, toEnv(config), { VERCEL: '1' });

      // app.js reads the env when it is required, so build a fresh app for this config.
      delete require.cache[appPath];
      const app = require(appPath);
      dispatcher.use(app);

      const request = randomHealthRequest(rnd);
      const res = await get(dispatcher.port, request);
      assert.equal(res.status, 200, `expected 200 for ${describe(config, request)}, got ${res.status} ${res.body}`);
      assert.equal(JSON.parse(res.body).status, 'Server is running');
    }, { runs: 100 });
  } finally {
    await dispatcher.close();
    delete require.cache[appPath];
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});

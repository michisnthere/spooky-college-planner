// vercel-clerk-accounts task 1.6: example and edge-case tests for the app split (backend/app.js)
// and the per-request config check (backend/middleware/configCheck.js).
// Requirements 1.2, 1.5, 1.7, 2.1, 2.2, 2.3, 2.4, 2.5, 2.6, 2.7.
// Run with: node --test tests/app-split-config-check.test.js
//
// No test opens a database connection. The middleware tests mount createConfigCheck on a small
// Express app. The app tests require backend/app.js in a child process, with the env set before the
// require and the env-file loader stubbed out, so the local .env files cannot fill in values.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const { spawnSync } = require('node:child_process');
const express = require('express');

const { createConfigCheck, buildConfigStatus, CONFIG_ERROR_BODY } = require('../backend/middleware/configCheck');

const ROOT = path.join(__dirname, '..');

const PASSWORD = 'S3cretPw-xyz';
const USER = 'dbadmin';
const NEON_URL = `postgresql://${USER}:${PASSWORD}@ep-cool-name-123456-pooler.us-east-2.aws.neon.tech/neondb?sslmode=require`;
const CLERK_SECRET = 'sk_test_abcdefghijklmnop1234567890';
const CLERK_PUBLISHABLE = 'pk_test_Y2xlcmsuZXhhbXBsZS5jb20k';
const GOOD_ENV = { DATABASE_URL: NEON_URL, CLERK_SECRET_KEY: CLERK_SECRET, CLERK_PUBLISHABLE_KEY: CLERK_PUBLISHABLE };

// Anything that looks like a host: a dotted name, an IPv4 or IPv6 address, localhost, a URL or userinfo.
const HOST_LIKE = [
  /localhost/i,
  /\b\d{1,3}(\.\d{1,3}){3}\b/,
  /::1|\[[0-9a-f:]+\]/i,
  /[a-z0-9-]+\.[a-z0-9-]+\.[a-z]{2,}/i,
  /[a-z0-9-]+\.(com|net|org|tech|io|app|dev|cloud|internal|local)\b/i,
  /:\/\//,
  /@/,
];

// Asserts that a CONFIG_ERROR body is the fixed envelope and leaks no secret or host (2.6, 2.7).
const assertSafeConfigError = (status, text, secrets = []) => {
  assert.equal(status, 503);
  const body = JSON.parse(text);
  assert.deepEqual(body, { success: false, error: 'Server configuration error', code: 'CONFIG_ERROR' });
  for (const secret of secrets) assert.equal(text.includes(secret), false, `body leaks ${secret}`);
  for (const field of Object.values(body)) {
    for (const pattern of HOST_LIKE) {
      assert.equal(pattern.test(String(field)), false, `field "${field}" matches ${pattern}`);
    }
  }
};

// ---- Middleware harness: createConfigCheck on a small Express app ----------------------------

const withCheckApp = async (env, requests) => {
  const logs = [];
  const app = express();
  app.use('/api', createConfigCheck(env, { log: (msg) => logs.push(String(msg)) }));
  app.get('/api/health', (req, res) => res.json({ status: 'ok' }));
  app.use('/api', (req, res) => res.status(200).json({ passed: true }));
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  try {
    const results = [];
    for (const r of requests) {
      const res = await fetch(`http://127.0.0.1:${port}${r.path}`, { method: r.method || 'GET', headers: r.headers || {} });
      results.push({ status: res.status, text: await res.text() });
    }
    return { results, logs };
  } finally {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
};

// ---- Child-process harness: the real backend/app.js -----------------------------------------

const CHILD = `
const http = require('http');
const env = JSON.parse(process.env.TEST_ENV);
for (const key of ['VERCEL', 'NODE_ENV', 'DATABASE_URL', 'CLERK_SECRET_KEY', 'CLERK_PUBLISHABLE_KEY', 'ALLOW_LOCAL_DATABASE_URL']) {
  delete process.env[key];
}
Object.assign(process.env, env);
require('./backend/config/env').loadEnv = () => [];
const logs = [];
console.error = (...a) => logs.push(a.join(' '));
console.warn = (...a) => logs.push(a.join(' '));
let listenCalls = 0;
const originalListen = http.Server.prototype.listen;
http.Server.prototype.listen = function (...a) { listenCalls += 1; return originalListen.apply(this, a); };
const app = require(process.env.TEST_ENTRY || './backend/app');
const sameAsApp = app === require('./backend/app');
http.Server.prototype.listen = originalListen;
const listenAfterRequire = listenCalls;
const requests = JSON.parse(process.env.TEST_REQS || '[]');
const finish = (out) => process.stdout.write('\\n@@RESULT@@' + JSON.stringify(out) + '\\n', () => process.exit(0));
if (requests.length === 0) {
  let exitCalled = false;
  const realExit = process.exit;
  process.exit = () => { exitCalled = true; };
  process.on('beforeExit', () => {
    process.exit = realExit;
    finish({ listenAfterRequire, sameAsApp, exitCalled, naturalExit: true, logs });
  });
} else {
  (async () => {
    const server = http.createServer(app);
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    const { port } = server.address();
    const results = [];
    for (const r of requests) {
      const res = await fetch('http://127.0.0.1:' + port + r.path, { method: r.method || 'GET', headers: r.headers || {} });
      results.push({ status: res.status, contentType: res.headers.get('content-type'), text: await res.text() });
    }
    server.closeAllConnections();
    server.close();
    finish({ listenAfterRequire, sameAsApp, results, logs });
  })().catch((e) => { process.stderr.write(String(e && e.stack || e)); process.exit(1); });
}
`;

const runApp = (env, requests = [], entry) => {
  const child = spawnSync(process.execPath, ['-e', CHILD], {
    cwd: ROOT,
    env: { ...process.env, TEST_ENV: JSON.stringify(env), TEST_REQS: JSON.stringify(requests), TEST_ENTRY: entry || '' },
    encoding: 'utf8',
    timeout: 20000,
  });
  const marker = child.stdout.lastIndexOf('@@RESULT@@');
  assert.notEqual(marker, -1, `child gave no result (status ${child.status}, signal ${child.signal})\n${child.stderr}`);
  return JSON.parse(child.stdout.slice(marker + '@@RESULT@@'.length).split('\n')[0]);
};

// ---- App split (Requirements 1.2, 1.5, 1.7) -------------------------------------------------

test('requiring backend/app.js opens no listener, calls no process.exit, and the process ends on its own', () => {
  const out = runApp({ VERCEL: '1', ...GOOD_ENV });
  assert.equal(out.listenAfterRequire, 0);
  assert.equal(out.exitCalled, false);
  assert.equal(out.naturalExit, true);
});

test('backend/app.js code (comments aside) has no app.listen, process.exit or express.static', () => {
  const code = fs.readFileSync(path.join(ROOT, 'backend', 'app.js'), 'utf8')
    .split(/\r?\n/).filter((l) => !l.trim().startsWith('//')).join('\n');
  assert.doesNotMatch(code, /\.listen\s*\(/);
  assert.doesNotMatch(code, /process\.exit/);
  assert.doesNotMatch(code, /express\.static/);
});

test('unknown /api paths give 404 NOT_FOUND for every method, including a known path with an undefined method', () => {
  const requests = [
    { path: '/api/no-such-route' },
    { path: '/api/no-such-route', method: 'POST' },
    { path: '/api/a/b/c?x=1', method: 'PATCH' },
    { path: '/api/zzz', method: 'DELETE' },
    { path: '/api/zzz', method: 'PUT' },
    { path: '/api/health', method: 'PUT' },
  ];
  const out = runApp({ ...GOOD_ENV }, requests);
  for (const r of out.results) {
    assert.equal(r.status, 404);
    const body = JSON.parse(r.text);
    assert.equal(body.success, false);
    assert.equal(body.code, 'NOT_FOUND');
  }
});

test('in production the app serves no page or static file: page paths get the JSON 404', () => {
  const pagesDir = 'public';
  assert.ok(fs.existsSync(path.join(ROOT, pagesDir, 'index.html')), 'expected the pages to exist on disk');
  const requests = ['/', '/index.html', '/deadlines.html', '/css/style.css', '/assets/moon.svg'].map((p) => ({ path: p }));
  const out = runApp({ NODE_ENV: 'production', ...GOOD_ENV }, requests);
  for (const r of out.results) {
    assert.equal(r.status, 404);
    assert.match(r.contentType, /application\/json/);
    assert.equal(JSON.parse(r.text).code, 'NOT_FOUND');
    assert.doesNotMatch(r.text, /<html|<!doctype/i);
  }
});

test('the root entry re-exports the same app instance, and the config check is active through it', () => {
  const out = runApp({ VERCEL: '1' }, [{ path: '/api/colleges' }, { path: '/api/health' }], './index');
  assert.equal(out.sameAsApp, true);
  assertSafeConfigError(out.results[0].status, out.results[0].text);
  assert.equal(out.results[1].status, 200);
});

// ---- Config check through the real app on Vercel (Requirements 2.1, 2.2, 2.5, 2.6, 2.7) -----

test('on Vercel, missing DATABASE_URL gives 503 CONFIG_ERROR on /api routes and /api/health stays 200', () => {
  const requests = [
    { path: '/api/colleges' },
    { path: '/api/students', method: 'POST' },
    { path: '/api/lookup/colleges?name=x' },
    { path: '/api/ready' },
    { path: '/api/health' },
  ];
  const out = runApp({ VERCEL: '1', CLERK_SECRET_KEY: CLERK_SECRET, CLERK_PUBLISHABLE_KEY: CLERK_PUBLISHABLE }, requests);
  for (const r of out.results.slice(0, 4)) assertSafeConfigError(r.status, r.text, [CLERK_SECRET, CLERK_PUBLISHABLE]);
  assert.equal(out.results[4].status, 200);
  assert.ok(out.logs.some((l) => /DATABASE_URL is not set/.test(l)), 'expected the reason in the log');
});

test('on Vercel, a localhost DATABASE_URL gives 503 without the password in body or log', () => {
  const url = `postgres://${USER}:${PASSWORD}@localhost:5432/college_planner`;
  const out = runApp({ VERCEL: '1', DATABASE_URL: url, ALLOW_LOCAL_DATABASE_URL: 'true', ...{ CLERK_SECRET_KEY: CLERK_SECRET, CLERK_PUBLISHABLE_KEY: CLERK_PUBLISHABLE } },
    [{ path: '/api/colleges' }, { path: '/api/health' }]);
  assertSafeConfigError(out.results[0].status, out.results[0].text, [PASSWORD, USER, url]);
  assert.equal(out.results[1].status, 200);
  const logText = out.logs.join('\n');
  assert.match(logText, /localhost/);
  assert.equal(logText.includes(PASSWORD), false);
  assert.equal(logText.includes(url), false);
});

test('on Vercel, missing Clerk keys let a guest request through but reject an Authorization request', () => {
  const requests = [
    { path: '/api/no-such-route' },
    { path: '/api/no-such-route', headers: { Authorization: 'Bearer some.jwt.token' } },
    { path: '/api/account/merge', method: 'POST' },
    { path: '/api/health', headers: { Authorization: 'Bearer some.jwt.token' } },
  ];
  const out = runApp({ VERCEL: '1', DATABASE_URL: NEON_URL }, requests);
  assert.equal(out.results[0].status, 404);
  assert.equal(JSON.parse(out.results[0].text).code, 'NOT_FOUND');
  assertSafeConfigError(out.results[1].status, out.results[1].text, [PASSWORD, USER, NEON_URL, 'some.jwt.token']);
  assertSafeConfigError(out.results[2].status, out.results[2].text, [PASSWORD]);
  assert.equal(out.results[3].status, 200);
});

test('off Vercel the config check is not registered: a bad DATABASE_URL does not give CONFIG_ERROR', () => {
  const out = runApp({}, [{ path: '/api/no-such-route' }]);
  assert.equal(out.results[0].status, 404);
  assert.equal(JSON.parse(out.results[0].text).code, 'NOT_FOUND');
});

// ---- Middleware edge cases (Requirements 2.1 to 2.7) ----------------------------------------

test('buildConfigStatus: missing, blank, invalid and local URLs fail; a Neon URL passes; Clerk keys are judged apart', () => {
  for (const DATABASE_URL of [undefined, '', '   ', 'not a url', 'postgres://u:p@localhost/db',
    'postgres://u:p@127.0.0.1:5432/db', 'postgres://u:p@[::1]:5432/db', 'postgres://u:p@LOCALHOST./db']) {
    const status = buildConfigStatus({ ...GOOD_ENV, DATABASE_URL });
    assert.equal(status.dbOk, false, `expected ${DATABASE_URL} to fail`);
    assert.equal(status.dbMessage.includes('u:p'), false);
  }
  // ALLOW_LOCAL_DATABASE_URL never applies on Vercel.
  assert.equal(buildConfigStatus({ ...GOOD_ENV, DATABASE_URL: 'postgres://u:p@localhost/db', ALLOW_LOCAL_DATABASE_URL: 'true' }).dbOk, false);
  assert.deepEqual(buildConfigStatus(GOOD_ENV), { dbOk: true, clerkOk: true, dbMessage: null });
  assert.equal(buildConfigStatus({ ...GOOD_ENV, CLERK_SECRET_KEY: '' }).clerkOk, false);
  assert.equal(buildConfigStatus({ ...GOOD_ENV, CLERK_PUBLISHABLE_KEY: '  ' }).clerkOk, false);
});

test('middleware: health passes in any case/trailing-slash form; other methods on /api/health are gated', async () => {
  const { results } = await withCheckApp({}, [
    { path: '/api/health' },
    { path: '/API/Health/' },
    { path: '/api/health?verbose=1' },
    { path: '/api/health', method: 'POST' },
    { path: '/api/healthz' },
  ]);
  assert.deepEqual(results.slice(0, 3).map((r) => r.status), [200, 200, 200]);
  assertSafeConfigError(results[3].status, results[3].text);
  assertSafeConfigError(results[4].status, results[4].text);
});

test('middleware: the reason is logged once per process and never holds the URL, user or password', async () => {
  const url = `postgres://${USER}:${PASSWORD}@127.0.0.1:5432/db`;
  const { results, logs } = await withCheckApp({ ...GOOD_ENV, DATABASE_URL: url },
    [{ path: '/api/colleges' }, { path: '/api/colleges' }, { path: '/api/x', method: 'DELETE' }]);
  for (const r of results) assertSafeConfigError(r.status, r.text, [PASSWORD, USER, url]);
  assert.equal(logs.length, 1);
  assert.equal(logs[0].includes(PASSWORD), false);
  assert.equal(logs[0].includes(USER), false);
});

test('middleware: missing Clerk keys gate only account requests and log without any key', async () => {
  const { results, logs } = await withCheckApp({ DATABASE_URL: NEON_URL, CLERK_PUBLISHABLE_KEY: CLERK_PUBLISHABLE }, [
    { path: '/api/colleges' },
    { path: '/api/students', method: 'POST' },
    { path: '/api/accounts' },
    { path: '/api/colleges', headers: { Authorization: '' } },
    { path: '/api/account' },
    { path: '/api/Account/merge/' },
  ]);
  assert.deepEqual(results.slice(0, 3).map((r) => r.status), [200, 200, 200]);
  for (const r of results.slice(3)) assertSafeConfigError(r.status, r.text, [CLERK_PUBLISHABLE, PASSWORD]);
  assert.equal(logs.length, 1);
  assert.equal(logs[0].includes(CLERK_PUBLISHABLE), false);
});

test('middleware: good config lets every request through, and CONFIG_ERROR_BODY is frozen and host-free', async () => {
  const { results, logs } = await withCheckApp(GOOD_ENV, [
    { path: '/api/colleges' },
    { path: '/api/account/merge', method: 'POST', headers: { Authorization: 'Bearer t' } },
  ]);
  assert.deepEqual(results.map((r) => r.status), [200, 200]);
  assert.equal(logs.length, 0);
  assert.equal(Object.isFrozen(CONFIG_ERROR_BODY), true);
  assertSafeConfigError(503, JSON.stringify(CONFIG_ERROR_BODY));
});

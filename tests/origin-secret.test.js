// Vercel migration, tasks 68 to 70: ORIGIN_SECRET startup check, the x-origin-secret middleware,
// and rate limits keyed on the visitor IP for requests forwarded by Vercel.
// The middleware and limiter tests run small in-process Express apps on random ports, so no
// database is needed and no rows are created. The startup tests spawn the real server.
// Run with: node --test tests/origin-secret.test.js
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { spawn } = require('node:child_process');
const express = require('express');

const ROOT = path.join(__dirname, '..');
const { decideStart, checkOriginSecret, ORIGIN_SECRET_MIN_LENGTH } = require('../backend/db/startupChecks');
const { createOriginSecretCheck } = require('../backend/middleware/originSecret');
const { clientKey } = require('../backend/middleware/security');

const SECRET = 'test-origin-secret-0123456789abcdef0123456789';
const REMOTE_DB = 'postgresql://u:p@dpg-abc123-a/x';

// Starts an app on a random port and returns its base URL and a close function.
function listen(app) {
  return new Promise((resolve) => {
    const server = app.listen(0, '127.0.0.1', () => {
      resolve({ base: `http://127.0.0.1:${server.address().port}`, close: () => new Promise((r) => server.close(r)) });
    });
  });
}

// The same order server.js uses: health first, then the secret check, then the API routes.
function secretApp(secret, logs) {
  const app = express();
  app.get('/api/health', (req, res) => res.json({ status: 'Server is running' }));
  app.get('/api/ready', (req, res) => res.json({ status: 'ready' }));
  const realWarn = console.warn;
  app.use('/api', (req, res, next) => {
    if (logs) console.warn = (...args) => { logs.push(args.join(' ')); };
    next();
  });
  app.use('/api', createOriginSecretCheck(secret));
  app.use('/api', (req, res, next) => { console.warn = realWarn; next(); });
  app.get('/api/colleges', (req, res) => res.json({ success: true, data: { viaVercel: req.viaVercel } }));
  return app;
}

// ---- Task 68: ORIGIN_SECRET at startup ----

test('production with ORIGIN_SECRET unset stops startup', () => {
  const decision = decideStart({ NODE_ENV: 'production', DATABASE_URL: REMOTE_DB });
  assert.equal(decision.stop, true);
  assert.match(decision.message, /ORIGIN_SECRET is not set/);
});

test('production with a blank or whitespace-only ORIGIN_SECRET stops startup', () => {
  for (const value of ['', ' ', '\t \n']) {
    const decision = decideStart({ NODE_ENV: 'production', DATABASE_URL: REMOTE_DB, ORIGIN_SECRET: value });
    assert.equal(decision.stop, true, JSON.stringify(value));
    assert.match(decision.message, /ORIGIN_SECRET is not set/);
  }
});

test('production with an ORIGIN_SECRET shorter than 32 characters stops startup; 32 is enough', () => {
  const short = 'a'.repeat(ORIGIN_SECRET_MIN_LENGTH - 1);
  const decision = decideStart({ NODE_ENV: 'production', DATABASE_URL: REMOTE_DB, ORIGIN_SECRET: short });
  assert.equal(decision.stop, true);
  assert.match(decision.message, /shorter than 32 characters/);
  // Surrounding spaces do not count toward the length.
  assert.equal(decideStart({ NODE_ENV: 'production', DATABASE_URL: REMOTE_DB, ORIGIN_SECRET: `  ${short}  ` }).stop, true);
  assert.equal(decideStart({ NODE_ENV: 'production', DATABASE_URL: REMOTE_DB, ORIGIN_SECRET: 'a'.repeat(32) }).stop, false);
});

test('production with a valid secret starts, and DATABASE_URL is still checked first', () => {
  assert.deepEqual(decideStart({ NODE_ENV: 'production', DATABASE_URL: REMOTE_DB, ORIGIN_SECRET: SECRET }), { stop: false, warnings: [] });
  const both = decideStart({ NODE_ENV: 'production' });
  assert.equal(both.stop, true);
  assert.match(both.message, /DATABASE_URL is not set/);
});

test('development never stops: unset secret gives no warning, a short one gives a warning', () => {
  assert.deepEqual(decideStart({ NODE_ENV: 'development', DATABASE_URL: REMOTE_DB }), { stop: false, warnings: [] });
  const short = decideStart({ NODE_ENV: 'development', DATABASE_URL: REMOTE_DB, ORIGIN_SECRET: 'abc' });
  assert.equal(short.stop, false);
  assert.equal(short.warnings.length, 1);
  assert.match(short.warnings[0], /ORIGIN_SECRET is shorter/);
});

test('no ORIGIN_SECRET message contains the secret value', () => {
  for (const value of ['abc', 'short-secret-value', '   x   ']) {
    const result = checkOriginSecret({ ORIGIN_SECRET: value });
    assert.equal(result.ok, false);
    assert.equal(result.message.includes(value.trim()), false, value);
    const decision = decideStart({ NODE_ENV: 'development', ORIGIN_SECRET: value });
    for (const w of decision.warnings) assert.equal(w.includes(value.trim()), false, value);
  }
});

// Spawns the real server and resolves with its exit code, or 'running' with stderr after waitMs.
function runServer(port, env, waitMs) {
  const child = spawn(process.execPath, [path.join(ROOT, 'backend', 'server.js')], {
    cwd: ROOT, env: { ...process.env, PORT: String(port), ...env }, stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stderr = '';
  child.stderr.on('data', (c) => { stderr += c; });
  return new Promise((resolve) => {
    const timer = setTimeout(() => { child.kill(); resolve({ code: 'running', stderr }); }, waitMs);
    child.on('exit', (code) => { clearTimeout(timer); resolve({ code, stderr }); });
  });
}

test('the real server exits 1 in production without ORIGIN_SECRET and names the reason', async () => {
  const result = await runServer(3981, { NODE_ENV: 'production', DATABASE_URL: REMOTE_DB, ORIGIN_SECRET: '' }, 10000);
  assert.equal(result.code, 1);
  assert.match(result.stderr, /ORIGIN_SECRET is not set/);
});

test('the real server exits 1 in production with a short ORIGIN_SECRET and does not print it', async () => {
  const result = await runServer(3982, { NODE_ENV: 'production', DATABASE_URL: REMOTE_DB, ORIGIN_SECRET: 'tooShortSecretValue' }, 10000);
  assert.equal(result.code, 1);
  assert.match(result.stderr, /shorter than 32 characters/);
  assert.equal(result.stderr.includes('tooShortSecretValue'), false);
});

// ---- Task 69: the x-origin-secret middleware ----

test('no header returns 403 in the error envelope', async () => {
  const srv = await listen(secretApp(SECRET));
  try {
    const res = await fetch(`${srv.base}/api/colleges`);
    assert.equal(res.status, 403);
    assert.deepEqual(await res.json(), { success: false, error: 'Forbidden', code: 'FORBIDDEN_ORIGIN' });
  } finally { await srv.close(); }
});

test('a wrong header, a different-length header and a case-changed header return 403 without throwing', async () => {
  const srv = await listen(secretApp(SECRET));
  try {
    for (const value of [`${SECRET.slice(0, -1)}X`, 'x', `${SECRET}${SECRET}`, SECRET.toUpperCase(), ' ']) {
      const res = await fetch(`${srv.base}/api/colleges`, { headers: { 'x-origin-secret': value } });
      assert.equal(res.status, 403, value);
    }
  } finally { await srv.close(); }
});

test('the correct header passes and marks the request as forwarded by Vercel', async () => {
  const srv = await listen(secretApp(SECRET));
  try {
    const res = await fetch(`${srv.base}/api/colleges`, { headers: { 'x-origin-secret': SECRET } });
    assert.equal(res.status, 200);
    assert.deepEqual((await res.json()).data, { viaVercel: true });
  } finally { await srv.close(); }
});

test('/api/health and /api/ready answer without the header', async () => {
  const srv = await listen(secretApp(SECRET));
  try {
    assert.equal((await fetch(`${srv.base}/api/health`)).status, 200);
    assert.equal((await fetch(`${srv.base}/api/ready`)).status, 200);
  } finally { await srv.close(); }
});

test('with ORIGIN_SECRET unset or blank every request passes and is not marked as Vercel', async () => {
  for (const secret of [undefined, '', '   ']) {
    const srv = await listen(secretApp(secret));
    try {
      const res = await fetch(`${srv.base}/api/colleges`, { headers: { 'x-origin-secret': 'anything' } });
      assert.equal(res.status, 200, String(secret));
      assert.deepEqual((await res.json()).data, { viaVercel: false });
    } finally { await srv.close(); }
  }
});

test('a rejected request is logged without the header value, and the 403 body never echoes it', async () => {
  const logs = [];
  const srv = await listen(secretApp(SECRET, logs));
  try {
    const res = await fetch(`${srv.base}/api/colleges?studentId=1`, { headers: { 'x-origin-secret': 'guessed-value-123' } });
    const text = await res.text();
    assert.equal(res.status, 403);
    assert.equal(text.includes('guessed-value-123'), false);
    assert.equal(logs.length, 1);
    assert.match(logs[0], /Rejected GET \/api\/colleges: missing or wrong x-origin-secret/);
    assert.equal(logs[0].includes('guessed-value-123'), false);
    assert.equal(logs[0].includes('studentId'), false);
  } finally { await srv.close(); }
});

// ---- Task 70: rate limits keyed on the visitor IP ----

// clientKey on a minimal request object.
const fakeReq = (viaVercel, forwarded, ip = '10.1.1.1') => ({
  viaVercel,
  ip,
  get: (name) => (name.toLowerCase() === 'x-forwarded-for' ? forwarded : undefined),
});

test('clientKey: a Vercel request uses the leftmost X-Forwarded-For entry', () => {
  assert.equal(clientKey(fakeReq(true, '203.0.113.7, 76.76.21.21')), '203.0.113.7');
  assert.equal(clientKey(fakeReq(true, ' 198.51.100.2 ')), '198.51.100.2');
});

test('clientKey: a garbage, empty or missing X-Forwarded-For falls back to req.ip', () => {
  for (const value of ['not-an-ip, 203.0.113.7', '', undefined, ', 203.0.113.7', '999.1.1.1']) {
    assert.equal(clientKey(fakeReq(true, value)), '10.1.1.1', String(value));
  }
});

test('clientKey: a request without the secret ignores X-Forwarded-For', () => {
  assert.equal(clientKey(fakeReq(false, '203.0.113.7')), '10.1.1.1');
  assert.equal(clientKey(fakeReq(undefined, '203.0.113.7')), '10.1.1.1');
});

test('clientKey: IPv6 visitors in the same /56 share a key, other subnets do not', () => {
  const a = clientKey(fakeReq(true, '2001:db8:0:1::1'));
  const b = clientKey(fakeReq(true, '2001:db8:0:2::99'));
  const c = clientKey(fakeReq(true, '2001:db8:1:1::1'));
  assert.equal(a, b);
  assert.notEqual(a, c);
});

// A small app wired like server.js: secret check, then a students limiter of 2 per hour.
async function limitedApp() {
  const saved = process.env.RATE_LIMIT_STUDENTS_MAX;
  process.env.RATE_LIMIT_STUDENTS_MAX = '2';
  const { createLimiters } = require('../backend/middleware/security');
  const limiters = createLimiters();
  if (saved === undefined) delete process.env.RATE_LIMIT_STUDENTS_MAX; else process.env.RATE_LIMIT_STUDENTS_MAX = saved;
  const app = express();
  app.use('/api', createOriginSecretCheck(SECRET));
  app.post('/api/students', limiters.students, (req, res) => res.status(201).json({ success: true }));
  return listen(app);
}

test('two Vercel-forwarded visitors get separate counters, and one reaches 429 at the limit', async () => {
  const srv = await limitedApp();
  try {
    const post = (ip) => fetch(`${srv.base}/api/students`, { method: 'POST', headers: { 'x-origin-secret': SECRET, 'x-forwarded-for': `${ip}, 76.76.21.21` } });
    assert.equal((await post('203.0.113.1')).status, 201);
    assert.equal((await post('203.0.113.1')).status, 201);
    const third = await post('203.0.113.1');
    assert.equal(third.status, 429);
    assert.equal((await third.json()).code, 'RATE_LIMITED');
    assert.equal((await post('203.0.113.2')).status, 201, 'second visitor was limited by the first');
  } finally { await srv.close(); }
});

test('a spoofed X-Forwarded-For without the secret is rejected before the limiter', async () => {
  const srv = await limitedApp();
  try {
    for (let i = 0; i < 4; i += 1) {
      const res = await fetch(`${srv.base}/api/students`, { method: 'POST', headers: { 'x-forwarded-for': `198.51.100.${i}` } });
      assert.equal(res.status, 403);
      assert.equal(res.headers.get('ratelimit'), null, 'the limiter ran on a rejected request');
    }
  } finally { await srv.close(); }
});

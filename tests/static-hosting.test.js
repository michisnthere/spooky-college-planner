// Task 33, changed in tasks 71 and 75: Express serves the frontend only outside production (the
// production frontend is on Vercel). The API base URL is relative and CORS allows same origin.
// The development server uses an unreachable database (it keeps running). The production server uses
// the real .env database, because production exits when the database is down; it creates no rows.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const net = require('node:net');
const { spawn } = require('node:child_process');
const { pathToFileURL } = require('node:url');
const ROOT = path.join(__dirname, '..');
const DEV_PORT = 3931;
const PROD_PORT = 3983;
const BASE = `http://127.0.0.1:${DEV_PORT}`;
const PROD = `http://127.0.0.1:${PROD_PORT}`;
const SECRET = 'test-origin-secret-for-automated-tests-0001';
const NOT_FOUND = { success: false, error: 'Route not found', code: 'NOT_FOUND' };
const children = [];

// Sends a raw request line so the path reaches the server unchanged (fetch normalises "..").
function rawGet(port, requestPath) {
  return new Promise((resolve, reject) => {
    const socket = net.connect(port, '127.0.0.1');
    let data = '';
    socket.on('data', (c) => { data += c; });
    socket.on('end', () => resolve({ status: Number(/^HTTP\/1\.1 (\d+)/.exec(data)[1]), text: data }));
    socket.on('error', reject);
    socket.write(`GET ${requestPath} HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nConnection: close\r\n\r\n`);
  });
}

async function startServer(port, env) {
  const child = spawn(process.execPath, [path.join(ROOT, 'backend', 'server.js')], {
    cwd: ROOT,
    env: { ...process.env, PORT: String(port), ...env },
    stdio: 'ignore',
  });
  children.push(child);
  const limit = Date.now() + 15000;
  for (;;) {
    try { if ((await fetch(`http://127.0.0.1:${port}/api/health`)).status === 200) return; } catch { /* not up yet */ }
    if (child.exitCode !== null) throw new Error(`server on ${port} exited with code ${child.exitCode}`);
    if (Date.now() > limit) throw new Error(`server on ${port} did not start`);
    await new Promise((r) => setTimeout(r, 250));
  }
}

test.before(async () => {
  // CORS_ORIGIN is blanked on purpose: same-origin must work without it. ORIGIN_SECRET is blanked so a
  // value in a local .env does not change the development behavior under test.
  await Promise.all([
    startServer(DEV_PORT, { NODE_ENV: 'development', CORS_ORIGIN: '', ORIGIN_SECRET: '', DATABASE_URL: 'postgres://nobody:none@127.0.0.1:1/none' }),
    startServer(PROD_PORT, { NODE_ENV: 'production', CORS_ORIGIN: '', ORIGIN_SECRET: SECRET, ALLOW_LOCAL_DATABASE_URL: 'true', DATABASE_SSL: 'false', DATABASE_URL: undefined }),
  ]);
});
test.after(() => { for (const c of children) c.kill(); });

// ---- Development: Express serves the frontend ----

test('development: GET / serves the frontend index.html', async () => {
  const res = await fetch(`${BASE}/`);
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type'), /text\/html/);
  assert.match(await res.text(), /<script type="module" src="js\/app\.js">/);
});

test('development: /deadlines.html, the CSS and the JS modules are served with security headers', async () => {
  for (const [url, type] of [['/deadlines.html', /html/], ['/css/style.css', /css/], ['/js/app.js', /javascript/], ['/js/api/client.js', /javascript/]]) {
    const res = await fetch(`${BASE}${url}`);
    assert.equal(res.status, 200, url);
    assert.match(res.headers.get('content-type'), type, url);
    assert.ok(res.headers.get('content-security-policy'), `${url} has no CSP`);
  }
});

test('development: unknown files and unknown /api paths return the JSON 404, not index.html', async () => {
  for (const url of ['/no-such-page.html', '/api/nope', '/api/colleges/x/y/z', '/api']) {
    const res = await fetch(`${BASE}${url}`);
    assert.equal(res.status, 404, url);
    assert.match(res.headers.get('content-type'), /application\/json/, url);
    assert.deepEqual(await res.json(), NOT_FOUND, url);
  }
});

test('development: path traversal and dotfiles cannot read files outside frontend/', async () => {
  for (const p of ['/../backend/server.js', '/%2e%2e/backend/server.js', '/..%2fbackend%2fserver.js', '/js/../../.env', '/%2e%2e/.env', '/.env']) {
    const res = await rawGet(DEV_PORT, p);
    assert.notEqual(res.status, 200, p);
    assert.equal(/require\('express'\)|DATABASE_URL/.test(res.text), false, `${p} leaked file content`);
  }
});

test('development: the API routes win over static files', async () => {
  const res = await fetch(`${BASE}/api/health`);
  assert.equal(res.status, 200);
  assert.equal((await res.json()).status, 'Server is running');
});

// ---- Production: the frontend is on Vercel, so only the API is served ----

test('production: GET / returns the JSON 404 envelope, not index.html', async () => {
  const res = await fetch(`${PROD}/`);
  assert.equal(res.status, 404);
  assert.match(res.headers.get('content-type'), /application\/json/);
  assert.deepEqual(await res.json(), NOT_FOUND);
});

test('production: the pages, CSS, JS modules and config files are not served', async () => {
  for (const url of ['/index.html', '/deadlines.html', '/css/style.css', '/js/app.js', '/js/api/client.js', '/vercel.json', '/package.json']) {
    const res = await fetch(`${PROD}${url}`);
    assert.equal(res.status, 404, url);
    assert.deepEqual(await res.json(), NOT_FOUND, url);
  }
});

test('production: path traversal attempts return 404 and leak no file content', async () => {
  for (const p of ['/../backend/server.js', '/%2e%2e/backend/server.js', '/js/../../.env', '/.env']) {
    const res = await rawGet(PROD_PORT, p);
    assert.equal(res.status, 404, p);
    assert.equal(/require\('express'\)|DATABASE_URL/.test(res.text), false, `${p} leaked file content`);
  }
});

test('production: /api/health answers without the secret, unknown /api paths still need it', async () => {
  const health = await fetch(`${PROD}/api/health`);
  assert.equal(health.status, 200);
  assert.equal((await health.json()).environment, 'production');
  assert.equal((await fetch(`${PROD}/api/nope`)).status, 403);
  const withSecret = await fetch(`${PROD}/api/nope`, { headers: { 'x-origin-secret': SECRET } });
  assert.equal(withSecret.status, 404);
  assert.deepEqual(await withSecret.json(), NOT_FOUND);
});

// ---- CORS and the API client ----

test('CORS: same origin and unlisted origins', async () => {
  const same = await fetch(`${BASE}/api/health`, { headers: { Origin: BASE } });
  assert.equal(same.status, 200);
  assert.equal(same.headers.get('access-control-allow-origin'), BASE);
  const other = await fetch(`${BASE}/api/health`, { headers: { Origin: 'https://evil.example' } });
  assert.equal(other.headers.get('access-control-allow-origin'), null);
});
test('CORS: an origin listed in CORS_ORIGIN is still allowed', () => {
  const cors = require('../backend/middleware/cors');
  const saved = process.env.CORS_ORIGIN;
  process.env.CORS_ORIGIN = 'http://localhost:5500, https://app.example.com';
  try {
    const run = (origin) => new Promise((resolve) => {
      const headers = {};
      const res = { setHeader: (k, v) => { headers[k.toLowerCase()] = v; }, getHeader: (k) => headers[k.toLowerCase()], end: () => resolve(headers), statusCode: 200 };
      cors({ method: 'GET', headers: { origin, host: 'planner.onrender.com' } }, res, () => resolve(headers));
    });
    return Promise.all([run('https://app.example.com'), run('http://localhost:5500'), run('https://other.example'), run('https://planner.onrender.com')]).then(([a, b, c, d]) => {
      assert.equal(a['access-control-allow-origin'], 'https://app.example.com');
      assert.equal(b['access-control-allow-origin'], 'http://localhost:5500');
      assert.equal(c['access-control-allow-origin'], undefined);
      // Host planner.onrender.com with an https Origin of the same host is same origin.
      assert.equal(d['access-control-allow-origin'], 'https://planner.onrender.com');
    }).finally(() => { process.env.CORS_ORIGIN = saved; });
  } catch (e) { process.env.CORS_ORIGIN = saved; throw e; }
});
test('api client uses a relative base URL by default and still honours SPOOKY_API_BASE_URL', async () => {
  const client = await import(pathToFileURL(path.join(ROOT, 'frontend', 'js', 'api', 'client.js')).href);
  delete globalThis.SPOOKY_API_BASE_URL;
  assert.equal(client.DEFAULT_BASE_URL, '');
  assert.equal(client.getBaseUrl(), '');
  globalThis.SPOOKY_API_BASE_URL = '   ';
  assert.equal(client.getBaseUrl(), '');
  globalThis.SPOOKY_API_BASE_URL = 'https://api.example.com/';
  assert.equal(client.getBaseUrl(), 'https://api.example.com');
  delete globalThis.SPOOKY_API_BASE_URL;
  const seen = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url) => { seen.push(url); return new Response(JSON.stringify({ success: true, data: {} }), { status: 200 }); };
  try {
    await client.createApiClient().get('/api/health');
  } finally { globalThis.fetch = realFetch; }
  assert.deepEqual(seen, ['/api/health']);
});

// Task 3.4: production DATABASE_URL check, startup ordering and the /api/ready readiness route.
// Ports 3970 to 3979. No test prints the database password or the full DATABASE_URL.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const net = require('node:net');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { checkDatabaseUrl, decideStart } = require('../backend/db/startupChecks');
const { property } = require('./support/random');

const ROOT = path.join(__dirname, '..');
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const UNREACHABLE = 'postgres://nobody:none@127.0.0.1:1/none';

// Reads DATABASE_URL from the environment or the root .env, in memory only.
function realDatabaseUrl() {
  if (process.env.DATABASE_URL) return process.env.DATABASE_URL;
  const match = /^\s*DATABASE_URL\s*=\s*(\S+)/m.exec(read('.env'));
  return match[1];
}

// Spawns backend/server.js. Keys set to undefined in `env` are removed from the child's environment.
function spawnServer(port, env) {
  const merged = {
    ...process.env, PORT: String(port),
    RATE_LIMIT_MAX: undefined, RATE_LIMIT_LOOKUP_MAX: undefined, RATE_LIMIT_STUDENTS_MAX: undefined,
    ALLOW_LOCAL_DATABASE_URL: undefined, ...env,
  };
  for (const key of Object.keys(merged)) if (merged[key] === undefined) delete merged[key];
  const child = spawn(process.execPath, [path.join(ROOT, 'backend', 'server.js')], {
    cwd: ROOT, env: merged, stdio: ['ignore', 'pipe', 'pipe'],
  });
  const out = { stdout: '', stderr: '' };
  child.stdout.on('data', (c) => { out.stdout += c; });
  child.stderr.on('data', (c) => { out.stderr += c; });
  return { child, out, log: () => out.stdout + out.stderr };
}

const tryConnect = (port) => new Promise((resolve) => {
  const socket = net.connect(port, '127.0.0.1');
  socket.once('connect', () => { socket.destroy(); resolve(true); });
  socket.once('error', () => resolve(false));
});

// Waits for the child to exit while probing its port. Returns the exit code and how many probes connected.
async function exitAndCountConnections(server, port, limitMs = 5000) {
  const started = Date.now();
  let accepted = 0;
  let code = server.child.exitCode;
  const exited = new Promise((resolve) => server.child.once('exit', (c) => resolve(c)));
  while (code === null && Date.now() - started < limitMs) {
    if (await tryConnect(port)) accepted += 1;
    code = await Promise.race([exited, sleep(50).then(() => null)]);
    if (code === null && server.child.exitCode !== null) code = server.child.exitCode;
  }
  return { code, accepted, elapsedMs: Date.now() - started };
}

async function waitUp(server, port, limitMs = 15000) {
  const limit = Date.now() + limitMs;
  for (;;) {
    if (server.child.exitCode !== null) throw new Error(`server exited early with ${server.child.exitCode}`);
    try {
      if ((await fetch(`http://127.0.0.1:${port}/api/health`)).status === 200) return;
    } catch { /* not up yet */ }
    if (Date.now() > limit) throw new Error('server did not start');
    await sleep(200);
  }
}

async function getJson(port, route) {
  const started = Date.now();
  const response = await fetch(`http://127.0.0.1:${port}${route}`);
  const text = await response.text();
  let body = null;
  try { body = JSON.parse(text); } catch { body = null; }
  return { status: response.status, headers: response.headers, text, body, elapsedMs: Date.now() - started };
}

const stop = (server) => { if (server && server.child.exitCode === null) server.child.kill(); };

// TCP proxy that can be closed (destroying every open socket) and restarted on the same port.
function createProxy(target, { silent = false } = {}) {
  let server = null;
  const sockets = new Set();
  let port = 0;
  const track = (s) => { sockets.add(s); s.on('close', () => sockets.delete(s)); s.on('error', () => {}); };
  const open = () => new Promise((resolve) => {
    server = net.createServer((client) => {
      track(client);
      if (silent) return; // accept and never answer
      const upstream = net.connect(Number(target.port || 5432), target.hostname);
      track(upstream);
      client.pipe(upstream).pipe(client);
      const close = () => { client.destroy(); upstream.destroy(); };
      client.on('close', close); upstream.on('close', close);
    });
    server.listen(port, '127.0.0.1', () => { port = server.address().port; resolve(port); });
  });
  const close = () => new Promise((resolve) => {
    for (const s of sockets) s.destroy();
    sockets.clear();
    server.close(() => resolve());
  });
  return { open, close, port: () => port };
}

// ---- Cases 1 to 4: checkDatabaseUrl ----
test('case 1: missing, invalid and host-less DATABASE_URL are refused with the right code', () => {
  assert.equal(checkDatabaseUrl({}).code, 'DATABASE_URL_MISSING');
  assert.equal(checkDatabaseUrl({ DATABASE_URL: '' }).code, 'DATABASE_URL_MISSING');
  assert.equal(checkDatabaseUrl({ DATABASE_URL: '   ' }).code, 'DATABASE_URL_MISSING');
  assert.match(checkDatabaseUrl({}).message, /DATABASE_URL is not set/);
  const invalid = checkDatabaseUrl({ DATABASE_URL: 'not a url' });
  assert.equal(invalid.code, 'DATABASE_URL_INVALID');
  assert.equal(invalid.message.includes('not a url'), false, 'the invalid value must not be printed');
  assert.equal(checkDatabaseUrl({ DATABASE_URL: 'postgresql:///spooky_planner' }).code, 'DATABASE_URL_NO_HOST');
});

test('case 2: local hosts are refused, remote hosts pass', () => {
  for (const host of ['localhost', 'LOCALHOST', 'localhost.', '127.0.0.1', '[::1]']) {
    const result = checkDatabaseUrl({ DATABASE_URL: `postgresql://u:pw@${host}:5432/x` });
    assert.equal(result.code, 'DATABASE_URL_LOCALHOST', host);
    assert.match(result.message, /points at localhost/);
  }
  for (const host of ['dpg-abc123-a', 'db.example.com', '127.0.0.2']) {
    assert.deepEqual(checkDatabaseUrl({ DATABASE_URL: `postgresql://u:pw@${host}:5432/x` }), { ok: true }, host);
  }
});

test('case 3: ALLOW_LOCAL_DATABASE_URL=true skips only the local host rule', () => {
  assert.deepEqual(checkDatabaseUrl({ DATABASE_URL: 'postgresql://u:pw@localhost:5432/x', ALLOW_LOCAL_DATABASE_URL: 'true' }), { ok: true });
  assert.equal(checkDatabaseUrl({ ALLOW_LOCAL_DATABASE_URL: 'true' }).code, 'DATABASE_URL_MISSING');
  assert.equal(checkDatabaseUrl({ DATABASE_URL: 'postgresql://u:pw@localhost/x', ALLOW_LOCAL_DATABASE_URL: 'TRUE' }).code, 'DATABASE_URL_LOCALHOST');
});

// Credential with at least one of @ : % and enough letters that it cannot match message text by chance.
function credential(rnd) {
  const specials = ['@', ':', '%', '%40', '%3A', '/', '#'];
  // Split by code point so an emoji's surrogate pair is never cut in half.
  const chars = [...rnd.string({ minLength: 6, maxLength: 14, spaces: false })];
  chars.splice(rnd.int(0, chars.length), 0, rnd.pick(specials));
  return chars.join('');
}

test('case 4 (property): user names and passwords never appear in a checkDatabaseUrl message', async () => {
  const hosts = ['localhost', 'LOCALHOST.', '127.0.0.1', '[::1]', 'db.example.com', 'dpg-abc123-a', ''];
  await property('credential non-leak', (rnd) => {
    const user = credential(rnd);
    const password = credential(rnd);
    const encoded = rnd.bool(0.7);
    const u = encoded ? encodeURIComponent(user) : user;
    const p = encoded ? encodeURIComponent(password) : password;
    const host = rnd.pick(hosts);
    const env = { DATABASE_URL: `postgresql://${u}:${p}@${host}${host ? ':5432' : ''}/db` };
    if (rnd.bool(0.3)) env.ALLOW_LOCAL_DATABASE_URL = 'true';
    const result = checkDatabaseUrl(env);
    if (result.ok) return;
    for (const secret of new Set([user, password, u, p])) {
      assert.equal(result.message.includes(secret), false, `message leaked a credential: ${result.code}`);
    }
    assert.equal(result.message.includes('://'), false, 'message contains a URL');
  });
});

// ---- Property 2: non-production starts are never stopped by the URL check ----
test('property: outside production the start decision never stops startup', async () => {
  const urls = (rnd) => rnd.pick([
    undefined, '', '   ', 'not a url', 'postgresql:///spooky_planner',
    `postgresql://u:${credential(rnd)}@localhost:5432/x`, 'postgresql://u:p@127.0.0.1/x', 'postgresql://u:p@[::1]/x',
    'postgresql://u:p@db.example.com/x', rnd.string({ maxLength: 30 }),
  ]);
  await property('non-production start', (rnd) => {
    const env = { DATABASE_URL: urls(rnd) };
    const nodeEnv = rnd.pick([undefined, 'development', 'test']);
    if (nodeEnv !== undefined) env.NODE_ENV = nodeEnv;
    if (rnd.bool(0.3)) env.ALLOW_LOCAL_DATABASE_URL = 'true';
    if (env.DATABASE_URL === undefined) delete env.DATABASE_URL;
    const decision = decideStart(env);
    assert.equal(decision.stop, false);
    assert.ok(Array.isArray(decision.warnings));
  });
  // Sanity: the same decision does stop a misconfigured production start.
  assert.equal(decideStart({ NODE_ENV: 'production', ORIGIN_SECRET: 'test-origin-secret-for-automated-tests-0001' }).stop, true);
  assert.equal(decideStart({ NODE_ENV: 'production', ORIGIN_SECRET: 'test-origin-secret-for-automated-tests-0001', DATABASE_URL: 'postgresql://u:p@localhost/x' }).stop, true);
  assert.equal(decideStart({ NODE_ENV: 'production', ORIGIN_SECRET: 'test-origin-secret-for-automated-tests-0001', DATABASE_URL: 'postgresql://u:p@dpg-abc123-a/x' }).stop, false);
});

// ---- Cases 5 to 7: production refuses to listen ----
test('case 5: production with DATABASE_URL="" exits 1 and never listens', async () => {
  const server = spawnServer(3970, { NODE_ENV: 'production', ORIGIN_SECRET: 'test-origin-secret-for-automated-tests-0001', DATABASE_URL: '' });
  try {
    const { code, accepted } = await exitAndCountConnections(server, 3970);
    assert.equal(code, 1);
    assert.equal(accepted, 0, 'the port opened');
    assert.match(server.out.stderr, /DATABASE_URL is not set/);
  } finally { stop(server); }
});

test('case 6: production with a localhost URL exits 1 without printing the password', async () => {
  const server = spawnServer(3971, { NODE_ENV: 'production', ORIGIN_SECRET: 'test-origin-secret-for-automated-tests-0001', DATABASE_URL: 'postgresql://u:secretpw@localhost:5432/x' });
  try {
    const { code, accepted } = await exitAndCountConnections(server, 3971);
    assert.equal(code, 1);
    assert.equal(accepted, 0, 'the port opened');
    assert.match(server.out.stderr, /points at localhost/);
    assert.equal(server.log().includes('secretpw'), false, 'password printed');
  } finally { stop(server); }
});

test('case 7: production with an unreachable remote host exits 1 after the connection test', async () => {
  const server = spawnServer(3972, { NODE_ENV: 'production', ORIGIN_SECRET: 'test-origin-secret-for-automated-tests-0001', DATABASE_URL: 'postgresql://u:secretpw@db.invalid:5432/x' });
  try {
    const { code, accepted } = await exitAndCountConnections(server, 3972, 8000);
    assert.equal(code, 1);
    assert.equal(accepted, 0, 'the port opened');
    assert.equal(/DATABASE_URL (is not set|points at localhost|has no host|is not a valid)/.test(server.log()), false, 'URL check should pass');
    assert.match(server.out.stderr, /database connection failed in production/);
    assert.equal(server.log().includes('secretpw'), false, 'password printed');
    assert.ok(server.log().includes('Database: db.invalid/x'), 'log does not name the database target (task 3.5)');
  } finally { stop(server); }
});

// ---- Cases 8 to 12: /api/ready ----
test('case 8: development with an unreachable database listens; /api/health 200, /api/ready 503 without credentials', async () => {
  const server = spawnServer(3973, { NODE_ENV: 'development', DATABASE_URL: UNREACHABLE });
  try {
    await waitUp(server, 3973);
    const health = await getJson(3973, '/api/health');
    assert.equal(health.status, 200);
    assert.deepEqual(Object.keys(health.body).sort(), ['environment', 'status', 'timestamp']);
    assert.equal(health.body.status, 'Server is running');
    assert.equal(health.body.environment, 'development');

    const ready = await getJson(3973, '/api/ready');
    assert.equal(ready.status, 503);
    assert.equal(ready.body.success, false);
    assert.equal(ready.body.code, 'DATABASE_UNAVAILABLE');
    assert.equal(ready.body.database, 'unavailable');
    assert.equal(ready.headers.get('cache-control'), 'no-store');
    for (const bad of ['nobody', 'none@', 'postgres://', 'ECONNREFUSED']) {
      assert.equal(ready.text.includes(bad), false, `body contains ${bad}`);
    }
  } finally { stop(server); }
});

test('case 9: development against the real database: /api/ready 200', async () => {
  const server = spawnServer(3974, { NODE_ENV: 'development', DATABASE_URL: realDatabaseUrl() });
  try {
    await waitUp(server, 3974);
    const ready = await getJson(3974, '/api/ready');
    assert.equal(ready.status, 200);
    assert.equal(ready.headers.get('cache-control'), 'no-store');
    assert.deepEqual({ success: ready.body.success, status: ready.body.status, database: ready.body.database },
      { success: true, status: 'ready', database: 'ok' });
  } finally { stop(server); }
});

test('case 10: the database goes away after a good start, then comes back', async () => {
  const real = new URL(realDatabaseUrl());
  const proxy = createProxy(real);
  const proxyPort = await proxy.open();
  const url = new URL(real.toString());
  url.hostname = '127.0.0.1';
  url.port = String(proxyPort);
  const server = spawnServer(3975, { NODE_ENV: 'production', ORIGIN_SECRET: 'test-origin-secret-for-automated-tests-0001', ALLOW_LOCAL_DATABASE_URL: 'true', DATABASE_SSL: 'false', DATABASE_URL: url.toString() });
  let proxyOpen = true;
  try {
    await waitUp(server, 3975);
    assert.equal((await getJson(3975, '/api/ready')).status, 200);

    await proxy.close();
    proxyOpen = false;
    await sleep(200);
    const down = await getJson(3975, '/api/ready');
    assert.equal(down.status, 503);
    assert.equal(down.body.code, 'DATABASE_UNAVAILABLE');
    assert.ok(down.elapsedMs < 3000, `took ${down.elapsedMs} ms`);
    assert.equal(server.child.exitCode, null, 'server stopped');
    if (real.password) assert.equal(down.text.includes(real.password), false, 'body contains the database password');

    await proxy.open();
    proxyOpen = true;
    let back = null;
    for (let i = 0; i < 10 && (!back || back.status !== 200); i += 1) {
      back = await getJson(3975, '/api/ready');
      if (back.status !== 200) await sleep(300);
    }
    assert.equal(back.status, 200, 'readiness did not recover');
  } finally {
    stop(server);
    if (proxyOpen) await proxy.close();
  }
});

test('case 11: a database that accepts but never answers gives 503 in under 3 s', async () => {
  const proxy = createProxy(null, { silent: true });
  const proxyPort = await proxy.open();
  const server = spawnServer(3976, { NODE_ENV: 'development', DATABASE_URL: `postgres://nobody:none@127.0.0.1:${proxyPort}/none` });
  try {
    await waitUp(server, 3976);
    const ready = await getJson(3976, '/api/ready');
    assert.equal(ready.status, 503);
    assert.equal(ready.body.code, 'DATABASE_UNAVAILABLE');
    assert.ok(ready.elapsedMs < 3000, `took ${ready.elapsedMs} ms`);
  } finally {
    stop(server);
    await proxy.close();
  }
});

test('case 12: /api/ready is not rate limited', async () => {
  const server = spawnServer(3977, { NODE_ENV: 'development', DATABASE_URL: UNREACHABLE, RATE_LIMIT_MAX: '2' });
  try {
    await waitUp(server, 3977);
    for (let i = 0; i < 10; i += 1) {
      assert.notEqual((await getJson(3977, '/api/ready')).status, 429, `call ${i + 1} was limited`);
    }
    // The limit itself is active for other /api routes.
    const statuses = [];
    for (let i = 0; i < 3; i += 1) statuses.push((await getJson(3977, '/api/unknown-route')).status);
    assert.equal(statuses[2], 429, `general limiter not active: ${statuses.join(',')}`);
  } finally { stop(server); }
});

// ---- Case 13: config ----
test('case 13: render.yaml checks /api/ready and never sets ALLOW_LOCAL_DATABASE_URL', () => {
  const y = read('render.yaml');
  assert.match(y, /healthCheckPath:\s*\/api\/ready\s*$/m);
  assert.equal(y.includes('ALLOW_LOCAL_DATABASE_URL'), false);
});

test('case 13: DEPLOY.md documents the Render steps (task 3.16)', () => {
  const doc = read('DEPLOY.md');
  for (const word of ['Internal Database URL', 'NODE_ENV', 'db:migrate', 'Deploy latest commit', '/api/health', '/api/ready']) {
    assert.ok(doc.includes(word), `DEPLOY.md does not mention "${word}"`);
  }
});

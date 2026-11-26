// Property 1: Bug Condition (bugfix spec add-college-db-majors-checklist, task 1).
// Encodes the expected behavior. On unfixed code these tests FAIL, which confirms the bug.
// Misconfigured production deploys must never listen, /api/ready must report the database,
// database errors must not leak driver text, and env loading must not depend on cwd.
// No database rows are created: every insert here targets an unreachable database.
// Env file values are never printed; resolved DATABASE_URLs are compared as SHA-256 hashes.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { property } = require('./support/random');

const ROOT = path.join(__dirname, '..');
const BACKEND = path.join(ROOT, 'backend');
const SERVER = path.join(BACKEND, 'server.js');
const PROD_PORT = 3928;
const DEV_PORT = 3929;
const CWD_PORT = 3930;
const SECRET = 'secretpw';
const UNREACHABLE = `postgresql://u:${SECRET}@127.0.0.1:1/x`;

// Everything produced by cases 1 to 5, checked by the case 6 guard.
const seen = [];
const children = [];
test.after(() => { for (const c of children) if (c.exitCode === null) c.kill(); });

// Hide any connection URL before text goes into an assertion message.
const redact = (text) => String(text).replace(/postgres(ql)?:\/\/\S+/gi, '<url>');

function baseEnv(extra) {
  const env = { ...process.env, RATE_LIMIT_MAX: undefined, RATE_LIMIT_LOOKUP_MAX: undefined, RATE_LIMIT_STUDENTS_MAX: undefined, ALLOW_LOCAL_DATABASE_URL: undefined, ...extra };
  for (const key of Object.keys(env)) if (env[key] === undefined) delete env[key];
  return env;
}

function portAccepts(port) {
  return new Promise((resolve) => {
    const socket = net.connect({ port, host: '127.0.0.1' });
    const done = (ok) => { socket.destroy(); resolve(ok); };
    socket.setTimeout(300, () => done(false));
    socket.once('connect', () => done(true));
    socket.once('error', () => done(false));
  });
}

async function assertPortFree(port) {
  assert.equal(await portAccepts(port), false, `port ${port} is already in use; free it before running this test`);
}

// Spawns a child, polls its port every 50 ms and records accepted connections until it exits.
function runWatched({ port, env, cwd = ROOT, args = [SERVER], timeoutMs = 10000 }) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, args, { cwd, env: baseEnv({ PORT: String(port), ...env }), stdio: ['ignore', 'pipe', 'pipe'] });
    children.push(child);
    const result = { code: null, accepted: 0, stdout: '', stderr: '', timedOut: false };
    child.stdout.on('data', (d) => { result.stdout += d; });
    child.stderr.on('data', (d) => { result.stderr += d; });
    // port 0 means the child is a script, not a server: nothing to poll.
    const poll = port ? setInterval(() => {
      portAccepts(port).then((ok) => { if (ok) result.accepted += 1; });
    }, 50) : null;
    const timer = setTimeout(() => { result.timedOut = true; child.kill(); }, timeoutMs);
    child.on('exit', (code) => {
      clearInterval(poll);
      clearTimeout(timer);
      result.code = code;
      seen.push(result.stdout, result.stderr);
      resolve(result);
    });
  });
}

// Long-running child: collects output, resolves once `pattern` shows up (or after waitMs).
function startLogged({ port, env, cwd = ROOT, args = [SERVER] }) {
  const child = spawn(process.execPath, args, { cwd, env: baseEnv({ PORT: String(port), ...env }), stdio: ['ignore', 'pipe', 'pipe'] });
  children.push(child);
  const out = { child, text: '' };
  child.stdout.on('data', (d) => { out.text += d; });
  child.stderr.on('data', (d) => { out.text += d; });
  out.waitFor = async (pattern, waitMs = 8000) => {
    const limit = Date.now() + waitMs;
    while (!pattern.test(out.text) && child.exitCode === null && Date.now() < limit) {
      await new Promise((r) => setTimeout(r, 50));
    }
    return pattern.test(out.text);
  };
  return out;
}

async function waitHealthy(port, waitMs = 15000) {
  const limit = Date.now() + waitMs;
  for (;;) {
    try { if ((await fetch(`http://127.0.0.1:${port}/api/health`)).status === 200) return; } catch { /* not up yet */ }
    if (Date.now() > limit) throw new Error(`server on ${port} did not start`);
    await new Promise((r) => setTimeout(r, 100));
  }
}

// Case 4, 5 and 7 share one development server with an unreachable database.
let devServer;
async function getDevServer() {
  if (!devServer) {
    await assertPortFree(DEV_PORT);
    devServer = startLogged({ port: DEV_PORT, env: { NODE_ENV: 'development', DATABASE_URL: UNREACHABLE } });
    await waitHealthy(DEV_PORT);
  }
  return devServer;
}

async function request(route, init) {
  const started = Date.now();
  const res = await fetch(`http://127.0.0.1:${DEV_PORT}${route}`, init);
  const text = await res.text();
  seen.push(text);
  let body = null;
  try { body = JSON.parse(text); } catch { /* not JSON */ }
  return { status: res.status, body, text, elapsedMs: Date.now() - started };
}

test('case 1 (1.11): production with an unresolvable DATABASE_URL exits 1 without accepting a connection', async () => {
  await assertPortFree(PROD_PORT);
  const r = await runWatched({ port: PROD_PORT, env: { NODE_ENV: 'production', ORIGIN_SECRET: 'test-origin-secret-for-automated-tests-0001', DATABASE_URL: `postgresql://u:${SECRET}@db.invalid:5432/x` } });
  assert.equal(r.code, 1, `exit code ${r.code}${r.timedOut ? ' (still running after 10 s)' : ''}`);
  assert.equal(r.accepted, 0, `production child accepted ${r.accepted} connection(s) before exiting with code ${r.code}`);
});

test('case 2 (1.13): production with a localhost DATABASE_URL names localhost, exits 1, never listens', async () => {
  await assertPortFree(PROD_PORT);
  const r = await runWatched({ port: PROD_PORT, env: { NODE_ENV: 'production', ORIGIN_SECRET: 'test-origin-secret-for-automated-tests-0001', DATABASE_URL: `postgresql://u:${SECRET}@localhost:1/x` } });
  assert.match(r.stderr, /points at localhost/, `stderr does not name localhost: ${JSON.stringify(redact(r.stderr))}`);
  assert.equal(r.code, 1, `exit code ${r.code}`);
  assert.equal(r.accepted, 0, `production child accepted ${r.accepted} connection(s) before exiting with code ${r.code}`);
});

test('case 3 (1.13): production with an empty DATABASE_URL says it is not set and exits 1', async () => {
  await assertPortFree(PROD_PORT);
  const r = await runWatched({ port: PROD_PORT, env: { NODE_ENV: 'production', ORIGIN_SECRET: 'test-origin-secret-for-automated-tests-0001', DATABASE_URL: '' } });
  assert.match(r.stderr, /DATABASE_URL is not set/, `stderr does not say DATABASE_URL is not set: ${JSON.stringify(redact(r.stderr))}`);
  assert.equal(r.code, 1, `exit code ${r.code}${r.timedOut ? ' (still running after 10 s, killed)' : ''}; accepted ${r.accepted} connection(s)`);
});

test('case 4 (1.12): with an unreachable database /api/health is 200 and /api/ready is 503 DATABASE_UNAVAILABLE within 3 s', async () => {
  await getDevServer();
  const health = await request('/api/health');
  assert.equal(health.status, 200);
  const ready = await request('/api/ready');
  assert.equal(ready.status, 503, `/api/ready returned ${ready.status} ${redact(ready.text)}`);
  assert.equal(ready.body?.code, 'DATABASE_UNAVAILABLE');
  assert.ok(ready.elapsedMs <= 3000, `/api/ready took ${ready.elapsedMs} ms`);
});

test('case 5 (1.1): POST /api/students with an unreachable database returns 503 without driver text', async () => {
  await getDevServer();
  const r = await request('/api/students', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
  const error = String(r.body?.error ?? '');
  assert.equal(r.status, 503, `POST /api/students returned ${r.status} ${JSON.stringify(redact(error))}`);
  assert.equal(r.body?.code, 'DATABASE_UNAVAILABLE');
  for (const banned of [SECRET, 'u:', 'postgresql://', 'ECONNREFUSED']) {
    assert.equal(error.includes(banned), false, `error contains "${banned}": ${JSON.stringify(redact(error))}`);
  }
});

test('case 6 (guard): no output or response body of cases 1 to 5 contains the password or a connection URL', () => {
  if (devServer) seen.push(devServer.text);
  assert.ok(seen.length > 0, 'cases 1 to 5 produced nothing to check');
  for (const text of seen) {
    assert.equal(text.includes(SECRET), false, 'the password appeared in a log or response');
    assert.equal(text.includes('postgresql://'), false, 'a connection URL appeared in a log or response');
  }
});

test('case 7 (1.5): the startup log names the database target and the failure, without the password', async () => {
  const server = await getDevServer();
  await server.waitFor(/Database connection (failed|successful)/i);
  assert.match(server.text, /Database: 127\.0\.0\.1\/x/, `startup log does not name the target: ${JSON.stringify(redact(server.text.slice(0, 600)))}`);
  assert.match(server.text, /failed/);
  assert.equal(server.text.includes(SECRET), false);
});

test('case 8 (1.3): node server.js from backend/ with no DATABASE_URL in env logs localhost/spooky_planner', async () => {
  await assertPortFree(CWD_PORT);
  const server = startLogged({ port: CWD_PORT, cwd: BACKEND, args: ['server.js'], env: { NODE_ENV: 'development', DATABASE_URL: undefined } });
  await server.waitFor(/Database connection (failed|successful)/i);
  server.child.kill();
  assert.match(server.text, /localhost\/spooky_planner/, `startup log does not name localhost/spooky_planner: ${JSON.stringify(redact(server.text.slice(0, 600)))}`);
});

test('case 9 (1.3): testConnection.js run from backend/db reaches localhost/spooky_planner', async () => {
  const r = await runWatched({ port: 0, cwd: path.join(BACKEND, 'db'), args: [path.join(BACKEND, 'db', 'testConnection.js')], env: { DATABASE_URL: undefined }, timeoutMs: 15000 });
  const text = r.stdout + r.stderr;
  assert.match(text, /localhost\/spooky_planner/, `script output does not name localhost/spooky_planner: ${JSON.stringify(redact(text.slice(0, 600)))}`);
  assert.equal(r.code, 0, `testConnection.js exited with ${r.code}`);
});

// Property loop: env resolution must not depend on cwd.
test('property (1.3, 2.2, 2.3): the resolved DATABASE_URL is the same for cwd = root, backend/ and OS temp', async (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'spooky-env-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));

  // Copy the backend code (not its env files) into a throwaway project, so env files can be added or removed freely.
  const proj = path.join(tmp, 'proj');
  const envFiles = { root: path.join(ROOT, '.env'), config: path.join(BACKEND, 'config', '.env') };
  fs.cpSync(BACKEND, path.join(proj, 'backend'), {
    recursive: true,
    filter: (src) => path.resolve(src) !== path.resolve(envFiles.config) && !src.includes(`${path.sep}node_modules`),
  });
  // Probe: after server.js's synchronous startup has run, print a hash of DATABASE_URL and exit.
  const probe = path.join(tmp, 'probe.js');
  fs.writeFileSync(probe, [
    "const crypto = require('crypto');",
    'setImmediate(() => {',
    '  const v = process.env.DATABASE_URL;',
    "  const h = v === undefined ? '<unset>' : crypto.createHash('sha256').update(v).digest('hex');",
    "  process.stdout.write('ENVHASH:' + h + '\\n', () => process.exit(0));",
    '});',
  ].join('\n'));

  const cwds = { root: proj, backend: path.join(proj, 'backend'), temp: os.tmpdir() };
  const cache = new Map();
  const resolveHash = (flags, cwdName) => {
    const key = JSON.stringify([flags, cwdName]);
    if (!cache.has(key)) {
      cache.set(key, new Promise((resolve, reject) => {
        const child = spawn(process.execPath, ['-r', probe, path.join(proj, 'backend', 'server.js')], {
          cwd: cwds[cwdName],
          env: baseEnv({ NODE_PATH: path.join(ROOT, 'node_modules'), PORT: '0', NODE_ENV: 'development', DATABASE_URL: flags.preset }),
          stdio: ['ignore', 'pipe', 'pipe'],
        });
        let out = '';
        child.stdout.on('data', (d) => { out += d; });
        const timer = setTimeout(() => child.kill(), 15000);
        child.on('exit', () => {
          clearTimeout(timer);
          const m = /ENVHASH:(\S+)/.exec(out);
          if (m) resolve(m[1]); else reject(new Error(`probe printed no hash (cwd ${cwdName})`));
        });
      }));
    }
    return cache.get(key);
  };

  // A few pre-set values per run (spaces, case variants, unicode); each spawn is cached by its inputs.
  const presetPool = [];
  await property('resolveEnv is cwd independent', async (rnd) => {
    if (!presetPool.length) {
      for (let i = 0; i < 3; i += 1) presetPool.push(`postgresql://preset:${rnd.caseVariant(rnd.string({ minLength: 1, maxLength: 8, spaces: false }))}@preset${i}.invalid:5432/${rnd.string({ minLength: 1, maxLength: 10 })}`);
    }
    const chosen = rnd.subset(['rootEnv', 'configEnv', 'preset']);
    const flags = {
      rootEnv: chosen.includes('rootEnv'),
      configEnv: chosen.includes('configEnv'),
      preset: chosen.includes('preset') ? rnd.pick(presetPool) : undefined,
    };
    // Lay out the env files for this case (copies; values never printed).
    for (const [flag, src, dest] of [['rootEnv', envFiles.root, path.join(proj, '.env')], ['configEnv', envFiles.config, path.join(proj, 'backend', 'config', '.env')]]) {
      fs.rmSync(dest, { force: true });
      if (flags[flag] && fs.existsSync(src)) fs.copyFileSync(src, dest);
    }
    const label = `root .env ${flags.rootEnv ? 'present' : 'absent'}, config/.env ${flags.configEnv ? 'present' : 'absent'}, DATABASE_URL ${flags.preset ? 'pre-set' : 'unset'}`;
    const hashes = {};
    // The cache key holds the flags, so a cached hash always matches the current file layout.
    for (const cwdName of Object.keys(cwds)) hashes[cwdName] = await resolveHash(flags, cwdName);
    const summary = Object.entries(hashes).map(([k, h]) => `${k}: ${h === '<unset>' ? 'unset' : 'set'}`).join(', ');
    // assert.ok, not assert.equal, so a failure never prints the hashes themselves.
    assert.ok(hashes.backend === hashes.root, `${label}: cwd backend/ resolved a different DATABASE_URL than cwd root (${summary})`);
    assert.ok(hashes.temp === hashes.root, `${label}: cwd OS temp resolved a different DATABASE_URL than cwd root (${summary})`);
  });
});

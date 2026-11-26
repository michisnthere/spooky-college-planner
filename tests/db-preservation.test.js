// Property 2: Preservation (bugfix spec add-college-db-majors-checklist, task 2).
// Behavior observed on the UNFIXED code that the fix must keep. Every assertion here holds before
// and after the fix. Ports 3932 to 3935. Env file values are never printed.
// Rows are created only through createBackend(3935), which deletes its students, colleges and
// applications in after().
//
// Observed on unfixed code (2026-11-21):
//   parseSslOption: unset/''/'false' -> false; 'true'/'1'/'require' -> { rejectUnauthorized: false };
//     'verify' -> { rejectUnauthorized: true }
//   normalizeState('CA') and ('california') -> 'California'
//   GET /api/health -> 200 { status: 'Server is running', timestamp, environment }
//   GET /api/nope -> 404 { success: false, error: 'Route not found', code: 'NOT_FOUND' }
//   production + postgres://nobody:none@127.0.0.1:1/none -> exit code 1
//   development + unreachable or localhost:1 URL -> listens, /api/health 200
//   duplicate add -> 409 DUPLICATE_COLLEGE; deadline save and update work; reused student id adds no student
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const net = require('node:net');
const os = require('node:os');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { spawn } = require('node:child_process');
const { property } = require('./support/random');
const { createBackend, localDate } = require('./support/backend');
const { STATE_NAMES, normalizeState } = require('../backend/utils/states');
const { parseSslOption } = require('../backend/db/connection');

const ROOT = path.join(__dirname, '..');
const BACKEND = path.join(ROOT, 'backend');
const SERVER = path.join(BACKEND, 'server.js');
const DEV_UNREACHABLE_PORT = 3932;
const DEV_LOCALHOST_PORT = 3933;
const PROD_PORT = 3934;
const LIVE_PORT = 3935;
const BAD_DB = 'postgres://nobody:none@127.0.0.1:1/none';
const NOT_FOUND = { success: false, error: 'Route not found', code: 'NOT_FOUND' };

const children = [];
test.after(() => { for (const c of children) if (c.exitCode === null) c.kill(); });

function childEnv(extra) {
  const env = { ...process.env, RATE_LIMIT_MAX: undefined, RATE_LIMIT_LOOKUP_MAX: undefined, RATE_LIMIT_STUDENTS_MAX: undefined, ALLOW_LOCAL_DATABASE_URL: undefined, DATABASE_SSL: undefined, ...extra };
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

async function startServer(port, env) {
  assert.equal(await portAccepts(port), false, `port ${port} is already in use`);
  const child = spawn(process.execPath, [SERVER], { cwd: ROOT, env: childEnv({ PORT: String(port), ...env }), stdio: 'ignore' });
  children.push(child);
  const limit = Date.now() + 15000;
  for (;;) {
    if (child.exitCode !== null) throw new Error(`server on ${port} exited with ${child.exitCode}`);
    try { if ((await fetch(`http://127.0.0.1:${port}/api/health`)).status === 200) return child; } catch { /* not up yet */ }
    if (Date.now() > limit) throw new Error(`server on ${port} did not start`);
    await new Promise((r) => setTimeout(r, 100));
  }
}

// Runs a short node child and returns its trimmed stdout. Used for env and TLS checks.
function runNode(args, { cwd = ROOT, env } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, args, { cwd, env: childEnv(env), stdio: ['ignore', 'pipe', 'pipe'] });
    children.push(child);
    let out = '';
    child.stdout.on('data', (d) => { out += d; });
    const timer = setTimeout(() => child.kill(), 15000);
    child.on('exit', (code) => {
      clearTimeout(timer);
      if (out.trim()) resolve(out.trim()); else reject(new Error(`child exited ${code} with no output`));
    });
  });
}

async function getJson(port, route) {
  const res = await fetch(`http://127.0.0.1:${port}${route}`);
  return { status: res.status, type: res.headers.get('content-type'), body: await res.json() };
}

function assertHealth(res, environment) {
  assert.equal(res.status, 200);
  assert.match(res.type, /application\/json/);
  assert.deepEqual(Object.keys(res.body).sort(), ['environment', 'status', 'timestamp']);
  assert.equal(res.body.status, 'Server is running');
  assert.equal(res.body.environment, environment);
  assert.ok(!Number.isNaN(Date.parse(res.body.timestamp)), 'timestamp is an ISO date');
}

// ---------- 3.1 SSL options ----------

test('3.1: parseSslOption returns the observed values', () => {
  assert.equal(parseSslOption(undefined), false);
  assert.equal(parseSslOption(''), false);
  assert.equal(parseSslOption('false'), false);
  assert.equal(parseSslOption(' FALSE '), false);
  assert.deepEqual(parseSslOption('true'), { rejectUnauthorized: false });
  assert.deepEqual(parseSslOption('1'), { rejectUnauthorized: false });
  assert.deepEqual(parseSslOption('require'), { rejectUnauthorized: false });
  assert.deepEqual(parseSslOption('verify'), { rejectUnauthorized: true });
});

test('3.1: a local DATABASE_URL with DATABASE_SSL unset or false builds a pool without TLS', async () => {
  const script = "const db = require('./backend/db/connection'); process.stdout.write(JSON.stringify(db.pool.options.ssl)); db.pool.end();";
  const local = 'postgresql://u:p@localhost:5432/x';
  assert.equal(await runNode(['-e', script], { env: { DATABASE_URL: local } }), 'false');
  assert.equal(await runNode(['-e', script], { env: { DATABASE_URL: local, DATABASE_SSL: 'false' } }), 'false');
  assert.equal(await runNode(['-e', script], { env: { DATABASE_URL: local, DATABASE_SSL: 'true' } }), '{"rejectUnauthorized":false}');
});

// ---------- Env precedence ----------

test('env precedence: a DATABASE_URL already in process.env is not overridden by env files', async () => {
  const preset = 'postgresql://preset:pw@preset.invalid:5432/preset_db';
  // connection.js, from cwd root and backend/
  const script = "const db = require(process.env.CONN); process.stdout.write(String(process.env.DATABASE_URL === process.env.EXPECTED) + ' ' + db.describeTarget()); db.pool.end();";
  const conn = path.join(BACKEND, 'db', 'connection.js');
  for (const cwd of [ROOT, BACKEND]) {
    const out = await runNode(['-e', script], { cwd, env: { DATABASE_URL: preset, EXPECTED: preset, CONN: conn } });
    assert.equal(out, 'true preset.invalid/preset_db', `cwd ${path.relative(ROOT, cwd) || 'root'}`);
  }
  // server.js: after its synchronous startup, the pre-set value is still there.
  const probe = path.join(os.tmpdir(), `spooky-preserve-probe-${process.pid}.js`);
  // server.js logs its own lines to stdout, so the probe tags its answer.
  fs.writeFileSync(probe, "setImmediate(() => process.stdout.write('\\nPRESET:' + String(process.env.DATABASE_URL === process.env.EXPECTED) + '\\n', () => process.exit(0)));");
  try {
    const out = await runNode(['-r', probe, SERVER], { env: { DATABASE_URL: preset, EXPECTED: preset, PORT: '0', NODE_ENV: 'development' } });
    assert.equal(/PRESET:(true|false)/.exec(out)?.[1], 'true');
  } finally {
    fs.rmSync(probe, { force: true });
  }
});

// ---------- 3.2 Production exit ----------

test('3.2: NODE_ENV=production with an unreachable database exits with code 1', async () => {
  assert.equal(await portAccepts(PROD_PORT), false, `port ${PROD_PORT} is already in use`);
  const child = spawn(process.execPath, [SERVER], { cwd: ROOT, env: childEnv({ PORT: String(PROD_PORT), NODE_ENV: 'production', ORIGIN_SECRET: 'test-origin-secret-for-automated-tests-0001', DATABASE_URL: BAD_DB }), stdio: 'ignore' });
  children.push(child);
  const code = await new Promise((resolve) => {
    const timer = setTimeout(() => { child.kill(); resolve('still running after 15 s'); }, 15000);
    child.on('exit', (c) => { clearTimeout(timer); resolve(c); });
  });
  assert.equal(code, 1);
});

// ---------- 3.13 and 3.11 Development start, health and 404 envelopes ----------

test('3.13, 3.11: development with an unreachable database listens; health and 404 envelopes match', async () => {
  await startServer(DEV_UNREACHABLE_PORT, { NODE_ENV: 'development', DATABASE_URL: BAD_DB });
  // Still running after the connection test has had time to fail.
  await new Promise((r) => setTimeout(r, 1500));
  assertHealth(await getJson(DEV_UNREACHABLE_PORT, '/api/health'), 'development');
  for (const route of ['/api/nope', '/api/colleges/x/y/z/nope']) {
    const res = await getJson(DEV_UNREACHABLE_PORT, route);
    assert.equal(res.status, 404, route);
    assert.match(res.type, /application\/json/);
    assert.deepEqual(res.body, NOT_FOUND, route);
  }
});

test('3.13: development with a localhost DATABASE_URL listens and /api/health answers 200', async () => {
  await startServer(DEV_LOCALHOST_PORT, { NODE_ENV: 'development', DATABASE_URL: 'postgresql://u:pw@localhost:1/x' });
  await new Promise((r) => setTimeout(r, 1500));
  assertHealth(await getJson(DEV_LOCALHOST_PORT, '/api/health'), 'development');
});

// ---------- 3.6 State normalization property ----------

test('3.6 property: random codes and names in any case and padding normalize to the full name', async () => {
  const front = await import(pathToFileURL(path.join(ROOT, 'frontend', 'js', 'ui', 'states.js')).href);
  const entries = Object.entries(STATE_NAMES);
  await property('state normalization', (rnd) => {
    const [code, name] = rnd.pick(entries);
    // Full names may also get extra inner spaces, which normalization collapses.
    const base = rnd.bool() ? code : name.split(' ').join(' '.repeat(rnd.int(1, 3)));
    const input = rnd.padded(rnd.caseVariant(base));
    assert.equal(normalizeState(input), name, `backend: ${JSON.stringify(input)}`);
    assert.equal(front.normalizeState(input), name, `frontend: ${JSON.stringify(input)}`);
  });
  assert.equal(normalizeState('CA'), 'California');
  assert.equal(normalizeState('california'), 'California');
});

// ---------- Live checks against the .env database ----------

test('live preservation checks (port 3935)', async (t) => {
  const api = createBackend(LIVE_PORT);
  assert.equal(await portAccepts(LIVE_PORT), false, `port ${LIVE_PORT} is already in use`);
  await api.start();
  const db = require('../backend/db/connection');
  try {
    const studentId = await api.newStudent();

    await t.test('3.11: /api/health with a reachable database keeps its JSON; /api/nope keeps the 404 envelope', async () => {
      const env = (await getJson(LIVE_PORT, '/api/health')).body.environment;
      assertHealth(await getJson(LIVE_PORT, '/api/health'), env);
      const res = await getJson(LIVE_PORT, '/api/nope');
      assert.equal(res.status, 404);
      assert.deepEqual(res.body, NOT_FOUND);
    });

    await t.test('3.3: adding two colleges with the same student id creates no new student', async () => {
      const count = async () => (await db.query('SELECT COUNT(*)::int AS n FROM students')).rows[0].n;
      const before = await count();
      const a = await api.raw('POST', '/api/colleges', { studentId, name: 'Preserve Reuse A', state: 'CA' });
      const b = await api.raw('POST', '/api/colleges', { studentId, name: 'Preserve Reuse B', state: 'california' });
      assert.equal(a.status, 201, a.text);
      assert.equal(b.status, 201, b.text);
      assert.equal(a.body.data.student_id, studentId);
      assert.equal(b.body.data.student_id, studentId);
      assert.equal(await count(), before, 'student count changed');
      // 3.6 through the API: CA and california both store "California".
      assert.equal(a.body.data.state, 'California');
      assert.equal(b.body.data.state, 'California');
    });

    await t.test('3.7: a duplicate add (different case and padding) returns 409 DUPLICATE_COLLEGE', async () => {
      const dup = await api.raw('POST', '/api/colleges', { studentId, name: '  preserve REUSE a ', state: 'CA' });
      assert.equal(dup.status, 409, dup.text);
      assert.equal(dup.body.success, false);
      assert.equal(dup.body.code, 'DUPLICATE_COLLEGE');
      const list = await api.raw('GET', `/api/colleges?studentId=${studentId}`);
      assert.equal(list.body.data.filter((c) => c.name.trim().toLowerCase() === 'preserve reuse a').length, 1);
    });

    await t.test('3.5: a deadline saves, shows days remaining and updates', async () => {
      const college = await api.raw('POST', '/api/colleges', { studentId, name: 'Preserve Deadline U', state: 'Ohio' });
      assert.equal(college.status, 201, college.text);
      const id = college.body.data.id;
      const created = await api.raw('POST', '/api/applications', { studentId, collegeId: id, deadlineDate: localDate(30) });
      assert.equal(created.status, 201, created.text);
      const first = await api.raw('GET', `/api/deadlines/${id}`);
      assert.equal(first.status, 200, first.text);
      assert.equal(first.body.data.daysRemaining, 30);
      const updated = await api.raw('PATCH', `/api/deadlines/${id}`, { deadlineDate: localDate(45) });
      assert.equal(updated.status, 200, updated.text);
      assert.equal(updated.body.data.daysRemaining, 45);
      const reread = await api.raw('GET', `/api/deadlines/${id}`);
      assert.equal(reread.body.data.daysRemaining, 45);
    });

    await t.test('3.6 property (API, 10 cases): random state inputs store the full name', async () => {
      const entries = Object.entries(STATE_NAMES);
      await property('state normalization via POST /api/colleges', async (rnd, i) => {
        const [code, name] = rnd.pick(entries);
        const input = rnd.padded(rnd.caseVariant(rnd.bool() ? code : name));
        const res = await api.raw('POST', '/api/colleges', { studentId, name: `Preserve State ${i}`, state: input });
        assert.equal(res.status, 201, res.text);
        assert.equal(res.body.data.state, name, JSON.stringify(input));
      }, { runs: 10 });
    });
  } finally {
    await api.stop();
  }
});

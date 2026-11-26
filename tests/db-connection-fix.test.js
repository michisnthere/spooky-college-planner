// Task 3.5 (bugfix spec add-college-db-majors-checklist): env files are loaded by __dirname,
// and the startup log names the database target, TLS mode and result without credentials.
// Ports 3936 to 3938. Env file values are never printed; children print only booleans,
// paths, host/database names and log lines.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');

const ROOT = path.join(__dirname, '..');
const BACKEND = path.join(ROOT, 'backend');
const ENV_JS = path.join(BACKEND, 'config', 'env.js');
const CONNECTION_JS = path.join(BACKEND, 'db', 'connection.js');
const EXPECTED_FILES = [path.join(ROOT, '.env'), path.join(BACKEND, 'config', '.env')].filter((f) => fs.existsSync(f));
const SECRET = 'secretpw';
const USER = 'spookyuser';
const redact = (text) => String(text).replace(/postgres(ql)?:\/\/\S+/gi, '<url>');

const children = [];
test.after(() => { for (const c of children) if (c.exitCode === null) c.kill(); });

function childEnv(extra) {
  const env = {
    ...process.env, RATE_LIMIT_MAX: undefined, RATE_LIMIT_LOOKUP_MAX: undefined,
    RATE_LIMIT_STUDENTS_MAX: undefined, ALLOW_LOCAL_DATABASE_URL: undefined, ...extra,
  };
  for (const key of Object.keys(env)) if (env[key] === undefined) delete env[key];
  return env;
}

// Runs a short Node script and resolves with its exit code and output.
function runNode(code, { cwd = ROOT, env = {}, timeoutMs = 15000 } = {}) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, ['-e', code], { cwd, env: childEnv(env), stdio: ['ignore', 'pipe', 'pipe'] });
    children.push(child);
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d) => { stdout += d; });
    child.stderr.on('data', (d) => { stderr += d; });
    const timer = setTimeout(() => child.kill(), timeoutMs);
    child.on('exit', (exitCode) => { clearTimeout(timer); resolve({ code: exitCode, stdout, stderr }); });
  });
}

// Long-running server; resolves waitFor(pattern) once the pattern shows in its output.
function startServer({ port, cwd = ROOT, args = [path.join(BACKEND, 'server.js')], env }) {
  const child = spawn(process.execPath, args, { cwd, env: childEnv({ PORT: String(port), ...env }), stdio: ['ignore', 'pipe', 'pipe'] });
  children.push(child);
  const out = { child, text: '' };
  child.stdout.on('data', (d) => { out.text += d; });
  child.stderr.on('data', (d) => { out.text += d; });
  out.waitFor = async (pattern, waitMs = 10000) => {
    const limit = Date.now() + waitMs;
    while (!pattern.test(out.text) && child.exitCode === null && Date.now() < limit) {
      await new Promise((r) => setTimeout(r, 50));
    }
    return pattern.test(out.text);
  };
  out.stop = () => { if (child.exitCode === null) child.kill(); };
  return out;
}

const lastJsonLine = (stdout) => JSON.parse(stdout.trim().split(/\r?\n/).pop());

test('1: loadEnv returns the same absolute paths for cwd = root, backend/ and OS temp, and runs once', async () => {
  const code = `
    const { loadEnv } = require(${JSON.stringify(ENV_JS)});
    const first = loadEnv();
    const before = process.env.DATABASE_URL;
    delete process.env.DATABASE_URL;
    const second = loadEnv(); // guard: must not reload the files
    console.log(JSON.stringify({ first, second, reloaded: process.env.DATABASE_URL !== undefined, hadValue: before !== undefined }));
  `;
  const results = {};
  for (const [name, cwd] of [['root', ROOT], ['backend', BACKEND], ['temp', os.tmpdir()]]) {
    const r = await runNode(code, { cwd, env: { DATABASE_URL: undefined } });
    assert.equal(r.code, 0, `cwd ${name}: ${redact(r.stderr)}`);
    results[name] = lastJsonLine(r.stdout);
  }
  for (const [name, r] of Object.entries(results)) {
    assert.ok(r.first.every((p) => path.isAbsolute(p)), `cwd ${name}: a path is not absolute`);
    assert.deepEqual(r.first, EXPECTED_FILES, `cwd ${name}: loaded a different set of files`);
    assert.deepEqual(r.second, r.first, `cwd ${name}: second call returned a different list`);
    assert.equal(r.reloaded, false, `cwd ${name}: second call reloaded the env files`);
    assert.equal(r.hadValue, EXPECTED_FILES.length > 0, `cwd ${name}: DATABASE_URL was not loaded from the env files`);
  }
});

test('2: loadEnv does not override a pre-set DATABASE_URL (dashboard values win)', async () => {
  const preset = `postgresql://preset:${SECRET}@preset.invalid:5432/keep me`;
  const r = await runNode(`
    const before = process.env.DATABASE_URL;
    require(${JSON.stringify(ENV_JS)}).loadEnv();
    console.log(JSON.stringify({ same: process.env.DATABASE_URL === before }));
  `, { cwd: os.tmpdir(), env: { DATABASE_URL: preset } });
  assert.equal(r.code, 0, redact(r.stderr));
  assert.equal(lastJsonLine(r.stdout).same, true);
  // Edge: an empty pre-set value is also kept (dotenv does not override it).
  const empty = await runNode(`
    require(${JSON.stringify(ENV_JS)}).loadEnv();
    console.log(JSON.stringify({ empty: process.env.DATABASE_URL === '' }));
  `, { env: { DATABASE_URL: '' } });
  assert.equal(lastJsonLine(empty.stdout).empty, true);
});

test('3: connection.js required after chdir(os.tmpdir()) still reads the env files before the pool', async () => {
  const r = await runNode(`
    process.chdir(require('os').tmpdir());
    delete process.env.DATABASE_URL;
    const c = require(${JSON.stringify(CONNECTION_JS)});
    console.log(JSON.stringify({ target: c.describeTarget(), poolHasUrl: Boolean(c.pool.options.connectionString) }));
    c.pool.end();
  `, { env: { DATABASE_URL: undefined } });
  assert.equal(r.code, 0, redact(r.stderr));
  const out = lastJsonLine(r.stdout);
  assert.equal(out.target, 'localhost/spooky_planner');
  assert.equal(out.poolHasUrl, true, 'the pool was created before DATABASE_URL was loaded');
});

test('4: loadEnv with neither env file present returns [] and does not throw', async (t) => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'spooky-envjs-'));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const copy = path.join(base, 'backend', 'config', 'env.js');
  fs.mkdirSync(path.dirname(copy), { recursive: true });
  fs.copyFileSync(ENV_JS, copy);
  const r = await runNode(`
    const { loadEnv } = require(${JSON.stringify(copy)});
    console.log(JSON.stringify({ first: loadEnv(), second: loadEnv(), url: process.env.DATABASE_URL === undefined }));
  `, { cwd: base, env: { DATABASE_URL: undefined, NODE_PATH: path.join(ROOT, 'node_modules') } });
  assert.equal(r.code, 0, redact(r.stderr));
  const out = lastJsonLine(r.stdout);
  assert.deepEqual(out.first, []);
  assert.deepEqual(out.second, []);
  assert.equal(out.url, true, 'DATABASE_URL appeared from nowhere');
});

test('5: TLS mode words and credential redaction', async () => {
  const pw = 'p@ss:w%rd';
  const url = `postgresql://${USER}:${encodeURIComponent(pw)}@db.example.com:5432/x`;
  const r = await runNode(`
    const c = require(${JSON.stringify(CONNECTION_JS)});
    const tls = [undefined, '', 'false', 'true', '1', 'require', 'REQUIRE', 'verify', 'nonsense'].map((v) => c.describeTls(v));
    const msg = c.redactCredentials('password authentication failed for user "${USER}" pw ${pw} at ' + process.env.DATABASE_URL);
    console.log(JSON.stringify({ tls, leaked: msg.includes(${JSON.stringify(USER)}) || msg.includes(${JSON.stringify(pw)}) || msg.includes('postgresql://') }));
    c.pool.end();
  `, { env: { DATABASE_URL: url } });
  assert.equal(r.code, 0, redact(r.stderr));
  const out = lastJsonLine(r.stdout);
  assert.deepEqual(out.tls, ['off', 'off', 'off', 'require', 'require', 'require', 'require', 'verify', 'off']);
  assert.equal(out.leaked, false, 'redactCredentials left the user, password or URL in the message');
});

test('6: development server with an unreachable URL logs target, TLS and failure without credentials', async () => {
  const server = startServer({ port: 3936, env: { NODE_ENV: 'development', DATABASE_SSL: undefined, DATABASE_URL: `postgresql://${USER}:${SECRET}@127.0.0.1:1/x` } });
  try {
    assert.ok(await server.waitFor(/Server running on port 3936/), `server did not start: ${redact(server.text.slice(0, 600))}`);
    const text = server.text;
    assert.match(text, /Database: 127\.0\.0\.1\/x \(TLS: off\)/);
    assert.match(text, /Database connection failed/);
    assert.match(text, /Check DATABASE_URL\. Env files loaded: /);
    for (const f of EXPECTED_FILES) assert.ok(text.includes(f), 'the log does not list a loaded env file');
    assert.ok(text.indexOf('Database: 127.0.0.1/x') < text.indexOf('Database connection failed'), 'target must be logged before the result');
    assert.equal(text.includes(SECRET), false, 'password printed');
    assert.equal(text.includes(USER), false, 'user name printed');
    assert.equal(/postgres(ql)?:\/\//.test(text), false, 'URL printed');
    assert.equal(/schema is out of date/.test(text), false, 'schema check must not run after a failed connection');
  } finally { server.stop(); }
});

test('7: node server.js from backend/ with no DATABASE_URL connects, and the schema warning matches the live schema', async () => {
  const schema = await runNode(`
    const c = require(${JSON.stringify(CONNECTION_JS)});
    c.checkSchema().then((p) => { console.log(JSON.stringify({ outdated: p.length > 0 })); return c.pool.end(); });
  `, { env: { DATABASE_URL: undefined } });
  assert.equal(schema.code, 0, redact(schema.stderr));
  const { outdated } = lastJsonLine(schema.stdout);

  const server = startServer({ port: 3937, cwd: BACKEND, args: ['server.js'], env: { NODE_ENV: 'development', DATABASE_URL: undefined } });
  try {
    assert.ok(await server.waitFor(/Server running on port 3937/), `server did not start: ${redact(server.text.slice(0, 600))}`);
    assert.match(server.text, /Database: localhost\/spooky_planner \(TLS: off\)/);
    assert.match(server.text, /Database connection successful/);
    assert.equal(/Database schema is out of date\. Run npm run db:migrate\./.test(server.text), outdated,
      `schema warning ${outdated ? 'missing' : 'shown'} although the schema is ${outdated ? 'out of date' : 'current'}`);
    assert.equal((await fetch('http://127.0.0.1:3937/api/health')).status, 200);
  } finally { server.stop(); }
});

test('8: production keeps running when only the schema is out of date (exit stays tied to URL and connection)', async () => {
  const server = startServer({ port: 3938, env: { NODE_ENV: 'production', ORIGIN_SECRET: 'test-origin-secret-for-automated-tests-0001', ALLOW_LOCAL_DATABASE_URL: 'true', DATABASE_SSL: 'false', DATABASE_URL: undefined } });
  try {
    assert.ok(await server.waitFor(/Server running on port 3938/), `server did not start: ${redact(server.text.slice(0, 600))}`);
    await new Promise((r) => setTimeout(r, 300));
    assert.equal(server.child.exitCode, null, 'production server exited');
    assert.equal((await fetch('http://127.0.0.1:3938/api/health')).status, 200);
  } finally { server.stop(); }
});

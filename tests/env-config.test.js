// Follow-up item 3: env files agree on the database password, the committed template holds only a
// placeholder, and the DB scripts never print the password. No assertion message includes the password.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { Pool } = require('pg');

const ROOT = path.join(__dirname, '..');
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');
const urlOf = (f) => /^\s*DATABASE_URL\s*=\s*(\S+)/m.exec(read(f))[1];
const pwOf = (f) => { const u = new URL(urlOf(f)); return u.password; };

test('root .env and backend/config/.env hold the same password (compared, never printed)', () => {
  assert.ok(pwOf('.env').length > 0);
  assert.equal(pwOf('.env') === pwOf('backend/config/.env'), true, 'passwords differ');
});
test('.env.example holds a placeholder, not the real password', () => {
  const example = pwOf('backend/config/.env.example');
  assert.equal(example === pwOf('.env'), false, 'example contains the real password');
  assert.match(example, /^(your_password|password|changeme|<.*>)$/i);
});
test('every env file keeps host, port and database name', () => {
  for (const f of ['.env', 'backend/config/.env', 'backend/config/.env.example']) {
    const u = new URL(urlOf(f));
    assert.equal(u.hostname, 'localhost', f);
    assert.equal(u.port, '5432', f);
    assert.equal(u.pathname, '/spooky_planner', f);
  }
});
test('both real env files connect to the database', async () => {
  for (const f of ['.env', 'backend/config/.env']) {
    const pool = new Pool({ connectionString: urlOf(f), connectionTimeoutMillis: 3000 });
    try { await pool.query('SELECT 1'); } catch { assert.fail(`${f} could not connect`); } finally { await pool.end(); }
  }
});
test('testConnection.js prints host and database name, and never the password', () => {
  const out = execFileSync(process.execPath, ['backend/db/testConnection.js'], { cwd: ROOT, encoding: 'utf8' });
  assert.match(out, /localhost\/spooky_planner/);
  assert.equal(out.includes(pwOf('.env')), false, 'output contains the password');
  assert.equal(out.includes('postgresql://'), false, 'output prints the connection URL');
});
test('connection.js describeTarget handles a missing or malformed URL without throwing', () => {
  const saved = process.env.DATABASE_URL;
  const { describeTarget } = require('../backend/db/connection');
  try {
    delete process.env.DATABASE_URL;
    assert.match(describeTarget(), /not set/);
    process.env.DATABASE_URL = 'not a url';
    assert.match(describeTarget(), /invalid/);
    process.env.DATABASE_URL = 'postgresql://u:secretpw@h:1/db';
    assert.equal(describeTarget(), 'h/db');
  } finally {
    process.env.DATABASE_URL = saved;
    require('../backend/db/connection').pool.end();
  }
});

// ---- Task 3.16: DEPLOY.md manual Render steps and .env.example setups ----
const section = (doc, heading) => {
  const start = doc.indexOf(`## ${heading}`);
  if (start === -1) return null;
  const next = doc.indexOf('\n## ', start + 3);
  return doc.slice(start, next === -1 ? undefined : next);
};
const MANUAL = 'Fix the ECONNREFUSED error on Render (manual steps)';

test('DEPLOY.md has the manual Render section, marked as user steps the agent does not perform', () => {
  const s = section(read('DEPLOY.md'), MANUAL);
  assert.ok(s, `missing section "${MANUAL}"`);
  assert.match(s, /manual steps for you/i);
  assert.match(s, /Render account/);
  assert.match(s, /agent does not perform them/);
});

test('manual section lists steps 1 to 8 in order with the required checks', () => {
  const s = section(read('DEPLOY.md'), MANUAL);
  const nums = [...s.matchAll(/^(\d+)\. /gm)].map((m) => Number(m[1]));
  assert.deepEqual(nums, [1, 2, 3, 4, 5, 6, 7, 8]);
  // Step 2 is the Environment-tab host check
  const step2 = /^2\. (.*)$/m.exec(s)[1];
  assert.match(step2, /Environment/);
  assert.match(step2, /DATABASE_URL` host/);
  for (const h of ['`localhost`', '`127.0.0.1`', '`::1`']) assert.ok(step2.includes(h), `step 2 does not name ${h}`);
  for (const word of ['NODE_ENV=production', 'DATABASE_SSL=false', '/api/ready', 'npm run db:migrate', 'DATABASE_SSL=true',
    'Deploy latest commit', 'git log -1 --format=%h', 'Database connection successful', 'Remove-Item Env:DATABASE_URL, Env:DATABASE_SSL']) {
    assert.ok(s.includes(word), `manual section does not mention "${word}"`);
  }
});

test('edge: the migration step comes before the redeploy, and init comes before migrate', () => {
  const s = section(read('DEPLOY.md'), MANUAL);
  assert.ok(s.indexOf('npm run db:init') < s.indexOf('npm run db:migrate', s.indexOf('npm run db:init')));
  assert.ok(s.lastIndexOf('npm run db:migrate') < s.indexOf('Deploy latest commit'), 'migrate must come before the redeploy');
  const s4 = section(read('DEPLOY.md'), '4. ');
  assert.ok(s4.indexOf('npm run db:init') < s4.indexOf('npm run db:migrate'), 'section 4 runs init then migrate');
});

test('DEPLOY.md: health check is /api/ready, section 3 notes, section 5 checks, local Render section', () => {
  const doc = read('DEPLOY.md');
  assert.match(section(doc, '2. '), /health check path `\/api\/ready`/);
  const s3 = section(doc, '3. ');
  assert.match(s3, /refuses to start when it is unset or points at `localhost`, `127\.0\.0\.1` or `::1`/);
  assert.match(s3, /`ALLOW_LOCAL_DATABASE_URL` \| \(never set on Render; tests only\)/);
  const s5 = section(doc, '5. ');
  for (const w of ['/api/health', '"status": "Server is running"', '"environment": "production"', '/api/ready', '"database": "ok"', 'last log line']) {
    assert.ok(s5.includes(w), `section 5 does not mention ${w}`);
  }
  const local = section(doc, 'Local development against the Render database');
  assert.ok(local, 'missing local Render section');
  assert.match(local, /External Database URL/);
  assert.match(local, /DATABASE_SSL=true/);
  assert.match(local, /restore the localhost URL/);
});

test('smoke test has no acceptance rate and covers majors and the checklist', () => {
  const smoke = section(read('DEPLOY.md'), '6. ');
  assert.equal(/acceptance/i.test(smoke), false, 'smoke test still mentions acceptance rate');
  assert.match(smoke, /fills in location and state/);
  assert.match(smoke, /Add two majors, reload, open the detail view and see both majors/);
  assert.match(smoke, /checklist item below the status buttons, check it, reload, and see it still checked/);
});

test('edge: DEPLOY.md holds no connection string with credentials', () => {
  const doc = read('DEPLOY.md');
  assert.equal(/postgres(ql)?:\/\/[^\s<]+:(?!<)[^@\s]+@/.test(doc), false, 'DEPLOY.md contains a credentialed URL');
  assert.equal(doc.includes(pwOf('.env')), false, 'DEPLOY.md contains the real password');
});

test('.env.example documents both setups and the production refusal', () => {
  const ex = read('backend/config/.env.example');
  assert.match(ex, /^DATABASE_SSL=false$/m);
  assert.match(ex, /^# DATABASE_SSL=true$/m);
  assert.match(ex, /External Database URL/);
  assert.match(ex, /Production refuses to start when DATABASE_URL is unset or points at localhost/);
});

test('edge: ALLOW_LOCAL_DATABASE_URL is documented as tests only and only appears commented out', () => {
  const lines = read('backend/config/.env.example').split(/\r?\n/);
  const hits = lines.filter((l) => l.includes('ALLOW_LOCAL_DATABASE_URL'));
  assert.ok(hits.length >= 1, 'ALLOW_LOCAL_DATABASE_URL not documented');
  assert.ok(hits.every((l) => /^\s*#/.test(l)), 'ALLOW_LOCAL_DATABASE_URL is active');
  assert.match(read('backend/config/.env.example'), /Tests only/);
});

test('edge: .env.example holds no real password anywhere, and every active URL is the local placeholder', () => {
  const ex = read('backend/config/.env.example');
  assert.equal(ex.includes(pwOf('.env')), false, 'example contains the real password');
  const active = ex.split(/\r?\n/).filter((l) => /^\s*DATABASE_URL\s*=/.test(l));
  assert.equal(active.length, 1, 'exactly one active DATABASE_URL');
  assert.equal(new URL(active[0].split('=')[1].trim()).password, 'your_password');
  for (const m of ex.matchAll(/postgres(ql)?:\/\/[^\s]+/g)) {
    assert.ok(new URL(m[0]).password === 'your_password', 'a URL in the example carries a non-placeholder password');
  }
});

test('package.json has db:init and db:migrate scripts', () => {
  const pkg = JSON.parse(read('package.json'));
  assert.equal(pkg.scripts['db:migrate'], 'node backend/db/migrate-majors-checklist.js');
  assert.equal(pkg.scripts['db:init'], 'node backend/db/init.js');
  assert.ok(fs.existsSync(path.join(ROOT, 'backend/db/migrate-majors-checklist.js')));
});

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

// ---- DEPLOY.md Vercel and Neon steps (vercel-clerk-accounts task 5.1; replaces the task 3.16 Render checks) ----
const section = (doc, heading) => {
  const start = doc.indexOf(`## ${heading}`);
  if (start === -1) return null;
  const next = doc.indexOf('\n## ', start + 3);
  return doc.slice(start, next === -1 ? undefined : next);
};

test('DEPLOY.md copy section: pg_dump from the Render External URL, pg_restore into Neon, four row counts', () => {
  const s = section(read('DEPLOY.md'), '2. ');
  assert.ok(s, 'missing section 2');
  assert.match(s, /External Database URL/);
  assert.match(s, /pg_dump --no-owner --no-privileges -Fc /);
  assert.match(s, /pg_restore --no-owner --no-privileges /);
  assert.match(s, /DATABASE_URL_UNPOOLED/);
  for (const t of ['students', 'colleges', 'applications', 'college_checklist_items']) {
    assert.match(s, new RegExp(`count\\(\\*\\) FROM ${t}\\b`), `row count query misses ${t}`);
  }
  assert.match(s, /onrender\.com/);
  assert.match(s, /do not carry over/);
});

test('DEPLOY.md retire section requires both the Render web service and the database', () => {
  const s = section(read('DEPLOY.md'), '8. ');
  assert.ok(s, 'missing section 8');
  assert.match(s, /Delete Web Service/);
  assert.match(s, /Delete Database/);
  assert.match(s, /only when both/);
  assert.match(s, /Deleting only one of them does not count/);
  assert.ok(s.indexOf('smoke test') < s.indexOf('Delete Web Service'), 'retirement must follow the smoke test');
});

test('edge: copy comes before init, init comes before migrate, and the restored order runs the dedupe first', () => {
  const doc = read('DEPLOY.md');
  assert.ok(doc.indexOf('## 2. ') < doc.indexOf('## 3. ') && doc.indexOf('## 3. ') < doc.indexOf('## 5. '),
    'copy, then migrate, then create the project');
  const s3 = section(doc, '3. ');
  assert.ok(s3.indexOf('npm run db:init') < s3.indexOf('npm run db:migrate'), 'new install runs init then migrate');
  const restored = s3.slice(s3.indexOf('Database restored from Render'));
  assert.ok(restored.indexOf('migrate-unique-application.js') < restored.indexOf('npm run db:init'),
    'restored database removes duplicates before init adds the unique index');
  for (const c of ['npm run db:migrate:rate-limit', 'node backend/db/migrate-full-state-names.js', 'node backend/db/migrate-unique-application.js']) {
    assert.ok(s3.includes(c), `section 3 does not run ${c}`);
  }
});

test('DEPLOY.md: env table, Clerk marked Stage 2, deploy checks, local development', () => {
  const doc = read('DEPLOY.md');
  const s4 = section(doc, '4. ');
  for (const v of ['DATABASE_URL', 'DATABASE_URL_UNPOOLED', 'PG_POOL_MAX', 'NODE_ENV']) {
    assert.match(s4, new RegExp(`^\\| \`${v}\` \\|.*\\| 1 \\|$`, 'm'), `${v} is not a Stage 1 table row`);
  }
  for (const v of ['CLERK_SECRET_KEY', 'CLERK_PUBLISHABLE_KEY']) {
    assert.match(s4, new RegExp(`^\\| \`${v}\` \\|.*\\| 2 \\|$`, 'm'), `${v} is not marked Stage 2`);
  }
  assert.match(s4, /`ALLOW_LOCAL_DATABASE_URL` \| Tests only/);
  const s6 = section(doc, '6. ');
  for (const w of ['/api/health', '"status": "Server is running"', '"environment": "production"', '/api/ready', '"database": "ok"',
    'CONFIG_ERROR', 'api/index.js', 'sync-vercel-headers.js --check']) {
    assert.ok(s6.includes(w), `section 6 does not mention ${w}`);
  }
  const local = section(doc, 'Local development');
  assert.ok(local, 'missing local development section');
  assert.match(local, /npm run dev/);
  assert.match(local, /DATABASE_SSL=false/);
});

test('smoke test has no acceptance rate and covers majors and the checklist', () => {
  const smoke = section(read('DEPLOY.md'), '7. ');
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

// vercel-clerk-accounts task 5.2: Setup 2 is a Neon branch instead of the Render External Database URL.
test('.env.example documents both setups and the production refusal', () => {
  const ex = read('backend/config/.env.example');
  assert.match(ex, /^DATABASE_SSL=false$/m);
  assert.match(ex, /Setup 2, local development against a Neon branch/);
  assert.match(ex, /^# DATABASE_URL=<pooled URL of your Neon branch>$/m);
  assert.match(ex, /Production refuses to start when DATABASE_URL is unset or points at localhost/);
  // The origin-secret variable is covered by tests/vercel-config.test.js, which scans backend/.
  assert.equal(/Render|render\.yaml|onrender\.com/.test(ex), false, '.env.example still mentions Render');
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

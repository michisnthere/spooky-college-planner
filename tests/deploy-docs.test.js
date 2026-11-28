// vercel-clerk-accounts task 5.3: documentation checks for DEPLOY.md and the rest of the repository.
// Requirements 3.6, 3.7, 3.8, 3.9, 4.2, 4.5. Complements tests/env-config.test.js and tests/deploy-config.test.js,
// which check the wording of sections 2, 3, 7 and 8; this file checks where things are allowed to appear.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const ROOT = path.join(__dirname, '..');
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');
const DOC = read('DEPLOY.md');

// Built from parts so this file never contains the literal strings it searches for.
const RENDER_HOST = ['onrender', 'com'].join('.');
const RENDER_YAML = ['render', 'yaml'].join('.');
const ORIGIN_VAR = ['ORIGIN', 'SECRET'].join('_');

// Splits DEPLOY.md into its "## " sections: [{ heading, body }].
const sections = (doc) => doc.split(/\n(?=## )/).map((body) => ({ heading: body.split('\n')[0], body }));
const sectionByNumber = (n) => sections(DOC).find((s) => s.heading.startsWith(`## ${n}. `));

// Parts of DEPLOY.md that describe moving off Render and may name the old host.
const MIGRATION_HEADINGS = [/^## 2\. Copy the Render data/, /^## 8\. Retire Render/];
const isMigrationText = (heading, line) =>
  MIGRATION_HEADINGS.some((re) => re.test(heading)) ||
  (heading === '## Before you start' && line.startsWith('- If you are moving an existing Render deploy'));

// Tracked files (plus new untracked, non-ignored ones) that still exist on disk.
const repoFiles = () => {
  const out = execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard', '-z'], { cwd: ROOT, encoding: 'utf8' });
  return [...new Set(out.split('\0').filter(Boolean))]
    .filter((f) => !f.split('/').includes('node_modules'))
    .filter((f) => fs.existsSync(path.join(ROOT, f)) && fs.statSync(path.join(ROOT, f)).isFile());
};
const readText = (f) => {
  const buf = fs.readFileSync(path.join(ROOT, f));
  return buf.includes(0) ? null : buf.toString('utf8'); // a NUL byte means binary: skip it
};

// Files allowed to name the Render host. Each entry says why.
const HOST_ALLOWLIST = new Map([
  ['DEPLOY.md', 'migration sections only; checked line by line in its own test'],
  ['tests/csp-directives.test.js', 'asserts the generated vercel.json does not name the host'],
  ['tests/vercel-config.test.js', 'asserts vercel.json and the pages do not name the host'],
  ['tests/env-config.test.js', 'asserts DEPLOY.md section 2 names the old address and .env.example does not'],
  ['tasks.md', 'historical task record of the earlier Render deploy, not a deployment target'],
  ['TASK_1_SETUP.md', 'historical setup record'],
  ['tasks.before-rebuild.md', 'historical task record'],
]);
const isAllowedHostFile = (f) => HOST_ALLOWLIST.has(f) || f.startsWith('.kiro/specs/'); // specs are records of past work

test('DEPLOY.md uses DATABASE_URL_UNPOOLED for the restore, the migrations and the env table, never the pooled URL (Req 3.6)', () => {
  const s2 = sectionByNumber(2).body;
  const restore = s2.split('\n').find((l) => l.trim().startsWith('pg_restore '));
  assert.ok(restore, 'section 2 has no pg_restore command');
  assert.match(restore, /-d "\$env:DATABASE_URL_UNPOOLED"/, 'pg_restore must target the unpooled URL');
  assert.ok(s2.indexOf('pg_dump ') < s2.indexOf('pg_restore '), 'dump must come before restore');
  assert.match(sectionByNumber(3).body, /connects through `DATABASE_URL_UNPOOLED`, never through the pooled URL/);
  assert.match(sectionByNumber(4).body, /^\| `DATABASE_URL_UNPOOLED` \|/m, 'env table lacks DATABASE_URL_UNPOOLED');
});

test('the row-count comparison names all four tables in the query and in the success message (Req 3.7)', () => {
  const s2 = sectionByNumber(2).body;
  const query = /\$counts = "([^"]+)"/.exec(s2);
  assert.ok(query, 'section 2 has no $counts query');
  const tables = ['students', 'colleges', 'applications', 'college_checklist_items'];
  for (const t of tables) {
    assert.match(query[1], new RegExp(`FROM ${t}\\b`), `count query misses ${t}`);
    assert.match(s2, new RegExp(`Row counts match for[^"]*\\b${t}\\b`), `success message misses ${t}`);
  }
  assert.match(s2, /psql -At -d "\$env:RENDER_DB_URL" -c \$counts/, 'counts are not read from Render');
  assert.match(s2, /psql -At -d "\$env:DATABASE_URL_UNPOOLED" -c \$counts/, 'counts are not read from Neon');
  assert.match(s2, /Compare-Object \$render \$neon/);
});

test('the old Render address note is in section 2, and the host appears only in the migration parts of DEPLOY.md', () => {
  const s2 = sectionByNumber(2).body;
  assert.ok(s2.includes(`\`${RENDER_HOST}\``), 'section 2 lacks the note about the old address');
  assert.match(s2, /localStorage belongs to one domain/);
  const stray = [];
  for (const { heading, body } of sections(DOC)) {
    for (const line of body.split('\n')) {
      if (line.toLowerCase().includes(RENDER_HOST) && !isMigrationText(heading, line)) stray.push(`${heading}: ${line.trim()}`);
    }
  }
  assert.deepEqual(stray, [], 'Render host named outside the migration sections');
});

test('the smoke test exists, runs on production and a preview, and gates the Render retirement', () => {
  const s7 = sectionByNumber(7);
  assert.ok(s7 && /smoke test/i.test(s7.heading), 'section 7 is not the smoke test');
  assert.ok((s7.body.match(/^- \[ \] /gm) || []).length >= 10, 'smoke test has fewer than 10 checks');
  assert.match(s7.body, /preview deployment URL/);
  assert.match(sectionByNumber(6).body, /Run the smoke test below/);
  assert.match(sectionByNumber(8).body, /only after the smoke test passes and the row counts matched/);
});

test('Render retirement names both the web service and the database, and counts only both (Req 3.8, 3.9)', () => {
  const s8 = sectionByNumber(8).body;
  assert.match(s8, /web service `spooky-college-planner`[^\n]*Delete Web Service/);
  assert.match(s8, /database `spooky-planner-db`[^\n]*Delete Database/);
  assert.match(s8, /lists neither `spooky-college-planner` nor `spooky-planner-db`/);
  assert.match(s8, /both the Render web service and the Render database are deleted/);
});

test('DEPLOY.md does not mention render.yaml or the origin secret (Req 4.2, 4.5)', () => {
  assert.equal(DOC.toLowerCase().includes(RENDER_YAML), false, `DEPLOY.md mentions ${RENDER_YAML}`);
  assert.equal(DOC.includes(ORIGIN_VAR), false, `DEPLOY.md mentions ${ORIGIN_VAR}`);
  assert.equal(/origin[- ]secret/i.test(DOC), false, 'DEPLOY.md mentions the origin-secret middleware');
  assert.equal(/proxy route|rewrites? to (the )?Render/i.test(DOC), false, 'DEPLOY.md describes the old proxy');
});

test('no other repository file names the Render host as a deployment target (Req 4.5)', () => {
  const files = repoFiles();
  assert.ok(files.includes('DEPLOY.md') && files.includes('tests/deploy-docs.test.js'), 'file listing is incomplete');
  const hits = files.filter((f) => !isAllowedHostFile(f)).filter((f) => {
    const text = readText(f);
    return text !== null && text.toLowerCase().includes(RENDER_HOST);
  });
  assert.deepEqual(hits, [], 'files outside the allowlist name the Render host');
});

test('edge: the allowlist stays narrow: every entry exists or is a known optional record, and none is code', () => {
  const optionalRecords = new Set(['TASK_1_SETUP.md', 'tasks.before-rebuild.md']);
  for (const f of HOST_ALLOWLIST.keys()) {
    assert.ok(fs.existsSync(path.join(ROOT, f)) || optionalRecords.has(f), `allowlisted file ${f} does not exist`);
    assert.ok(f.endsWith('.md') || f.startsWith('tests/'), `${f} is code outside tests and must not be allowlisted`);
  }
  for (const f of repoFiles().filter((x) => x.startsWith('backend/') || x.startsWith('public/') || x === 'vercel.json' || x === 'index.js')) {
    const text = readText(f);
    if (text !== null) assert.equal(text.toLowerCase().includes(RENDER_HOST), false, `${f} names the Render host`);
  }
});

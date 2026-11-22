// tests/migrate-majors-checklist.test.js
// Task 3.7: backend/db/migrate-majors-checklist.js against throwaway schemas test_migrate_<random>.
// The script is spawned with DATABASE_URL carrying options=-c search_path=<schema>, so the real
// tables in public are never touched. Every schema is dropped in after().
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');

const ROOT = path.join(__dirname, '..');
require(path.join(ROOT, 'backend', 'config', 'env')).loadEnv();
const { Pool } = require('pg');
const { parseSslOption } = require(path.join(ROOT, 'backend', 'db', 'connection'));

const SCRIPT = path.join(ROOT, 'backend', 'db', 'migrate-majors-checklist.js');
const BASE_URL = process.env.DATABASE_URL;
const newSchema = () => `test_migrate_${crypto.randomBytes(5).toString('hex')}`;
const schemas = [];
const pools = [];

const urlFor = (schema) => {
  const sep = BASE_URL.includes('?') ? '&' : '?';
  return `${BASE_URL}${sep}options=${encodeURIComponent(`-c search_path=${schema}`)}`;
};

const poolFor = (schema) => {
  const pool = new Pool({ connectionString: urlFor(schema), ssl: parseSslOption(), max: 2 });
  pools.push(pool);
  return pool;
};

const admin = new Pool({ connectionString: BASE_URL, ssl: parseSslOption(), max: 2 });

// Creates a schema with the pre-migration tables (colleges still has acceptance_rate, no majors).
const createOldSchema = async (withTables = true) => {
  const schema = newSchema();
  schemas.push(schema);
  await admin.query(`CREATE SCHEMA ${schema}`);
  const db = poolFor(schema);
  if (withTables) {
    await db.query(`
      CREATE TABLE colleges (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        student_id VARCHAR(255),
        name VARCHAR(255) NOT NULL,
        state VARCHAR(50),
        location VARCHAR(255),
        acceptance_rate DECIMAL(5, 2),
        scorecard_id VARCHAR(50),
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      )`);
    await db.query(`
      CREATE TABLE applications (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        student_id VARCHAR(255),
        college_id UUID NOT NULL REFERENCES colleges(id) ON DELETE CASCADE,
        status VARCHAR(50) DEFAULT 'pending',
        deadline_date DATE
      )`);
  }
  return { schema, db };
};

const runMigration = (schema, args = []) => {
  const result = spawnSync(process.execPath, [SCRIPT, ...args], {
    cwd: ROOT,
    env: { ...process.env, DATABASE_URL: urlFor(schema) },
    encoding: 'utf8',
    timeout: 30000,
  });
  return { code: result.status, out: `${result.stdout}${result.stderr}` };
};

const columnsOf = async (db, table) => (await db.query(
  `SELECT column_name, data_type, is_nullable, column_default FROM information_schema.columns
   WHERE table_schema = current_schema() AND table_name = $1 ORDER BY column_name`, [table]
)).rows;

const snapshot = async (db) => (await db.query(
  `SELECT id, student_id, name, state, location, scorecard_id, created_at
   FROM colleges ORDER BY name`
)).rows;

const backupPath = (out) => (out.match(/acceptance rates saved to: (.+\.json)/) || [])[1];

// Main schema: three colleges, one with a rate, one with an application.
let main;
let before;

test.before(async () => {
  main = await createOldSchema();
  await main.db.query(
    `INSERT INTO colleges (student_id, name, state, location, acceptance_rate, scorecard_id) VALUES
     ('s1', 'Harvard University', 'Massachusetts', 'Cambridge', 3.45, '166027'),
     ('s1', 'Boston College', 'Massachusetts', NULL, NULL, NULL),
     ('s2', 'Ohio State', NULL, 'Columbus', NULL, '204796')`
  );
  await main.db.query(
    "INSERT INTO applications (student_id, college_id, deadline_date) SELECT 's1', id, '2030-01-01' FROM colleges WHERE name = 'Boston College'"
  );
  before = await snapshot(main.db);
});

test.after(async () => {
  for (const pool of pools) await pool.end().catch(() => {});
  for (const schema of schemas) await admin.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`).catch(() => {});
  await admin.end();
});

test('--report prints the state and changes nothing', async () => {
  const columnsBefore = await columnsOf(main.db, 'colleges');
  const { code, out } = runMigration(main.schema, ['--report']);
  assert.equal(code, 0, out);
  assert.match(out, /colleges rows before: 3/);
  assert.match(out, /colleges\.majors: missing/);
  assert.match(out, /college_checklist_items: missing/);
  assert.match(out, /acceptance_rate: present \(1 rows with a rate\)/);
  assert.equal(backupPath(out), undefined, 'report mode writes no backup');
  assert.deepEqual(await columnsOf(main.db, 'colleges'), columnsBefore);
  assert.deepEqual(await snapshot(main.db), before);
  const checklist = await main.db.query("SELECT to_regclass('college_checklist_items') AS t");
  assert.equal(checklist.rows[0].t, null);
});

let firstBackup;
test('migration drops acceptance_rate, adds empty majors and keeps every other value', async () => {
  const { code, out } = runMigration(main.schema);
  assert.equal(code, 0, out);
  assert.match(out, /colleges rows after: 3/);
  assert.doesNotMatch(out, /postgres(ql)?:\/\//, 'no URL in the output');
  firstBackup = backupPath(out);
  const names = (await columnsOf(main.db, 'colleges')).map((c) => c.column_name);
  assert.ok(!names.includes('acceptance_rate'));
  assert.ok(names.includes('majors'));
  const majors = await main.db.query('SELECT majors FROM colleges');
  assert.equal(majors.rows.length, 3);
  for (const row of majors.rows) assert.deepEqual(row.majors, []);
  assert.deepEqual(await snapshot(main.db), before);
  const apps = await main.db.query('SELECT COUNT(*)::int AS n FROM applications');
  assert.equal(apps.rows[0].n, 1);
  const majorsCol = (await columnsOf(main.db, 'colleges')).find((c) => c.column_name === 'majors');
  assert.equal(majorsCol.data_type, 'ARRAY');
  assert.equal(majorsCol.is_nullable, 'NO');
});

test('backup JSON holds only the rows with a rate, with id, name and rate', async () => {
  assert.ok(firstBackup, 'a backup path was printed');
  const rows = JSON.parse(fs.readFileSync(firstBackup, 'utf8'));
  fs.unlinkSync(firstBackup);
  const harvard = before.find((r) => r.name === 'Harvard University');
  assert.deepEqual(rows, [{ id: harvard.id, name: 'Harvard University', acceptance_rate: '3.45' }]);
});

test('checklist table has the cascading foreign key, rejects blank text and is indexed', async () => {
  const fk = await main.db.query(
    `SELECT confdeltype, confrelid::regclass::text AS ref FROM pg_constraint
     WHERE conrelid = 'college_checklist_items'::regclass AND contype = 'f'`
  );
  assert.equal(fk.rows.length, 1);
  assert.equal(fk.rows[0].confdeltype, 'c', 'ON DELETE CASCADE');
  assert.equal(fk.rows[0].ref, 'colleges');
  const index = await main.db.query(
    "SELECT 1 FROM pg_indexes WHERE schemaname = current_schema() AND indexname = 'idx_checklist_college_id'"
  );
  assert.equal(index.rows.length, 1);

  const college = before.find((r) => r.name === 'Ohio State');
  const item = await main.db.query(
    "INSERT INTO college_checklist_items (college_id, text) VALUES ($1, 'Why us essay') RETURNING done",
    [college.id]
  );
  assert.equal(item.rows[0].done, false);
  for (const blank of ['', '   ']) {
    await assert.rejects(
      main.db.query('INSERT INTO college_checklist_items (college_id, text) VALUES ($1, $2)', [college.id, blank]),
      (err) => err.code === '23514'
    );
  }
  await assert.rejects(
    main.db.query('INSERT INTO college_checklist_items (college_id, text) VALUES ($1, $2)', [college.id, 'x'.repeat(201)]),
    (err) => err.code === '22001'
  );
  await main.db.query('INSERT INTO college_checklist_items (college_id, text) VALUES ($1, $2)', [college.id, 'x'.repeat(200)]);
  await main.db.query('DELETE FROM colleges WHERE id = $1', [college.id]);
  const left = await main.db.query('SELECT COUNT(*)::int AS n FROM college_checklist_items WHERE college_id = $1', [college.id]);
  assert.equal(left.rows[0].n, 0);
  // Put the college back so later tests compare against the same data.
  await main.db.query(
    'INSERT INTO colleges (id, student_id, name, state, location, scorecard_id, created_at) VALUES ($1, $2, $3, $4, $5, $6, $7)',
    [college.id, college.student_id, college.name, college.state, college.location, college.scorecard_id, college.created_at]
  );
});

test('a second run succeeds, writes no backup and changes nothing', async () => {
  const columnsBefore = await columnsOf(main.db, 'colleges');
  const checklistBefore = await columnsOf(main.db, 'college_checklist_items');
  const { code, out } = runMigration(main.schema);
  assert.equal(code, 0, out);
  assert.match(out, /acceptance_rate: already dropped/);
  assert.equal(backupPath(out), undefined);
  assert.deepEqual(await columnsOf(main.db, 'colleges'), columnsBefore);
  assert.deepEqual(await columnsOf(main.db, 'college_checklist_items'), checklistBefore);
  assert.deepEqual(await snapshot(main.db), before);
});

test('edge: an empty colleges table migrates with no backup file', async () => {
  const { schema, db } = await createOldSchema();
  const { code, out } = runMigration(schema);
  assert.equal(code, 0, out);
  assert.match(out, /colleges rows after: 0/);
  assert.equal(backupPath(out), undefined);
  const names = (await columnsOf(db, 'colleges')).map((c) => c.column_name);
  assert.ok(names.includes('majors') && !names.includes('acceptance_rate'));
});

test('edge: a schema without a colleges table fails with exit code 1 and creates nothing', async () => {
  const { schema, db } = await createOldSchema(false);
  const { code, out } = runMigration(schema);
  assert.equal(code, 1);
  assert.match(out, /colleges table not found/);
  const tables = await db.query(
    'SELECT COUNT(*)::int AS n FROM information_schema.tables WHERE table_schema = current_schema()'
  );
  assert.equal(tables.rows[0].n, 0);
});

test('a fresh schema.sql database matches a migrated one', async () => {
  const { schema, db } = await createOldSchema(false);
  await db.query(fs.readFileSync(path.join(ROOT, 'backend', 'db', 'schema.sql'), 'utf8'));
  assert.deepEqual(await columnsOf(db, 'colleges'), await columnsOf(main.db, 'colleges'));
  assert.deepEqual(
    await columnsOf(db, 'college_checklist_items'),
    await columnsOf(main.db, 'college_checklist_items')
  );
  const { code, out } = runMigration(schema);
  assert.equal(code, 0, out);
  assert.match(out, /acceptance_rate: already dropped/);
});

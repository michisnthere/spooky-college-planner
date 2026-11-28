// tests/migrate-rate-limit.test.js
// Task 4.1: rate_limit_hits in schema.sql and backend/db/migrate-rate-limit.js (Requirement 5.1).
// Runs against throwaway schemas test_ratelimit_<random> via options=-c search_path=<schema>, so the
// real tables in public are never touched. Every schema is dropped in after().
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

const SCRIPT = path.join(ROOT, 'backend', 'db', 'migrate-rate-limit.js');
const CONNECTION_JS = path.join(ROOT, 'backend', 'db', 'connection.js');
const BASE_URL = process.env.DATABASE_URL;
const schemas = [];
const pools = [];

const urlFor = (schema) => {
  const sep = BASE_URL.includes('?') ? '&' : '?';
  return `${BASE_URL}${sep}options=${encodeURIComponent(`-c search_path=${schema}`)}`;
};

const admin = new Pool({ connectionString: BASE_URL, ssl: parseSslOption(), max: 2 });

const createSchema = async () => {
  const schema = `test_ratelimit_${crypto.randomBytes(5).toString('hex')}`;
  schemas.push(schema);
  await admin.query(`CREATE SCHEMA ${schema}`);
  const db = new Pool({ connectionString: urlFor(schema), ssl: parseSslOption(), max: 2 });
  pools.push(db);
  return { schema, db };
};

// Both URL variables point at the throwaway schema, so a DATABASE_URL_UNPOOLED in .env is never used.
const spawnWith = (args, schema, extraEnv = {}) => {
  const url = urlFor(schema);
  const result = spawnSync(process.execPath, args, {
    cwd: ROOT,
    env: { ...process.env, DATABASE_URL: url, DATABASE_URL_UNPOOLED: url, VERCEL: '', ...extraEnv },
    encoding: 'utf8',
    timeout: 30000,
  });
  return { code: result.status, out: `${result.stdout}${result.stderr}` };
};
const runMigration = (schema, args = []) => spawnWith([SCRIPT, ...args], schema);

const columnsOf = async (db) => (await db.query(
  `SELECT column_name, data_type, is_nullable, column_default, character_maximum_length
   FROM information_schema.columns
   WHERE table_schema = current_schema() AND table_name = 'rate_limit_hits' ORDER BY column_name`
)).rows;

const primaryKeyOf = async (db) => (await db.query(
  `SELECT a.attname FROM pg_index i
   JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = ANY(i.indkey)
   WHERE i.indrelid = 'rate_limit_hits'::regclass AND i.indisprimary ORDER BY a.attname`
)).rows.map((r) => r.attname);

const indexDef = async (db) => (await db.query(
  "SELECT indexdef FROM pg_indexes WHERE schemaname = current_schema() AND indexname = 'idx_rate_limit_hits_window'"
)).rows.map((r) => r.indexdef.replace(/\s+ON\s+\S+\./, ' ON '));

// The upsert from design section 2.6.
const UPSERT = `INSERT INTO rate_limit_hits (limiter_name, key, window_start, hits)
  VALUES ($1, $2, $3, 1)
  ON CONFLICT (limiter_name, key, window_start)
  DO UPDATE SET hits = rate_limit_hits.hits + 1
  RETURNING hits`;

let main;

test.before(async () => {
  main = await createSchema();
});

test.after(async () => {
  for (const pool of pools) await pool.end().catch(() => {});
  for (const schema of schemas) await admin.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`).catch(() => {});
  await admin.end();
});

test('requiring the script runs nothing and exposes the SQL', () => {
  const result = spawnSync(process.execPath, ['-e', `const m = require(${JSON.stringify(SCRIPT)}); console.log(Object.keys(m).join(','));`], {
    cwd: ROOT, env: { ...process.env, DATABASE_URL: 'postgresql://u:p@127.0.0.1:1/none' }, encoding: 'utf8', timeout: 15000,
  });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout.trim(), 'TABLE_SQL,INDEX_SQL');
  assert.doesNotMatch(result.stdout + result.stderr, /Database:|Migration failed/);
});

test('--report prints the state and creates nothing', async () => {
  const { code, out } = runMigration(main.schema, ['--report']);
  assert.equal(code, 0, out);
  assert.match(out, /rate_limit_hits: missing/);
  assert.match(out, /idx_rate_limit_hits_window: missing/);
  assert.match(out, /via DATABASE_URL_UNPOOLED/);
  const t = await main.db.query("SELECT to_regclass('rate_limit_hits') AS t");
  assert.equal(t.rows[0].t, null);
});

test('migration creates the table, primary key and window_start index', async () => {
  const { code, out } = runMigration(main.schema);
  assert.equal(code, 0, out);
  assert.match(out, /rate_limit_hits and idx_rate_limit_hits_window are in place/);
  assert.doesNotMatch(out, /postgres(ql)?:\/\//, 'no URL in the output');
  const cols = await columnsOf(main.db);
  assert.deepEqual(cols.map((c) => [c.column_name, c.data_type, c.is_nullable]), [
    ['hits', 'integer', 'NO'],
    ['key', 'character varying', 'NO'],
    ['limiter_name', 'character varying', 'NO'],
    ['window_start', 'timestamp with time zone', 'NO'],
  ]);
  assert.equal(cols.find((c) => c.column_name === 'hits').column_default, '0');
  assert.equal(cols.find((c) => c.column_name === 'limiter_name').character_maximum_length, 50);
  assert.equal(cols.find((c) => c.column_name === 'key').character_maximum_length, 255);
  assert.deepEqual(await primaryKeyOf(main.db), ['key', 'limiter_name', 'window_start']);
  assert.equal((await indexDef(main.db)).length, 1);
  assert.match((await indexDef(main.db))[0], /\(window_start\)/);
});

test('the design upsert counts atomically per limiter, key and window', async () => {
  const w1 = new Date(Math.floor(Date.now() / 60000) * 60000);
  const w2 = new Date(w1.getTime() + 60000);
  const hit = async (name, key, w) => (await main.db.query(UPSERT, [name, key, w])).rows[0].hits;
  assert.equal(await hit('general', '1.2.3.4', w1), 1);
  assert.equal(await hit('general', '1.2.3.4', w1), 2);
  assert.equal(await hit('lookup', '1.2.3.4', w1), 1, 'limiters do not share counts');
  assert.equal(await hit('general', '1.2.3.4', w2), 1, 'a new window starts at 1');
  // Concurrent hits from many connections land on one row with an exact total.
  const results = await Promise.all(Array.from({ length: 20 }, () => admin.query(
    UPSERT.replace(/rate_limit_hits/g, `${main.schema}.rate_limit_hits`), ['students', 'k', w1]
  )));
  assert.equal(Math.max(...results.map((r) => r.rows[0].hits)), 20);
  // limiter_name longer than 50 characters is rejected.
  await assert.rejects(main.db.query(UPSERT, ['x'.repeat(51), 'k', w1]), (err) => err.code === '22001');
});

test('a second run succeeds and keeps the stored counts', async () => {
  const before = (await main.db.query('SELECT * FROM rate_limit_hits ORDER BY limiter_name, key, window_start')).rows;
  const colsBefore = await columnsOf(main.db);
  const { code, out } = runMigration(main.schema);
  assert.equal(code, 0, out);
  assert.match(out, /rate_limit_hits: present/);
  assert.match(out, /idx_rate_limit_hits_window: present/);
  assert.deepEqual(await columnsOf(main.db), colsBefore);
  assert.deepEqual(
    (await main.db.query('SELECT * FROM rate_limit_hits ORDER BY limiter_name, key, window_start')).rows, before
  );
});

test('a fresh schema.sql database matches the migrated table and index', async () => {
  const fresh = await createSchema();
  await fresh.db.query(fs.readFileSync(path.join(ROOT, 'backend', 'db', 'schema.sql'), 'utf8'));
  assert.deepEqual(await columnsOf(fresh.db), await columnsOf(main.db));
  assert.deepEqual(await primaryKeyOf(fresh.db), await primaryKeyOf(main.db));
  assert.deepEqual(await indexDef(fresh.db), await indexDef(main.db));
  const { code, out } = runMigration(fresh.schema);
  assert.equal(code, 0, out);
  assert.match(out, /rate_limit_hits: present/);
});

test('checkSchema reports a missing rate_limit_hits and is quiet once it exists', async () => {
  const fresh = await createSchema();
  await fresh.db.query(fs.readFileSync(path.join(ROOT, 'backend', 'db', 'schema.sql'), 'utf8'));
  const check = () => {
    const { code, out } = spawnWith(['-e', `const c = require(${JSON.stringify(CONNECTION_JS)});
      c.checkSchema().then((p) => { console.log('PROBLEMS=' + JSON.stringify(p)); return c.pool.end(); });`], fresh.schema);
    assert.equal(code, 0, out);
    return JSON.parse(out.match(/PROBLEMS=(.*)/)[1]);
  };
  assert.deepEqual(check(), []);
  await fresh.db.query('DROP TABLE rate_limit_hits');
  assert.deepEqual(check(), ['rate_limit_hits is missing (run npm run db:migrate:rate-limit)']);
});

test('edge: on Vercel without DATABASE_URL_UNPOOLED it exits 1, names the variable and creates nothing', async () => {
  const fresh = await createSchema();
  const { code, out } = spawnWith([SCRIPT], fresh.schema, {
    VERCEL: '1', DATABASE_URL: 'postgresql://user:s3cretpass@ep-x-pooler.us-east-1.aws.neon.tech/db', DATABASE_URL_UNPOOLED: '',
  });
  assert.equal(code, 1);
  assert.match(out, /DATABASE_URL_UNPOOLED/);
  assert.doesNotMatch(out, /s3cretpass/);
  const t = await fresh.db.query("SELECT to_regclass('rate_limit_hits') AS t");
  assert.equal(t.rows[0].t, null);
});

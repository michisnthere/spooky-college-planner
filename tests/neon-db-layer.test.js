// tests/neon-db-layer.test.js
// Task 3.3: example and edge-case tests for the Neon database layer in backend/db/connection.js.
// No database connection is opened: the pool connects lazily and these tests never query it.
// Requirements 3.2, 3.3, 3.4, 3.5, 3.10.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { spawnSync } = require('child_process');

const {
  resolvePoolSize,
  resolveSsl,
  isNeonHost,
  describePoolTls,
  requireUnpooledUrl,
  createMigrationPool,
  describeTarget,
  redactCredentials,
  pool,
} = require('../backend/db/connection');

const SECRET = 'S3cr3tPassw0rd';
const NEON_POOLED = `postgresql://neondb_owner:${SECRET}@ep-cool-name-a1b2c3-pooler.us-east-2.aws.neon.tech/neondb`;
const NEON_UNPOOLED = `postgresql://neondb_owner:${SECRET}@ep-cool-name-a1b2c3.us-east-2.aws.neon.tech/neondb`;

test.after(async () => {
  await pool.end().catch(() => {});
});

// Requirement 3.2
test('pool size defaults to 3 on Vercel', () => {
  assert.equal(resolvePoolSize({ VERCEL: '1' }), 3);
});

test('pool size defaults to 20 off Vercel', () => {
  assert.equal(resolvePoolSize({}), 20);
  assert.equal(resolvePoolSize({ VERCEL: '0' }), 20);
});

test('a valid PG_POOL_MAX is used', () => {
  assert.equal(resolvePoolSize({ VERCEL: '1', PG_POOL_MAX: '7' }), 7);
  assert.equal(resolvePoolSize({ PG_POOL_MAX: ' 12 ' }), 12);
});

test('PG_POOL_MAX of abc, 0 and -4 falls back to the default', () => {
  for (const bad of ['abc', '0', '-4']) {
    assert.equal(resolvePoolSize({ VERCEL: '1', PG_POOL_MAX: bad }), 3, `VERCEL=1, PG_POOL_MAX=${bad}`);
    assert.equal(resolvePoolSize({ PG_POOL_MAX: bad }), 20, `no VERCEL, PG_POOL_MAX=${bad}`);
  }
});

// Requirement 3.5
test('requireUnpooledUrl stops on Vercel with a safe message when DATABASE_URL_UNPOOLED is missing', () => {
  const result = requireUnpooledUrl({ VERCEL: '1', DATABASE_URL: NEON_POOLED });
  assert.equal(result.ok, false);
  assert.match(result.message, /DATABASE_URL_UNPOOLED/);
  assert.ok(!result.message.includes(SECRET), 'message must not contain the password');
  assert.ok(!result.message.includes('neon.tech'), 'message must not contain the URL');
  assert.equal(result.url, undefined);
});

test('requireUnpooledUrl treats a blank DATABASE_URL_UNPOOLED as missing', () => {
  const result = requireUnpooledUrl({ VERCEL: '1', DATABASE_URL_UNPOOLED: '   ' });
  assert.equal(result.ok, false);
  assert.match(result.message, /DATABASE_URL_UNPOOLED/);
});

test('requireUnpooledUrl reports both variables when neither is set off Vercel', () => {
  const result = requireUnpooledUrl({});
  assert.equal(result.ok, false);
  assert.match(result.message, /DATABASE_URL_UNPOOLED/);
  assert.match(result.message, /DATABASE_URL\b/);
});

// Requirement 3.4
test('requireUnpooledUrl uses the unpooled URL when present', () => {
  const result = requireUnpooledUrl({ VERCEL: '1', DATABASE_URL: NEON_POOLED, DATABASE_URL_UNPOOLED: NEON_UNPOOLED });
  assert.deepEqual(result, { ok: true, url: NEON_UNPOOLED, variable: 'DATABASE_URL_UNPOOLED' });
});

test('requireUnpooledUrl falls back to DATABASE_URL only outside Vercel', () => {
  const local = 'postgresql://postgres:pw@localhost:5432/spooky';
  assert.deepEqual(requireUnpooledUrl({ DATABASE_URL: local }), { ok: true, url: local, variable: 'DATABASE_URL' });
  assert.equal(requireUnpooledUrl({ VERCEL: '1', DATABASE_URL: local }).ok, false);
});

test('createMigrationPool uses the given URL, one connection and the Neon TLS rule', async () => {
  const migrationPool = createMigrationPool(NEON_UNPOOLED, {});
  try {
    assert.equal(migrationPool.options.connectionString, NEON_UNPOOLED);
    assert.equal(migrationPool.options.max, 1);
    assert.deepEqual(migrationPool.options.ssl, { rejectUnauthorized: true });
  } finally {
    await migrationPool.end();
  }
});

// Requirement 3.3
test('a Neon host without sslmode verifies the certificate', () => {
  assert.equal(isNeonHost(NEON_POOLED), true);
  assert.deepEqual(resolveSsl({ DATABASE_URL: NEON_POOLED }), { rejectUnauthorized: true });
  // DATABASE_SSL=require cannot weaken verification on a Neon host.
  assert.deepEqual(resolveSsl({ DATABASE_URL: NEON_POOLED, DATABASE_SSL: 'require' }), { rejectUnauthorized: true });
  assert.equal(describePoolTls({ DATABASE_URL: NEON_POOLED }), 'verify');
});

test('a Neon host with sslmode in the URL gets no second ssl setting', () => {
  const url = `${NEON_POOLED}?sslmode=require`;
  assert.equal(resolveSsl({ DATABASE_URL: url }), undefined);
  assert.equal(resolveSsl({}, `${NEON_UNPOOLED}?sslmode=verify-full`), undefined);
  assert.equal(describePoolTls({ DATABASE_URL: url }), 'sslmode=require from DATABASE_URL');
  const migrationPool = createMigrationPool(url, {});
  assert.equal(migrationPool.options.ssl, undefined);
  return migrationPool.end();
});

test('isNeonHost rejects look-alike and invalid hosts', () => {
  assert.equal(isNeonHost('postgresql://u:p@neon.tech.evil.com/db'), false);
  assert.equal(isNeonHost('postgresql://u:p@notneon.tech/db'), false);
  assert.equal(isNeonHost('not a url'), false);
  assert.equal(isNeonHost(undefined), false);
});

test('a non-Neon host follows DATABASE_SSL', () => {
  const local = 'postgresql://postgres:pw@localhost:5432/spooky';
  assert.equal(resolveSsl({ DATABASE_URL: local }), false);
  assert.deepEqual(resolveSsl({ DATABASE_URL: local, DATABASE_SSL: 'true' }), { rejectUnauthorized: false });
});

// Requirement 3.10
test('error text with the password goes through redaction', () => {
  const message = `password authentication failed for user "neondb_owner" (${SECRET}) at ${NEON_UNPOOLED}`;
  const out = redactCredentials(message, NEON_UNPOOLED);
  assert.ok(!out.includes(SECRET), out);
  assert.ok(!out.includes('neondb_owner'), out);
  assert.ok(out.includes('<url>'), out);
});

test('redaction also hides a URL-encoded password', () => {
  const url = 'postgresql://owner:p%40ss%2Fword@ep-x.neon.tech/neondb';
  const out = redactCredentials('failed with p@ss/word and p%40ss%2Fword', url);
  assert.ok(!out.includes('p@ss/word'), out);
  assert.ok(!out.includes('p%40ss%2Fword'), out);
});

test('describeTarget prints host and database only', () => {
  assert.equal(describeTarget(NEON_UNPOOLED), 'ep-cool-name-a1b2c3.us-east-2.aws.neon.tech/neondb');
  assert.ok(!describeTarget(NEON_UNPOOLED).includes(SECRET));
  // undefined would fall back to process.env.DATABASE_URL (a default parameter), so pass a bad value.
  assert.equal(describeTarget('not a url'), '(DATABASE_URL not set or invalid)');
});

// Requirement 3.5, end to end: a real migration script in a child process.
test('a migration on Vercel without DATABASE_URL_UNPOOLED exits non-zero, names the variable, shows no password', () => {
  const script = path.join(__dirname, '..', 'backend', 'db', 'migrate-unique-application.js');
  const env = { ...process.env, VERCEL: '1', DATABASE_URL: NEON_POOLED };
  // An empty string counts as missing, and dotenv never overrides a key that already exists,
  // so a local .env cannot fill DATABASE_URL_UNPOOLED in.
  env.DATABASE_URL_UNPOOLED = '';
  const result = spawnSync(process.execPath, [script], { env, encoding: 'utf8', timeout: 20000 });
  const output = `${result.stdout}${result.stderr}`;
  assert.notEqual(result.status, 0, `expected a non-zero exit, got ${result.status}; output: ${output}`);
  assert.match(output, /DATABASE_URL_UNPOOLED/);
  assert.ok(!output.includes(SECRET), 'output must not contain the password');
});

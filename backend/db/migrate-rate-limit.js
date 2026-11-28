// backend/db/migrate-rate-limit.js
// Migration for the shared rate limit store (Requirement 5.1): creates rate_limit_hits and
// idx_rate_limit_hits_window, the same definitions as schema.sql. Touches no other table.
// Safe to run again (IF NOT EXISTS). Run: npm run db:migrate:rate-limit
// (or node backend/db/migrate-rate-limit.js). Add --report to only print the current state.
require('../config/env').loadEnv();
const { createMigrationPool, describeTarget, redactCredentials, requireUnpooledUrl } = require('./connection');

const TABLE_SQL = `
  CREATE TABLE IF NOT EXISTS rate_limit_hits (
    limiter_name VARCHAR(50) NOT NULL,
    key VARCHAR(255) NOT NULL,
    window_start TIMESTAMPTZ NOT NULL,
    hits INT NOT NULL DEFAULT 0,
    PRIMARY KEY (limiter_name, key, window_start)
  )`;
const INDEX_SQL = 'CREATE INDEX IF NOT EXISTS idx_rate_limit_hits_window ON rate_limit_hits(window_start)';

// Resolved through search_path, so only the current schema is looked at.
const tableExists = async (client) =>
  Boolean((await client.query("SELECT to_regclass('rate_limit_hits') AS t")).rows[0].t);

const indexExists = async (client) =>
  (await client.query(
    "SELECT 1 FROM pg_indexes WHERE schemaname = current_schema() AND indexname = 'idx_rate_limit_hits_window'"
  )).rows.length > 0;

const run = async () => {
  const reportOnly = process.argv.includes('--report');
  // Connects through the unpooled URL, never the runtime pool.
  const target = requireUnpooledUrl();
  if (!target.ok) {
    console.error(target.message);
    process.exitCode = 1;
    return;
  }
  const pool = createMigrationPool(target.url);
  let client;
  try {
    client = await pool.connect();
  } catch (error) {
    console.error(`Migration failed: ${redactCredentials(error.message, target.url)}`);
    process.exitCode = 1;
    await pool.end();
    return;
  }
  try {
    console.log(`Database: ${describeTarget(target.url)} (via ${target.variable})`);
    console.log(`rate_limit_hits: ${(await tableExists(client)) ? 'present' : 'missing'}`);
    console.log(`idx_rate_limit_hits_window: ${(await indexExists(client)) ? 'present' : 'missing'}`);
    if (reportOnly) return;

    await client.query('BEGIN');
    await client.query(TABLE_SQL);
    await client.query(INDEX_SQL);
    await client.query('COMMIT');
    console.log('rate_limit_hits and idx_rate_limit_hits_window are in place');
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    console.error(`Migration failed: ${redactCredentials(error.message, target.url)}`);
    process.exitCode = 1;
  } finally {
    client.release();
    await pool.end();
  }
};

// Runs only when executed directly. Requiring the file has no side effects beyond loading env.
if (require.main === module) run();

module.exports = { TABLE_SQL, INDEX_SQL };

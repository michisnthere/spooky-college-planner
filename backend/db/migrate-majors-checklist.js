// backend/db/migrate-majors-checklist.js
// Migration for majors, the supplemental checklist and acceptance rate removal:
//   - adds colleges.majors (TEXT[] NOT NULL DEFAULT '{}'), so existing colleges get an empty list
//   - creates college_checklist_items and idx_checklist_college_id
//   - drops colleges.acceptance_rate. Rows that had a rate are saved to a JSON file in the temp
//     folder first (id, name, acceptance_rate).
// Everything runs in one transaction and rolls back if the college row count changes.
// Safe to run again. Run: npm run db:migrate (or node backend/db/migrate-majors-checklist.js)
// Add --report to only print the current state and change nothing.
require('../config/env').loadEnv();
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createMigrationPool, describeTarget, redactCredentials, requireUnpooledUrl } = require('./connection');

// Tables are resolved through search_path, so the queries only look at the current schema.
const collegeColumns = async (client) => {
  const result = await client.query(
    `SELECT column_name FROM information_schema.columns
     WHERE table_schema = current_schema() AND table_name = 'colleges'`
  );
  return new Set(result.rows.map((r) => r.column_name));
};

const checklistExists = async (client) => {
  const result = await client.query("SELECT to_regclass('college_checklist_items') AS t");
  return Boolean(result.rows[0].t);
};

const countColleges = async (client) =>
  (await client.query('SELECT COUNT(*)::int AS n FROM colleges')).rows[0].n;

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
    const columns = await collegeColumns(client);
    if (columns.size === 0) throw new Error('colleges table not found. Run npm run db:init first.');

    const hasRate = columns.has('acceptance_rate');
    const before = await countColleges(client);
    console.log(`colleges rows before: ${before}`);
    console.log(`colleges.majors: ${columns.has('majors') ? 'present' : 'missing'}`);
    console.log(`college_checklist_items: ${(await checklistExists(client)) ? 'present' : 'missing'}`);
    if (hasRate) {
      const rated = await client.query('SELECT COUNT(*)::int AS n FROM colleges WHERE acceptance_rate IS NOT NULL');
      console.log(`colleges.acceptance_rate: present (${rated.rows[0].n} rows with a rate)`);
    } else {
      console.log('colleges.acceptance_rate: already dropped');
    }
    if (reportOnly) return;

    await client.query('BEGIN');
    if (hasRate) {
      const rated = await client.query(
        'SELECT id, name, acceptance_rate FROM colleges WHERE acceptance_rate IS NOT NULL ORDER BY created_at, id'
      );
      if (rated.rows.length > 0) {
        const backupFile = path.join(os.tmpdir(), `colleges-acceptance-rate-backup-${Date.now()}.json`);
        fs.writeFileSync(backupFile, JSON.stringify(rated.rows, null, 2));
        console.log(`acceptance rates saved to: ${backupFile}`);
      }
    }

    await client.query("ALTER TABLE colleges ADD COLUMN IF NOT EXISTS majors TEXT[] NOT NULL DEFAULT '{}'");
    await client.query(`
      CREATE TABLE IF NOT EXISTS college_checklist_items (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        college_id UUID NOT NULL REFERENCES colleges(id) ON DELETE CASCADE,
        text VARCHAR(200) NOT NULL CHECK (btrim(text) <> ''),
        done BOOLEAN NOT NULL DEFAULT false,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      )`);
    await client.query(
      'CREATE INDEX IF NOT EXISTS idx_checklist_college_id ON college_checklist_items(college_id)'
    );
    await client.query('ALTER TABLE colleges DROP COLUMN IF EXISTS acceptance_rate');

    const after = await countColleges(client);
    if (after !== before) throw new Error('Row count mismatch, rolling back');
    await client.query('COMMIT');
    console.log(`colleges rows after: ${after}`);
    console.log('colleges.majors, college_checklist_items and idx_checklist_college_id are in place');
    console.log('colleges.acceptance_rate is dropped');
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    console.error(`Migration failed: ${redactCredentials(error.message, target.url)}`);
    process.exitCode = 1;
  } finally {
    client.release();
    await pool.end();
  }
};

// Columns this migration drops. connection.js checkSchema reads this list, so the dropped column
// name appears only in this file.
const DROPPED_COLLEGE_COLUMNS = Object.freeze(['acceptance_rate']);

// Runs only when executed directly (npm run db:migrate). Requiring the file just reads the list.
if (require.main === module) run();

module.exports = { DROPPED_COLLEGE_COLUMNS };

// backend/db/connection.js
// PostgreSQL connection pool setup

// Env files are loaded by absolute path before the pool reads DATABASE_URL.
const loadedEnvFiles = require('../config/env').loadEnv();
const { Pool } = require('pg');
const { DatabaseUnavailableError, isConnectionError } = require('./errors');

// DATABASE_SSL controls TLS to the database. Unset or false: no TLS (local development).
//   true / 1 / require: TLS without checking the server certificate (hosted databases such as Render).
//   verify: TLS and the certificate must be valid.
const parseSslOption = (value = process.env.DATABASE_SSL) => {
  const setting = String(value ?? '').trim().toLowerCase();
  if (['true', '1', 'yes', 'on', 'require'].includes(setting)) return { rejectUnauthorized: false };
  if (setting === 'verify') return { rejectUnauthorized: true };
  return false;
};

// Create connection pool
const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: parseSslOption(),
  max: 20,                    // Maximum number of clients in pool
  idleTimeoutMillis: 30000,   // Close idle clients after 30 seconds
  connectionTimeoutMillis: 2000, // Return error after 2 seconds if unable to connect
});

// Handle pool errors
pool.on('error', (err, client) => {
  console.error('Unexpected error on idle client', err);
});

// Host and database name only. Never print the full URL, it holds the password.
const describeTarget = () => {
  try {
    const url = new URL(process.env.DATABASE_URL);
    return `${url.hostname}/${url.pathname.replace(/^\//, '')}`;
  } catch {
    return '(DATABASE_URL not set or invalid)';
  }
};
// TLS mode as a word for the startup log: off, require or verify.
const describeTls = (value = process.env.DATABASE_SSL) => {
  const ssl = parseSslOption(value);
  if (!ssl) return 'off';
  return ssl.rejectUnauthorized ? 'verify' : 'require';
};

// Removes the URL, user name and password from a driver message before it is logged.
const redactCredentials = (text) => {
  let out = String(text).replace(/postgres(ql)?:\/\/\S+/gi, '<url>');
  try {
    const url = new URL(process.env.DATABASE_URL);
    const secrets = [url.password, url.username]
      .flatMap((s) => { try { return [s, decodeURIComponent(s)]; } catch { return [s]; } })
      .filter(Boolean)
      .sort((a, b) => b.length - a.length);
    for (const secret of secrets) out = out.split(secret).join('***');
  } catch { /* no usable URL, nothing more to hide */ }
  return out;
};

// Test query function. Logs the target and TLS mode before the query, then the result.
const testConnection = async () => {
  console.log(`Database: ${describeTarget()} (TLS: ${describeTls()})`);
  try {
    const result = await pool.query('SELECT NOW()');
    console.log('Database connection successful');
    console.log(`  Current time: ${result.rows[0].now}`);
    return true;
  } catch (error) {
    const files = loadedEnvFiles.length ? loadedEnvFiles.join(', ') : 'none';
    console.error('Database connection failed');
    console.error(`  Error: ${redactCredentials(error.message || error.code || 'unknown error')}`);
    console.error(`  Check DATABASE_URL. Env files loaded: ${files}.`);
    return false;
  }
};

// Compares the live schema with what the code expects. Returns the list of problems (empty when
// up to date). Never throws: a failed check is reported as a problem.
const checkSchema = async () => {
  try {
    const columns = await pool.query(
      "SELECT column_name FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = 'colleges'"
    );
    const names = new Set(columns.rows.map((r) => r.column_name));
    const checklist = await pool.query("SELECT to_regclass('college_checklist_items') AS t");
    const problems = [];
    if (!names.has('majors')) problems.push('colleges.majors is missing');
    if (!checklist.rows[0].t) problems.push('college_checklist_items is missing');
    // Required here, not at the top: the migration module requires this file.
    const { DROPPED_COLLEGE_COLUMNS } = require('./migrate-majors-checklist');
    for (const column of DROPPED_COLLEGE_COLUMNS) {
      if (names.has(column)) problems.push(`colleges.${column} still exists`);
    }
    return problems;
  } catch (error) {
    return [`schema check failed: ${redactCredentials(error.message || error.code || 'unknown error')}`];
  }
};

// Readiness probe: resolves true when SELECT 1 answers within timeoutMs, otherwise false.
// Never rejects. The timer is cleared as soon as the query settles.
const pingDatabase = (timeoutMs = 2000) => {
  let timerId;
  const timer = new Promise((resolve) => {
    timerId = setTimeout(() => resolve(false), timeoutMs);
  });
  const queryResult = pool.query('SELECT 1')
    .then(() => true)
    .finally(() => clearTimeout(timerId));
  // A late rejection after the timer won must not become an unhandled rejection.
  queryResult.catch(() => {});
  return Promise.race([queryResult, timer]).catch(() => false);
};

// A connection failure becomes DatabaseUnavailableError (503, no driver text). Other errors, such
// as a unique violation (23505) or a bad UUID (22P02), are passed on unchanged.
const toDatabaseError = (error) => (isConnectionError(error) ? new DatabaseUnavailableError(error) : error);

// pool.query is looked up on each call, so tests can replace it.
const query = async (text, params) => {
  try {
    return await pool.query(text, params);
  } catch (error) {
    throw toDatabaseError(error);
  }
};

// Checks out a client for a transaction. The caller must release it.
const connect = async () => {
  try {
    return await pool.connect();
  } catch (error) {
    throw toDatabaseError(error);
  }
};

module.exports = {
  checkSchema,
  connect,
  describeTarget,
  describeTls,
  pingDatabase,
  parseSslOption,
  pool,
  redactCredentials,
  query,
  testConnection,
};

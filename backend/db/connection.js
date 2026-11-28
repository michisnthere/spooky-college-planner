// backend/db/connection.js
// PostgreSQL connection pool setup

// Env files are loaded by absolute path before the pool reads DATABASE_URL.
const loadedEnvFiles = require('../config/env').loadEnv();
const { Pool } = require('pg');
const { DatabaseUnavailableError, isConnectionError } = require('./errors');

// DATABASE_SSL controls TLS to the database. Unset or false: no TLS (local development).
//   true / 1 / require: TLS without checking the server certificate (hosted databases).
//   verify: TLS and the certificate must be valid.
const parseSslOption = (value = process.env.DATABASE_SSL) => {
  const setting = String(value ?? '').trim().toLowerCase();
  if (['true', '1', 'yes', 'on', 'require'].includes(setting)) return { rejectUnauthorized: false };
  if (setting === 'verify') return { rejectUnauthorized: true };
  return false;
};

// True when the URL's host is a Neon host (*.neon.tech).
const isNeonHost = (connectionString) => {
  try {
    const host = new URL(connectionString).hostname.toLowerCase();
    return host === 'neon.tech' || host.endsWith('.neon.tech');
  } catch {
    return false;
  }
};

// True when the URL's query string sets sslmode.
const hasSslMode = (connectionString) => {
  try {
    return new URL(connectionString).searchParams.has('sslmode');
  } catch {
    return false;
  }
};

// The ssl option for the pool. A URL that carries sslmode gets undefined, so the driver's own
// parsing of the query string is the only TLS configuration. A Neon host without sslmode always
// verifies the certificate. Any other host follows DATABASE_SSL.
// url defaults to DATABASE_URL; migrations pass the unpooled URL they connect with.
const resolveSsl = (env = process.env, url = env.DATABASE_URL) => {
  if (hasSslMode(url)) return undefined;
  if (isNeonHost(url)) return { rejectUnauthorized: true };
  return parseSslOption(env.DATABASE_SSL);
};

// Pool size: PG_POOL_MAX when it is a positive whole number, otherwise 3 on Vercel and 20 elsewhere.
const resolvePoolSize = (env = process.env) => {
  const fallback = env.VERCEL === '1' ? 3 : 20;
  const raw = String(env.PG_POOL_MAX ?? '').trim();
  if (!/^\d+$/.test(raw)) return fallback;
  const size = Number(raw);
  return Number.isSafeInteger(size) && size > 0 ? size : fallback;
};

// Picks the URL a migration connects with. Prefers DATABASE_URL_UNPOOLED (Neon's direct
// connection, which DDL and long transactions need). Outside Vercel it falls back to DATABASE_URL,
// so local development with a single URL keeps working. Never exits: returns
// { ok: true, url, variable } or { ok: false, message }. The message names variables only, never
// a value, so it cannot contain a password. The calling script decides how to stop.
const requireUnpooledUrl = (env = process.env) => {
  const present = (name) => typeof env[name] === 'string' && env[name].trim() !== '';
  if (present('DATABASE_URL_UNPOOLED')) {
    return { ok: true, url: env.DATABASE_URL_UNPOOLED.trim(), variable: 'DATABASE_URL_UNPOOLED' };
  }
  if (env.VERCEL === '1') {
    return {
      ok: false,
      message: 'DATABASE_URL_UNPOOLED is not set. On Vercel, migrations must connect through the '
        + 'unpooled Neon URL. Set DATABASE_URL_UNPOOLED and run the migration again.',
    };
  }
  if (present('DATABASE_URL')) {
    return { ok: true, url: env.DATABASE_URL.trim(), variable: 'DATABASE_URL' };
  }
  return {
    ok: false,
    message: 'DATABASE_URL_UNPOOLED is not set, and neither is DATABASE_URL. '
      + 'Set DATABASE_URL_UNPOOLED (or DATABASE_URL for local development) and run the migration again.',
  };
};

// A separate pool for one migration run, on the URL requireUnpooledUrl chose, with the same TLS
// rules as the runtime pool. One connection is enough: migrations run their queries in sequence.
const createMigrationPool = (url, env = process.env) => {
  const migrationPool = new Pool({
    connectionString: url,
    ssl: resolveSsl(env, url),
    max: 1,
    connectionTimeoutMillis: 10000,
  });
  migrationPool.on('error', (err) => {
    console.error(`Unexpected error on idle migration client: ${redactCredentials(err.message, url)}`);
  });
  return migrationPool;
};

// Create connection pool
const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: resolveSsl(),
  max: resolvePoolSize(),        // Maximum number of clients in pool
  idleTimeoutMillis: 30000,      // Close idle clients after 30 seconds
  connectionTimeoutMillis: 5000, // Serverless cold starts to Neon can take longer than 2 seconds
});

// Handle pool errors
pool.on('error', (err, client) => {
  console.error('Unexpected error on idle client', err);
});

// Host and database name only. Never print the full URL, it holds the password.
// connectionString defaults to DATABASE_URL; migrations pass the URL they connect with.
const describeTarget = (connectionString = process.env.DATABASE_URL) => {
  try {
    const url = new URL(connectionString);
    return `${url.hostname}/${url.pathname.replace(/^\//, '')}`;
  } catch {
    return '(DATABASE_URL not set or invalid)';
  }
};
// TLS mode as a word for the startup log: off, require or verify.
const describeSsl = (ssl) => {
  if (!ssl) return 'off';
  return ssl.rejectUnauthorized ? 'verify' : 'require';
};
const describeTls = (value = process.env.DATABASE_SSL) => describeSsl(parseSslOption(value));

// TLS mode the pool actually uses. Prints the sslmode name only, never the URL.
const describePoolTls = (env = process.env) => {
  if (hasSslMode(env.DATABASE_URL)) {
    const mode = new URL(env.DATABASE_URL).searchParams.get('sslmode').replace(/[^a-z-]/gi, '');
    return `sslmode=${mode} from DATABASE_URL`;
  }
  return describeSsl(resolveSsl(env));
};

// Removes the URL, user name and password from a driver message before it is logged.
// connectionString defaults to DATABASE_URL; migrations pass the URL they connect with.
const redactCredentials = (text, connectionString = process.env.DATABASE_URL) => {
  let out = String(text).replace(/postgres(ql)?:\/\/\S+/gi, '<url>');
  try {
    const url = new URL(connectionString);
    const secrets = [url.password, url.username]
      .flatMap((s) => { try { return [s, decodeURIComponent(s)]; } catch { return [s]; } })
      .filter(Boolean)
      .sort((a, b) => b.length - a.length);
    // '***' cannot rebuild a secret that has no '*'. When one does, the mask plus the text
    // around it could form the secret again, so cut the secrets out until none is left.
    const mask = secrets.some((s) => s.includes('*')) ? '' : '***';
    do {
      for (const secret of secrets) out = out.split(secret).join(mask);
    } while (mask === '' && secrets.some((s) => out.includes(s)));
  } catch { /* no usable URL, nothing more to hide */ }
  return out;
};

// Test query function. Logs the target and TLS mode before the query, then the result.
const testConnection = async () => {
  console.log(`Database: ${describeTarget()} (TLS: ${describePoolTls()})`);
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
    // The rate limiter fails open without it, so this is a warning like the others.
    const rateLimit = await pool.query("SELECT to_regclass('rate_limit_hits') AS t");
    if (!rateLimit.rows[0].t) problems.push('rate_limit_hits is missing (run npm run db:migrate:rate-limit)');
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
  createMigrationPool,
  describeTarget,
  describePoolTls,
  describeTls,
  isNeonHost,
  pingDatabase,
  parseSslOption,
  pool,
  redactCredentials,
  requireUnpooledUrl,
  resolvePoolSize,
  resolveSsl,
  query,
  testConnection,
};

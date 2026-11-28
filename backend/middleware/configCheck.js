// backend/middleware/configCheck.js
// Per-request config check for Vercel (Requirement 2). app.js registers it first among the /api
// middleware, only when VERCEL === '1'. Locally, decideStart in server.js owns the startup checks.
//
// The status is resolved once, when the middleware is created (env vars do not change mid-process):
// - DATABASE_URL missing, invalid or naming localhost / 127.0.0.1 / ::1: every /api request except
//   GET /api/health gets 503 CONFIG_ERROR.
// - CLERK_SECRET_KEY or CLERK_PUBLISHABLE_KEY missing: only requests that need an account get 503
//   CONFIG_ERROR (an Authorization header, or a path under /api/account). Guest requests pass.
// The reason is logged once per process. Neither the log nor the response contains the URL,
// password or keys, and the response body is a fixed text with no hostname in any field.
const { checkDatabaseUrl } = require('../db/startupChecks');

const CONFIG_ERROR_BODY = Object.freeze({
  success: false,
  error: 'Server configuration error',
  code: 'CONFIG_ERROR',
});

const CLERK_MESSAGE = 'CLERK_SECRET_KEY or CLERK_PUBLISHABLE_KEY is not set. Requests that need an account answer 503.';

const present = (value) => typeof value === 'string' && value.trim() !== '';

// Pure: reads the env once and returns the status the middleware uses.
const buildConfigStatus = (env = process.env) => {
  // Requirement 2.2 applies on Vercel without exception, so the local-URL override is ignored here.
  const db = checkDatabaseUrl({ ...env, ALLOW_LOCAL_DATABASE_URL: undefined });
  const clerkOk = present(env.CLERK_SECRET_KEY) && present(env.CLERK_PUBLISHABLE_KEY);
  return { dbOk: db.ok, clerkOk, dbMessage: db.ok ? null : db.message };
};

// Path without the query string, lowercased, with trailing slashes removed (Express routing is
// case-insensitive and non-strict by default, so /API/Health/ reaches the health route too).
const normalizedPath = (req) => {
  const path = (req.originalUrl || req.url || '').split('?')[0].toLowerCase().replace(/\/+$/, '');
  return path === '' ? '/' : path;
};

const isHealthCheck = (req) =>
  (req.method === 'GET' || req.method === 'HEAD') && normalizedPath(req) === '/api/health';

const needsAccount = (req) => {
  const path = normalizedPath(req);
  return req.get('authorization') !== undefined || path === '/api/account' || path.startsWith('/api/account/');
};

const createConfigCheck = (env = process.env, { log = console.error } = {}) => {
  const status = buildConfigStatus(env);
  const logged = { db: false, clerk: false };
  const logOnce = (key, message) => {
    if (logged[key]) return;
    logged[key] = true;
    log(`Config check: ${message}`);
  };
  const reject = (res) => res.status(503).json({ ...CONFIG_ERROR_BODY });

  return (req, res, next) => {
    if (isHealthCheck(req)) return next();
    if (!status.dbOk) {
      logOnce('db', status.dbMessage);
      return reject(res);
    }
    if (!status.clerkOk && needsAccount(req)) {
      logOnce('clerk', CLERK_MESSAGE);
      return reject(res);
    }
    return next();
  };
};

module.exports = { createConfigCheck, buildConfigStatus, CONFIG_ERROR_BODY };

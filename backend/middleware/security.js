// backend/middleware/security.js
// Security headers (helmet) and rate limits (express-rate-limit) for a public deploy.
const helmet = require('helmet');
const { rateLimit, ipKeyGenerator } = require('express-rate-limit');
const { buildDirectives } = require('./cspDirectives');

// Required on first use: pgRateLimitStore loads db/connection.js, which reads the env files.
// Modules that only need securityHeaders should not pay for that.
const createPgStore = (options) => require('./pgRateLimitStore').createPgStore(options);

const isProduction = () => process.env.NODE_ENV === 'production';

// Reads a positive integer from the environment, or returns the fallback.
const intFromEnv = (name, fallback, env = process.env) => {
  const value = Number.parseInt(env[name], 10);
  return Number.isInteger(value) && value > 0 ? value : fallback;
};

// The CSP directives live in cspDirectives.js, shared with the root vercel.json
// (scripts/sync-vercel-headers.js). upgrade-insecure-requests is added in production only.
const securityHeaders = () =>
  helmet({
    contentSecurityPolicy: {
      useDefaults: false,
      directives: buildDirectives({ production: isProduction() }),
    },
  });

// Standard error envelope with code RATE_LIMITED.
const limitHandler = (req, res) => {
  res.status(429).json({
    success: false,
    error: 'Too many requests. Please wait a moment and try again.',
    code: 'RATE_LIMITED',
  });
};

// The client IP a limit is counted against: req.ip, which the app's trust proxy setting resolves
// from Vercel's X-Forwarded-For. ipKeyGenerator groups IPv6 addresses by /56 subnet.
const clientKey = (req) => ipKeyGenerator(req.ip || '');

// Where the counts live. RATE_LIMIT_STORE=postgres or memory.
// - On Vercel (VERCEL=1) always postgres: function instances share no memory, so only the
//   rate_limit_hits table gives one count per visitor (Requirement 5.1, 5.6). memory is ignored.
// - Elsewhere the setting wins. Unset: postgres when NODE_ENV=production, memory otherwise.
//   memory keeps local development and test servers from sharing counts through the database
//   (one process has one count anyway); set RATE_LIMIT_STORE=postgres to try the shared store.
const resolveStoreKind = (env = process.env) => {
  if (env.VERCEL === '1') return 'postgres';
  const setting = String(env.RATE_LIMIT_STORE ?? '').trim().toLowerCase();
  if (setting === 'memory' || setting === 'postgres') return setting;
  return env.NODE_ENV === 'production' ? 'postgres' : 'memory';
};

// limiterName is the rate_limit_hits.limiter_name, so limiters never share counts. Each limiter
// gets its own store instance: express-rate-limit refuses one store shared by two limiters.
// With store undefined, express-rate-limit creates its own in-memory store.
const makeLimiter = ({ limiterName, max, windowMs, storeKind, pool }) =>
  rateLimit({
    windowMs,
    limit: max,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    handler: limitHandler,
    keyGenerator: clientKey,
    store: storeKind === 'postgres' ? createPgStore({ limiterName, pool }) : undefined,
  });

// Limits are read when the app starts. Defaults are per client IP.
// pool defaults to the shared pool from db/connection.js, loaded on the first counted request.
const createLimiters = ({ env = process.env, pool } = {}) => {
  const storeKind = resolveStoreKind(env);
  if (env.VERCEL === '1' && String(env.RATE_LIMIT_STORE ?? '').trim().toLowerCase() === 'memory') {
    console.warn('RATE_LIMIT_STORE=memory is ignored on Vercel; rate limits use the database.');
  }
  // Each variable is read with a literal-name intFromEnv call: tests/deploy-config.test.js finds
  // the variables the backend reads that way.
  const windowMs = intFromEnv('RATE_LIMIT_WINDOW_MS', 15 * 60 * 1000, env);
  const limiter = (limiterName, max, limiterWindowMs = windowMs) =>
    makeLimiter({ limiterName, max, windowMs: limiterWindowMs, storeKind, pool });
  return {
    // Every /api route except the health check.
    general: limiter('general', intFromEnv('RATE_LIMIT_MAX', 300, env)),
    // Proxies the College Scorecard API, which has its own quota.
    lookup: limiter('lookup', intFromEnv('RATE_LIMIT_LOOKUP_MAX', 60, env)),
    // Creating a student is the only unauthenticated write that makes new data.
    students: limiter('students', intFromEnv('RATE_LIMIT_STUDENTS_MAX', 10, env),
      intFromEnv('RATE_LIMIT_STUDENTS_WINDOW_MS', 60 * 60 * 1000, env)),
  };
};

module.exports = { securityHeaders, createLimiters, intFromEnv, clientKey, resolveStoreKind };

// backend/db/startupChecks.js
// Startup check for DATABASE_URL. Pure: no logging, no exit, so it can be unit tested.
// server.js decides what to do with the result (exit in production, warn elsewhere).
// Messages never contain the URL, user name or password.

const LOCAL_HOSTS = ['localhost', '127.0.0.1', '::1'];

const MESSAGES = {
  DATABASE_URL_MISSING: 'DATABASE_URL is not set. Set it to the Internal Database URL of spooky-planner-db.',
  DATABASE_URL_INVALID: 'DATABASE_URL is not a valid connection URL.',
  DATABASE_URL_NO_HOST: 'DATABASE_URL has no host. Set it to the Internal Database URL of spooky-planner-db.',
};

const fail = (code, message = MESSAGES[code]) => ({ ok: false, code, message });

// Lowercases and strips IPv6 brackets and a trailing dot, so "[::1]" and "LOCALHOST." compare as local.
const normalizeHost = (hostname) =>
  hostname.toLowerCase().replace(/^\[/, '').replace(/\]$/, '').replace(/\.$/, '');

const checkDatabaseUrl = (env = process.env) => {
  const raw = env.DATABASE_URL;
  if (typeof raw !== 'string' || raw.trim() === '') return fail('DATABASE_URL_MISSING');

  let url;
  try {
    url = new URL(raw.trim());
  } catch {
    return fail('DATABASE_URL_INVALID');
  }

  if (!url.hostname) return fail('DATABASE_URL_NO_HOST');

  const host = normalizeHost(url.hostname);
  if (env.ALLOW_LOCAL_DATABASE_URL !== 'true' && LOCAL_HOSTS.includes(host)) {
    return fail(
      'DATABASE_URL_LOCALHOST',
      `DATABASE_URL points at localhost (${host}). Set it to the Internal Database URL of spooky-planner-db.`
    );
  }

  return { ok: true };
};

const ALLOW_LOCAL_WARNING = 'ALLOW_LOCAL_DATABASE_URL is set. Do not use it on Render.';

// ORIGIN_SECRET is the shared value Vercel sends in the x-origin-secret header on every /api
// request it forwards. The API rejects /api requests without it (middleware/originSecret.js).
const ORIGIN_SECRET_MIN_LENGTH = 32;
const ORIGIN_SECRET_MESSAGES = {
  ORIGIN_SECRET_MISSING: 'ORIGIN_SECRET is not set. Set it to the same value as ORIGIN_SECRET in the Vercel project.',
  ORIGIN_SECRET_TOO_SHORT: `ORIGIN_SECRET is shorter than ${ORIGIN_SECRET_MIN_LENGTH} characters. Generate a longer random value.`,
};

// Checks that ORIGIN_SECRET is set and long enough. Messages never contain the value.
const checkOriginSecret = (env = process.env) => {
  const raw = typeof env.ORIGIN_SECRET === 'string' ? env.ORIGIN_SECRET.trim() : '';
  if (raw === '') return { ok: false, code: 'ORIGIN_SECRET_MISSING', message: ORIGIN_SECRET_MESSAGES.ORIGIN_SECRET_MISSING };
  if (raw.length < ORIGIN_SECRET_MIN_LENGTH) {
    return { ok: false, code: 'ORIGIN_SECRET_TOO_SHORT', message: ORIGIN_SECRET_MESSAGES.ORIGIN_SECRET_TOO_SHORT };
  }
  return { ok: true };
};

// Pure start decision for the config stage of startServer(). In production a failed DATABASE_URL
// or ORIGIN_SECRET check stops startup (DATABASE_URL is checked first); outside production neither
// does (3.13), only a warning is returned (none for a localhost URL or an unset secret).
const decideStart = (env = process.env) => {
  const isProduction = env.NODE_ENV === 'production';
  const urlCheck = checkDatabaseUrl(env);
  if (!urlCheck.ok && isProduction) return { stop: true, message: urlCheck.message, warnings: [] };
  const secretCheck = checkOriginSecret(env);
  if (!secretCheck.ok && isProduction) return { stop: true, message: secretCheck.message, warnings: [] };
  const warnings = [];
  if (!urlCheck.ok && urlCheck.code !== 'DATABASE_URL_LOCALHOST') warnings.push(urlCheck.message);
  // An unset secret is normal in local development. A short one is set but weak, so it is worth a warning.
  if (secretCheck.code === 'ORIGIN_SECRET_TOO_SHORT') warnings.push(secretCheck.message);
  if (isProduction && env.ALLOW_LOCAL_DATABASE_URL === 'true') warnings.push(ALLOW_LOCAL_WARNING);
  return { stop: false, warnings };
};

module.exports = { LOCAL_HOSTS, ORIGIN_SECRET_MIN_LENGTH, checkDatabaseUrl, checkOriginSecret, decideStart };

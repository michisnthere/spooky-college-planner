// backend/db/startupChecks.js
// Startup check for DATABASE_URL. Pure: no logging, no exit, so it can be unit tested.
// server.js decides what to do with the result (exit in production, warn elsewhere).
// Messages never contain the URL, user name or password.

const LOCAL_HOSTS = ['localhost', '127.0.0.1', '::1'];

const MESSAGES = {
  DATABASE_URL_MISSING: 'DATABASE_URL is not set. Set it to the pooled connection URL of the Neon database.',
  DATABASE_URL_INVALID: 'DATABASE_URL is not a valid connection URL.',
  DATABASE_URL_NO_HOST: 'DATABASE_URL has no host. Set it to the pooled connection URL of the Neon database.',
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
      `DATABASE_URL points at localhost (${host}). Set it to the pooled connection URL of the Neon database.`
    );
  }

  return { ok: true };
};

const ALLOW_LOCAL_WARNING = 'ALLOW_LOCAL_DATABASE_URL is set. Do not use it in a deployed environment.';

// Pure start decision for the config stage of startServer(). In production a failed DATABASE_URL
// check stops startup; outside production it does not (3.13), only a warning is returned (none for
// a localhost URL).
const decideStart = (env = process.env) => {
  const isProduction = env.NODE_ENV === 'production';
  const urlCheck = checkDatabaseUrl(env);
  if (!urlCheck.ok && isProduction) return { stop: true, message: urlCheck.message, warnings: [] };
  const warnings = [];
  if (!urlCheck.ok && urlCheck.code !== 'DATABASE_URL_LOCALHOST') warnings.push(urlCheck.message);
  if (isProduction && env.ALLOW_LOCAL_DATABASE_URL === 'true') warnings.push(ALLOW_LOCAL_WARNING);
  return { stop: false, warnings };
};

module.exports = { LOCAL_HOSTS, checkDatabaseUrl, decideStart };

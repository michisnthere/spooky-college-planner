// Feature: vercel-clerk-accounts, Property 6: Missing unpooled URL during a migration always stops
// with a safe message.
// **Validates: Requirements 3.5**
//
// Calls requireUnpooledUrl(env) from backend/db/connection.js with generated env objects.
// No database connection is opened: the module's pool is lazy and no query is run.
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { property } = require('../support/random');
const { requireUnpooledUrl } = require('../../backend/db/connection');

// Long enough that an accidental match with the fixed message text is not a concern.
const token = (rnd, min = 8, max = 20) => rnd.string({ minLength: min, maxLength: max, spaces: false });

// A secret-looking value. Many contain the substring "password", as the property asks.
function genSecret(rnd) {
  const kind = rnd.pick(['url', 'url', 'password', 'plain']);
  if (kind === 'url') {
    const user = token(rnd, 4, 10);
    const pass = rnd.bool() ? `password${token(rnd, 4, 12)}` : token(rnd);
    const host = `ep-${token(rnd, 6, 10).toLowerCase()}.${rnd.pick(['us-east-2', 'eu-central-1'])}.aws.neon.tech`;
    const scheme = rnd.pick(['postgres', 'postgresql']);
    const query = rnd.bool() ? '?sslmode=require' : '';
    return `${scheme}://${encodeURIComponent(user)}:${encodeURIComponent(pass)}@${host}/neondb${query}`;
  }
  if (kind === 'password') return `${token(rnd, 0, 6)}password${token(rnd, 4, 12)}`;
  return token(rnd);
}

// The unpooled variable is missing: absent, empty, or whitespace only.
function genMissing(rnd) {
  return rnd.pick([undefined, '', ' ', '\t', '  \t ', '\n']);
}

// An env in which a migration must stop: either on Vercel (DATABASE_URL may be set and must not be
// used), or off Vercel with no usable DATABASE_URL either.
function genEnv(rnd) {
  const env = {};
  const injected = [];
  const put = (name, value) => {
    env[name] = value;
    if (typeof value === 'string' && value.trim() !== '') injected.push(value);
  };

  const onVercel = rnd.bool();
  if (onVercel) {
    env.VERCEL = '1';
    if (rnd.bool(0.8)) put('DATABASE_URL', genSecret(rnd));
  } else {
    if (rnd.bool()) env.VERCEL = rnd.pick(['0', '', 'false']);
    const missingDb = genMissing(rnd);
    if (missingDb !== undefined) env.DATABASE_URL = missingDb;
  }

  const unpooled = genMissing(rnd);
  if (unpooled !== undefined || rnd.bool()) env.DATABASE_URL_UNPOOLED = unpooled;

  // Unrelated variables holding secret-looking values.
  const names = ['PGPASSWORD', 'CLERK_SECRET_KEY', 'POSTGRES_PASSWORD', 'DATABASE_SSL', 'PG_POOL_MAX'];
  for (const name of rnd.subset(names)) put(name, genSecret(rnd));
  for (let i = rnd.int(0, 4); i > 0; i -= 1) {
    put(`X_${token(rnd, 4, 8).toUpperCase().replace(/[^A-Z0-9]/g, 'Z')}`, genSecret(rnd));
  }
  return { env, injected, onVercel };
}

test('Property 6: missing DATABASE_URL_UNPOOLED stops with a message that names it and leaks no value', async () => {
  await property('missing unpooled URL', (rnd) => {
    const { env, injected } = genEnv(rnd);
    const result = requireUnpooledUrl(env);

    assert.equal(result.ok, false, `expected a stop decision for env ${JSON.stringify(Object.keys(env))}`);
    assert.equal(result.url, undefined, 'a stop decision must not carry a URL');
    assert.equal(typeof result.message, 'string');
    assert.ok(result.message.includes('DATABASE_URL_UNPOOLED'), 'message must name DATABASE_URL_UNPOOLED');
    for (const value of injected) {
      assert.ok(!result.message.includes(value), 'message contains an injected env value');
      // The password part of a URL must not leak on its own either.
      try {
        const password = decodeURIComponent(new URL(value).password);
        if (password) assert.ok(!result.message.includes(password), 'message contains a password');
      } catch { /* not a URL */ }
    }
  }, { runs: 300 });
});

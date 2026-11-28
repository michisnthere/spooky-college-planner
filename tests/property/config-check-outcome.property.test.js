// Feature: vercel-clerk-accounts, Property 3: Config check outcome depends only on configuration
// state and route category, not on unrelated request content.
// **Validates: Requirements 2.1, 2.2, 2.3, 2.4, 2.6**
//
// Drives the middleware from backend/middleware/configCheck.js directly with fake req/res objects.
// No database connection and no HTTP server are used.
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { property } = require('../support/random');
const { createConfigCheck, CONFIG_ERROR_BODY } = require('../../backend/middleware/configCheck');

const token = (rnd, min = 12, max = 24) => rnd.string({ minLength: min, maxLength: max, spaces: false, unicode: false });

// DATABASE_URL states. `bad` is the expected outcome from Requirements 2.1 and 2.2.
function genDatabase(rnd) {
  const user = token(rnd, 6, 10);
  const password = token(rnd);
  const kind = rnd.pick(['absent', 'blank', 'localhost', 'remote', 'remote']);
  if (kind === 'absent') return { kind, bad: true, value: undefined, password: null };
  if (kind === 'blank') return { kind, bad: true, value: rnd.pick(['', ' ', '\t', '  \t ']), password: null };
  if (kind === 'localhost') {
    const host = rnd.pick(['localhost', 'LOCALHOST', 'LocalHost.', '127.0.0.1', '[::1]']);
    const port = rnd.bool() ? `:${rnd.int(1, 65535)}` : '';
    return { kind, bad: true, value: `postgres://${user}:${password}@${host}${port}/db`, password };
  }
  const host = `ep-${token(rnd, 6, 10).toLowerCase()}-pooler.${rnd.pick(['us-east-2', 'eu-central-1'])}.aws.neon.tech`;
  return { kind, bad: false, value: `postgresql://${user}:${password}@${host}/neondb?sslmode=require`, password };
}

// One Clerk key: present (random secret), absent, or blank.
function genKey(rnd, prefix) {
  const kind = rnd.pick(['present', 'present', 'absent', 'blank']);
  if (kind === 'present') return { ok: true, value: `${prefix}${token(rnd, 20, 40)}` };
  if (kind === 'absent') return { ok: false, value: undefined };
  return { ok: false, value: rnd.pick(['', ' ', '\t']) };
}

// Random /api path other than /api/health. `account` is the route category from Requirement 2.3.
function genPath(rnd) {
  const tail = () => (rnd.bool(0.3) ? '/' : '');
  const segment = () => token(rnd, 1, 8);
  const accountPaths = [
    () => '/api/account',
    () => `/api/account/${segment()}`,
    () => '/api/account/merge-guest',
    () => '/api/account/guest-summary',
  ];
  const guestPaths = [
    () => '/api/colleges',
    () => `/api/colleges/${rnd.int(1, 9999)}`,
    () => `/api/colleges/${rnd.int(1, 9999)}/checklist`,
    () => '/api/students',
    () => '/api/applications',
    () => '/api/deadlines',
    () => `/api/lookup/${segment()}`,
    () => '/api/accounts', // Not under /api/account/.
    () => `/api/account${segment()}`, // e.g. /api/accountX, not under /api/account/.
    () => '/api/health/extra', // Not the health route itself.
    () => `/api/${segment()}`,
  ];
  const account = rnd.bool();
  let path = rnd.pick(account ? accountPaths : guestPaths)();
  if (!account && /^\/api\/account(\/|$)/i.test(path)) path = '/api/colleges'; // Random segment collision guard.
  if (path.toLowerCase().replace(/\/+$/, '') === '/api/health') path = '/api/colleges';
  path = rnd.caseVariant(path) + tail();
  const query = rnd.bool() ? `?${token(rnd, 1, 6)}=${encodeURIComponent(rnd.string({ maxLength: 10 }))}` : '';
  return { account, url: path + query };
}

function genHeaders(rnd) {
  const headers = {};
  for (let i = rnd.int(0, 4); i > 0; i -= 1) {
    const name = rnd.pick(['x-guest-id', 'content-type', 'accept', 'user-agent', 'x-custom', 'cookie']);
    headers[name] = rnd.string({ maxLength: 20 });
  }
  const hasAuth = rnd.bool(0.4);
  if (hasAuth) headers.authorization = rnd.pick(['', 'Bearer ', `Bearer ${token(rnd)}`, token(rnd)]);
  return { headers, hasAuth };
}

function genBody(rnd) {
  return rnd.pick([
    () => undefined,
    () => ({}),
    () => ({ name: rnd.string(), majors: [rnd.string()] }),
    () => rnd.string({ maxLength: 30 }),
  ])();
}

function fakeRequest({ method, url, headers, body }) {
  return {
    method,
    url,
    originalUrl: url,
    headers,
    body,
    get(name) {
      return headers[String(name).toLowerCase()];
    },
  };
}

function fakeResponse() {
  const res = { statusCode: null, body: null, calls: 0 };
  res.status = (code) => {
    res.calls += 1;
    res.statusCode = code;
    return res;
  };
  res.json = (payload) => {
    res.calls += 1;
    res.body = payload;
    return res;
  };
  return res;
}

test('Property 3: config check outcome depends only on configuration state and route category', async () => {
  await property('config check outcome', (rnd) => {
    const db = genDatabase(rnd);
    const secret = genKey(rnd, 'sk_test_');
    const publishable = genKey(rnd, 'pk_test_');
    const env = { VERCEL: '1' };
    if (db.value !== undefined) env.DATABASE_URL = db.value;
    if (secret.value !== undefined) env.CLERK_SECRET_KEY = secret.value;
    if (publishable.value !== undefined) env.CLERK_PUBLISHABLE_KEY = publishable.value;
    // The local-URL override must not rescue a localhost URL on Vercel.
    if (rnd.bool(0.3)) env.ALLOW_LOCAL_DATABASE_URL = 'true';

    const logs = [];
    const check = createConfigCheck(env, { log: (message) => logs.push(String(message)) });

    // Several requests per configuration, so the cached status and once-only logging are exercised too.
    for (let r = rnd.int(1, 4); r > 0; r -= 1) {
      const path = genPath(rnd);
      const { headers, hasAuth } = genHeaders(rnd);
      const method = rnd.pick(['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD']);
      const req = fakeRequest({ method, url: path.url, headers, body: genBody(rnd) });
      const res = fakeResponse();
      let nextCalls = 0;
      check(req, res, () => {
        nextCalls += 1;
      });

      const needsAccount = path.account || hasAuth;
      const expectReject = db.bad || (needsAccount && !(secret.ok && publishable.ok));
      const context = JSON.stringify({ env, method, url: path.url, headers, needsAccount });

      if (expectReject) {
        assert.equal(nextCalls, 0, `next() must not run: ${context}`);
        assert.equal(res.statusCode, 503, `status: ${context}`);
        assert.deepEqual(res.body, { ...CONFIG_ERROR_BODY }, `body: ${context}`);
        const text = JSON.stringify(res.body);
        for (const secretValue of [db.value, db.password, secret.value, publishable.value]) {
          if (typeof secretValue === 'string' && secretValue.trim().length >= 8) {
            assert.ok(!text.includes(secretValue.trim()), `body leaks a secret: ${context}`);
          }
        }
      } else {
        assert.equal(nextCalls, 1, `next() must run once: ${context}`);
        assert.equal(res.calls, 0, `response must not be touched: ${context}`);
      }
    }

    // Requirement 2.1-2.3: the logged reason never contains the URL, password or keys.
    const logText = logs.join('\n');
    for (const secretValue of [db.value, db.password, secret.value, publishable.value]) {
      if (typeof secretValue === 'string' && secretValue.trim().length >= 8) {
        assert.ok(!logText.includes(secretValue.trim()), `log leaks a secret: ${logText}`);
      }
    }
  });
});

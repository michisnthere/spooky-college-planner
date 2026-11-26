// Vercel migration, task 72: frontend/vercel.json serves the static frontend, forwards /api/* to the
// Render API with the x-origin-secret header, and sends the same security headers as the API.
// Run with: node --test tests/vercel-config.test.js
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const FILE = path.join(ROOT, 'frontend', 'vercel.json');
const raw = fs.readFileSync(FILE, 'utf8');
const config = JSON.parse(raw);
const routes = config.routes;

// The headers helmet sends in production, read from the real middleware.
function helmetProductionHeaders() {
  const saved = process.env.NODE_ENV;
  process.env.NODE_ENV = 'production';
  try {
    delete require.cache[require.resolve('../backend/middleware/security')];
    const { securityHeaders } = require('../backend/middleware/security');
    const headers = {};
    securityHeaders()({}, { setHeader: (k, v) => { headers[k.toLowerCase()] = String(v); }, removeHeader() {} }, () => {});
    return headers;
  } finally {
    if (saved === undefined) delete process.env.NODE_ENV; else process.env.NODE_ENV = saved;
  }
}

// "a b;c d" -> { a: 'b', c: 'd' }, so directive order and spacing do not matter.
const directives = (csp) => Object.fromEntries(csp.split(';').map((d) => d.trim()).filter(Boolean)
  .map((d) => { const [name, ...values] = d.split(/\s+/); return [name, values.join(' ')]; }));

const lowerKeys = (obj) => Object.fromEntries(Object.entries(obj).map(([k, v]) => [k.toLowerCase(), v]));

test('vercel.json parses, names the schema, and uses only routes (no rewrites, headers, redirects or cleanUrls)', () => {
  assert.equal(config.$schema, 'https://openapi.vercel.sh/vercel.json');
  assert.ok(Array.isArray(routes) && routes.length === 3, 'expected exactly three routes');
  for (const key of ['rewrites', 'headers', 'redirects', 'cleanUrls', 'trailingSlash']) {
    assert.equal(key in config, false, `${key} cannot be combined with routes`);
  }
});

test('route order: security headers first with continue, the /api proxy next, the filesystem last', () => {
  assert.equal(routes[0].src, '/(.*)');
  assert.equal(routes[0].continue, true);
  assert.equal(routes[0].dest, undefined, 'the headers route must not redirect anything');
  assert.equal(routes[1].src, '/api/(.*)');
  assert.deepEqual(routes[2], { handle: 'filesystem' });
});

test('the /api route forwards to an https onrender.com host and keeps the /api prefix', () => {
  const dest = new URL(routes[1].dest.replace('$1', 'colleges'));
  assert.equal(dest.protocol, 'https:');
  assert.match(dest.hostname, /^[a-z0-9-]+\.onrender\.com$/);
  assert.equal(dest.pathname, '/api/colleges');
  assert.match(routes[1].dest, /\/api\/\$1$/);
});

test('the /api route sets x-origin-secret from the ORIGIN_SECRET environment variable', () => {
  assert.deepEqual(routes[1].transforms, [{
    type: 'request.headers',
    op: 'set',
    target: { key: 'x-origin-secret' },
    args: '$ORIGIN_SECRET',
    env: ['ORIGIN_SECRET'],
  }]);
});

test('the CSP matches the API helmet policy in production, directive for directive', () => {
  const ours = directives(lowerKeys(routes[0].headers)['content-security-policy']);
  const helmet = directives(helmetProductionHeaders()['content-security-policy']);
  assert.deepEqual(ours, helmet);
  assert.equal(ours['connect-src'], "'self'");
  assert.equal(ours['script-src'], "'self'");
  assert.ok('upgrade-insecure-requests' in ours);
});

test('every other helmet header is sent by Vercel with the same value', () => {
  const ours = lowerKeys(routes[0].headers);
  const helmet = helmetProductionHeaders();
  for (const [name, value] of Object.entries(helmet)) {
    if (name === 'content-security-policy') continue;
    assert.equal(ours[name], value, name);
  }
  for (const name of ['strict-transport-security', 'x-content-type-options', 'referrer-policy', 'x-frame-options']) {
    assert.ok(ours[name], `${name} missing`);
  }
});

test('vercel.json holds no secret value, connection string or API key', () => {
  assert.equal(/postgres(ql)?:\/\//.test(raw), false);
  // The only mention of the secret is the $ORIGIN_SECRET reference and its env name.
  const withoutRefs = raw.replace(/\$ORIGIN_SECRET/g, '').replace(/"ORIGIN_SECRET"/g, '');
  assert.equal(withoutRefs.includes('ORIGIN_SECRET'), false);
  assert.equal(/[0-9a-f]{32,}/i.test(raw), false, 'looks like a hard-coded secret');
  assert.equal(/api_key|exampleAPIKey/i.test(raw), false);
});

test('the frontend still calls same-origin /api, so the proxy needs no client change', async () => {
  const { pathToFileURL } = require('node:url');
  const client = await import(pathToFileURL(path.join(ROOT, 'frontend', 'js', 'api', 'client.js')).href);
  delete globalThis.SPOOKY_API_BASE_URL;
  assert.equal(client.getBaseUrl(), '');
  for (const page of ['index.html', 'deadlines.html']) {
    const html = fs.readFileSync(path.join(ROOT, 'frontend', page), 'utf8');
    assert.equal(/onrender\.com|SPOOKY_API_BASE_URL/.test(html), false, page);
  }
});

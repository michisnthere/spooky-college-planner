// vercel-clerk-accounts task 2.4: the root vercel.json and the removal of the Render/proxy work.
// CSP directive parity and the sync-script drift check live in tests/csp-directives.test.js.
// Requirements 1.6, 4.1, 4.2, 4.3, 4.4, 4.6, 4.7.
// Run with: node --test tests/vercel-config.test.js
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const raw = fs.readFileSync(path.join(ROOT, 'vercel.json'), 'utf8');
const config = JSON.parse(raw);

const lowerKeys = (list) => Object.fromEntries((list || []).map(({ key, value }) => [key.toLowerCase(), value]));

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
    delete require.cache[require.resolve('../backend/middleware/security')];
  }
}

// Every file under dir, skipping node_modules and dot-folders.
function walk(dir) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name.startsWith('.')) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walk(full));
    else out.push(full);
  }
  return out;
}

test('vercel.json parses as an object with the schema, the express framework and a headers array', () => {
  assert.equal(typeof config, 'object');
  assert.equal(config.$schema, 'https://openapi.vercel.sh/vercel.json');
  assert.equal(config.framework, 'express');
  assert.ok(Array.isArray(config.headers) && config.headers.length >= 1, 'expected a headers array');
});

test('vercel.json has no proxy routes to an external host (Req 4.3)', () => {
  for (const key of ['routes', 'rewrites', 'redirects']) {
    for (const entry of config[key] || []) {
      const target = String(entry.destination || entry.dest || '');
      assert.equal(/^https?:\/\//i.test(target), false, `${key} sends ${entry.source || entry.src} to ${target}`);
    }
  }
  assert.equal(/onrender\.com/i.test(raw), false, 'vercel.json still names a Render host');
});

test('the static-file headers rule matches every path (Req 4.7)', () => {
  assert.equal(config.headers[0].source, '/(.*)');
  assert.ok(config.headers[0].headers.length > 0, 'rule has no headers');
});

test('every non-CSP header helmet sets in production has the same value in vercel.json (Req 4.6)', () => {
  const ours = lowerKeys(config.headers[0].headers);
  const helmet = helmetProductionHeaders();
  const shared = Object.keys(helmet).filter((name) => name !== 'content-security-policy');
  assert.ok(shared.length >= 10, `helmet only set ${shared.length} headers`);
  for (const name of shared) assert.equal(ours[name], helmet[name], name);
  assert.ok(ours['content-security-policy'], 'vercel.json sends no CSP');
  // Nothing extra beyond helmet's set: an unreviewed header would be a silent difference.
  for (const name of Object.keys(ours)) assert.ok(name in helmet, `vercel.json adds ${name}, helmet does not`);
});

test('vercel.json holds no connection string, key or long hex secret', () => {
  assert.equal(/postgres(ql)?:\/\//i.test(raw), false);
  assert.equal(/[0-9a-f]{32,}/i.test(raw), false);
  assert.equal(/sk_(live|test)_|api_key/i.test(raw), false);
});

test('render.yaml, public/vercel.json, frontend/vercel.json and the origin-secret middleware are gone (Req 4.1-4.3)', () => {
  for (const rel of ['render.yaml', 'public/vercel.json', 'frontend/vercel.json', 'backend/middleware/originSecret.js']) {
    assert.equal(fs.existsSync(path.join(ROOT, rel)), false, `${rel} still exists`);
  }
});

test('no file under backend/ or tests/ mentions the origin secret (Req 4.2, 4.4)', () => {
  // Built at run time so this file does not match itself.
  const needles = ['ORIGIN' + '_SECRET', 'createOrigin' + 'SecretCheck'];
  const hits = [];
  for (const file of [...walk(path.join(ROOT, 'backend')), ...walk(path.join(ROOT, 'tests'))]) {
    const text = fs.readFileSync(file, 'utf8');
    for (const needle of needles) if (text.includes(needle)) hits.push(`${path.relative(ROOT, file)}: ${needle}`);
  }
  assert.deepEqual(hits, []);
});

test('the frontend calls same-origin /api paths (Req 1.6)', async () => {
  const { pathToFileURL } = require('node:url');
  const client = await import(pathToFileURL(path.join(ROOT, 'public', 'js', 'api', 'client.js')).href);
  delete globalThis.SPOOKY_API_BASE_URL;
  assert.equal(client.getBaseUrl(), '');
  for (const page of ['index.html', 'deadlines.html']) {
    const html = fs.readFileSync(path.join(ROOT, 'public', page), 'utf8');
    assert.equal(/onrender\.com|SPOOKY_API_BASE_URL/.test(html), false, page);
  }
});

// vercel-clerk-accounts task 1.8: property test for production static serving.
// Property 2: Non-API paths in production never serve a file.
// **Validates: Requirements 1.5**
// Run with: node --test tests/property/production-no-static.property.test.js
//
// node --test runs each file in its own process, so the env is set here before backend/app.js is
// required. The env-file loader is stubbed so local .env files cannot change NODE_ENV or add
// VERCEL. No request reaches a route that queries the database, and the pg pool connects lazily,
// so no database connection is opened.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const fc = require('fast-check');

const ROOT = path.join(__dirname, '..', '..');
const PAGES_DIR = path.join(ROOT, 'public');

process.env.NODE_ENV = 'production';
delete process.env.VERCEL;
require('../../backend/config/env').loadEnv = () => [];
const app = require('../../backend/app');

// Every file under the pages directory, as a URL path ("/css/style.css"), so the generator hits
// real files that express.static would serve if it were registered.
const listFiles = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
  if (entry.name === 'node_modules' || entry.name.startsWith('.')) return [];
  const full = path.join(dir, entry.name);
  return entry.isDirectory() ? listFiles(full) : [full];
});
const REAL_FILES = listFiles(PAGES_DIR).map((f) => '/' + path.relative(PAGES_DIR, f).split(path.sep).join('/'));

// Express routing is case-insensitive, so "/API/x" counts as an /api path and is excluded too.
const startsWithApi = (p) => p.toLowerCase().startsWith('/api');

// Raw request so the path is sent as generated (no client-side normalisation of "..", "%" etc.).
const rawGet = (port, rawPath) => new Promise((resolve, reject) => {
  const req = http.request({ host: '127.0.0.1', port, method: 'GET', path: rawPath }, (res) => {
    let text = '';
    res.setEncoding('utf8');
    res.on('data', (c) => { text += c; });
    res.on('end', () => resolve({ status: res.statusCode, contentType: res.headers['content-type'] || '', text }));
  });
  req.on('error', reject);
  req.end();
});

const segmentChars = fc.constantFrom(
  ...'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789-_.~%!$&\'()*+,;=:@'.split(''));
const segment = fc.oneof(
  fc.string({ unit: segmentChars, minLength: 0, maxLength: 12 }),
  fc.constantFrom('..', '.', 'index.html', 'css', 'js', 'assets', 'fonts', '%2e%2e', '%2F', 'favicon.ico'),
);
const randomPath = fc.array(segment, { minLength: 0, maxLength: 5 }).map((segs) => '/' + segs.join('/'));
const realFilePath = fc.constantFrom('/', ...REAL_FILES);
const withQuery = (arb) => fc.tuple(arb, fc.option(fc.constantFrom('?x=1', '?', '?v=2&a=b', '#frag'), { nil: '' }))
  .map(([p, q]) => p + q);
const nonApiPath = withQuery(fc.oneof(realFilePath, randomPath)).filter((p) => !startsWithApi(p));

test('Property 2: in production every non-/api path gets the JSON 404 envelope, never a file', async () => {
  assert.ok(REAL_FILES.includes('/index.html'), `expected index.html under ${PAGES_DIR}`);
  // The local-pages slot exists but nothing is mounted in it when only the app is built.
  assert.equal(app.get('localPages').stack.length, 0);

  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  try {
    await fc.assert(
      fc.asyncProperty(nonApiPath, async (p) => {
        const r = await rawGet(port, p);
        assert.equal(r.status, 404, `status for ${p}`);
        assert.match(r.contentType, /application\/json/, `content-type for ${p}`);
        assert.deepEqual(JSON.parse(r.text), { success: false, error: 'Route not found', code: 'NOT_FOUND' });
        assert.doesNotMatch(r.text, /<html|<!doctype/i);
      }),
      { numRuns: 300 },
    );
  } finally {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
});

// vercel-clerk-accounts task 2.3: the shared CSP module and scripts/sync-vercel-headers.js.
// Run with: node --test tests/csp-directives.test.js
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const ROOT = path.join(__dirname, '..');
const { baseDirectives, buildDirectives, renderCsp } = require('../backend/middleware/cspDirectives');
const sync = require('../scripts/sync-vercel-headers');

// Runs helmet from security.js under the given NODE_ENV and returns its CSP header.
function helmetCsp(nodeEnv) {
  const saved = process.env.NODE_ENV;
  process.env.NODE_ENV = nodeEnv;
  try {
    delete require.cache[require.resolve('../backend/middleware/security')];
    const { securityHeaders } = require('../backend/middleware/security');
    const headers = {};
    securityHeaders()({}, { setHeader: (k, v) => { headers[k.toLowerCase()] = String(v); }, removeHeader() {} }, () => {});
    return headers['content-security-policy'];
  } finally {
    if (saved === undefined) delete process.env.NODE_ENV; else process.env.NODE_ENV = saved;
    delete require.cache[require.resolve('../backend/middleware/security')];
  }
}

test('helmet in security.js sends exactly the shared directives, in development and production', () => {
  assert.equal(helmetCsp('development'), renderCsp(buildDirectives({ production: false })));
  assert.equal(helmetCsp('production'), renderCsp(buildDirectives({ production: true })));
});

test('upgrade-insecure-requests is production only and renders as a bare flag', () => {
  assert.equal('upgrade-insecure-requests' in buildDirectives(), false);
  assert.deepEqual(buildDirectives({ production: true })['upgrade-insecure-requests'], []);
  assert.match(renderCsp(buildDirectives({ production: true })), /;upgrade-insecure-requests$/);
});

test('buildDirectives returns a copy, so callers cannot change the shared object', () => {
  const copy = buildDirectives();
  copy['script-src'].push('https://evil.example');
  copy['new-directive'] = ['x'];
  assert.deepEqual(buildDirectives()['script-src'], ["'self'"]);
  assert.equal(Object.isFrozen(baseDirectives), true);
  assert.equal(Object.isFrozen(baseDirectives['script-src']), true);
});

test('renderCsp handles an empty object and joins values with single spaces', () => {
  assert.equal(renderCsp({}), '');
  assert.equal(renderCsp({ 'img-src': ["'self'", 'data:'], 'block-all-mixed-content': [] }), "img-src 'self' data:;block-all-mixed-content");
});

test('the committed root vercel.json is what the sync script would write (no drift)', () => {
  const out = execFileSync(process.execPath, [path.join(ROOT, 'scripts', 'sync-vercel-headers.js'), '--check'], { encoding: 'utf8' });
  assert.match(out, /in sync/);
});

test('sync script: one /(.*) rule, CSP first, no routes or rewrites, existing keys kept', () => {
  const config = sync.buildConfig({ $schema: 'x', framework: 'express', functions: { 'index.js': { maxDuration: 10 } } });
  assert.equal(config.functions['index.js'].maxDuration, 10);
  assert.equal(config.headers.length, 1);
  assert.equal(config.headers[0].source, '/(.*)');
  assert.equal(config.headers[0].headers[0].key, 'Content-Security-Policy');
  for (const key of ['routes', 'rewrites', 'redirects']) assert.equal(key in config, false, key);
  const fresh = sync.buildConfig(null);
  assert.equal(fresh.$schema, 'https://openapi.vercel.sh/vercel.json');
  assert.equal(JSON.stringify(fresh).includes('onrender.com'), false);
});

test('the Render files are gone', () => {
  assert.equal(fs.existsSync(path.join(ROOT, 'render.yaml')), false);
  assert.equal(fs.existsSync(path.join(ROOT, 'public', 'vercel.json')), false);
  assert.equal(fs.existsSync(path.join(ROOT, 'frontend', 'vercel.json')), false);
});

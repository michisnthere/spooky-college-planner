// vercel-clerk-accounts task 1.3: the root index.js is the Vercel entry point and exports the
// Express app from backend/app.js unchanged (Requirements 1.1, 1.2, 1.3).
// Run with: node --test tests/vercel-entry.test.js
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');

const ROOT = path.join(__dirname, '..');
const entry = require('../index');
const app = require('../backend/app');

test('root index.js exports the same Express app object as backend/app.js', () => {
  assert.equal(entry, app);
  assert.equal(typeof entry, 'function');
  assert.equal(typeof entry.handle, 'function', 'expected an Express app (has handle)');
  assert.equal(typeof entry.use, 'function');
});

test('the entry file is a one-line re-export (comments aside) with no listen or exit', () => {
  const src = fs.readFileSync(path.join(ROOT, 'index.js'), 'utf8');
  const code = src.split(/\r?\n/).filter((l) => l.trim() && !l.trim().startsWith('//'));
  assert.deepEqual(code, ["module.exports = require('./backend/app');"]);
});

test('the entry file records which layout the build confirmed', () => {
  const src = fs.readFileSync(path.join(ROOT, 'index.js'), 'utf8');
  assert.match(src, /Layout: root index\.js/);
  assert.match(src, /Detection by `npx vercel build`/);
});

test('only one entry layout ships: no api/index.js next to the root index.js', () => {
  assert.equal(fs.existsSync(path.join(ROOT, 'api', 'index.js')), false);
});

test('requiring the entry does not open a listening server', async () => {
  // Express's listen returns an http.Server; spy on Server.prototype.listen for a fresh require.
  const original = http.Server.prototype.listen;
  let calls = 0;
  http.Server.prototype.listen = function (...args) { calls += 1; return original.apply(this, args); };
  try {
    delete require.cache[require.resolve('../index')];
    require('../index');
  } finally {
    http.Server.prototype.listen = original;
  }
  assert.equal(calls, 0);
});

test('the exported app answers an unknown /api path with the NOT_FOUND envelope', async () => {
  const server = http.createServer(entry);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    const { port } = server.address();
    const res = await fetch(`http://127.0.0.1:${port}/api/no-such-route-xyz`, { method: 'PATCH' });
    assert.equal(res.status, 404);
    const body = await res.json();
    assert.equal(body.success, false);
    assert.equal(body.code, 'NOT_FOUND');
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

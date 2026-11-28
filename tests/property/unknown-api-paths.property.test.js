// vercel-clerk-accounts task 1.7, Property 1: unknown /api paths always get the NOT_FOUND envelope.
// For any sub-path under /api that matches no mounted route, and any of GET/POST/PATCH/DELETE,
// the app answers 404 with { success: false, code: 'NOT_FOUND' }. Also covers Requirement 1.8:
// a method no route defines on an existing /api path gives the same 404, never 405.
// No database connection is opened: every request generated here falls through to the 404 handler.
// Run with: node --test tests/property/unknown-api-paths.property.test.js  (replay: PBT_SEED=<n>)
'use strict';

// Set before the app loads: the limiters read their limits at startup, and the Vercel config check
// must stay off so a local .env without production settings cannot turn 404s into 503s.
process.env.RATE_LIMIT_MAX = '1000000';
process.env.RATE_LIMIT_LOOKUP_MAX = '1000000';
delete process.env.VERCEL;

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { property } = require('../support/random');

const app = require('../../backend/app');

const METHODS = ['GET', 'POST', 'PATCH', 'DELETE'];
// First path segments the app routes (Express matching is case-insensitive).
const KNOWN_FIRST = ['health', 'ready', 'colleges', 'lookup', 'applications', 'deadlines', 'students'];
const SEGMENT_CHARS = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789-_~';
const UNICODE = ['é', 'ñ', 'ж', '中', '🎓', '👻', ' '];

// **Validates: Requirements 1.7**

let server;
let base;

test.before(async () => {
  server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${server.address().port}`;
});

test.after(async () => {
  await new Promise((resolve) => server.close(resolve));
});

// One non-empty path segment; never "." or ".." (fetch would normalize those away).
function segment(rnd) {
  let out = '';
  for (let i = rnd.int(1, 10); i > 0; i -= 1) {
    out += rnd.bool(0.9) ? rnd.pick([...SEGMENT_CHARS]) : rnd.pick(UNICODE);
  }
  return out;
}

const isKnownFirst = (raw) => KNOWN_FIRST.includes(raw.toLowerCase());

// A sub-path (after "/api") that no route matches.
function unknownSubPath(rnd) {
  const kind = rnd.int(0, 3);
  let segments;
  if (kind === 0) {
    // Bare /api or /api/ : no route is mounted on the prefix itself.
    return rnd.bool() ? '' : '/';
  }
  if (kind === 1) {
    // Unknown first segment, sometimes a known name with extra characters ("collegesX").
    let first = rnd.bool(0.3) ? rnd.caseVariant(rnd.pick(KNOWN_FIRST)) + segment(rnd) : segment(rnd);
    while (isKnownFirst(first)) first = segment(rnd);
    segments = [first, ...Array.from({ length: rnd.int(0, 3) }, () => segment(rnd))];
  } else if (kind === 2) {
    // Known router, too many segments for any of its routes.
    const id = segment(rnd);
    let mid = segment(rnd);
    while (mid.toLowerCase() === 'checklist') mid = segment(rnd);
    segments = rnd.pick([
      ['colleges', id, mid, segment(rnd)],
      ['colleges', id, 'checklist', segment(rnd), segment(rnd)],
      ['applications', id, mid, segment(rnd)],
      ['deadlines', id, segment(rnd)],
      ['students', id],
      ['health', segment(rnd)],
      ['ready', segment(rnd)],
    ]);
  } else {
    // /api/lookup/<anything but "college">.
    let sub = segment(rnd);
    while (sub.toLowerCase() === 'college') sub = segment(rnd);
    segments = ['lookup', sub];
  }
  let path = '/' + segments.map(encodeURIComponent).join('/');
  if (rnd.bool(0.2)) path += '/';
  if (rnd.bool(0.2)) path += `?q=${encodeURIComponent(segment(rnd))}`;
  return path;
}

// Existing /api paths paired with methods no route defines for them (Requirement 1.8).
function wrongMethodRequest(rnd) {
  const id = encodeURIComponent(segment(rnd));
  const item = encodeURIComponent(segment(rnd));
  return rnd.pick([
    { path: '/health', methods: ['POST', 'PATCH', 'DELETE'] },
    { path: '/ready', methods: ['POST', 'PATCH', 'DELETE'] },
    { path: '/colleges', methods: ['PATCH', 'DELETE'] },
    { path: `/colleges/${id}`, methods: ['GET', 'POST'] },
    { path: `/colleges/${id}/checklist`, methods: ['PATCH', 'DELETE'] },
    { path: `/colleges/${id}/checklist/${item}`, methods: ['GET', 'POST'] },
    { path: '/applications', methods: ['GET', 'PATCH', 'DELETE'] },
    { path: `/applications/${id}`, methods: ['POST', 'PATCH', 'DELETE'] },
    { path: `/applications/${id}/status`, methods: ['GET', 'POST', 'DELETE'] },
    { path: `/deadlines/${id}`, methods: ['POST', 'DELETE'] },
    { path: '/lookup/college', methods: ['POST', 'PATCH', 'DELETE'] },
    { path: '/students', methods: ['GET', 'PATCH', 'DELETE'] },
  ]);
}

async function assertNotFound(method, subPath) {
  const init = { method };
  if (method === 'POST' || method === 'PATCH') {
    init.headers = { 'Content-Type': 'application/json' };
    init.body = '{}';
  }
  const res = await fetch(`${base}/api${subPath}`, init);
  const label = `${method} /api${subPath}`;
  assert.notEqual(res.status, 405, `${label} returned 405`);
  assert.equal(res.status, 404, `${label} returned ${res.status}`);
  assert.match(res.headers.get('content-type') || '', /application\/json/, `${label} is not JSON`);
  const body = await res.json();
  assert.equal(body.success, false, `${label} body.success`);
  assert.equal(body.code, 'NOT_FOUND', `${label} body.code`);
}

test('Property 1: any unknown /api path with GET/POST/PATCH/DELETE gives 404 NOT_FOUND', async () => {
  await property('unknown /api paths get NOT_FOUND', async (rnd) => {
    await assertNotFound(rnd.pick(METHODS), unknownSubPath(rnd));
  }, { runs: 200 });
});

test('Property 1 (Req 1.8): an undefined method on an existing /api path gives 404, never 405', async () => {
  await property('wrong method on existing path gets NOT_FOUND', async (rnd) => {
    const { path, methods } = wrongMethodRequest(rnd);
    await assertNotFound(rnd.pick(methods), path);
  }, { runs: 150 });
});

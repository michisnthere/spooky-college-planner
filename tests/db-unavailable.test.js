// Task 3.6 (bugfix spec add-college-db-majors-checklist): database outages return
// 503 DATABASE_UNAVAILABLE with a credential-free message, other errors keep their status and code,
// and the Add College form keeps the user's data and shows a readable message.
// The live cases spawn backend/server.js on port 3980 against an unreachable database, so no rows are created.
// Run with: node --test tests/db-unavailable.test.js
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const net = require('node:net');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { randomUUID } = require('node:crypto');
const { pathToFileURL } = require('node:url');
const { JSDOM } = require('jsdom');
const {
  DatabaseUnavailableError,
  isConnectionError,
  sendError,
  wrapError,
} = require('../backend/db/errors');
const { localDate } = require('./support/backend');

const ROOT = path.join(__dirname, '..');
const PORT = 3980;
const BASE = `http://127.0.0.1:${PORT}`;
const SECRET = 'secretpw';
const UNREACHABLE = `postgresql://u:${SECRET}@127.0.0.1:1/x`;
const BANNED = [SECRET, 'u:', 'postgresql://', 'ECONNREFUSED'];
const UNAVAILABLE = 'The database is unavailable right now';

const withCode = (code, message = `error ${code}`) => Object.assign(new Error(message), { code });

// Minimal Express-like response that records what sendError writes.
function recordingResponse() {
  const res = { statusCode: null, body: null };
  res.status = (code) => { res.statusCode = code; return res; };
  res.json = (body) => { res.body = body; return res; };
  return res;
}

// ---------- isConnectionError, wrapError, sendError ----------

test('isConnectionError is true for network, PostgreSQL connection and auth failures', () => {
  for (const code of ['ECONNREFUSED', 'ENOTFOUND', '57P03', '28P01']) {
    assert.equal(isConnectionError(withCode(code)), true, code);
  }
  const both = new AggregateError([withCode('ECONNREFUSED', 'connect ECONNREFUSED ::1:5432'), withCode('ECONNREFUSED', '')], '');
  assert.equal(isConnectionError(both), true, 'AggregateError of two ECONNREFUSED');
  // Edge cases: pg messages without a code, and an already wrapped error.
  assert.equal(isConnectionError(new Error('timeout exceeded when trying to connect')), true);
  assert.equal(isConnectionError(new Error('Connection terminated unexpectedly')), true);
  assert.equal(isConnectionError(new DatabaseUnavailableError(withCode('ECONNREFUSED'))), true);
});

test('isConnectionError is false for query errors, validation errors and mixed or empty aggregates', () => {
  assert.equal(isConnectionError(withCode('23505', 'duplicate key value violates unique constraint')), false, '23505');
  assert.equal(isConnectionError(withCode('22P02', 'invalid input syntax for type uuid')), false, '22P02');
  assert.equal(isConnectionError(new Error('College name is required')), false, 'validation error');
  // Edge cases.
  assert.equal(isConnectionError(new AggregateError([], '')), false, 'empty AggregateError');
  assert.equal(isConnectionError(new AggregateError([withCode('ECONNREFUSED'), withCode('23505')], '')), false, 'mixed AggregateError');
  assert.equal(isConnectionError(null), false);
  assert.equal(isConnectionError(undefined), false);
});

test('DatabaseUnavailableError, wrapError and sendError keep other statuses and codes', () => {
  const driver = withCode('ECONNREFUSED', `connect ECONNREFUSED 127.0.0.1:5432 ${UNREACHABLE}`);
  const wrapped = wrapError(driver, 'Failed to add college: ');
  assert.ok(wrapped instanceof DatabaseUnavailableError);
  assert.equal(wrapped.status, 503);
  assert.equal(wrapped.code, 'DATABASE_UNAVAILABLE');
  assert.equal(wrapped.message, UNAVAILABLE);
  assert.equal(wrapped.cause, driver, 'the original error stays on cause for the server log');
  assert.equal(wrapError(wrapped, 'Failed: '), wrapped, 'an already wrapped error is returned unchanged');

  const duplicate = Object.assign(new Error('This college is already in your graveyard.'), { code: 'DUPLICATE_COLLEGE' });
  assert.equal(wrapError(duplicate, 'Failed to add college: '), duplicate, 'DUPLICATE_COLLEGE is kept');
  assert.equal(wrapError(new Error('College not found'), 'Failed to delete college: ').message, 'Failed to delete college: College not found');
  assert.equal(wrapError(new Error(''), 'Failed to create student: ').message, 'Failed to create student: database error', 'empty message edge case');

  const logged = console.error;
  const lines = [];
  console.error = (...args) => lines.push(args.join(' '));
  let res;
  try {
    res = recordingResponse();
    sendError(res, wrapped, 400, 'ADD_ERROR');
  } finally {
    console.error = logged;
  }
  assert.equal(res.statusCode, 503);
  assert.deepEqual(res.body, { success: false, error: UNAVAILABLE, code: 'DATABASE_UNAVAILABLE' });
  assert.equal(lines.join('\n').includes(SECRET), false, 'the server log line has no password');

  res = recordingResponse();
  sendError(res, duplicate, 409, 'DUPLICATE_COLLEGE');
  assert.equal(res.statusCode, 409);
  assert.deepEqual(res.body, { success: false, error: duplicate.message, code: 'DUPLICATE_COLLEGE' });

  // A raw ECONNREFUSED that was not wrapped (for example from the Scorecard lookup) keeps the route's status.
  res = recordingResponse();
  sendError(res, withCode('ECONNREFUSED', 'Scorecard down'), 400, 'LOOKUP_ERROR');
  assert.equal(res.statusCode, 400);
  assert.equal(res.body.code, 'LOOKUP_ERROR');
});

// ---------- Live server with an unreachable database ----------

let server = null;
let serverLog = '';
const bodies = [];

function portAccepts(port) {
  return new Promise((resolve) => {
    const socket = net.connect({ port, host: '127.0.0.1' });
    const done = (ok) => { socket.destroy(); resolve(ok); };
    socket.setTimeout(300, () => done(false));
    socket.once('connect', () => done(true));
    socket.once('error', () => done(false));
  });
}

async function startServer() {
  if (server) return;
  assert.equal(await portAccepts(PORT), false, `port ${PORT} is already in use; free it before running this test`);
  server = spawn(process.execPath, [path.join(ROOT, 'backend', 'server.js')], {
    cwd: ROOT,
    env: { ...process.env, PORT: String(PORT), NODE_ENV: 'development', DATABASE_URL: UNREACHABLE },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  server.stdout.on('data', (d) => { serverLog += d; });
  server.stderr.on('data', (d) => { serverLog += d; });
  const limit = Date.now() + 15000;
  for (;;) {
    if (server.exitCode !== null) throw new Error('server exited early');
    try { if ((await fetch(`${BASE}/api/health`)).status === 200) return; } catch { /* not up yet */ }
    if (Date.now() > limit) throw new Error('server did not start');
    await new Promise((r) => setTimeout(r, 100));
  }
}

async function call(method, route, body) {
  await startServer();
  const res = await fetch(`${BASE}${route}`, {
    method,
    headers: body === undefined ? {} : { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  bodies.push(text);
  let json = null;
  try { json = JSON.parse(text); } catch { json = null; }
  return { status: res.status, text, body: json };
}

function assertUnavailable(r, label) {
  assert.equal(r.status, 503, `${label} returned ${r.status}`);
  assert.deepEqual(r.body, { success: false, error: UNAVAILABLE, code: 'DATABASE_UNAVAILABLE' }, label);
  for (const banned of BANNED) assert.equal(r.text.includes(banned), false, `${label} body contains "${banned}"`);
}

test.after(() => {
  if (server && server.exitCode === null) server.kill();
});

test('POST /api/students returns 503 DATABASE_UNAVAILABLE without credentials or driver text', async () => {
  assertUnavailable(await call('POST', '/api/students', {}), 'POST /api/students');
});

test('college, application and deadline routes return 503 when the database is down', async () => {
  const id = randomUUID();
  assertUnavailable(await call('GET', `/api/colleges?studentId=${id}`), 'GET /api/colleges');
  assertUnavailable(await call('POST', '/api/colleges', { studentId: id, name: 'Harvard University', state: 'MA' }), 'POST /api/colleges');
  // DELETE goes through connect(), the transaction path.
  assertUnavailable(await call('DELETE', `/api/colleges/${id}`), 'DELETE /api/colleges/:id');
  assertUnavailable(await call('PATCH', `/api/colleges/${id}`, { location: 'Boston' }), 'PATCH /api/colleges/:id');
  assertUnavailable(await call('POST', '/api/applications', { studentId: id, collegeId: id }), 'POST /api/applications');
  assertUnavailable(await call('GET', `/api/deadlines/${id}`), 'GET /api/deadlines/:id');
  // Edge case: validation still runs before the database, so a missing studentId keeps its 400.
  const missing = await call('GET', '/api/colleges');
  assert.equal(missing.status, 400);
  assert.equal(missing.body.code, 'MISSING_STUDENT_ID');
});

test('POST /api/colleges/<uuid>/checklist returns 503 when the database is down', async () => {
  assertUnavailable(await call('POST', `/api/colleges/${randomUUID()}/checklist`, { text: 'Essay' }), 'POST checklist');
});

test('/api/health is 200 and /api/nope is the 404 envelope without a database', async () => {
  const health = await call('GET', '/api/health');
  assert.equal(health.status, 200);
  assert.equal(health.body.status, 'Server is running');
  const missing = await call('GET', '/api/nope');
  assert.equal(missing.status, 404);
  assert.equal(missing.body.success, false);
  assert.equal(typeof missing.body.code, 'string');
});

// ---------- Frontend: the form keeps its data after a 503 ----------

test('a 503 save keeps name, state, deadline and majors chips and shows the database-unavailable message', async () => {
  await startServer();
  const FRONTEND = path.join(ROOT, 'frontend');
  const html = fs.readFileSync(path.join(FRONTEND, 'index.html'), 'utf8');
  const toUrl = (...parts) => pathToFileURL(path.join(FRONTEND, ...parts)).href;
  const dom = new JSDOM(html, { url: 'http://localhost/', pretendToBeVisual: true });
  const win = dom.window;
  globalThis.document = win.document;
  Object.defineProperty(globalThis, 'localStorage', { value: win.localStorage, configurable: true, writable: true });
  globalThis.SPOOKY_API_BASE_URL = BASE;
  const $ = (id) => document.getElementById(id);

  const logged = console.error;
  console.error = () => {}; // app.js logs the failed graveyard load on import.
  try {
    const { initApp } = await import(toUrl('js', 'app.js'));
    initApp();
    const { resetForm } = await import(toUrl('js', 'ui', 'form.js'));
    const { STUDENT_ID_KEY } = await import(toUrl('js', 'api', 'student.js'));
    const expected = 'Could not add college: The database is unavailable right now. Your details are still here, so you can try again.';
    const deadline = localDate(30);

    const submitAndWait = async () => {
      $('add-college-form').dispatchEvent(new win.Event('submit', { bubbles: true, cancelable: true }));
      await new Promise((r) => setTimeout(r, 0));
      for (let i = 0; i < 500 && $('add-college-submit').disabled; i += 1) await new Promise((r) => setTimeout(r, 10));
    };
    const fill = () => {
      $('college-search').value = 'Harvard University';
      $('college-state').value = 'MA';
      $('college-location').value = 'Cambridge';
      $('college-deadline').value = deadline;
      // One major added as a chip, one still typed in the input (it becomes a chip on submit).
      $('college-majors-input').value = 'Biology';
      $('college-majors-input').dispatchEvent(new win.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
      $('college-majors-input').value = 'Chemistry';
    };
    const chipTexts = () => [...$('college-majors-list').querySelectorAll('.major-chip__text')].map((n) => n.textContent);
    const assertKept = (label) => {
      assert.equal($('add-college-message').textContent, expected, label);
      assert.equal($('college-search').value, 'Harvard University', `${label}: name kept`);
      assert.equal($('college-state').value, 'MA', `${label}: state kept`);
      assert.equal($('college-location').value, 'Cambridge', `${label}: location kept`);
      assert.equal($('college-deadline').value, deadline, `${label}: deadline kept`);
      assert.deepEqual(chipTexts(), ['Biology', 'Chemistry'], `${label}: majors chips kept`);
      assert.equal($('add-college-submit').disabled, false, `${label}: submit usable again`);
      assert.equal($('college-tombstones').children.length, 0, `${label}: no tombstone added`);
    };

    // Returning visitor: the student ID is stored, so POST /api/colleges itself gets the 503.
    resetForm();
    localStorage.setItem(STUDENT_ID_KEY, randomUUID());
    fill();
    await submitAndWait();
    assertKept('POST /api/colleges 503');

    // Edge case, first visit: no student ID yet, so POST /api/students gets the 503 first.
    // A retry with the same data gives the same message and still keeps the data.
    localStorage.removeItem(STUDENT_ID_KEY);
    await submitAndWait();
    assertKept('POST /api/students 503');
  } finally {
    console.error = logged;
    delete globalThis.SPOOKY_API_BASE_URL;
  }
});

test('no response body or server log line contains the password or the URL', async () => {
  await startServer();
  for (const text of bodies) {
    assert.equal(text.includes(SECRET), false);
    assert.equal(text.includes('postgresql://'), false);
  }
  assert.equal(serverLog.includes(SECRET), false, 'server log contains the password');
  assert.equal(serverLog.includes('postgresql://'), false, 'server log contains the URL');
  assert.match(serverLog, /Database unavailable/, 'outages are logged on the server');
});

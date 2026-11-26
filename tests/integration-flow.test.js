// tests/integration-flow.test.js
// Task 4 checkpoint: the integration flows from the design (Testing Strategy, Integration Tests).
//   1. Production start through a local TCP proxy to the .env database (ALLOW_LOCAL_DATABASE_URL=true):
//      the log shows the URL check, "Database: 127.0.0.1/spooky_planner", "connection successful" and
//      "Server running", in that order, and /api/ready is 200 on the first accepted request.
//   2. Full add flow in jsdom (real index.html and app.js) against a live server on port 3927.
// Port 3927 is used by one server at a time. The flow's student is removed in after(); deleting its
// college cascades to the application and the checklist items. Nothing prints the database password.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const net = require('node:net');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { pathToFileURL } = require('node:url');
const { JSDOM } = require('jsdom');
const { createBackend, localDate } = require('./support/backend');

const ROOT = path.join(__dirname, '..');
const FRONTEND = path.join(ROOT, 'frontend');
const PORT = 3927;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Loads the env files in this process (values stay in memory, never printed).
require('../backend/config/env').loadEnv();

// ==================== 1. Production start sequence through a proxy ====================

function createProxy(target) {
  const sockets = new Set();
  const server = net.createServer((client) => {
    const upstream = net.connect(Number(target.port || 5432), target.hostname);
    for (const s of [client, upstream]) { sockets.add(s); s.on('close', () => sockets.delete(s)); s.on('error', () => {}); }
    client.pipe(upstream).pipe(client);
    const close = () => { client.destroy(); upstream.destroy(); };
    client.on('close', close); upstream.on('close', close);
  });
  return {
    open: () => new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server.address().port))),
    close: () => new Promise((resolve) => { for (const s of sockets) s.destroy(); server.close(() => resolve()); }),
  };
}

test('production start through a proxy logs the checks in order, and the first accepted /api/ready is 200', async () => {
  const real = new URL(process.env.DATABASE_URL);
  assert.equal(real.pathname, '/spooky_planner', 'the .env database is spooky_planner');
  const proxy = createProxy(real);
  const proxyPort = await proxy.open();
  const url = new URL(real.toString());
  url.hostname = '127.0.0.1';
  url.port = String(proxyPort);

  const env = { ...process.env, PORT: String(PORT), NODE_ENV: 'production', ORIGIN_SECRET: 'test-origin-secret-for-automated-tests-0001', ALLOW_LOCAL_DATABASE_URL: 'true', DATABASE_SSL: 'false', DATABASE_URL: url.toString() };
  for (const key of ['RATE_LIMIT_MAX', 'RATE_LIMIT_LOOKUP_MAX', 'RATE_LIMIT_STUDENTS_MAX', 'E2E_LIVE', 'E2E_API_BASE_URL']) delete env[key];
  // The port must be free, or another server would answer the first request.
  const inUse = await new Promise((resolve) => {
    const socket = net.connect(PORT, '127.0.0.1');
    socket.once('connect', () => { socket.destroy(); resolve(true); });
    socket.once('error', () => resolve(false));
  });
  if (inUse) { await proxy.close(); assert.fail(`port ${PORT} is already in use`); }
  const child = spawn(process.execPath, [path.join(ROOT, 'backend', 'server.js')], { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'] });
  let log = '';
  child.stdout.on('data', (c) => { log += c; });
  child.stderr.on('data', (c) => { log += c; });
  try {
    // Poll until the port accepts a request. The first answered request must already be ready.
    let first = null;
    const limit = Date.now() + 15000;
    while (!first) {
      assert.equal(child.exitCode, null, `server exited early with ${child.exitCode}`);
      try {
        const response = await fetch(`http://127.0.0.1:${PORT}/api/ready`);
        first = { status: response.status, body: await response.json(), logAtFirst: log };
      } catch {
        if (Date.now() > limit) throw new Error('server did not start');
        await sleep(25);
      }
    }
    assert.equal(first.status, 200, 'first accepted /api/ready');
    assert.deepEqual({ success: first.body.success, status: first.body.status, database: first.body.database }, { success: true, status: 'ready', database: 'ok' });

    const steps = [
      'ALLOW_LOCAL_DATABASE_URL is set. Do not use it on Render.', // the URL check's output for this start
      'Database: 127.0.0.1/spooky_planner',
      'Database connection successful',
      `Server running on port ${PORT}`,
    ];
    const positions = steps.map((step) => first.logAtFirst.indexOf(step));
    positions.forEach((pos, i) => assert.ok(pos >= 0, `log is missing "${steps[i]}"`));
    for (let i = 1; i < positions.length; i += 1) assert.ok(positions[i - 1] < positions[i], `"${steps[i - 1]}" comes before "${steps[i]}"`);
    assert.equal(log.includes('Database schema is out of date'), false, 'the local database is migrated');
    if (real.password) assert.equal(log.includes(real.password), false, 'log contains the database password');
    assert.equal(log.includes('postgres://') || log.includes('postgresql://'), false, 'log contains a connection URL');
  } finally {
    if (child.exitCode === null) {
      const exited = new Promise((resolve) => child.once('exit', resolve));
      child.kill();
      await exited;
    }
    await proxy.close();
  }
});

// ==================== 2. Full add flow in jsdom against a live server ====================

const backend = createBackend(PORT);
let win;
let app;
let studentId;
let college;
const NAME = `Integration Flow University ${Date.now()}`;
const MAJORS = ['Biology', 'Computer Science'];
const DEADLINE = localDate(30);
const ITEMS = ['Supplemental essay', 'Portfolio'];

const $ = (id) => win.document.getElementById(id);
const cardFor = (id) => $('college-tombstones').querySelector(`[data-college-id="${id}"]`);
const checklistRows = () => Array.from($('detail-checklist-items').children);
const rowTexts = () => checklistRows().map((row) => row.querySelector('.checklist-item__text').textContent);
const rowChecks = () => checklistRows().map((row) => row.querySelector('input[type="checkbox"]').checked);
const db = () => require(path.join(ROOT, 'backend', 'db', 'connection'));
async function until(check, label, ms = 5000) {
  const end = Date.now() + ms;
  while (!(await check())) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${label}`);
    await sleep(20);
  }
}
const itemCount = async (collegeId) => (await db().query('SELECT COUNT(*)::int AS n FROM college_checklist_items WHERE college_id = $1', [collegeId])).rows[0].n;

async function openDetail() {
  cardFor(college.id).querySelector('.college-tombstone__stone').click();
  assert.equal($('college-detail-dialog').hasAttribute('open'), true, 'detail view opens');
  // Wait for the checklist to finish loading from the server.
  await until(() => $('detail-checklist-message').textContent !== 'Loading checklist...', 'checklist load');
}
function closeDetail() { $('detail-close-button').click(); }

// The hooks belong to this describe block, so the live server starts only after the production
// start test above has stopped its server and freed port 3927.
test.describe('full add flow in jsdom against a live server', () => {
test.before(async () => {
  await backend.start();
  studentId = await backend.newStudent();
  win = new JSDOM(fs.readFileSync(path.join(FRONTEND, 'index.html'), 'utf8'), { url: 'http://localhost/', pretendToBeVisual: true }).window;
  const proto = win.HTMLElement.prototype;
  proto.showModal = function showModal() { this.setAttribute('open', ''); };
  proto.close = function close() {
    if (!this.hasAttribute('open')) return;
    this.removeAttribute('open');
    this.dispatchEvent(new win.Event('close'));
  };
  Object.defineProperty(proto, 'open', {
    configurable: true,
    get() { return this.tagName === 'DIALOG' && this.hasAttribute('open'); },
    set(value) { if (value) this.setAttribute('open', ''); else this.removeAttribute('open'); },
  });
  win.localStorage.setItem('spooky-planner.studentId', studentId);
  globalThis.document = win.document;
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: win.localStorage });
  globalThis.confirm = () => true;
  globalThis.SPOOKY_API_BASE_URL = `http://127.0.0.1:${PORT}`;
  app = await import(pathToFileURL(path.join(FRONTEND, 'js', 'app.js')).href);
});

test.after(async () => {
  // Removes the flow's student (and anything left if a step failed), then stops the server.
  await backend.stop();
});

test('flow: add a college with two majors and a deadline through the form', async () => {
  $('college-search').value = NAME;
  $('college-state').value = 'CA';
  for (const major of MAJORS) {
    $('college-majors-input').value = major;
    $('college-majors-add').click();
  }
  assert.equal($('college-majors-list').children.length, 2, 'two chips before submit');
  $('college-deadline').value = DEADLINE;
  $('add-college-form').dispatchEvent(new win.Event('submit', { bubbles: true, cancelable: true }));
  await until(() => $('add-college-message').textContent !== '' && $('add-college-submit').disabled === false, 'save to finish');

  const saved = (await backend.raw('GET', `/api/colleges?studentId=${studentId}`)).body.data;
  assert.equal(saved.length, 1, 'one college saved');
  college = saved[0];
  assert.equal(college.name, NAME);
  assert.equal(college.state, 'California');
  assert.deepEqual(college.majors, MAJORS);
  assert.equal(Object.keys(college).some((key) => /acceptance/i.test(key)), false, 'no acceptance rate');
  const deadline = await backend.raw('GET', `/api/deadlines/${college.id}`);
  assert.equal(deadline.status, 200);
  assert.equal(String(deadline.body.data.deadlineDate).slice(0, 10), DEADLINE);
  assert.equal($('college-majors-list').children.length, 0, 'chips cleared after a successful save');
  assert.equal(cardFor(college.id).textContent.trim(), NAME, 'the tombstone shows only the name');
});

test('flow: reload, open the detail view; majors, deadline and an empty checklist below the status buttons', async () => {
  $('college-tombstones').replaceChildren();
  const list = await app.loadSavedColleges();
  assert.deepEqual(list.map((c) => c.id), [college.id], 'reload renders the saved college');
  await openDetail();
  assert.equal($('detail-college-name').textContent, NAME);
  assert.equal($('detail-state').textContent, 'California');
  assert.equal($('detail-majors').textContent, 'Biology, Computer Science');
  assert.equal($('detail-deadline-input').value, DEADLINE);
  const status = win.document.querySelector('#college-detail-dialog .status-actions');
  assert.equal(status.nextElementSibling.id, 'detail-checklist', 'checklist sits directly below the status buttons');
  assert.equal(checklistRows().length, 0);
  assert.equal($('detail-checklist-message').textContent, 'No checklist items yet.');
});

test('flow: add two checklist items, check one, reload, and both persist with the right state', async () => {
  for (const [index, text] of ITEMS.entries()) {
    $('detail-checklist-input').value = text;
    $('detail-checklist-form').dispatchEvent(new win.Event('submit', { bubbles: true, cancelable: true }));
    await until(() => checklistRows().length === index + 1, `item ${index + 1}`);
  }
  assert.deepEqual(rowTexts(), ITEMS);
  const box = checklistRows()[1].querySelector('input[type="checkbox"]');
  box.click();
  await until(() => box.disabled === false, 'toggle to save');
  assert.deepEqual(rowChecks(), [false, true]);

  // Reload the page state from the server and reopen the detail view.
  closeDetail();
  $('college-tombstones').replaceChildren();
  await app.loadSavedColleges();
  await openDetail();
  assert.deepEqual(rowTexts(), ITEMS, 'items survive a reload in order');
  assert.deepEqual(rowChecks(), [false, true], 'the checked item is still checked');
  const api = (await backend.raw('GET', `/api/colleges/${college.id}/checklist`)).body.data;
  assert.deepEqual(api.map(({ text, done }) => ({ text, done })), [{ text: ITEMS[0], done: false }, { text: ITEMS[1], done: true }]);
  assert.equal(await itemCount(college.id), 2);
  assert.equal(cardFor(college.id).textContent.trim(), NAME, 'checklist data never reaches the tombstone');
});

test('flow: delete the college from the detail view; its checklist items and application are gone', async () => {
  $('detail-delete-button').click();
  await until(() => !cardFor(college.id), 'card removal');
  const rows = await db().query('SELECT COUNT(*)::int AS n FROM colleges WHERE id = $1', [college.id]);
  assert.equal(rows.rows[0].n, 0, 'college row deleted');
  assert.equal(await itemCount(college.id), 0, 'checklist items deleted');
  const apps = await db().query('SELECT COUNT(*)::int AS n FROM applications WHERE college_id = $1', [college.id]);
  assert.equal(apps.rows[0].n, 0, 'application deleted');
});

test('flow edge cases: after the delete, a reload shows no card and the checklist route answers 404', async () => {
  $('college-tombstones').replaceChildren();
  const list = await app.loadSavedColleges();
  assert.equal(list.length, 0);
  assert.equal($('college-tombstones').children.length, 0);
  const missing = await backend.raw('GET', `/api/colleges/${college.id}/checklist`);
  assert.equal(missing.status, 404);
  assert.equal(missing.body.code, 'COLLEGE_NOT_FOUND');
  const add = await backend.raw('POST', `/api/colleges/${college.id}/checklist`, { text: 'Too late' });
  assert.equal(add.status, 404, 'no item can be added to a deleted college');
  assert.equal(await itemCount(college.id), 0);
});
});

// tests/acceptance-rate-removal.test.js
// Acceptance rate removal (Property 6).
//   Backend part (task 3.11): static scan of backend/, lookup formatCollege and fields, and the live
//   API on port 3926 against the .env database. Every student created here (and its colleges) is
//   removed in after().
//   Frontend part (task 3.15): static scan of frontend/ and jsdom checks of the real index.html
//   (form, missing-info dialog, detail view, getFormData, lookup autofill), at the end of this file.
// Run with: node --test tests/acceptance-rate-removal.test.js
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createBackend } = require('./support/backend');
const { property } = require('./support/random');

const ROOT = path.join(__dirname, '..');
const BACKEND = path.join(ROOT, 'backend');
const MIGRATION = path.join(BACKEND, 'db', 'migrate-majors-checklist.js');
const RATE_PATTERN = /acceptance|admission_rate/i;
// Any response key that could carry a rate.
const RATE_KEY = /acceptance|admission|rate/i;

const PORT = 3926;
const backend = createBackend(PORT);

// Lists files under dir, skipping node_modules and .git.
const walk = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
  if (entry.name === 'node_modules' || entry.name === '.git') return [];
  const full = path.join(dir, entry.name);
  return entry.isDirectory() ? walk(full) : [full];
});

// Recursively collects every object key in a JSON value.
const allKeys = (value) => {
  if (Array.isArray(value)) return value.flatMap(allKeys);
  if (value && typeof value === 'object') {
    return Object.entries(value).flatMap(([key, inner]) => [key, ...allKeys(inner)]);
  }
  return [];
};
const assertNoRateKey = (value, label) => {
  const keys = allKeys(value).filter((key) => RATE_KEY.test(key));
  assert.deepEqual(keys, [], `${label} has no rate key`);
};

// ---------- Static checks ----------

test('static scan: no "acceptance" or "admission_rate" in backend/ outside the migration', () => {
  const files = walk(BACKEND).filter((file) => file !== MIGRATION);
  assert.ok(files.some((f) => f.endsWith('schema.sql')), 'schema.sql is scanned');
  assert.ok(files.some((f) => f.endsWith('init.js')), 'init.js is scanned');
  const hits = [];
  for (const file of files) {
    fs.readFileSync(file, 'utf8').split(/\r?\n/).forEach((line, i) => {
      // Only path and line number are reported, never the line (env files may hold secrets).
      if (RATE_PATTERN.test(line)) hits.push(`${path.relative(ROOT, file)}:${i + 1}`);
    });
  }
  assert.deepEqual(hits, []);
});

test('the migration still owns the dropped column, and requiring it does not run it', () => {
  const { DROPPED_COLLEGE_COLUMNS } = require(MIGRATION);
  assert.deepEqual([...DROPPED_COLLEGE_COLUMNS], ['acceptance_rate']);
  assert.ok(Object.isFrozen(DROPPED_COLLEGE_COLUMNS));
});

test('lookup: formatCollege returns no rate, even when Scorecard sends one; fields has no admission rate', () => {
  const { formatCollege } = require(path.join(BACKEND, 'controllers', 'lookupController'));
  const expectedKeys = ['city', 'id', 'name', 'scorecardId', 'state'];
  for (const rate of [0.0359, 0, null, 'oops', undefined, 1]) {
    const result = formatCollege({
      id: 166027,
      'school.name': 'Harvard University',
      'school.state': 'MA',
      'school.city': 'Cambridge',
      'latest.admissions.admission_rate': rate,
    });
    assert.deepEqual(Object.keys(result).sort(), expectedKeys, `rate ${rate}`);
    assert.deepEqual(result, {
      id: 166027, name: 'Harvard University', state: 'Massachusetts', city: 'Cambridge', scorecardId: 166027,
    });
  }
  // Name, city and state still autofill (3.4); missing values stay null.
  assert.deepEqual(formatCollege({ id: 1 }), { id: 1, name: undefined, state: null, city: null, scorecardId: 1 });

  const source = fs.readFileSync(path.join(BACKEND, 'controllers', 'lookupController.js'), 'utf8');
  const fields = source.match(/'fields':\s*'([^']*)'/);
  assert.ok(fields, 'the Scorecard request names its fields');
  assert.deepEqual(fields[1].split(','), ['id', 'school.name', 'school.state', 'school.city']);
});

// ---------- Live API on port 3926 ----------

test.describe('live API', () => {
  test.before(() => backend.start());
  test.after(() => backend.stop());

  const listColleges = async (studentId) =>
    (await backend.raw('GET', `/api/colleges?studentId=${encodeURIComponent(studentId)}`)).body.data;
  // Removes the fields that differ between two otherwise equal saves.
  const stripIds = (body) => {
    if (!body || !body.data) return body;
    const { id, student_id: studentId, created_at: createdAt, ...rest } = body.data;
    return { ...body, data: rest };
  };

  test('POST with acceptanceRate: 42 and acceptance_rate: "abc" succeeds as if they were absent', async () => {
    const withRate = await backend.newStudent();
    const without = await backend.newStudent();
    const body = { name: 'Task311 Rate University', state: 'MA', location: 'Cambridge', majors: ['Biology'] };

    const a = await backend.raw('POST', '/api/colleges', { ...body, studentId: withRate, acceptanceRate: 42, acceptance_rate: 'abc' });
    const b = await backend.raw('POST', '/api/colleges', { ...body, studentId: without });
    assert.equal(a.status, 201, a.text);
    assert.equal(b.status, 201, b.text);
    assert.deepEqual(stripIds(a.body), stripIds(b.body));
    assertNoRateKey(a.body, 'POST response');

    const [row] = await listColleges(withRate);
    assert.equal(row.id, a.body.data.id);
    assertNoRateKey(row, 'GET row');
    assert.deepEqual(
      Object.keys(row).sort(),
      ['created_at', 'id', 'location', 'majors', 'name', 'scorecard_id', 'state', 'student_id'],
    );
  });

  test('edge: rate fields do not change a rejection (blank name, bad state, duplicate)', async () => {
    const studentId = await backend.newStudent();
    const rate = { acceptanceRate: 'not a number', acceptance_rate: -1 };
    const cases = [
      { name: '   ' },
      { name: 'Task311 Bad State', state: 'Atlantis' },
      { name: 'Task311 Bad Majors', majors: 'Biology' },
    ];
    for (const body of cases) {
      const plain = await backend.raw('POST', '/api/colleges', { ...body, studentId });
      const rated = await backend.raw('POST', '/api/colleges', { ...body, ...rate, studentId });
      assert.equal(rated.status, plain.status, JSON.stringify(body));
      assert.deepEqual(rated.body, plain.body);
      assertNoRateKey(rated.body, 'error body');
    }
    const first = await backend.raw('POST', '/api/colleges', { studentId, name: 'Task311 Dup' });
    assert.equal(first.status, 201, first.text);
    const dup = await backend.raw('POST', '/api/colleges', { studentId, name: 'task311 dup', ...rate });
    assert.equal(dup.status, 409);
    assert.equal(dup.body.code, 'DUPLICATE_COLLEGE');
    assert.equal((await listColleges(studentId)).length, 1);
  });

  test('PATCH with only acceptanceRate (or acceptance_rate) changes nothing and returns no rate', async () => {
    const studentId = await backend.newStudent();
    const created = await backend.raw('POST', '/api/colleges', {
      studentId, name: 'Task311 Patch College', state: 'CT', location: 'New Haven',
    });
    assert.equal(created.status, 201, created.text);
    const id = created.body.data.id;

    for (const body of [{ acceptanceRate: 42 }, { acceptance_rate: 'abc' }, { acceptanceRate: null }]) {
      const patched = await backend.raw('PATCH', `/api/colleges/${id}`, body);
      assert.equal(patched.status, 200, patched.text);
      assert.deepEqual(patched.body.data, created.body.data, JSON.stringify(body));
      assertNoRateKey(patched.body, 'PATCH response');
    }
    const [row] = await listColleges(studentId);
    assert.deepEqual(row, created.body.data);
  });

  // Property 6: Acceptance rate is gone.
  // **Validates: Requirements 2.16, 2.18**
  test('Property 6: random college bodies with and without rate fields give identical responses', async () => {
    const withRate = await backend.newStudent();
    const without = await backend.newStudent();
    const rateValues = [42, 0, -5, 100.5, 'abc', '3.59', '', null, true, [], {}, { value: 1 }];
    const states = ['MA', 'ma', ' Texas ', 'New York', '', null, undefined, 'Atlantis', 'ZZ'];
    const names = [];

    await property('rate fields are ignored', async (rnd, i) => {
      // Mostly new names, sometimes an earlier one (a duplicate for both students), sometimes blank.
      let name;
      const kind = rnd.int(0, 9);
      if (kind === 0) name = rnd.pick(['', '   ']);
      else if (kind === 1 && names.length) name = rnd.caseVariant(rnd.pick(names));
      else { name = `Task311 P6 ${i} ${rnd.string({ minLength: 1, maxLength: 8, spaces: false })}`; names.push(name); }

      const body = { name };
      const state = rnd.pick(states);
      if (state !== undefined) body.state = state;
      if (rnd.bool()) body.location = rnd.string({ minLength: 0, maxLength: 20 });
      if (rnd.bool(0.3)) body.majors = rnd.pick([['Biology', 'biology'], [], 'History', [1]]);

      const rate = {};
      const which = rnd.int(0, 2);
      if (which !== 1) rate.acceptanceRate = rnd.pick(rateValues);
      if (which !== 0) rate.acceptance_rate = rnd.pick(rateValues);

      const plain = await backend.raw('POST', '/api/colleges', { ...body, studentId: without });
      const rated = await backend.raw('POST', '/api/colleges', { ...rate, ...body, studentId: withRate });
      assert.equal(rated.status, plain.status, `${JSON.stringify(body)} with ${JSON.stringify(rate)}`);
      assert.deepEqual(stripIds(rated.body), stripIds(plain.body));
      assertNoRateKey(rated.body, 'response');
    }, { runs: 25 });

    // Both students end up with the same saved colleges, and no row has a rate.
    const strip = (rows) => rows.map(({ id, student_id: s, created_at: c, ...rest }) => rest);
    const ratedRows = await listColleges(withRate);
    assert.deepEqual(strip(ratedRows), strip(await listColleges(without)));
    assertNoRateKey(ratedRows, 'GET rows');
  });
});

// ==================== Frontend part (task 3.15) ====================
// Static scan of frontend/, jsdom form / missing-info dialog / detail view with no rate input or
// label, getFormData() without acceptanceRate, and lookup autofill of name, location and state.
// **Validates: Requirements 2.16, 3.4**

const { pathToFileURL } = require('node:url');
const { JSDOM } = require('jsdom');

const FRONTEND = path.join(ROOT, 'frontend');
const TEXT_FILE = /\.(html|js|css|svg|json|md|txt)$/i;

const dom = new JSDOM(fs.readFileSync(path.join(FRONTEND, 'index.html'), 'utf8'), { pretendToBeVisual: true });
globalThis.document = dom.window.document;
// jsdom has no <dialog> showModal/close; the same small shim the other jsdom suites use.
(function shimDialog(win) {
  const proto = win.HTMLElement.prototype;
  if (typeof proto.showModal !== 'function') proto.showModal = function showModal() { this.setAttribute('open', ''); };
  if (typeof proto.close !== 'function') {
    proto.close = function close() {
      if (!this.hasAttribute('open')) return;
      this.removeAttribute('open');
      this.dispatchEvent(new win.Event('close'));
    };
  }
})(dom.window);

const ui = (file) => import(pathToFileURL(path.join(FRONTEND, 'js', 'ui', file)).href);
const $ = (id) => document.getElementById(id);
// Ids, names and label text inside a container that could belong to a rate field.
const rateControls = (root) => [...root.querySelectorAll('input, select, textarea, label, dt, dd, [id]')]
  .filter((node) => RATE_PATTERN.test(`${node.id} ${node.getAttribute('name') || ''} ${node.getAttribute('for') || ''} ${node.textContent}`))
  .map((node) => node.id || node.outerHTML.slice(0, 60));

test('static scan: no "acceptance" or "admission_rate" in any frontend/ text file', () => {
  const files = walk(FRONTEND).filter((file) => TEXT_FILE.test(file));
  for (const name of ['index.html', 'form.js', 'missing-info.js', 'modal.js', 'app.js', 'client.js', 'style.css']) {
    assert.ok(files.some((f) => path.basename(f) === name), `${name} is scanned`);
  }
  const hits = [];
  for (const file of files) {
    fs.readFileSync(file, 'utf8').split(/\r?\n/).forEach((line, i) => {
      if (RATE_PATTERN.test(line)) hits.push(`${path.relative(ROOT, file)}:${i + 1}`);
    });
  }
  assert.deepEqual(hits, []);
});

test('jsdom: the Add College form has no rate input or label, and its other fields are still there', () => {
  const form = $('add-college-form');
  assert.deepEqual(rateControls(form), []);
  assert.equal(form.querySelector('input[type="number"]'), null, 'the only number input was the rate');
  for (const id of ['college-search', 'college-location', 'college-state', 'college-majors-input', 'college-deadline']) {
    assert.ok(form.querySelector(`#${id}`), `#${id} is still in the form`);
  }
});

test('jsdom: getFormData() has no acceptanceRate, and a stray rate key does not affect validation', async () => {
  const form = await ui('form.js');
  form.initForm({ lookup: async () => [] });
  form.resetForm();
  $('college-search').value = '  Tufts University ';
  $('college-state').value = 'ma';
  const data = form.getFormData();
  assert.deepEqual(Object.keys(data).sort(), ['deadlineDate', 'location', 'majors', 'name', 'scorecardId', 'state']);
  assert.equal(data.name, 'Tufts University');
  assert.equal(data.state, 'Massachusetts');
  assert.equal(form.MESSAGES.RATE_RANGE, undefined, 'the rate message is gone');
  // Edge: an old caller passing a rate is neither rejected nor validated.
  assert.equal(form.validateFormData({ ...data, acceptanceRate: 150 }), null);
  assert.equal(form.validateFormData({ ...data, acceptanceRate: 'abc' }), null);
});

test('jsdom: lookup autofill (real formatCollege output) still fills name, location and state', async () => {
  const { formatCollege } = require(path.join(BACKEND, 'controllers', 'lookupController'));
  const college = formatCollege({
    id: 166027, 'school.name': 'Harvard University', 'school.state': 'MA', 'school.city': 'Cambridge',
    'latest.admissions.admission_rate': 0.0359,
  });
  const form = await ui('form.js');
  form.initForm({ lookup: async () => [college] });
  form.resetForm();
  await form.handleSearch('Harv');
  $('college-suggestions').querySelector('li').click();
  assert.equal($('college-search').value, 'Harvard University');
  assert.equal($('college-location').value, 'Cambridge');
  assert.equal($('college-state').value, 'Massachusetts');
  assert.equal($('missing-info-dialog').hasAttribute('open'), false, 'nothing is missing, so no dialog');
  assert.equal(form.getFormData().scorecardId, 166027);
  assert.equal(JSON.stringify(form.getFormData()).includes('0.0359'), false);
});

test('jsdom: the missing-info dialog covers location and state only', async () => {
  const { ATTRIBUTES, MISSING_MESSAGES, getMissingAttributes } = await ui('missing-info.js');
  assert.deepEqual(ATTRIBUTES.map((a) => a.key), ['location', 'state']);
  assert.deepEqual(Object.keys(MISSING_MESSAGES).sort(), ['LOCATION', 'STATE']);
  // Edge: a lookup result whose only gap is a legacy rate field is complete.
  assert.deepEqual(getMissingAttributes({ city: 'Boston', state: 'MA', acceptanceRate: null, acceptance_rate: 'NaN' }), []);

  const form = await ui('form.js');
  form.initForm({ lookup: async () => [] });
  form.resetForm();
  const pending = form.completeMissingInfo({ id: 1, name: 'Bare U', city: null, state: null, acceptanceRate: null });
  const dialog = $('missing-info-dialog');
  assert.equal(dialog.hasAttribute('open'), true);
  assert.deepEqual([...dialog.querySelectorAll('#missing-info-fields input')].map((i) => i.dataset.key), ['location', 'state']);
  assert.deepEqual(rateControls(dialog), []);
  assert.match($('missing-info-summary').textContent, /location and state\./);
  $('missing-info-skip').click();
  assert.equal(await pending, null);
});

test('jsdom: the detail view shows no rate, even for a legacy record that still has one', async () => {
  const { openDetailModal, closeDetailModal } = await ui('modal.js');
  const detail = $('college-detail-dialog');
  assert.equal(detail.querySelector('[id*="rate"]'), null, 'no rate element in the markup');
  openDetailModal({
    id: 'legacy-1', name: 'Legacy College', location: 'Boston', state: 'MA',
    majors: ['Biology'], acceptance_rate: '3.59', acceptanceRate: 3.59,
  }, { status: 'pending', deadline: '2099-01-15' });
  assert.deepEqual([...detail.querySelectorAll('dt')].map((dt) => dt.textContent.trim()),
    ['Location', 'State', 'Majors', 'Deadline', 'Days remaining']);
  assert.deepEqual(rateControls(detail), []);
  assert.equal(detail.textContent.includes('3.59'), false, 'the legacy value is never shown');
  assert.equal($('detail-majors').textContent, 'Biology');
  closeDetailModal();
});

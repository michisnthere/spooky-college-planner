// Task 3.9 backend majors: normalizeMajors rules, and the live API on port 3924 against the .env
// database. Every student created here (and its colleges) is removed in test.after.
// Run with: node --test tests/majors.test.js
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { createBackend } = require('./support/backend');
const { property } = require('./support/random');

const ROOT = path.join(__dirname, '..');
const {
  MAX_MAJORS,
  MAX_MAJOR_LENGTH,
  normalizeMajors,
} = require(path.join(ROOT, 'backend', 'utils', 'majors'));

const PORT = 3924;
const backend = createBackend(PORT);

// ---------- normalizeMajors ----------

test('trims and dedupes case-insensitively, keeping the first spelling and order', () => {
  assert.deepEqual(normalizeMajors([' Biology ', 'biology', 'BIOLOGY', 'Chemistry']), ['Biology', 'Chemistry']);
});

test('undefined, null, [] and blank entries give an empty list', () => {
  assert.deepEqual(normalizeMajors(undefined), []);
  assert.deepEqual(normalizeMajors(null), []);
  assert.deepEqual(normalizeMajors([]), []);
  assert.deepEqual(normalizeMajors(['', '   ', '\t']), []);
});

test('a string or a non-string entry is rejected', () => {
  const message = { message: 'Majors must be a list of text' };
  assert.throws(() => normalizeMajors('Biology'), message);
  assert.throws(() => normalizeMajors([1]), message);
  assert.throws(() => normalizeMajors(['Biology', null]), message);
  assert.throws(() => normalizeMajors({ 0: 'Biology' }), message);
});

test('limits: 20 majors and 100 characters pass, 21 majors and 101 characters fail', () => {
  const distinct = (n) => Array.from({ length: n }, (_, i) => `Major ${i + 1}`);
  assert.equal(normalizeMajors(distinct(20)).length, 20);
  assert.throws(() => normalizeMajors(distinct(21)), { message: 'You can add up to 20 majors' });

  assert.deepEqual(normalizeMajors(['a'.repeat(100)]), ['a'.repeat(100)]);
  assert.throws(() => normalizeMajors(['a'.repeat(101)]), { message: 'Each major must be 100 characters or fewer' });
  // Length is checked after trimming.
  assert.deepEqual(normalizeMajors([`  ${'b'.repeat(100)}  `]), ['b'.repeat(100)]);
});

test('25 entries that dedupe to 20 pass, because limits are checked after dedupe', () => {
  const base = Array.from({ length: 20 }, (_, i) => `Field ${i + 1}`);
  const input = [...base, ...base.slice(0, 5).map((m) => ` ${m.toUpperCase()} `)];
  assert.equal(input.length, 25);
  assert.deepEqual(normalizeMajors(input), base);
});

// Property 3: Majors normalization.
// **Validates: Requirements 2.9, 2.10**
test('Property 3: random string lists satisfy the normalization rules', async () => {
  const pool = ['Biology', 'Computer Science', 'History', 'Économie', 'Математика', 'Art'];
  await property('majors normalization', (rnd) => {
    const input = [];
    for (let i = rnd.int(0, 30); i > 0; i -= 1) {
      const kind = rnd.int(0, 19);
      if (kind < 8) input.push(rnd.padded(rnd.caseVariant(rnd.pick(pool))));
      else if (kind < 11) input.push(rnd.pick(['', ' ', '  \t ']));
      else if (kind < 19) input.push(rnd.padded(rnd.string({ minLength: 1, maxLength: 12 })));
      else input.push(rnd.string({ minLength: 95, maxLength: 105, spaces: false, unicode: false }));
    }

    // Model: trim, drop empty, keep the first of each case-insensitive key.
    const expected = [];
    const keys = new Set();
    for (const entry of input) {
      const trimmed = entry.trim();
      const key = trimmed.toLocaleLowerCase('en-US');
      if (trimmed && !keys.has(key)) { keys.add(key); expected.push(trimmed); }
    }

    const tooLong = expected.some((m) => m.length > MAX_MAJOR_LENGTH);
    const tooMany = expected.length > MAX_MAJORS;
    if (tooLong) {
      assert.throws(() => normalizeMajors(input), { message: 'Each major must be 100 characters or fewer' });
      return;
    }
    if (tooMany) {
      assert.throws(() => normalizeMajors(input), { message: 'You can add up to 20 majors' });
      return;
    }
    const result = normalizeMajors(input);
    assert.deepEqual(result, expected);
    for (const major of result) {
      assert.equal(major, major.trim());
      assert.ok(major.length > 0 && major.length <= MAX_MAJOR_LENGTH);
    }
    assert.equal(new Set(result.map((m) => m.toLocaleLowerCase('en-US'))).size, result.length);
    // Normalizing again changes nothing.
    assert.deepEqual(normalizeMajors(result), result);
  });
});

// ---------- Live API on port 3924 ----------

test.describe('live API', () => {
  test.before(() => backend.start());
  test.after(() => backend.stop());

  const listColleges = async (studentId) =>
    (await backend.raw('GET', `/api/colleges?studentId=${encodeURIComponent(studentId)}`)).body.data;

  test('POST with majors returns the normalized array and GET reloads it', async () => {
    const studentId = await backend.newStudent();
    const created = await backend.raw('POST', '/api/colleges', {
      studentId,
      name: 'Task39 Majors University',
      state: 'MA',
      majors: [' Biology ', 'biology', 'BIOLOGY', 'Chemistry', '  '],
    });
    assert.equal(created.status, 201, created.text);
    assert.deepEqual(created.body.data.majors, ['Biology', 'Chemistry']);
    assert.equal(created.body.data.state, 'Massachusetts');
    assert.equal('acceptance_rate' in created.body.data, false);

    const [row] = await listColleges(studentId);
    assert.deepEqual(row.majors, ['Biology', 'Chemistry']);
    assert.deepEqual(
      Object.keys(row).sort(),
      ['created_at', 'id', 'location', 'majors', 'name', 'scorecard_id', 'state', 'student_id'],
    );
  });

  test('a college without majors returns [] on POST and GET', async () => {
    const studentId = await backend.newStudent();
    const created = await backend.raw('POST', '/api/colleges', { studentId, name: 'Task39 No Majors College' });
    assert.equal(created.status, 201, created.text);
    assert.deepEqual(created.body.data.majors, []);
    const [row] = await listColleges(studentId);
    assert.deepEqual(row.majors, []);
  });

  test('21 majors, a 101-character major or a non-list return 400 ADD_ERROR and save nothing', async () => {
    const studentId = await backend.newStudent();
    const bodies = [
      { majors: Array.from({ length: 21 }, (_, i) => `Major ${i}`), message: 'You can add up to 20 majors' },
      { majors: ['x'.repeat(101)], message: 'Each major must be 100 characters or fewer' },
      { majors: 'Biology', message: 'Majors must be a list of text' },
    ];
    for (const { majors, message } of bodies) {
      const response = await backend.raw('POST', '/api/colleges', { studentId, name: 'Task39 Too Many', majors });
      assert.equal(response.status, 400);
      assert.equal(response.body.code, 'ADD_ERROR');
      assert.equal(response.body.error, message);
    }
    assert.equal((await listColleges(studentId)).length, 0, 'no college was saved');
  });

  test('PATCH ignores majors and keeps the saved list', async () => {
    const studentId = await backend.newStudent();
    const created = await backend.raw('POST', '/api/colleges', { studentId, name: 'Task39 Patch College', majors: ['Art'] });
    const id = created.body.data.id;
    const patched = await backend.raw('PATCH', `/api/colleges/${id}`, { majors: ['History'], location: 'Boston' });
    assert.equal(patched.status, 200, patched.text);
    assert.deepEqual(patched.body.data.majors, ['Art']);
    assert.equal(patched.body.data.location, 'Boston');
    const [row] = await listColleges(studentId);
    assert.deepEqual(row.majors, ['Art']);
  });
});

// ==================== Frontend part (task 3.12) ====================
// jsdom with the real index.html, form.js, majors.js and modal.js. No network: the form's save
// function is a local recorder, so these tests create no rows.

const fs = require('node:fs');
const { pathToFileURL } = require('node:url');
const { JSDOM } = require('jsdom');

const FRONTEND = path.join(ROOT, 'frontend');
const toUrl = (...parts) => pathToFileURL(path.join(FRONTEND, ...parts)).href;
const dom = new JSDOM(fs.readFileSync(path.join(FRONTEND, 'index.html'), 'utf8'), { pretendToBeVisual: true });
const win = dom.window;
globalThis.document = win.document;

// jsdom has no <dialog> open/close; the detail view only needs these two.
if (typeof win.HTMLElement.prototype.showModal !== 'function') {
  win.HTMLElement.prototype.showModal = function showModal() { this.setAttribute('open', ''); };
  win.HTMLElement.prototype.close = function close() {
    if (!this.hasAttribute('open')) return;
    this.removeAttribute('open');
    this.dispatchEvent(new win.Event('close'));
  };
}

const $ = (id) => win.document.getElementById(id);
const chips = () => [...$('college-majors-list').querySelectorAll('.major-chip')];
const chipTexts = () => chips().map((chip) => chip.querySelector('.major-chip__text').textContent);
const majorsMessage = () => $('college-majors-message').textContent;
const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

// Save recorder: resolves or rejects as the test chooses.
const saves = [];
let failSave = false;
const onSubmit = async (data) => {
  saves.push(data);
  if (failSave) throw Object.assign(new Error('The database is unavailable right now'), { code: 'DATABASE_UNAVAILABLE' });
  return null;
};

let formModule;
let majorsModule;
async function freshForm() {
  formModule ??= await import(toUrl('js', 'ui', 'form.js'));
  majorsModule ??= await import(toUrl('js', 'ui', 'majors.js'));
  formModule.initForm({ onSubmit });
  formModule.resetForm();
  saves.length = 0;
  failSave = false;
  return { ...formModule, ...majorsModule };
}

function type(text) {
  $('college-majors-input').value = text;
}
function pressEnter() {
  const event = new win.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true });
  $('college-majors-input').dispatchEvent(event);
  return event;
}
async function submit() {
  $('add-college-form').dispatchEvent(new win.Event('submit', { bubbles: true, cancelable: true }));
  for (let i = 0; i < 100 && $('add-college-submit').disabled; i += 1) await tick();
  await tick();
}

test('frontend: the majors field sits after State with its label, button, list, message and hint', () => {
  const field = $('college-majors-input').closest('.form-field');
  assert.equal(field.previousElementSibling.querySelector('#college-state') !== null, true, 'directly after State');
  assert.equal(field.querySelector('label[for="college-majors-input"]').textContent, 'Intended majors');
  assert.equal($('college-majors-input').hasAttribute('maxlength'), false, 'no maxlength, so the length message can show');
  assert.equal($('college-majors-add').textContent, 'Add');
  assert.equal($('college-majors-add').type, 'button', 'Add never submits the form');
  assert.equal($('college-majors-list').getAttribute('role'), 'list');
  assert.equal($('college-majors-message').getAttribute('role'), 'status');
  assert.match(field.textContent, /Press Enter or Add after each major\. Up to 20\./);
  const dts = [...$('college-detail-dialog').querySelectorAll('dt')].map((dt) => dt.textContent);
  assert.ok(dts.includes('Majors'));
  assert.ok($('detail-majors'));
});

test('frontend: Enter adds a chip and never submits; the Add button adds a chip', async () => {
  await freshForm();
  let submits = 0;
  const countSubmit = () => { submits += 1; };
  $('add-college-form').addEventListener('submit', countSubmit);
  try {
    type('  Biology ');
    const event = pressEnter();
    assert.equal(event.defaultPrevented, true, 'Enter calls preventDefault');
    assert.deepEqual(chipTexts(), ['Biology']);
    assert.equal($('college-majors-input').value, '', 'input cleared after adding');

    type('Chemistry');
    $('college-majors-add').click();
    assert.deepEqual(chipTexts(), ['Biology', 'Chemistry']);
    assert.equal(submits, 0, 'the form was not submitted');
    assert.equal(saves.length, 0, 'nothing was saved');
  } finally {
    $('add-college-form').removeEventListener('submit', countSubmit);
  }
});

test('frontend: empty, whitespace and case-insensitive duplicate entries add nothing', async () => {
  const { getMajors } = await freshForm();
  type('Computer Science');
  pressEnter();
  for (const text of ['', '   ', '\t', 'computer science', '  COMPUTER SCIENCE  ']) {
    type(text);
    pressEnter();
    assert.deepEqual(chipTexts(), ['Computer Science'], JSON.stringify(text));
    assert.equal(majorsMessage(), '', `${JSON.stringify(text)} shows no message`);
  }
  assert.deepEqual(getMajors(), ['Computer Science']);
});

test('frontend: with 20 chips a 21st shows the limit message and keeps the text; removing a chip clears it', async () => {
  const { getMajors, MAJOR_MESSAGES } = await freshForm();
  for (let i = 1; i <= 20; i += 1) { type(`Major ${i}`); pressEnter(); }
  assert.equal(chips().length, 20);

  type('Major 21');
  pressEnter();
  assert.equal(majorsMessage(), 'You can add up to 20 majors.');
  assert.equal(majorsMessage(), MAJOR_MESSAGES.TOO_MANY);
  assert.equal($('college-majors-input').value, 'Major 21', 'text kept in the input');
  assert.equal(chips().length, 20, 'no 21st chip');

  // Edge: a duplicate of an existing chip is not a 21st major, so no limit message.
  type('major 5');
  pressEnter();
  assert.equal(majorsMessage(), '');
  assert.equal(chips().length, 20);

  type('Major 21');
  pressEnter();
  // Remove only "Major 7".
  const remove = $('college-majors-list').querySelector('button[aria-label="Remove Major 7"]');
  assert.ok(remove, 'remove button labelled "Remove Major 7"');
  remove.click();
  assert.equal(majorsMessage(), '', 'removing a chip clears the limit message');
  assert.equal(chips().length, 19);
  assert.deepEqual(getMajors(), Array.from({ length: 20 }, (_, i) => `Major ${i + 1}`).filter((m) => m !== 'Major 7'));

  // The kept text can now be added.
  pressEnter();
  assert.equal(chips().length, 20);
  assert.equal(chipTexts()[19], 'Major 21');
});

test('frontend: a 101-character major shows the length message and adds nothing; 100 characters pass', async () => {
  await freshForm();
  const long = 'x'.repeat(101);
  type(long);
  pressEnter();
  assert.equal(majorsMessage(), 'Each major must be 100 characters or fewer.');
  assert.equal($('college-majors-input').value, long, 'text kept in the input');
  assert.equal(chips().length, 0);

  // Edge: length is measured after trimming, so 100 characters with padding pass.
  type(`  ${'y'.repeat(100)}  `);
  $('college-majors-add').click();
  assert.equal(majorsMessage(), '', 'a successful add clears the message');
  assert.deepEqual(chipTexts(), ['y'.repeat(100)]);
});

test('frontend: HTML in a major renders as text, and remove takes only that chip', async () => {
  await freshForm();
  for (const text of ['<b>Bold</b>', 'Art', '<img src=x onerror=alert(1)>']) { type(text); pressEnter(); }
  const list = $('college-majors-list');
  assert.equal(list.querySelector('b'), null, 'no <b> element');
  assert.equal(list.querySelector('img'), null, 'no <img> element');
  assert.deepEqual(chipTexts(), ['<b>Bold</b>', 'Art', '<img src=x onerror=alert(1)>']);
  const remove = [...list.querySelectorAll('.major-chip__remove')].find((b) => b.getAttribute('aria-label') === 'Remove <b>Bold</b>');
  assert.ok(remove);
  assert.equal(remove.type, 'button');
  remove.click();
  assert.deepEqual(chipTexts(), ['Art', '<img src=x onerror=alert(1)>']);
});

test('frontend: submit sends chips plus typed text; a limit violation stops the submit', async () => {
  const { getFormData } = await freshForm();
  $('college-search').value = 'Majors Test College';
  type('Biology');
  pressEnter();
  type('  History ');
  assert.deepEqual(getFormData().majors, ['Biology', 'History'], 'typed text counts in getFormData()');

  // A pending entry over 100 characters stops the submit and shows the majors message.
  type('z'.repeat(101));
  assert.deepEqual(getFormData().majors, ['Biology'], 'invalid typed text is left out');
  await submit();
  assert.equal(saves.length, 0, 'nothing sent');
  assert.equal(majorsMessage(), 'Each major must be 100 characters or fewer.');
  assert.equal($('college-majors-input').value, 'z'.repeat(101));

  type('History');
  await submit();
  assert.equal(saves.length, 1);
  assert.deepEqual(saves[0].majors, ['Biology', 'History']);
  assert.equal(chips().length, 0, 'chips cleared after a successful save');
  assert.equal($('college-majors-input').value, '');
});

test('frontend: a failed save keeps the chips and the typed-in major', async () => {
  await freshForm();
  failSave = true;
  $('college-search').value = 'Majors Fail College';
  type('Biology');
  pressEnter();
  type('Chemistry'); // typed but not added: becomes a chip on submit
  await submit();
  assert.equal(saves.length, 1);
  assert.deepEqual(saves[0].majors, ['Biology', 'Chemistry']);
  assert.match($('add-college-message').textContent, /^Could not add college: The database is unavailable right now\./);
  assert.deepEqual(chipTexts(), ['Biology', 'Chemistry'], 'chips kept');
  assert.equal($('college-search').value, 'Majors Fail College', 'name kept');
});

test('frontend: the detail view shows majors read-only, "None added" when empty, HTML as text', async () => {
  const { openDetailModal, closeDetailModal, formatMajors } = await import(toUrl('js', 'ui', 'modal.js'));
  const shown = (college) => {
    openDetailModal({ id: 'm1', name: 'Detail College', ...college });
    const text = $('detail-majors').textContent;
    closeDetailModal();
    return text;
  };
  assert.equal(shown({ majors: ['Biology', 'Chemistry'] }), 'Biology, Chemistry');
  assert.equal(shown({ majors: [] }), 'None added');
  assert.equal(shown({}), 'None added', 'a college saved before majors existed');
  assert.equal(shown({ majors: null }), 'None added');
  assert.equal(shown({ majors: ['<b>Bold</b>'] }), '<b>Bold</b>');
  assert.equal($('detail-majors').querySelector('b'), null, 'no <b> element');
  assert.equal($('detail-majors').querySelector('input, button'), null, 'read-only: no controls');
  assert.equal(formatMajors(['  ', 'Art']), 'Art');
});

// Property 3 cross-check: the frontend and backend normalizers agree.
// **Validates: Requirements 2.9, 2.10**
test('Property 3: frontend and backend normalizers give the same output or the same error', async () => {
  const front = await import(toUrl('js', 'ui', 'majors.js'));
  assert.equal(front.MAX_MAJORS, MAX_MAJORS);
  assert.equal(front.MAX_MAJOR_LENGTH, MAX_MAJOR_LENGTH);
  const outcome = (fn, input) => {
    try {
      return { ok: fn(input) };
    } catch (error) {
      return { error: error.message.replace(/\.$/, '') };
    }
  };
  const pool = ['Biology', 'Computer Science', 'History', 'Économie', 'Математика', 'İstanbul Studies', 'Art'];
  await property('frontend/backend majors parity', (rnd) => {
    const input = [];
    // Up to 30 entries, so some lists exceed 20 distinct majors.
    for (let i = rnd.int(0, 30); i > 0; i -= 1) {
      const kind = rnd.int(0, 39);
      if (kind < 14) input.push(rnd.padded(rnd.caseVariant(rnd.pick(pool))));
      else if (kind < 19) input.push(rnd.pick(['', ' ', '  \t ']));
      else if (kind < 36) input.push(rnd.padded(rnd.string({ minLength: 1, maxLength: 14 })));
      else if (kind < 39) input.push(rnd.padded(rnd.string({ minLength: 98, maxLength: 103, spaces: false })));
      else input.push(rnd.pick([1, null, {}]));
    }
    const backendResult = outcome(normalizeMajors, input);
    const frontendResult = outcome(front.normalizeMajors, input);
    assert.deepEqual(frontendResult, backendResult, JSON.stringify(input));

    // Adding entries one by one in the form ends with the same list as the backend, when valid.
    if (backendResult.ok && input.every((entry) => typeof entry === 'string')) {
      let list = [];
      for (const entry of input) {
        const step = front.addMajor(list, entry);
        assert.equal(step.error, null);
        list = step.majors;
      }
      assert.deepEqual(list, backendResult.ok);
    }
  });
});

// Task 3.10 (bugfix spec add-college-db-majors-checklist): checklist CRUD API, live on port 3925
// against the .env database. Every student created here (and its colleges, which cascade to
// checklist items) is removed in test.after.
// Run with: node --test tests/checklist.test.js
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { createBackend } = require('./support/backend');
const { property } = require('./support/random');

const ROOT = path.join(__dirname, '..');
const PORT = 3925;
const backend = createBackend(PORT);
const ITEM_KEYS = ['college_id', 'created_at', 'done', 'id', 'text', 'updated_at'];

const db = () => require(path.join(ROOT, 'backend', 'db', 'connection'));
const itemCount = async (collegeId) =>
  (await db().query('SELECT COUNT(*)::int AS n FROM college_checklist_items WHERE college_id = $1', [collegeId])).rows[0].n;

async function newCollege(name) {
  const studentId = await backend.newStudent();
  const created = await backend.raw('POST', '/api/colleges', { studentId, name });
  assert.equal(created.status, 201, created.text);
  return created.body.data.id;
}

const base = (collegeId) => `/api/colleges/${collegeId}/checklist`;
const list = async (collegeId) => {
  const response = await backend.raw('GET', base(collegeId));
  assert.equal(response.status, 200, response.text);
  assert.equal(response.body.success, true);
  assert.equal(response.body.count, response.body.data.length);
  return response.body.data;
};
const add = (collegeId, body) => backend.raw('POST', base(collegeId), body);
const patch = (collegeId, itemId, body) => backend.raw('PATCH', `${base(collegeId)}/${itemId}`, body);
const remove = (collegeId, itemId) => backend.raw('DELETE', `${base(collegeId)}/${itemId}`);

function assertError(response, status, code, label) {
  assert.equal(response.status, status, `${label}: ${response.text}`);
  assert.equal(response.body.success, false, label);
  assert.equal(response.body.code, code, label);
  assert.equal(typeof response.body.error, 'string', label);
}

test.describe('checklist API', () => {
  test.before(() => backend.start());
  test.after(() => backend.stop());

  test('POST then GET shows done: false; PATCH true then false round trips', async () => {
    const collegeId = await newCollege('Task310 Round Trip University');
    assert.deepEqual(await list(collegeId), [], 'a new college has an empty checklist');

    const created = await add(collegeId, { text: '  Supplemental essay  ' });
    assert.equal(created.status, 201, created.text);
    assert.equal(created.body.success, true);
    const item = created.body.data;
    assert.deepEqual(Object.keys(item).sort(), ITEM_KEYS);
    assert.equal(item.text, 'Supplemental essay', 'text is trimmed');
    assert.equal(item.done, false);
    assert.equal(item.college_id, collegeId);

    const [loaded] = await list(collegeId);
    assert.equal(loaded.id, item.id);
    assert.equal(loaded.done, false);

    const checked = await patch(collegeId, item.id, { done: true });
    assert.equal(checked.status, 200, checked.text);
    assert.equal(checked.body.data.done, true);
    assert.ok(new Date(checked.body.data.updated_at) >= new Date(item.updated_at), 'updated_at moves forward');
    assert.equal((await list(collegeId))[0].done, true);

    const unchecked = await patch(collegeId, item.id, { done: false });
    assert.equal(unchecked.status, 200, unchecked.text);
    assert.equal((await list(collegeId))[0].done, false);

    const deleted = await remove(collegeId, item.id);
    assert.equal(deleted.status, 200, deleted.text);
    assert.equal(deleted.body.data.id, item.id, 'DELETE returns the deleted item');
    assert.deepEqual(await list(collegeId), []);
    // Edge case: deleting it again is a 404.
    assertError(await remove(collegeId, item.id), 404, 'CHECKLIST_ITEM_NOT_FOUND', 'second delete');
  });

  test("'', '   ', missing or non-string text is rejected and nothing is stored; 200 chars pass, 201 fail", async () => {
    const collegeId = await newCollege('Task310 Text Rules College');
    for (const body of [{ text: '' }, { text: '   ' }, { text: '\t\n' }, {}, { text: 42 }, { text: null }]) {
      const response = await add(collegeId, body);
      assertError(response, 400, 'CHECKLIST_TEXT_REQUIRED', JSON.stringify(body));
      assert.equal(response.body.error, 'Enter text for the checklist item.');
    }
    assert.equal(await itemCount(collegeId), 0, 'no blank item was stored');

    assertError(await add(collegeId, { text: 'x'.repeat(201) }), 400, 'CHECKLIST_TEXT_TOO_LONG', '201 characters');
    assert.equal(await itemCount(collegeId), 0);

    const exact = await add(collegeId, { text: 'y'.repeat(200) });
    assert.equal(exact.status, 201, exact.text);
    assert.equal(exact.body.data.text.length, 200);
    // Edge case: length is checked after trimming.
    const padded = await add(collegeId, { text: `  ${'z'.repeat(200)}  ` });
    assert.equal(padded.status, 201, padded.text);
    assert.equal(await itemCount(collegeId), 2);
  });

  test('more than 50 items returns 400 CHECKLIST_LIMIT', async () => {
    const collegeId = await newCollege('Task310 Limit College');
    // Seed 50 rows directly to keep the request count under the rate limit.
    await db().query(
      `INSERT INTO college_checklist_items (college_id, text)
       SELECT $1, 'Item ' || g FROM generate_series(1, 50) AS g`,
      [collegeId]
    );
    assertError(await add(collegeId, { text: 'One too many' }), 400, 'CHECKLIST_LIMIT', '51st item');
    assert.equal(await itemCount(collegeId), 50);
    const items = await list(collegeId);
    assert.equal(items.length, 50);
    // Removing one makes room again.
    assert.equal((await remove(collegeId, items[0].id)).status, 200);
    assert.equal((await add(collegeId, { text: 'Now it fits' })).status, 201);
  });

  test("college A's item cannot be patched or deleted through college B's path", async () => {
    const collegeA = await newCollege('Task310 Isolation A');
    const collegeB = await newCollege('Task310 Isolation B');
    const item = (await add(collegeA, { text: 'Recommendation letter' })).body.data;

    assertError(await patch(collegeB, item.id, { done: true }), 404, 'CHECKLIST_ITEM_NOT_FOUND', 'PATCH via B');
    assertError(await remove(collegeB, item.id), 404, 'CHECKLIST_ITEM_NOT_FOUND', 'DELETE via B');
    assert.deepEqual(await list(collegeB), [], "B's list stays empty");
    const [still] = await list(collegeA);
    assert.equal(still.id, item.id);
    assert.equal(still.done, false, "A's item is unchanged");
  });

  test('invalid UUIDs → 400 INVALID_ID, unknown college → 404, done: "yes" → 400 INVALID_DONE', async () => {
    const collegeId = await newCollege('Task310 Validation College');
    const item = (await add(collegeId, { text: 'Portfolio' })).body.data;
    const unknown = randomUUID();

    assertError(await backend.raw('GET', base('not-a-uuid')), 400, 'INVALID_ID', 'GET bad college id');
    assertError(await add('123', { text: 'Essay' }), 400, 'INVALID_ID', 'POST bad college id');
    assertError(await patch(collegeId, 'nope', { done: true }), 400, 'INVALID_ID', 'PATCH bad item id');
    assertError(await remove(collegeId, 'nope'), 400, 'INVALID_ID', 'DELETE bad item id');

    assertError(await backend.raw('GET', base(unknown)), 404, 'COLLEGE_NOT_FOUND', 'GET unknown college');
    assertError(await add(unknown, { text: 'Essay' }), 404, 'COLLEGE_NOT_FOUND', 'POST unknown college');
    assertError(await patch(collegeId, randomUUID(), { done: true }), 404, 'CHECKLIST_ITEM_NOT_FOUND', 'PATCH unknown item');

    for (const done of ['yes', 'true', 1, null, undefined]) {
      assertError(await patch(collegeId, item.id, { done }), 400, 'INVALID_DONE', `done: ${JSON.stringify(done)}`);
    }
    assert.equal((await list(collegeId))[0].done, false, 'rejected PATCHes change nothing');
  });

  test('deleting the college leaves 0 checklist items and still removes its application', async () => {
    const studentId = await backend.newStudent();
    const college = (await backend.raw('POST', '/api/colleges', { studentId, name: 'Task310 Delete College' })).body.data;
    await add(college.id, { text: 'Essay' });
    await add(college.id, { text: 'Interview' });
    const application = await backend.raw('POST', '/api/applications', { studentId, collegeId: college.id });
    assert.equal(application.status, 201, application.text);
    assert.equal(await itemCount(college.id), 2);

    const deleted = await backend.raw('DELETE', `/api/colleges/${college.id}`);
    assert.equal(deleted.status, 200, deleted.text);
    assert.equal(await itemCount(college.id), 0);
    const apps = await db().query('SELECT COUNT(*)::int AS n FROM applications WHERE college_id = $1', [college.id]);
    assert.equal(apps.rows[0].n, 0);
    assertError(await backend.raw('GET', base(college.id)), 404, 'COLLEGE_NOT_FOUND', 'GET after delete');
  });

  // Property 4: Checklist persistence and isolation.
  // **Validates: Requirements 2.12, 2.13, 2.14, 3.8**
  test('Property 4: 30 random add, toggle and remove operations over two colleges match a model', async () => {
    const colleges = [await newCollege('Task310 Property A'), await newCollege('Task310 Property B')];
    const model = new Map(colleges.map((id) => [id, []]));
    const snapshot = (items) => items.map(({ id, text, done }) => ({ id, text, done }));

    const result = await property('checklist model', async (rnd) => {
      for (let step = 0; step < 30; step += 1) {
        const collegeId = rnd.pick(colleges);
        const other = colleges.find((id) => id !== collegeId);
        const items = model.get(collegeId);
        const kind = items.length === 0 ? 'add' : rnd.pick(['add', 'add', 'blank', 'toggle', 'toggle', 'remove', 'cross']);

        if (kind === 'add') {
          const text = rnd.padded(rnd.string({ minLength: 1, maxLength: 40 })).trim() || 'Item';
          const response = await add(collegeId, { text: rnd.padded(text) });
          assert.equal(response.status, 201, response.text);
          assert.equal(response.body.data.text, text);
          items.push({ id: response.body.data.id, text, done: false });
        } else if (kind === 'blank') {
          const response = await add(collegeId, { text: rnd.pick(['', ' ', '\t ']) });
          assert.equal(response.status, 400);
        } else if (kind === 'toggle') {
          const item = rnd.pick(items);
          const response = await patch(collegeId, item.id, { done: !item.done });
          assert.equal(response.status, 200, response.text);
          item.done = !item.done;
        } else if (kind === 'remove') {
          const item = rnd.pick(items);
          const response = await remove(collegeId, item.id);
          assert.equal(response.status, 200, response.text);
          items.splice(items.indexOf(item), 1);
        } else {
          // Changing an item through the other college's path must fail and change nothing.
          const item = rnd.pick(items);
          const response = rnd.bool() ? await patch(other, item.id, { done: !item.done }) : await remove(other, item.id);
          assert.equal(response.status, 404, response.text);
        }

        assert.deepEqual(snapshot(await list(collegeId)), model.get(collegeId), `step ${step + 1} (${kind})`);
      }
    }, { runs: 1 });

    // After a reload: read both lists fresh from the server and from the database.
    for (const collegeId of colleges) {
      assert.deepEqual(snapshot(await list(collegeId)), model.get(collegeId), `reload ${collegeId}`);
      const rows = await db().query(
        'SELECT id, text, done FROM college_checklist_items WHERE college_id = $1 ORDER BY created_at, id',
        [collegeId]
      );
      assert.deepEqual(rows.rows, model.get(collegeId), `database rows for ${collegeId}`);
    }
    assert.equal(typeof result.seed, 'number');
  });
});

// ==================== Frontend part (task 3.13) ====================
// jsdom with the real index.html, modal.js and client.js. The modal handlers are wired to the
// client functions exactly as app.js wires them, and fetch is stubbed per test (then restored,
// because the live part above uses the real fetch), so these tests create no students or rows.

const fs = require('node:fs');
const { pathToFileURL } = require('node:url');
const { JSDOM } = require('jsdom');

const FRONTEND = path.join(ROOT, 'frontend');
const toUrl = (...parts) => pathToFileURL(path.join(FRONTEND, ...parts)).href;
const dom = new JSDOM(fs.readFileSync(path.join(FRONTEND, 'index.html'), 'utf8'), { pretendToBeVisual: true });
const win = dom.window;
globalThis.document = win.document;

// jsdom has no <dialog> open/close. This covers what the detail view uses, including "close".
(function shimDialog(proto) {
  if (typeof proto.showModal !== 'function') proto.showModal = function showModal() { this.setAttribute('open', ''); };
  if (typeof proto.close !== 'function') {
    proto.close = function close() {
      if (!this.hasAttribute('open')) return;
      this.removeAttribute('open');
      this.dispatchEvent(new win.Event('close'));
    };
  }
  if (!Object.getOwnPropertyDescriptor(proto, 'open') && !Object.getOwnPropertyDescriptor(win.HTMLDialogElement?.prototype ?? {}, 'open')) {
    Object.defineProperty(proto, 'open', { configurable: true, get() { return this.hasAttribute('open'); } });
  }
})(win.HTMLElement.prototype);

const $ = (id) => win.document.getElementById(id);
const rows = () => Array.from($('detail-checklist-items').children);
const rowTexts = () => rows().map((row) => row.querySelector('.checklist-item__text').textContent);
const checklistMessage = () => $('detail-checklist-message').textContent;
const tick = () => new Promise((resolve) => setTimeout(resolve, 0));
async function until(check, label, ms = 1000) {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${label}`);
    await tick();
  }
}
const deferred = () => {
  let resolve;
  const promise = new Promise((r) => { resolve = r; });
  return { promise, resolve };
};
const ok = (data, status = 200) => ({ status, body: { success: true, data } });
const fail = (status, code, error) => ({ status, body: { success: false, error, code } });

// Replaces fetch with a router. The router gets { method, path, body } and returns
// { status, body }, a promise of one, or an Error to simulate a network failure.
function stubFetch(route) {
  const calls = [];
  const real = globalThis.fetch;
  globalThis.fetch = async (url, init = {}) => {
    const call = {
      method: String(init.method || 'GET').toUpperCase(),
      path: new URL(String(url), 'http://stub.local').pathname,
      body: init.body ? JSON.parse(init.body) : undefined,
    };
    calls.push(call);
    const result = await route(call);
    if (result instanceof Error) throw result;
    return new Response(JSON.stringify(result.body), { status: result.status, headers: { 'Content-Type': 'application/json' } });
  };
  return { calls, restore: () => { globalThis.fetch = real; } };
}

const COLLEGE_A = { id: '11111111-1111-4111-8111-111111111111', name: 'Checklist A University' };
const COLLEGE_B = { id: '22222222-2222-4222-8222-222222222222', name: 'Checklist B College' };
const item = (id, text, done = false) => ({ id, text, done });

// Wires the modal to the real client functions, as app.js does, and returns the modal module.
async function detailView() {
  const modal = await import(toUrl('js', 'ui', 'modal.js'));
  const client = await import(toUrl('js', 'api', 'client.js'));
  modal.closeDetailModal();
  modal.initDetailModal({
    onChecklistLoad: (college) => client.getChecklist(college.id),
    onChecklistAdd: (college, text) => client.addChecklistItem(college.id, text),
    onChecklistToggle: (college, entry, done) => client.updateChecklistItem(college.id, entry.id, done),
    onChecklistRemove: (college, entry) => client.deleteChecklistItem(college.id, entry.id),
  });
  return modal;
}

function submitChecklist(text) {
  $('detail-checklist-input').value = text;
  $('detail-checklist-form').dispatchEvent(new win.Event('submit', { bubbles: true, cancelable: true }));
}

test('frontend: the checklist section comes directly after the status buttons; the Add College form has none', () => {
  const status = win.document.querySelector('#college-detail-dialog .status-actions');
  const section = status.nextElementSibling;
  assert.equal(section?.id, 'detail-checklist', 'the next element after the status buttons is the checklist');
  assert.equal(section.querySelector('h3').textContent, 'Supplemental checklist');
  for (const id of ['detail-checklist-items', 'detail-checklist-form', 'detail-checklist-input', 'detail-checklist-add', 'detail-checklist-message']) {
    assert.ok(section.contains($(id)), `${id} is inside the checklist section`);
  }
  assert.equal($('detail-checklist-message').getAttribute('role'), 'status');
  assert.equal($('detail-checklist-add').textContent.trim(), 'Add');
  assert.equal($('detail-checklist-form').querySelector('label[for="detail-checklist-input"]')?.textContent, 'New checklist item');
  // The delete button still follows the status box (unchanged layout rule).
  assert.ok(status.compareDocumentPosition($('detail-delete-button')) & win.Node.DOCUMENT_POSITION_FOLLOWING);

  const addForm = $('add-college-form');
  assert.equal(addForm.querySelector('[id*="checklist"], [name*="checklist" i], [class*="checklist"]'), null);
  assert.doesNotMatch(addForm.textContent, /checklist/i, 'the Add College form never mentions the checklist');
  assert.equal($('add-college-dialog').contains(section), false);
});

test('frontend: opening shows "Loading checklist..." then renders the items with labelled checkboxes', async () => {
  const modal = await detailView();
  const gate = deferred();
  const stub = stubFetch(() => gate.promise);
  try {
    modal.openDetailModal(COLLEGE_A);
    assert.equal(checklistMessage(), 'Loading checklist...');
    assert.equal(rows().length, 0);
    gate.resolve(ok([item('i1', 'Supplemental essay'), item('i2', 'Portfolio', true)]));
    await until(() => rows().length === 2, 'two rows');

    assert.deepEqual(stub.calls, [{ method: 'GET', path: `/api/colleges/${COLLEGE_A.id}/checklist`, body: undefined }]);
    assert.deepEqual(rowTexts(), ['Supplemental essay', 'Portfolio']);
    const boxes = rows().map((row) => row.querySelector('input[type="checkbox"]'));
    assert.deepEqual(boxes.map((box) => box.checked), [false, true]);
    for (const [index, box] of boxes.entries()) {
      assert.equal(box.closest('label')?.textContent, rowTexts()[index], 'each checkbox is labelled by its item text');
      assert.equal(box.disabled, false);
    }
    assert.equal(rows()[1].querySelector('button').getAttribute('aria-label'), 'Remove Portfolio');
    assert.equal(checklistMessage(), '', 'the loading message is cleared');

    // Edge case: an empty checklist shows a hint, and a load failure shows the error.
    modal.closeDetailModal();
    assert.equal(rows().length, 0, 'closing clears the rows');
    stub.restore();
    const empty = stubFetch(() => ok([]));
    modal.openDetailModal(COLLEGE_B);
    await until(() => checklistMessage() === 'No checklist items yet.', 'empty hint');
    empty.restore();
    const down = stubFetch(() => fail(503, 'DATABASE_UNAVAILABLE', 'The database is unavailable right now.'));
    modal.openDetailModal(COLLEGE_A);
    await until(() => checklistMessage().startsWith('Could not load'), 'load error');
    assert.equal(checklistMessage(), 'Could not load the checklist: The database is unavailable right now.');
    down.restore();
  } finally {
    stub.restore();
    (await import(toUrl('js', 'ui', 'modal.js'))).closeDetailModal();
  }
});

test('frontend: add appends the item and clears the input; blank text sends nothing; a failed add keeps the text', async () => {
  const modal = await detailView();
  let failNext = null;
  const stub = stubFetch(({ method, body }) => {
    if (method === 'GET') return ok([]);
    if (failNext) return failNext;
    return ok(item(`n${stub.calls.length}`, body.text.trim()), 201);
  });
  try {
    modal.openDetailModal(COLLEGE_A);
    await until(() => checklistMessage() === 'No checklist items yet.', 'initial load');

    for (const blank of ['', '   ', '\t\n']) {
      submitChecklist(blank);
      assert.equal(checklistMessage(), 'Enter text for the checklist item.', JSON.stringify(blank));
    }
    await tick();
    assert.equal(stub.calls.filter((call) => call.method === 'POST').length, 0, 'no request for blank text');
    assert.equal(rows().length, 0);

    submitChecklist('  Recommendation letter  ');
    await until(() => rows().length === 1, 'appended row');
    const posts = stub.calls.filter((call) => call.method === 'POST');
    assert.deepEqual(posts, [{ method: 'POST', path: `/api/colleges/${COLLEGE_A.id}/checklist`, body: { text: 'Recommendation letter' } }]);
    assert.deepEqual(rowTexts(), ['Recommendation letter']);
    assert.equal($('detail-checklist-input').value, '', 'input is cleared after a successful add');
    assert.equal(checklistMessage(), '');

    failNext = fail(400, 'CHECKLIST_LIMIT', 'You can add up to 50 checklist items.');
    submitChecklist('One too many');
    await until(() => checklistMessage().startsWith('Could not add'), 'add error');
    assert.equal(checklistMessage(), 'Could not add the item: You can add up to 50 checklist items.');
    assert.equal($('detail-checklist-input').value, 'One too many', 'the text stays for a retry');
    assert.equal(rows().length, 1, 'nothing appended on failure');
    assert.equal($('detail-checklist-add').disabled, false, 'Add works again after a failure');
  } finally {
    stub.restore();
    modal.closeDetailModal();
  }
});

test('frontend: the checkbox is disabled while saving and restored when the toggle fails; remove waits for the server', async () => {
  const modal = await detailView();
  let patchGate = deferred();
  let deleteGate = deferred();
  const stub = stubFetch(({ method }) => {
    if (method === 'GET') return ok([item('t1', 'Interview'), item('t2', 'Arts supplement')]);
    if (method === 'PATCH') return patchGate.promise;
    return deleteGate.promise;
  });
  try {
    modal.openDetailModal(COLLEGE_A);
    await until(() => rows().length === 2, 'rows');
    const box = () => rows()[0].querySelector('input[type="checkbox"]');

    box().click();
    assert.equal(box().checked, true, 'shows the new state while saving');
    assert.equal(box().disabled, true, 'disabled while saving');
    patchGate.resolve(new TypeError('network down'));
    await until(() => !box().disabled, 'toggle settles');
    assert.equal(box().checked, false, 'restored to unchecked after the failure');
    assert.match(checklistMessage(), /^Could not update the item: Could not reach the server/);

    // A successful toggle keeps the state and sends { done: true }.
    patchGate = deferred();
    box().click();
    patchGate.resolve(ok({ ...item('t1', 'Interview', true) }));
    await until(() => !box().disabled, 'second toggle settles');
    assert.equal(box().checked, true);
    assert.ok(rows()[0].classList.contains('checklist-item--done'));
    assert.deepEqual(stub.calls.filter((c) => c.method === 'PATCH').at(-1), {
      method: 'PATCH', path: `/api/colleges/${COLLEGE_A.id}/checklist/t1`, body: { done: true },
    });

    // Remove: the row stays until the server confirms; a failure keeps it.
    const removeButton = () => rows()[1].querySelector('button');
    removeButton().click();
    await tick();
    assert.equal(rows().length, 2, 'row stays while the delete is pending');
    assert.equal(removeButton().disabled, true);
    deleteGate.resolve(fail(404, 'CHECKLIST_ITEM_NOT_FOUND', 'Checklist item not found'));
    await until(() => checklistMessage().startsWith('Could not remove'), 'remove error');
    assert.equal(rows().length, 2, 'row kept after a failed delete');
    deleteGate = deferred();
    removeButton().click();
    deleteGate.resolve(ok(item('t2', 'Arts supplement')));
    await until(() => rows().length === 1, 'row removed');
    assert.deepEqual(rowTexts(), ['Interview']);
    assert.equal(stub.calls.filter((c) => c.method === 'DELETE').at(-1).path, `/api/colleges/${COLLEGE_A.id}/checklist/t2`);
  } finally {
    stub.restore();
    modal.closeDetailModal();
  }
});

test('frontend: a late response for a previously opened college does not render into the current one', async () => {
  const modal = await detailView();
  const slowA = deferred();
  const slowAdd = deferred();
  const stub = stubFetch(({ method, path: route }) => {
    if (method === 'POST') return slowAdd.promise;
    return route.includes(COLLEGE_A.id) ? slowA.promise : ok([item('b1', 'B essay')]);
  });
  try {
    modal.openDetailModal(COLLEGE_A);
    modal.openDetailModal(COLLEGE_B);
    await until(() => rows().length === 1, 'B rows');
    slowA.resolve(ok([item('a1', 'A essay'), item('a2', 'A interview')]));
    await tick();
    await tick();
    assert.deepEqual(rowTexts(), ['B essay'], "A's late list is dropped");
    assert.equal($('detail-college-name').textContent, COLLEGE_B.name);

    // Edge case: an add started for B finishes after the dialog moved to A (reopened).
    submitChecklist('B late add');
    modal.closeDetailModal();
    const emptyA = stubFetch(() => ok([]));
    modal.openDetailModal(COLLEGE_A);
    await until(() => checklistMessage() === 'No checklist items yet.', 'A loaded');
    slowAdd.resolve(ok(item('b2', 'B late add'), 201));
    await tick();
    await tick();
    assert.equal(rows().length, 0, "B's late add is not shown under A");
    assert.equal($('detail-checklist-input').value, '', "B's text does not carry over to A");
    emptyA.restore();
  } finally {
    stub.restore();
    modal.closeDetailModal();
  }
});

test('frontend: item text with HTML renders as text', async () => {
  const modal = await detailView();
  const evil = '<img src=x onerror="globalThis.pwned=1"><b>Bold</b> & essay';
  const stub = stubFetch(({ method, body }) => (method === 'GET' ? ok([item('x1', evil)]) : ok(item('x2', body.text), 201)));
  try {
    modal.openDetailModal(COLLEGE_A);
    await until(() => rows().length === 1, 'row');
    submitChecklist('<script>alert(1)</script>');
    await until(() => rows().length === 2, 'added row');
    const list = $('detail-checklist-items');
    assert.equal(list.querySelector('img, b, script'), null, 'no element is created from item text');
    assert.deepEqual(rowTexts(), [evil, '<script>alert(1)</script>']);
    assert.equal(rows()[0].querySelector('button').getAttribute('aria-label'), `Remove ${evil}`);
    assert.equal(globalThis.pwned, undefined);
  } finally {
    stub.restore();
    modal.closeDetailModal();
  }
});

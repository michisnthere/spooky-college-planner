// Task 13 checks: tombstone cards and the graveyard container.
// Runs the browser modules under jsdom. Run with: node --test tests/tombstone.test.js
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { JSDOM } = require('jsdom');

const UI_DIR = path.join(__dirname, '..', 'frontend', 'js', 'ui');
const moduleUrl = (file) => pathToFileURL(path.join(UI_DIR, file)).href;

const dom = new JSDOM('<!doctype html><main><div id="college-tombstones"></div></main>');
globalThis.document = dom.window.document;

const SAMPLE = [
  { id: 'a1', name: 'Harvard University' },
  { id: 'b2', name: 'Yale University' },
  { id: 'c3', name: 'MIT' },
];

// Each test gets a clean container, a confirm that says yes, and fresh callbacks.
async function setup(callbacks = {}) {
  const graveyard = await import(moduleUrl('graveyard.js'));
  const container = document.getElementById('college-tombstones');
  container.replaceChildren();
  globalThis.confirm = () => true;
  graveyard.initGraveyard(container, callbacks);
  return { graveyard, container };
}

const stonesIn = (container) => Array.from(container.querySelectorAll('.college-tombstone__stone'));
const cardFor = (container, id) => container.querySelector(`[data-college-id="${id}"]`);

test('renderTombstones creates one card per college, in the given order', async () => {
  const { graveyard, container } = await setup();
  graveyard.renderTombstones(SAMPLE);
  assert.equal(container.children.length, 3);
  assert.deepEqual(stonesIn(container).map((s) => s.textContent), [
    'Harvard University',
    'Yale University',
    'MIT',
  ]);
});

test('college names are written as text, so markup in a name is not executed', async () => {
  const { graveyard, container } = await setup();
  graveyard.renderTombstones([{ id: 'x', name: '<img src=x onerror="alert(1)"> U' }]);
  assert.equal(container.querySelector('img'), null, 'no img element is created');
  assert.equal(stonesIn(container)[0].textContent, '<img src=x onerror="alert(1)"> U');
});

test('renderTombstones replaces the previous cards, and an empty list clears them', async () => {
  const { graveyard, container } = await setup();
  graveyard.renderTombstones(SAMPLE);
  graveyard.renderTombstones([SAMPLE[1]]);
  assert.equal(container.children.length, 1, 'no duplicates after a second render');
  graveyard.renderTombstones([]);
  assert.equal(container.children.length, 0, 'empty list leaves no cards');
});

test('a missing college name falls back to a placeholder on the stone', async () => {
  const { graveyard, container } = await setup();
  graveyard.renderTombstones([{ id: 'n1', name: null }]);
  const stone = stonesIn(container)[0];
  assert.equal(stone.textContent, 'Unnamed college');
});

test('every card uses the single fixed rounded shape', async () => {
  const { graveyard, container } = await setup();
  graveyard.renderTombstones(SAMPLE);
  graveyard.addTombstone({ id: 'd4', name: 'Stanford' });
  for (const stone of stonesIn(container)) {
    assert.ok(stone.classList.contains('tombstone--rounded'), 'has the rounded shape');
    for (const other of ['pointed', 'cross', 'slab', 'arched']) {
      assert.ok(!stone.classList.contains(`tombstone--${other}`), `no ${other} shape`);
    }
  }
});

test('only a newly added card plays the rise-up reveal, not cards rendered on load', async () => {
  const { graveyard, container } = await setup();
  graveyard.renderTombstones(SAMPLE);
  for (const stone of stonesIn(container)) {
    assert.ok(!stone.classList.contains('tombstone--reveal'), 'rendered cards do not animate');
  }
  graveyard.addTombstone({ id: 'd4', name: 'Stanford' });
  const added = cardFor(container, 'd4').querySelector('.college-tombstone__stone');
  assert.ok(added.classList.contains('tombstone--reveal'), 'added card rises up');
});

test('adding a college that already has a card does not create a duplicate', async () => {
  const { graveyard, container } = await setup();
  graveyard.renderTombstones(SAMPLE);
  const existing = graveyard.addTombstone(SAMPLE[0]);
  assert.equal(container.children.length, 3);
  assert.equal(existing, cardFor(container, 'a1'), 'returns the existing card');
});

test('clicking a stone calls onSelect with that college', async () => {
  const selected = [];
  const { graveyard, container } = await setup({ onSelect: (c) => selected.push(c.id) });
  graveyard.renderTombstones(SAMPLE);
  cardFor(container, 'b2').querySelector('.college-tombstone__stone').click();
  assert.deepEqual(selected, ['b2']);
});
test('a card has only the stone: no delete button on the tombstone', async () => {
  const { graveyard, container } = await setup();
  graveyard.renderTombstones(SAMPLE);
  graveyard.addTombstone({ id: 'd4', name: 'Stanford' });
  for (const card of Array.from(container.children)) {
    assert.equal(card.querySelectorAll('button').length, 1, 'one button: the stone');
    assert.equal(card.querySelector('.tombstone-delete'), null);
    assert.doesNotMatch(card.textContent, /Delete/);
  }
});

test('requestDeleteCollege does nothing when the user cancels the confirmation', async () => {
  const deleted = [];
  const { graveyard, container } = await setup({ onDelete: (c) => deleted.push(c.id) });
  graveyard.renderTombstones(SAMPLE);
  globalThis.confirm = () => false;
  assert.equal(await graveyard.requestDeleteCollege(SAMPLE[0]), false, 'reports that nothing was deleted');
  assert.deepEqual(deleted, [], 'onDelete is not called');
  assert.equal(container.children.length, 3, 'card stays');
});

test('requestDeleteCollege asks for confirmation, calls onDelete, and removes the card', async () => {
  const deleted = [];
  const prompts = [];
  const { graveyard, container } = await setup({ onDelete: (c) => deleted.push(c.id) });
  graveyard.renderTombstones(SAMPLE);
  globalThis.confirm = (message) => {
    prompts.push(message);
    return true;
  };
  assert.equal(await graveyard.requestDeleteCollege(SAMPLE[1]), true, 'reports that it was deleted');
  assert.equal(prompts.length, 1, 'one confirmation prompt');
  assert.match(prompts[0], /Yale University/, 'prompt names the college');
  assert.deepEqual(deleted, ['b2']);
  assert.equal(cardFor(container, 'b2'), null, 'card is removed');
  assert.equal(container.children.length, 2);
});

test('when onDelete fails, the card stays, onError receives the error, and false is returned', async () => {
  const failure = new Error('network down');
  const errors = [];
  const { graveyard, container } = await setup({
    onDelete: async () => {
      throw failure;
    },
    onError: (err) => errors.push(err),
  });
  graveyard.renderTombstones(SAMPLE);
  assert.equal(await graveyard.requestDeleteCollege(SAMPLE[2]), false);
  assert.deepEqual(errors, [failure]);
  assert.ok(cardFor(container, 'c3'), 'card is kept so the user can retry');
});

test('removeTombstone returns false and changes nothing for an unknown id', async () => {
  const { graveyard, container } = await setup();
  graveyard.renderTombstones(SAMPLE);
  assert.equal(graveyard.removeTombstone('not-a-real-id'), false);
  assert.equal(container.children.length, 3);
  assert.equal(graveyard.removeTombstone('a1'), true);
  assert.equal(container.children.length, 2);
});

test('graveyard functions throw a clear error before initGraveyard is called', async () => {
  // A query string gives a separate module instance with no container set.
  const fresh = await import(`${moduleUrl('graveyard.js')}?uninitialized=1`);
  assert.throws(() => fresh.renderTombstones(SAMPLE), /Call initGraveyard\(\) first/);
});

// Task 3.14 (bugfix 2.15): the tombstone shows only the name and the submitted checkmark.
// The checkmark span holds "✓", so "name text" means the stone's text with the check element left out.
const { property } = require('./support/random.js');

const tombstoneModule = () => import(moduleUrl('tombstone.js'));
const stoneOfCard = (card) => card.querySelector('.college-tombstone__stone');
const CHECK = '.tombstone__check';

// Text of the stone without the checkmark element.
function nameText(stone) {
  const copy = stone.cloneNode(true);
  copy.querySelectorAll(CHECK).forEach((el) => el.remove());
  return copy.textContent;
}

// Every child element of the stone must be the fog or the checkmark.
function assertOnlyAllowedChildren(stone) {
  for (const el of stone.querySelectorAll('*')) {
    assert.ok(
      el.classList.contains('tombstone__fog') || el.classList.contains('tombstone__check'),
      `unexpected element on the stone: <${el.tagName.toLowerCase()} class="${el.className}">`,
    );
  }
  for (const fog of stone.querySelectorAll('.tombstone__fog')) {
    assert.equal(fog.textContent, '', 'fog holds no text');
  }
}

test('3.14: a college with majors, checklist data and a legacy acceptance_rate shows only the name', async () => {
  const { createTombstoneCard } = await tombstoneModule();
  const card = createTombstoneCard({
    id: 'm1',
    name: 'Boston University',
    location: 'Boston',
    state: 'Massachusetts',
    acceptance_rate: 0.14,
    majors: ['Computer Science', 'Biology'],
    checklist: [{ id: 1, text: 'Essay', done: true }, { id: 2, text: 'Transcript', done: false }],
    checklistDone: 1,
    checklistTotal: 2,
    status: 'pending',
  });
  const stone = stoneOfCard(card);
  assert.equal(card.textContent, 'Boston University');
  assert.equal(stone.textContent, 'Boston University');
  assert.equal(stone.querySelector(CHECK), null);
  assertOnlyAllowedChildren(stone);
  assert.doesNotMatch(card.textContent, /Computer|Biology|Essay|Transcript|1\/2|14|%|Boston,/);
});

test('3.14: blank, whitespace-only and missing names show "Unnamed college"', async () => {
  const { createTombstoneCard } = await tombstoneModule();
  for (const name of ['', '   ', '\t \n', undefined, null, 42]) {
    const card = createTombstoneCard({ id: 'u', name, majors: ['Art'] });
    assert.equal(stoneOfCard(card).textContent, 'Unnamed college', `name ${JSON.stringify(name)}`);
  }
  const padded = createTombstoneCard({ id: 'p', name: '  Rice University \t' });
  assert.equal(stoneOfCard(padded).textContent, 'Rice University', 'surrounding spaces are trimmed');
});

test('3.14: "<img src=x>" in a name renders as text with no img element', async () => {
  const { createTombstoneCard } = await tombstoneModule();
  const card = createTombstoneCard({ id: 'x', name: '<img src=x>', status: 'submitted' });
  assert.equal(card.querySelector('img'), null);
  assert.equal(nameText(stoneOfCard(card)), '<img src=x>');
});

test('3.14: a submitted college shows the name plus the checkmark and no other text', async () => {
  const { createTombstoneCard } = await tombstoneModule();
  const card = createTombstoneCard({
    id: 's1', name: 'Duke University', status: 'submitted', majors: ['History'], checklist: [{ text: 'Essay' }],
  });
  const stone = stoneOfCard(card);
  const checks = stone.querySelectorAll(CHECK);
  assert.equal(checks.length, 1, 'exactly one checkmark');
  assert.equal(checks[0].textContent, '✓');
  assert.equal(nameText(stone), 'Duke University');
  assert.equal(stone.textContent, 'Duke University✓', 'nothing besides the name and the check');
  assert.ok(stone.classList.contains('tombstone--submitted'));
  assertOnlyAllowedChildren(stone);
});

test('3.14: an unsubmitted college has no checkmark', async () => {
  const { createTombstoneCard } = await tombstoneModule();
  for (const status of [undefined, null, 'pending', 'in_progress', 'accepted', 'SUBMITTED']) {
    const stone = stoneOfCard(createTombstoneCard({ id: 'n', name: 'Brown', status }));
    assert.equal(stone.querySelector(CHECK), null, `status ${String(status)}`);
    assert.ok(!stone.classList.contains('tombstone--submitted'));
    assert.equal(stone.textContent, 'Brown');
  }
});

// Property 5: Tombstone shows only the name and the submitted checkmark.
// **Validates: Requirements 2.15**
test('Property 5: random records give name-only text, plus the checkmark only when submitted', async () => {
  const { createTombstoneCard, getTombstoneName } = await tombstoneModule();
  const STATUSES = [undefined, null, 'pending', 'in_progress', 'submitted', 'accepted', 'rejected'];
  const { seed, runs } = await property('tombstone name and checkmark', (rnd, i) => {
    const nameKind = rnd.int(0, 5);
    let name;
    if (nameKind === 0) name = '';
    else if (nameKind === 1) name = rnd.padded('');
    else if (nameKind === 2) name = rnd.pick([undefined, null, 7, {}]);
    else if (nameKind === 3) name = rnd.pick(['<img src=x>', '<b>Bold</b> U', '<script>x()</script>']);
    else name = rnd.padded(rnd.string({ minLength: 1, maxLength: 60 }));

    const record = { id: `r${i}`, name, status: rnd.pick(STATUSES) };
    if (rnd.bool()) record.majors = Array.from({ length: rnd.int(0, 5) }, () => rnd.string({ minLength: 1 }));
    if (rnd.bool()) {
      record.checklist = Array.from({ length: rnd.int(0, 5) }, (_, k) => ({ id: k, text: rnd.string(), done: rnd.bool() }));
    }
    if (rnd.bool()) record.acceptance_rate = rnd.next();
    if (rnd.bool()) record.location = rnd.string({ minLength: 1 });
    if (rnd.bool()) record.state = rnd.string({ minLength: 1 });

    const card = createTombstoneCard(record);
    const stone = stoneOfCard(card);
    const submitted = record.status === 'submitted';
    const expectedName = getTombstoneName(record);

    assert.equal(nameText(stone), expectedName);
    assert.equal(stone.textContent, submitted ? `${expectedName}✓` : expectedName);
    assert.equal(card.textContent, stone.textContent, 'nothing outside the stone has text');
    assert.equal(stone.querySelectorAll(CHECK).length, submitted ? 1 : 0);
    assert.equal(card.querySelector('img, script, b'), null, 'name markup is never parsed');
    assertOnlyAllowedChildren(stone);
  });
  assert.equal(runs, 200);
  assert.ok(Number.isInteger(seed));
});

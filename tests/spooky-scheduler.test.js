// tests/spooky-scheduler.test.js
// Task 59: the spooky event scheduler (requirements.md 3.8.1, 3.8.5, 3.8.6; design.md 3.7).
// The clock, the random source and the timers are injected, so every test is deterministic.

'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { JSDOM } = require('jsdom');

const schedulerUrl = pathToFileURL(path.join(__dirname, '..', 'frontend', 'js', 'ui', 'spooky-scheduler.js')).href;
const load = () => import(schedulerUrl);

// A clock the test moves by hand.
function fakeClock(start = 1_000_000) {
  let time = start;
  return { now: () => time, advance: (ms) => { time += ms; }, set: (ms) => { time = ms; } };
}

// A random source that returns the given values in order, then repeats the last one.
function sequence(...values) {
  let index = 0;
  return () => values[Math.min(index++, values.length - 1)];
}

// Builds a scheduler that is free of the page: not busy, motion allowed, unless overridden.
async function setup(overrides = {}) {
  const mod = await load();
  const clock = fakeClock();
  const started = [];
  const scheduler = mod.createSpookyScheduler({
    random: () => 0,
    now: clock.now,
    isBusy: () => false,
    reducedMotion: () => false,
    ...overrides,
  });
  let end = null;
  scheduler.register('ghost', (controls) => {
    started.push('ghost');
    end = controls.end;
  });
  return { mod, clock, scheduler, started, end: () => end() };
}

test('the owner values are the defaults: 30 s checks, 15% chance, 2-minute cooldown', async () => {
  const { CHECK_INTERVAL_MS, EVENT_CHANCE, COOLDOWN_MS, createSpookyScheduler } = await load();
  assert.equal(CHECK_INTERVAL_MS, 30_000);
  assert.equal(EVENT_CHANCE, 0.15);
  assert.equal(COOLDOWN_MS, 120_000);

  // A roll just under 0.15 starts an event; a roll of exactly 0.15 does not.
  for (const [roll, expected] of [[0.1499, 'ghost'], [0.15, null]]) {
    const scheduler = createSpookyScheduler({
      random: () => roll, now: () => 0, isBusy: () => false, reducedMotion: () => false,
    });
    scheduler.register('ghost', () => {});
    assert.equal(scheduler.tick(), expected, `roll ${roll}`);
  }

  // start() checks every 30 s through the injected timer, and stop() clears it.
  const calls = [];
  const scheduler = createSpookyScheduler({
    setInterval: (fn, ms) => { calls.push(['set', ms]); return 7; },
    clearInterval: (id) => calls.push(['clear', id]),
  });
  scheduler.start();
  scheduler.start();
  assert.equal(scheduler.started, true);
  scheduler.stop();
  assert.deepEqual(calls, [['set', 30_000], ['clear', 7]]);
});

test('probability 0 never starts an event and probability 1 always does', async () => {
  const never = await setup({ probability: 0 });
  for (let i = 0; i < 50; i += 1) {
    assert.equal(never.scheduler.tick(), null);
    never.clock.advance(30_000);
  }
  assert.deepEqual(never.started, []);

  // random() returns values in [0, 1), so even the highest roll starts an event at probability 1.
  const always = await setup({ probability: 1, random: () => 0.999999, cooldownMs: 0 });
  for (let i = 0; i < 5; i += 1) {
    assert.equal(always.scheduler.tick(), 'ghost');
    always.end();
  }
  assert.equal(always.started.length, 5);

  // Out-of-range or invalid probabilities are clamped: above 1 acts as 1, NaN acts as 0.
  const high = await setup({ probability: 5, random: () => 0.99 });
  assert.equal(high.scheduler.tick(), 'ghost');
  const bad = await setup({ probability: Number.NaN });
  assert.equal(bad.scheduler.tick(), null);
});

test('no event starts during the 2-minute cooldown after one ends, nor while one is running', async () => {
  const { clock, scheduler, started, end } = await setup({ probability: 1 });
  assert.equal(scheduler.tick(), 'ghost');
  assert.equal(scheduler.blockedBy(), 'running');
  assert.equal(scheduler.tick(), null, 'a second event cannot start while the first runs');
  clock.advance(10_000);
  end();
  assert.equal(scheduler.running, null);

  clock.advance(119_999);
  assert.equal(scheduler.blockedBy(), 'cooldown');
  assert.equal(scheduler.tick(), null, 'one millisecond before the cooldown ends');
  clock.advance(1);
  assert.equal(scheduler.tick(), 'ghost', 'exactly 2 minutes after the end');
  assert.equal(started.length, 2);

  // A late or repeated end() from the first run does not end the second one.
  end();
  end();
  assert.equal(scheduler.running, null);
});

test('an event right after dismissal does not start; the cooldown counts from the dismissal', async () => {
  const { clock, scheduler, started } = await setup({ probability: 1 });
  let stopped = 0;
  scheduler.register('eyes', () => () => { stopped += 1; });
  // With two events and random() = 0, the first pick is 'ghost'. Remove it so 'eyes' runs.
  const removeGhost = scheduler.register('ghost', () => { started.push('ghost'); });
  removeGhost();
  assert.equal(scheduler.tick(), 'eyes');

  clock.advance(5_000);
  scheduler.dismiss();
  assert.equal(stopped, 1, 'dismiss stops the running event');
  assert.equal(scheduler.running, null);
  assert.equal(scheduler.tick(), null, 'nothing starts right after the dismissal');
  clock.advance(60_000);
  assert.equal(scheduler.tick(), null, 'still in the cooldown a minute later');
  clock.advance(60_000);
  assert.equal(scheduler.tick(), 'eyes', 'allowed 2 minutes after the dismissal');
});

test('with several events, the one that just ran is not picked again', async () => {
  const { createSpookyScheduler } = await load();
  const scheduler = createSpookyScheduler({
    probability: 1, cooldownMs: 0, now: () => 0, random: () => 0, isBusy: () => false, reducedMotion: () => false,
  });
  scheduler.register('ghost', ({ end }) => end());
  scheduler.register('eyes', ({ end }) => end());
  const picks = [scheduler.tick(), scheduler.tick(), scheduler.tick(), scheduler.tick()];
  assert.deepEqual(picks, ['ghost', 'eyes', 'ghost', 'eyes']);

  // An event that throws counts as ended, so it does not block the scheduler.
  const broken = createSpookyScheduler({
    probability: 1, cooldownMs: 0, now: () => 0, isBusy: () => false, reducedMotion: () => false,
  });
  broken.register('bad', () => { throw new Error('sprite failed'); });
  assert.equal(broken.tick(), 'bad');
  assert.equal(broken.running, null);
});

test('an open dialog, a focused form field, a save in progress or a hold suppresses events', async () => {
  const { createSpookyScheduler } = await load();
  const dom = new JSDOM(`<body>
    <dialog id="d"><p>Dialog</p></dialog>
    <form id="f"><input id="name"><button id="save" type="submit">Save</button></form>
    <button id="outside">Outside</button>
  </body>`);
  const doc = dom.window.document;
  const scheduler = createSpookyScheduler({
    probability: 1, cooldownMs: 0, now: () => 0, doc, reducedMotion: () => false,
  });
  scheduler.register('ghost', ({ end }) => end());

  doc.getElementById('d').setAttribute('open', '');
  assert.equal(scheduler.blockedBy(), 'busy', 'open dialog');
  assert.equal(scheduler.tick(), null);
  doc.getElementById('d').removeAttribute('open');

  doc.getElementById('name').focus();
  assert.equal(scheduler.tick(), null, 'typing in a form field');
  doc.getElementById('save').focus();
  assert.equal(scheduler.tick(), null, 'focus on a form button');
  doc.getElementById('outside').focus();

  doc.getElementById('f').setAttribute('aria-busy', 'true');
  assert.equal(scheduler.tick(), null, 'a save in progress');
  doc.getElementById('f').removeAttribute('aria-busy');

  const release = scheduler.hold();
  const releaseOther = scheduler.hold();
  assert.equal(scheduler.tick(), null, 'a delete in progress (hold)');
  release();
  release(); // Releasing twice does not drop the other hold.
  assert.equal(scheduler.tick(), null, 'one hold still active');
  releaseOther();

  assert.equal(scheduler.tick(), 'ghost', 'free again once nothing is active');
});

test('reduced motion turns events off', async () => {
  const { createSpookyScheduler, prefersReducedMotion } = await load();
  const reduce = { matchMedia: (query) => ({ matches: query === '(prefers-reduced-motion: reduce)' }) };
  const allow = { matchMedia: () => ({ matches: false }) };
  assert.equal(prefersReducedMotion(reduce), true);
  assert.equal(prefersReducedMotion(allow), false);
  assert.equal(prefersReducedMotion({}), false, 'no matchMedia means no preference');

  const scheduler = createSpookyScheduler({
    probability: 1, cooldownMs: 0, now: () => 0, isBusy: () => false, win: reduce,
  });
  scheduler.register('ghost', ({ end }) => end());
  assert.equal(scheduler.blockedBy(), 'reduced-motion');
  for (let i = 0; i < 10; i += 1) assert.equal(scheduler.tick(), null);
});

test('with the setting off no event starts, and switching it off stops a running event', async () => {
  const { clock, scheduler } = await setup({ probability: 1, cooldownMs: 0 });
  let stopped = 0;
  scheduler.register('ghost', () => () => { stopped += 1; });

  assert.equal(scheduler.tick(), 'ghost');
  scheduler.setEnabled(false);
  assert.equal(stopped, 1, 'the running event was stopped');
  assert.equal(scheduler.running, null);
  assert.equal(scheduler.isEnabled(), false);
  assert.equal(scheduler.blockedBy(), 'disabled');
  clock.advance(10 * 60_000);
  assert.equal(scheduler.tick(), null);

  scheduler.setEnabled(true);
  assert.equal(scheduler.tick(), 'ghost');

  // An injected setting check (task 60 stores the preference) also turns events off.
  const stored = await setup({ probability: 1, isEnabled: () => false });
  assert.equal(stored.scheduler.tick(), null);
  const startsOff = await setup({ probability: 1, enabled: false });
  assert.equal(startsOff.scheduler.tick(), null);
});

test('a clock that goes backwards restarts the cooldown instead of skipping or freezing it', async () => {
  const { clock, scheduler, end } = await setup({ probability: 1 });
  assert.equal(scheduler.tick(), 'ghost');
  end(); // Ended at t = 1,000,000.

  clock.set(1_000_000 - 3_600_000); // The clock jumps back an hour.
  assert.equal(scheduler.tick(), null, 'no event right after the jump');
  clock.advance(119_999);
  assert.equal(scheduler.tick(), null, 'the cooldown restarted at the new time');
  clock.advance(1);
  assert.equal(scheduler.tick(), 'ghost', 'events resume 2 minutes after the jump, not an hour later');
});

test('with no events registered, or bad register arguments, nothing starts', async () => {
  const { createSpookyScheduler } = await load();
  const scheduler = createSpookyScheduler({
    probability: 1, now: () => 0, isBusy: () => false, reducedMotion: () => false,
  });
  assert.equal(scheduler.blockedBy(), 'no-events');
  assert.equal(scheduler.tick(), null);
  assert.throws(() => scheduler.register('', () => {}), TypeError);
  assert.throws(() => scheduler.register('ghost', null), TypeError);
});

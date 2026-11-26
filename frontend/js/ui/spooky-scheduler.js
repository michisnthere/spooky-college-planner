// frontend/js/ui/spooky-scheduler.js
// Decides when a random spooky event may run (requirements.md 3.8.5, 3.8.6; design.md 3.7).
// Every CHECK_INTERVAL_MS the scheduler rolls once. An event starts only when the setting is on,
// reduced motion is off, no dialog, form or important action (saving, deleting) is active, no
// other event is running, and at least COOLDOWN_MS has passed since the previous event ended or
// was dismissed. The random source, the clock and the timers can be injected for tests.

/** How often the scheduler checks, in ms (owner decision: every 30 seconds). */
export const CHECK_INTERVAL_MS = 30_000;
/** Chance that one check starts an event (owner decision: 15%). */
export const EVENT_CHANCE = 0.15;
/** Minimum wait after an event ends or is dismissed, in ms (owner decision: 2 minutes). */
export const COOLDOWN_MS = 120_000;

/** Elements that count as the user interacting with a form. */
const FORM_FIELDS = 'input, textarea, select, [contenteditable="true"]';

function clampChance(value) {
  const number = Number(value);
  if (!Number.isFinite(number)) return 0;
  return Math.min(1, Math.max(0, number));
}

function nonNegative(value, fallback) {
  const number = Number(value);
  return Number.isFinite(number) && number >= 0 ? number : fallback;
}

/**
 * True when the operating system asks for reduced motion.
 * @param {Window|typeof globalThis} win
 */
export function prefersReducedMotion(win = globalThis) {
  return typeof win?.matchMedia === 'function'
    && win.matchMedia('(prefers-reduced-motion: reduce)').matches === true;
}

/**
 * True when the page shows an open dialog, an element marked aria-busy (a save in progress),
 * or focus sits in a form field or inside a form.
 * @param {Document} doc
 */
export function pageIsBusy(doc = globalThis.document) {
  if (!doc || typeof doc.querySelector !== 'function') return false;
  if (doc.querySelector('dialog[open], [aria-modal="true"], [aria-busy="true"]')) return true;
  const active = doc.activeElement;
  if (!active || typeof active.closest !== 'function') return false;
  return active.matches(FORM_FIELDS) || active.closest('form') !== null;
}

/**
 * Creates a scheduler. Nothing runs until `start()` is called; `tick()` runs one check by hand.
 *
 * An event is registered with `register(name, run)`. `run({ end })` starts it. The event calls
 * `end()` when its animation finishes, and may return a function that stops it early (used by
 * `dismiss()`, `setEnabled(false)` and `stop()`). If `run` throws, the event counts as ended.
 *
 * @param {object} [options]
 * @param {number} [options.probability=EVENT_CHANCE] Chance per check, clamped to 0..1.
 * @param {number} [options.cooldownMs=COOLDOWN_MS] Minimum wait after an event ends or is dismissed.
 * @param {number} [options.intervalMs=CHECK_INTERVAL_MS] Time between checks.
 * @param {() => number} [options.random=Math.random] Returns a number in [0, 1).
 * @param {() => number} [options.now=Date.now] Returns the current time in ms.
 * @param {boolean} [options.enabled=true] Starting value of the events setting.
 * @param {() => boolean} [options.isEnabled] Extra setting check, for example a stored preference.
 * @param {() => boolean} [options.isBusy] Replaces the page check for dialogs, forms and saves.
 * @param {() => boolean} [options.reducedMotion] Replaces the prefers-reduced-motion check.
 * @param {Document} [options.doc=document]
 * @param {Window|typeof globalThis} [options.win=globalThis]
 * @param {(fn: () => void, ms: number) => any} [options.setInterval]
 * @param {(id: any) => void} [options.clearInterval]
 */
export function createSpookyScheduler(options = {}) {
  const win = options.win ?? globalThis;
  const doc = options.doc ?? globalThis.document;
  const probability = clampChance(options.probability ?? EVENT_CHANCE);
  const cooldownMs = nonNegative(options.cooldownMs, COOLDOWN_MS);
  const intervalMs = nonNegative(options.intervalMs, CHECK_INTERVAL_MS) || CHECK_INTERVAL_MS;
  const random = typeof options.random === 'function' ? options.random : Math.random;
  const now = typeof options.now === 'function' ? options.now : () => Date.now();
  const extraEnabled = typeof options.isEnabled === 'function' ? options.isEnabled : () => true;
  const busyCheck = typeof options.isBusy === 'function' ? options.isBusy : () => pageIsBusy(doc);
  const motionCheck = typeof options.reducedMotion === 'function'
    ? options.reducedMotion
    : () => prefersReducedMotion(win);
  const startTimer = options.setInterval ?? ((fn, ms) => setInterval(fn, ms));
  const stopTimer = options.clearInterval ?? ((id) => clearInterval(id));

  const events = new Map();
  let enabled = options.enabled !== false;
  let holds = 0;
  let timer = null;
  let running = null; // { name, token, stop }
  let lastEndedAt = null; // Time the previous event ended or was dismissed.
  let lastEventName = null;
  let nextToken = 0;

  const finish = (token) => {
    if (!running || running.token !== token) return; // A stale end from a stopped event.
    lastEventName = running.name;
    running = null;
    lastEndedAt = now();
  };

  const halt = () => {
    if (!running) return;
    const { stop, token } = running;
    try {
      if (typeof stop === 'function') stop();
    } catch {
      // Stopping is best effort; the cooldown still starts.
    }
    finish(token);
  };

  const isEnabled = () => enabled && extraEnabled() === true;

  const isBusy = () => holds > 0 || busyCheck() === true;

  /** True when the cooldown since the previous event has passed. A clock that went back restarts it. */
  const cooledDown = () => {
    if (lastEndedAt === null) return true;
    const elapsed = now() - lastEndedAt;
    if (elapsed < 0) {
      lastEndedAt = now();
      return cooldownMs === 0;
    }
    return elapsed >= cooldownMs;
  };

  /** Reason no event may start right now, or null. */
  const blockedBy = () => {
    if (!isEnabled()) return 'disabled';
    if (motionCheck() === true) return 'reduced-motion';
    if (running) return 'running';
    if (events.size === 0) return 'no-events';
    if (isBusy()) return 'busy';
    if (!cooledDown()) return 'cooldown';
    return null;
  };

  /** Picks an event at random, skipping the previous one when another is available. */
  const pick = () => {
    let names = Array.from(events.keys());
    if (names.length > 1 && lastEventName !== null) names = names.filter((name) => name !== lastEventName);
    const roll = Number(random());
    const index = Number.isFinite(roll) ? Math.floor(Math.max(0, roll) * names.length) : 0;
    return names[Math.min(index, names.length - 1)];
  };

  const scheduler = {
    /**
     * Registers an event. A second registration with the same name replaces the first.
     * @param {string} name
     * @param {(controls: {end: () => void}) => (void | (() => void))} run
     * @returns {() => void} Removes the event.
     */
    register(name, run) {
      if (typeof name !== 'string' || name === '' || typeof run !== 'function') {
        throw new TypeError('register(name, run) needs a name and a function');
      }
      events.set(name, run);
      return () => {
        if (events.get(name) === run) events.delete(name);
      };
    },

    /**
     * Runs one check: when nothing blocks it, rolls once and may start one event.
     * @returns {string|null} The name of the event that started, or null.
     */
    tick() {
      if (blockedBy() !== null) return null;
      const roll = Number(random());
      if (!(Number.isFinite(roll) && roll < probability)) return null;
      const name = pick();
      const token = ++nextToken;
      running = { name, token, stop: null };
      try {
        const stop = events.get(name)({ end: () => finish(token) });
        if (running && running.token === token && typeof stop === 'function') running.stop = stop;
      } catch {
        finish(token);
      }
      return name;
    },

    /** Starts the checks every intervalMs. Calling it again does nothing. */
    start() {
      if (timer === null) timer = startTimer(() => scheduler.tick(), intervalMs);
    },

    /** Stops the checks and any running event. */
    stop() {
      if (timer !== null) stopTimer(timer);
      timer = null;
      halt();
    },

    /** The user dismissed the running event: stop it and start the cooldown. */
    dismiss() {
      halt();
    },

    /** Turns the events setting on or off. Off stops a running event. */
    setEnabled(value) {
      enabled = value === true;
      if (!enabled) halt();
    },

    isEnabled,

    /**
     * Marks an important action (saving, deleting) as active. No event starts until every
     * hold is released. Releasing twice has no extra effect.
     * @returns {() => void} Releases the hold.
     */
    hold() {
      holds += 1;
      let released = false;
      return () => {
        if (released) return;
        released = true;
        holds -= 1;
      };
    },

    /** Reason no event may start right now ('disabled', 'reduced-motion', 'running', 'no-events', 'busy', 'cooldown'), or null. */
    blockedBy,

    /** Name of the running event, or null. */
    get running() {
      return running ? running.name : null;
    },

    /** True while the checks are scheduled. */
    get started() {
      return timer !== null;
    },
  };

  return scheduler;
}

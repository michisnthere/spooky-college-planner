// Small seeded random generator for property-style tests (no PBT dependency).
// Set PBT_SEED to replay a run. The seed is printed when a property fails.
'use strict';

const DEFAULT_RUNS = 200;

// mulberry32: fast, deterministic 32-bit generator.
function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const LETTERS = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ';
const DIGITS = '0123456789';
const UNICODE = ['é', 'ü', 'ñ', 'ø', 'ß', 'Ω', 'ж', '中', '学', 'ä', 'İ', '🎓', '👻'];

function createRandom(seed) {
  const next = mulberry32(seed);
  const rnd = {
    seed,
    next,
    // Integer in [min, max], both inclusive.
    int(min, max) {
      return min + Math.floor(next() * (max - min + 1));
    },
    bool(probability = 0.5) {
      return next() < probability;
    },
    pick(items) {
      if (!items.length) throw new Error('pick() needs a non-empty list');
      return items[rnd.int(0, items.length - 1)];
    },
    // Random subset, original order kept.
    subset(items) {
      return items.filter(() => rnd.bool());
    },
    shuffle(items) {
      const copy = [...items];
      for (let i = copy.length - 1; i > 0; i -= 1) {
        const j = rnd.int(0, i);
        [copy[i], copy[j]] = [copy[j], copy[i]];
      }
      return copy;
    },
    // Random string. Options: minLength, maxLength, spaces, unicode, digits.
    string({ minLength = 0, maxLength = 12, spaces = true, unicode = true, digits = true } = {}) {
      const pool = [...LETTERS];
      if (digits) pool.push(...DIGITS);
      if (spaces) pool.push(' ', ' ');
      if (unicode) pool.push(...UNICODE);
      const length = rnd.int(minLength, maxLength);
      let out = '';
      for (let i = 0; i < length; i += 1) out += rnd.pick(pool);
      return out;
    },
    // Same text with each character's case randomly flipped.
    caseVariant(text) {
      return [...text].map((ch) => (rnd.bool() ? ch.toUpperCase() : ch.toLowerCase())).join('');
    },
    // Text with random leading and trailing whitespace.
    padded(text) {
      const ws = () => {
        let out = '';
        for (let i = rnd.int(0, 3); i > 0; i -= 1) out += rnd.pick([' ', ' ', '\t']);
        return out;
      };
      return `${ws()}${text}${ws()}`;
    },
  };
  return rnd;
}

function resolveSeed(seed) {
  if (seed !== undefined) return seed >>> 0;
  if (process.env.PBT_SEED) return Number(process.env.PBT_SEED) >>> 0;
  return (Date.now() ^ Math.floor(Math.random() * 0xffffffff)) >>> 0;
}

// Runs body(rnd, index) `runs` times. On failure the error message gets the seed and case number.
async function property(name, body, { runs = DEFAULT_RUNS, seed } = {}) {
  const used = resolveSeed(seed);
  const rnd = createRandom(used);
  for (let i = 0; i < runs; i += 1) {
    try {
      await body(rnd, i);
    } catch (error) {
      const note = `Property "${name}" failed on case ${i + 1} of ${runs}. Replay with PBT_SEED=${used}`;
      console.error(note);
      error.message = `${note}\n${error.message}`;
      throw error;
    }
  }
  return { seed: used, runs };
}

module.exports = { DEFAULT_RUNS, createRandom, property, resolveSeed };

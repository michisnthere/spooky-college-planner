// Feature: vercel-clerk-accounts, Property 5: Pool size resolves from configuration with a safe
// default.
// **Validates: Requirements 3.2**
//
// Calls resolvePoolSize(env) from backend/db/connection.js with generated env objects. Requiring the
// module builds a pg Pool, but a Pool opens no connection until a query runs, so no database is used.
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { property } = require('../support/random');
const { resolvePoolSize } = require('../../backend/db/connection');

// Random leading and trailing whitespace (env files and dashboards often add it).
const pad = (rnd, text) => (rnd.bool(0.3) ? rnd.padded(text) : text);

// A PG_POOL_MAX value plus the size it should resolve to (null means "use the default").
function genPoolMax(rnd) {
  const kind = rnd.pick(['valid', 'valid', 'leadingZeros', 'absent', 'empty', 'zero', 'negative', 'decimal', 'text', 'mixed']);
  switch (kind) {
    case 'valid': {
      const n = rnd.int(1, 100000);
      return { kind, value: pad(rnd, String(n)), expected: n };
    }
    case 'leadingZeros': {
      const n = rnd.int(1, 999);
      return { kind, value: pad(rnd, `${'0'.repeat(rnd.int(1, 3))}${n}`), expected: n };
    }
    case 'absent':
      return { kind, value: undefined, expected: null };
    case 'empty':
      return { kind, value: rnd.pick(['', ' ', '\t', '  \t ']), expected: null };
    case 'zero':
      return { kind, value: pad(rnd, rnd.pick(['0', '00', '000', '-0'])), expected: null };
    case 'negative':
      return { kind, value: pad(rnd, `-${rnd.int(1, 100000)}`), expected: null };
    case 'decimal':
      return { kind, value: pad(rnd, `${rnd.int(0, 50)}.${rnd.int(1, 99)}`), expected: null };
    case 'text':
      return { kind, value: pad(rnd, rnd.string({ minLength: 1, maxLength: 10, spaces: false, digits: false })), expected: null };
    default: {
      // Digits mixed with letters, e.g. "12abc" or "abc12".
      const digits = String(rnd.int(1, 999));
      const letters = rnd.string({ minLength: 1, maxLength: 5, spaces: false, digits: false, unicode: false });
      return { kind, value: rnd.bool() ? `${digits}${letters}` : `${letters}${digits}`, expected: null };
    }
  }
}

test('Property 5: pool size is PG_POOL_MAX when valid, otherwise 3 on Vercel and 20 elsewhere', async () => {
  await property('pool size resolves from configuration with a safe default', (rnd) => {
    const onVercel = rnd.bool();
    const poolMax = genPoolMax(rnd);
    const env = {};
    if (onVercel) env.VERCEL = '1';
    if (poolMax.value !== undefined) env.PG_POOL_MAX = poolMax.value;

    const fallback = onVercel ? 3 : 20;
    const expected = poolMax.expected ?? fallback;
    const actual = resolvePoolSize(env);

    assert.equal(
      actual,
      expected,
      `env=${JSON.stringify(env)} (${poolMax.kind}) resolved to ${actual}, expected ${expected}`,
    );
    assert.ok(Number.isSafeInteger(actual) && actual > 0, `pool size must be a positive integer, got ${actual}`);
  }, { runs: 500 });
});

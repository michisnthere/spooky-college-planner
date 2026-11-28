// Feature: vercel-clerk-accounts, Property 7: Credential redaction never leaks the password.
// **Validates: Requirements 3.10**
//
// Calls redactCredentials(text, url) and describeTarget(url) from backend/db/connection.js with
// generated fake DATABASE_URL values. The URL is always passed explicitly so the local DATABASE_URL
// plays no part. Requiring the module builds a pg Pool, but a Pool opens no connection until a
// query runs, so no database is used.
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { property } = require('../support/random');
const { redactCredentials, describeTarget } = require('../../backend/db/connection');

// Characters real generated passwords use, plus URL-reserved and unicode ones that must be
// percent-encoded inside the URL. '*' is included on purpose: it is the redaction mask character.
const PASSWORD_CHARS = [
  ...'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789',
  ...'-_.~!*\'()@:/?#[]$&+,;=% ^"<>{}|\\`',
  'é', 'ñ', 'ß', 'Ω', 'ж', '中', '🎓',
];

function genPassword(rnd) {
  const length = rnd.int(8, 32);
  let out = '';
  for (let i = 0; i < length; i += 1) out += rnd.pick(PASSWORD_CHARS);
  // Sometimes start or end with the mask character, the shape where masking can rebuild the password.
  if (rnd.bool(0.25)) out = rnd.bool() ? `*${out}` : `${out}*`;
  return out;
}

function genUser(rnd) {
  return rnd.string({ minLength: 3, maxLength: 16, spaces: false, unicode: false });
}

function genUrl(rnd, user, password) {
  const scheme = rnd.pick(['postgres', 'postgresql']);
  const host = rnd.pick([
    `ep-${rnd.int(100, 999)}-pooler.us-east-2.aws.neon.tech`,
    'localhost',
    `db${rnd.int(1, 99)}.example.com`,
  ]);
  const port = rnd.bool() ? `:${rnd.int(1024, 65535)}` : '';
  const db = rnd.pick(['neondb', 'college_planner', 'postgres']);
  const query = rnd.pick(['', '?sslmode=require', '?sslmode=verify-full&channel_binding=require']);
  return `${scheme}://${encodeURIComponent(user)}:${encodeURIComponent(password)}@${host}${port}/${db}${query}`;
}

// Driver-style message pieces. The password shows up raw, percent-encoded, inside the full URL,
// and next to fragments of itself and mask characters, to probe recombination after masking.
function genMessage(rnd, url, user, password) {
  const encoded = encodeURIComponent(password);
  const cut = rnd.int(1, password.length - 1);
  const pieces = [
    () => rnd.pick(['password authentication failed for user', 'connect ECONNREFUSED', 'error:', ' ', '\n']),
    () => rnd.string({ maxLength: 10 }),
    () => password,
    () => password,
    () => encoded,
    () => url,
    () => user,
    () => password.slice(0, cut),
    () => password.slice(cut),
    () => '*'.repeat(rnd.int(1, 4)),
    () => `"${password}"`,
    // The password followed or preceded by repeats of its own tail or head.
    () => password + password.slice(1).repeat(rnd.int(1, 3)),
    () => password.slice(0, -1).repeat(rnd.int(1, 3)) + password,
  ];
  const parts = [password]; // always at least one raw occurrence
  for (let i = rnd.int(0, 6); i > 0; i -= 1) parts.push(rnd.pick(pieces)());
  return rnd.shuffle(parts).join(rnd.pick(['', ' ', ': ']));
}

test('Property 7: redactCredentials never leaves the password, its encoded form or the URL', async () => {
  await property('credential redaction never leaks the password', (rnd) => {
    const user = genUser(rnd);
    const password = genPassword(rnd);
    const url = genUrl(rnd, user, password);
    const message = genMessage(rnd, url, user, password);

    const out = redactCredentials(message, url);
    const detail = `\npassword=${JSON.stringify(password)}\nmessage=${JSON.stringify(message)}\noutput=${JSON.stringify(out)}`;

    assert.equal(typeof out, 'string');
    assert.ok(!out.includes(password), `output contains the raw password${detail}`);
    assert.ok(!out.includes(encodeURIComponent(password)), `output contains the encoded password${detail}`);
    assert.ok(!out.includes(url), `output contains the connection URL${detail}`);
  }, { runs: 500 });
});

test('Property 7: describeTarget never includes the password', async () => {
  await property('describeTarget never leaks the password', (rnd) => {
    const user = genUser(rnd);
    const password = genPassword(rnd);
    const url = genUrl(rnd, user, password);
    const out = describeTarget(url);
    const parsed = new URL(url);
    const target = `${parsed.hostname}/${parsed.pathname.replace(/^\//, '')}`;

    assert.equal(out, target, `describeTarget(${JSON.stringify(url)}) = ${JSON.stringify(out)}`);
    // Host and database name are fixed shapes, so a password can only appear here if it leaked.
    if (!target.includes(password)) {
      assert.ok(!out.includes(password), `describeTarget leaked the password: ${JSON.stringify(out)}`);
      assert.ok(!out.includes(encodeURIComponent(password)), `describeTarget leaked the encoded password: ${JSON.stringify(out)}`);
    }
  }, { runs: 500 });
});

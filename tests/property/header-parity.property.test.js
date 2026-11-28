// vercel-clerk-accounts task 2.5: property test for header parity.
// Property 8: vercel.json headers match the helmet header set for every shared header name.
// **Validates: Requirements 4.6**
// Run with: node --test tests/property/header-parity.property.test.js
//
// Uses the seeded property() helper (tests/support/random.js). Set PBT_SEED to replay a failure.
// The only allowed difference is the Clerk CSP additions of Requirement 9.5 (Clerk hosts,
// challenges.cloudflare.com, worker-src). Those are stripped from both CSPs before comparing.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const helmet = require('helmet');
const { property } = require('../support/random');
const { buildDirectives, renderCsp } = require('../../backend/middleware/cspDirectives');

const ROOT = path.join(__dirname, '..', '..');
const vercel = JSON.parse(fs.readFileSync(path.join(ROOT, 'vercel.json'), 'utf8'));
const CSP = 'content-security-policy';

// Runs a helmet middleware against a fake response and returns lower-cased name -> value.
const collect = (middleware) => {
  const headers = {};
  middleware({}, { setHeader: (k, v) => { headers[k.toLowerCase()] = String(v); }, removeHeader() {} }, () => {});
  return headers;
};

// The headers security.js sends with NODE_ENV=production.
function helmetProductionHeaders() {
  const saved = process.env.NODE_ENV;
  process.env.NODE_ENV = 'production';
  try {
    delete require.cache[require.resolve('../../backend/middleware/security')];
    return collect(require('../../backend/middleware/security').securityHeaders());
  } finally {
    if (saved === undefined) delete process.env.NODE_ENV; else process.env.NODE_ENV = saved;
    delete require.cache[require.resolve('../../backend/middleware/security')];
  }
}

// Every header rule in vercel.json that applies to all paths, merged, lower-cased name -> value.
const vercelHeaders = (config) => Object.fromEntries(
  (config.headers || []).filter((rule) => rule.source === '/(.*)')
    .flatMap((rule) => rule.headers).map(({ key, value }) => [key.toLowerCase(), value]),
);

// The documented Clerk CSP additions (Requirement 9.5): any directive named worker-src, and any
// source token naming a Clerk or Cloudflare challenge host.
const isClerkToken = (token) => /(^|\.|\/)(clerk\.[a-z0-9.-]+|[a-z0-9-]+\.clerk\.accounts\.dev|challenges\.cloudflare\.com|\*\.protect\.clerk\.com(:\*)?|img\.clerk\.com)/i.test(token);
function cspWithoutClerk(value) {
  return value.split(';').map((d) => d.trim()).filter(Boolean)
    .map((d) => d.split(/\s+/))
    .filter(([name]) => name.toLowerCase() !== 'worker-src')
    .map(([name, ...tokens]) => [name.toLowerCase(), ...tokens.filter((t) => !isClerkToken(t))].join(' '))
    .join(';');
}

// The comparison Property 8 states: for every name in both sets, the values are equal.
// Returns the list of names whose values differ.
function parityMismatches(helmetSet, vercelSet) {
  return Object.keys(helmetSet).filter((name) => name in vercelSet).filter((name) => {
    const a = helmetSet[name];
    const b = vercelSet[name];
    return name === CSP ? cspWithoutClerk(a) !== cspWithoutClerk(b) : a !== b;
  });
}

const HELMET = helmetProductionHeaders();
const VERCEL = vercelHeaders(vercel);
const SHARED = Object.keys(HELMET).filter((name) => name in VERCEL);

test('Property 8: every shared header name has the same value, looked up with any casing', async () => {
  assert.ok(SHARED.length >= 10, `only ${SHARED.length} shared header names`);
  assert.ok(SHARED.includes(CSP), 'CSP is not in both sets');
  assert.deepEqual(parityMismatches(HELMET, VERCEL), []);

  // Header names are case-insensitive. Look up a random subset with random casing in the raw
  // vercel.json list and check each against helmet.
  const raw = vercel.headers.find((rule) => rule.source === '/(.*)').headers;
  await property('shared header lookup', (rnd) => {
    const picks = rnd.subset(rnd.shuffle(SHARED));
    for (const name of picks) {
      const asked = rnd.caseVariant(name);
      const entry = raw.find(({ key }) => key.toLowerCase() === asked.toLowerCase());
      assert.ok(entry, `vercel.json has no ${asked}`);
      const [a, b] = name === CSP ? [cspWithoutClerk(HELMET[name]), cspWithoutClerk(entry.value)] : [HELMET[name], entry.value];
      assert.equal(b, a, `${asked}: vercel.json "${entry.value}" vs helmet "${HELMET[name]}"`);
    }
  });
});

// Directive sets the CSP module might hold after a future edit. Names come from the CSP spec;
// values are quoted keywords, schemes and hosts helmet accepts.
const DIRECTIVE_NAMES = ['script-src', 'style-src', 'img-src', 'font-src', 'connect-src', 'object-src',
  'base-uri', 'form-action', 'frame-ancestors', 'frame-src', 'media-src', 'manifest-src', 'worker-src',
  'child-src', 'script-src-attr', 'style-src-elem'];
const TOKENS = ["'self'", "'none'", "'unsafe-inline'", 'data:', 'blob:', 'https:', 'https://example.com',
  'https://cdn.example.org:443', '*.example.net', 'wss://socket.example.io'];
const randomDirectives = (rnd) => {
  const out = { 'default-src': rnd.bool(0.8) ? ["'self'"] : [rnd.pick(TOKENS)] };
  for (const name of rnd.subset(rnd.shuffle(DIRECTIVE_NAMES))) {
    out[name] = rnd.subset(TOKENS);
    if (!out[name].length) out[name] = [rnd.pick(TOKENS)];
  }
  if (rnd.bool()) out['upgrade-insecure-requests'] = [];
  return out;
};

test('Property 8: for any directive set, helmet and the vercel.json renderer give the same CSP', async () => {
  // The sync script writes renderCsp(directives); helmet sends its own rendering. They must agree
  // for any directive set, so editing cspDirectives.js cannot make the two drift.
  assert.equal(VERCEL[CSP], renderCsp(buildDirectives({ production: true })));
  await property('renderCsp equals helmet', (rnd) => {
    const directives = randomDirectives(rnd);
    const sent = collect(helmet({ contentSecurityPolicy: { useDefaults: false, directives } }))[CSP];
    assert.equal(renderCsp(directives), sent, JSON.stringify(directives));
  });
});

test('Property 8: the parity comparison reports a changed shared header and nothing else', async () => {
  // A changed value under any shared name must be caught; a Clerk-only CSP addition must not be.
  await property('mutation is detected', (rnd) => {
    const name = rnd.pick(SHARED);
    const changed = { ...VERCEL, [name]: `${VERCEL[name]}${rnd.pick([' x', 'x', '0', '-1'])}` };
    assert.deepEqual(parityMismatches(HELMET, changed), [name]);

    const clerk = rnd.pick(['https://clerk.example.com', 'https://happy-cat-1.clerk.accounts.dev',
      'https://challenges.cloudflare.com', '*.protect.clerk.com:*', 'https://img.clerk.com']);
    const withClerk = { ...VERCEL, [CSP]: `${VERCEL[CSP].replace("script-src 'self'", `script-src 'self' ${clerk}`)};worker-src blob:` };
    assert.deepEqual(parityMismatches(HELMET, withClerk), []);
  });
});

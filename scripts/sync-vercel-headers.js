#!/usr/bin/env node
// scripts/sync-vercel-headers.js
// Renders the production helmet headers into the `headers` block of the root vercel.json, so the
// static pages served by Vercel's CDN get the same security headers as the API (Requirement 4.6, 4.7).
// The CSP comes from backend/middleware/cspDirectives.js; the other headers are read from a real
// helmet() run with NODE_ENV=production, so the two can't drift.
//
// Usage:
//   node scripts/sync-vercel-headers.js          write vercel.json
//   node scripts/sync-vercel-headers.js --check  exit 1 if vercel.json is out of date
//
// Other keys already in vercel.json are kept. Only `headers` is replaced.
'use strict';
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const FILE = path.join(ROOT, 'vercel.json');

// Express preset: root index.js becomes the one function, public/** is served by the CDN
// (https://vercel.com/docs/frameworks/backend/express). No routes or rewrites to another host.
const DEFAULT_CONFIG = {
  $schema: 'https://openapi.vercel.sh/vercel.json',
  framework: 'express',
};

/** The headers helmet sends in production, lower-cased name -> value. */
function helmetProductionHeaders() {
  const saved = process.env.NODE_ENV;
  process.env.NODE_ENV = 'production';
  try {
    delete require.cache[require.resolve('../backend/middleware/security')];
    const { securityHeaders } = require('../backend/middleware/security');
    const headers = {};
    const res = { setHeader: (k, v) => { headers[k.toLowerCase()] = String(v); }, removeHeader() {} };
    securityHeaders()({}, res, () => {});
    return headers;
  } finally {
    if (saved === undefined) delete process.env.NODE_ENV; else process.env.NODE_ENV = saved;
    delete require.cache[require.resolve('../backend/middleware/security')];
  }
}

// Canonical casing for the header names Vercel sends.
const CASING = {
  'content-security-policy': 'Content-Security-Policy',
  'cross-origin-opener-policy': 'Cross-Origin-Opener-Policy',
  'cross-origin-resource-policy': 'Cross-Origin-Resource-Policy',
  'origin-agent-cluster': 'Origin-Agent-Cluster',
  'referrer-policy': 'Referrer-Policy',
  'strict-transport-security': 'Strict-Transport-Security',
  'x-content-type-options': 'X-Content-Type-Options',
  'x-dns-prefetch-control': 'X-DNS-Prefetch-Control',
  'x-download-options': 'X-Download-Options',
  'x-frame-options': 'X-Frame-Options',
  'x-permitted-cross-domain-policies': 'X-Permitted-Cross-Domain-Policies',
  'x-xss-protection': 'X-XSS-Protection',
};
const caseName = (name) => CASING[name] || name.replace(/(^|-)([a-z])/g, (m, dash, c) => dash + c.toUpperCase());

/** The `headers` block for vercel.json: one rule for every path, CSP first, the rest sorted. */
function buildHeadersBlock() {
  const { buildDirectives, renderCsp } = require('../backend/middleware/cspDirectives');
  const helmet = helmetProductionHeaders();
  const list = [{ key: 'Content-Security-Policy', value: renderCsp(buildDirectives({ production: true })) }];
  for (const name of Object.keys(helmet).sort()) {
    if (name === 'content-security-policy') continue;
    list.push({ key: caseName(name), value: helmet[name] });
  }
  return [{ source: '/(.*)', headers: list }];
}

/** The full vercel.json object: existing keys kept, `headers` replaced. */
function buildConfig(existing) {
  const base = existing && typeof existing === 'object' ? existing : DEFAULT_CONFIG;
  return { ...DEFAULT_CONFIG, ...base, headers: buildHeadersBlock() };
}

const render = (config) => `${JSON.stringify(config, null, 2)}\n`;

function readExisting() {
  try { return JSON.parse(fs.readFileSync(FILE, 'utf8')); } catch (err) {
    if (err.code === 'ENOENT') return null;
    throw err;
  }
}

function main(argv) {
  const existing = readExisting();
  const next = render(buildConfig(existing));
  if (argv.includes('--check')) {
    const current = fs.existsSync(FILE) ? fs.readFileSync(FILE, 'utf8') : '';
    if (current.replace(/\r\n/g, '\n') !== next) {
      console.error('vercel.json is out of date. Run: node scripts/sync-vercel-headers.js');
      return 1;
    }
    console.log('vercel.json headers are in sync.');
    return 0;
  }
  fs.writeFileSync(FILE, next);
  console.log(`Wrote ${path.relative(ROOT, FILE)}`);
  return 0;
}

if (require.main === module) process.exitCode = main(process.argv.slice(2));

module.exports = { buildHeadersBlock, buildConfig, helmetProductionHeaders, render, FILE };

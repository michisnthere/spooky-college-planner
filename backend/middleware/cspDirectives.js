// backend/middleware/cspDirectives.js
// The one Content-Security-Policy directive set, shared by helmet() in security.js and by
// scripts/sync-vercel-headers.js, which renders it into the root vercel.json (design.md 2.5).
// The app loads only its own scripts and styles, so everything stays on 'self'.
// style-src keeps 'unsafe-inline' because the UI sets inline style attributes at runtime.
'use strict';

const freezeDirectives = (obj) => Object.freeze(
  Object.fromEntries(Object.entries(obj).map(([name, values]) => [name, Object.freeze([...values])])),
);

// Directives sent in every environment.
const baseDirectives = freezeDirectives({
  'default-src': ["'self'"],
  'script-src': ["'self'"],
  'style-src': ["'self'", "'unsafe-inline'"],
  'img-src': ["'self'", 'data:'],
  'font-src': ["'self'"],
  'connect-src': ["'self'"],
  'object-src': ["'none'"],
  'base-uri': ["'self'"],
  'form-action': ["'self'"],
  'frame-ancestors': ["'none'"],
});

// Production only, so http://localhost keeps working in development.
const productionOnlyDirectives = freezeDirectives({
  'upgrade-insecure-requests': [],
});

/**
 * Returns a fresh, mutable copy of the directive object helmet expects.
 * @param {{ production?: boolean }} [options]
 * @returns {Record<string, string[]>}
 */
function buildDirectives({ production = false } = {}) {
  const source = production ? { ...baseDirectives, ...productionOnlyDirectives } : baseDirectives;
  return Object.fromEntries(Object.entries(source).map(([name, values]) => [name, [...values]]));
}

/**
 * Renders a directive object as a CSP header value, in helmet's format ("a b;c d;flag").
 * @param {Record<string, string[]>} directives
 * @returns {string}
 */
function renderCsp(directives) {
  return Object.entries(directives)
    .map(([name, values]) => (values.length ? `${name} ${values.join(' ')}` : name))
    .join(';');
}

module.exports = { baseDirectives, productionOnlyDirectives, buildDirectives, renderCsp };

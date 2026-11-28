// Vercel entry point (design.md section 2.2, task 1.3).
// Layout: root index.js (design default). Detection by `npx vercel build`:
// UNCONFIRMED. On the owner's Windows machine the build could not run with the
// Express preset: no valid Vercel login/project link, and the CLI failed to
// install its builders (EPERM creating symlinks in the Vercel CLI cache).
// Re-checked after task 2.3: still blocked by the same login and EPERM errors.
// Re-check on a machine that can build; if root index.js is not detected as the /api
// function, switch to the fallback api/index.js plus the /api/(.*) -> /api
// rewrite in vercel.json, and update this comment.
// backend/app.js never calls listen, process.exit or express.static.
module.exports = require('./backend/app');

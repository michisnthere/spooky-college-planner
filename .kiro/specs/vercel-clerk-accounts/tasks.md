# Implementation Plan: Vercel + Neon Hosting Move and Clerk Accounts

## Overview

The plan follows the delivery order in Requirement 14. Stage 1 (tasks 1 to 5) moves the app to one Vercel project on Neon Postgres in guest mode only. Stage 2 (tasks 6 to 13) adds ownership checks, identity, Clerk sign-in, the account button, the logged-out screen and the guest merge.

The implementation language is JavaScript (Node.js, Express 4, `pg`, vanilla browser JavaScript), as in `design.md`. Tests run with `node --test`, and jsdom is used for Frontend code.

Rules that apply to every task:

- Before implementing a task, read `requirements.md` and `design.md` in this spec directory (Requirement 15.4).
- Each feature keeps at least 5 required example and edge-case tests (Requirement 15.1). Run them, then report the output and either "passed" or the minimal proposed fix (Requirement 15.2).
- Property tests are optional sub-tasks (`*`). Each one maps to one numbered property in the design's Correctness Properties section. Each property test lives in its own file under `tests/property/` so parallel tasks never write the same file.
- Any change to the root `tasks.md` must also be applied to `.kiro/specs/add-college-db-majors-checklist/tasks.md` (Requirement 15.3).
- Tasks that change the look or layout of a page start with a question to the owner. Wait for the answer before building (Requirement 15.5). Every new dialog uses the existing pixel-art dialog style and respects reduced motion (Requirement 15.6).

## Tasks

- [x] 1. Split the Express app and remove the Render proxy code
  - Read `requirements.md` and `design.md` first (Requirement 15.4).
  - [x] 1.1 Add the superseded pointer to both older task lists
    - Add the same short pointer section to the root `tasks.md` and to `.kiro/specs/add-college-db-majors-checklist/tasks.md`. The text must say that tasks 68 to 76 (Render and proxy) are superseded by the `vercel-clerk-accounts` spec.
    - Strike through the notes for tasks 68 to 76 in the style those files already use. Do not restructure anything else.
    - Confirm the added text is identical in both files.
    - _Requirements: 4.5, 15.3_

  - [x] 1.2 Create `backend/app.js` and shrink `backend/server.js`
    - Move app construction (logging, security headers, CORS, body parsing, limiters, routes, 404 handler, error handler) into `backend/app.js`, which exports the app and never calls `app.listen`, `process.exit` or `express.static`.
    - Keep in `backend/server.js` only the local run: `express.static` on the pages directory when `NODE_ENV !== 'production'` (registered after `/api`), the existing `decideStart`, `testConnection` and `checkSchema` startup sequence, and `app.listen` on port 3000.
    - Make existing tests require `backend/app.js` where they used the server indirectly.
    - _Requirements: 1.2, 1.4, 1.5, 1.7_

  - [x] 1.3 Add the Vercel entry point and confirm detection
    - Add root `index.js` with `module.exports = require('./backend/app');`.
    - Run `npx vercel build` and read its output to see whether the root `index.js` is detected as the single function for `/api`.
    - If it is not detected, ship the fallback instead: `api/index.js` with the same export plus the `/api/(.*)` to `/api` rewrite in `vercel.json`. Ship only one layout.
    - Record in a comment at the top of the chosen entry file which layout the build confirmed. Re-run the build after task 2.3 and update the comment if the result changed.
    - _Requirements: 1.1, 1.2, 1.3_

  - [x] 1.4 Add the per-request config check
    - Create `backend/middleware/configCheck.js` with `createConfigCheck(env)` and register it first among the `/api` middleware, active only when `VERCEL === '1'`.
    - Let `GET /api/health` through always. Answer 503 `CONFIG_ERROR` for every other request when `DATABASE_URL` is missing or names `localhost`, `127.0.0.1` or `::1`.
    - When Clerk keys are missing, answer 503 `CONFIG_ERROR` only for requests that carry an `Authorization` header or target `/api/account/*`. Let guest requests through.
    - Log the reason once per process, with no URL, password or key, and keep those values out of the response body.
    - _Requirements: 2.1, 2.2, 2.3, 2.4, 2.5, 2.6_

  - [x] 1.5 Remove the origin-secret and proxy code
    - Delete `backend/middleware/originSecret.js`. Remove its import and use from the app. Remove `checkOriginSecret`, `ORIGIN_SECRET_MIN_LENGTH` and `ORIGIN_SECRET_MESSAGES` from `backend/db/startupChecks.js`, and the secret branch of `decideStart`.
    - Collapse `clientKey` in `backend/middleware/security.js` so it always uses `req.ip` through `ipKeyGenerator`. Remove the `viaVercel` branch.
    - Remove `ORIGIN_SECRET` from `.env.example` files and Render wording from code comments and error messages.
    - Delete the tests that cover the origin-secret middleware, its startup check and the proxy routes (find them with `grep -rl originSecret tests/` and `grep -rl ORIGIN_SECRET tests/`).
    - _Requirements: 4.2, 4.4, 5.8_

  - [x] 1.6 Write example and edge-case tests for the app split and config check
    - At least 5 tests: requiring `backend/app.js` starts no listener; unknown `/api` path gives 404 `NOT_FOUND`; missing `DATABASE_URL` gives 503 `CONFIG_ERROR` without leaking the value; `localhost` URL gives 503; `/api/health` stays 200 under bad config; missing Clerk keys let a guest request through but reject an `Authorization` request; the root entry re-exports the same app instance.
    - Run them and report the result or the minimal fix.
    - _Requirements: 1.2, 1.5, 1.7, 2.1, 2.2, 2.3, 2.4, 2.5, 2.6_

  - [x] 1.7 Write property test for unknown paths
    - **Property 1: Unknown `/api` paths always get the NOT_FOUND envelope**
    - **Validates: Requirements 1.7**

  - [x] 1.8 Write property test for production static serving
    - **Property 2: Non-API paths in production never serve a file**
    - **Validates: Requirements 1.5**

  - [x] 1.9 Write property test for config check outcomes
    - **Property 3: Config check outcome depends only on configuration state and route category**
    - **Validates: Requirements 2.1, 2.2, 2.3, 2.4, 2.6**

  - [x] 1.10 Write property test for health under bad config
    - **Property 4: `/api/health` is always 200 regardless of configuration**
    - **Validates: Requirements 2.5**

- [x] 2. Move the pages to `public/` and add the root `vercel.json`
  - Read `requirements.md` and `design.md` first (Requirement 15.4).
  - [x] 2.1 Rename `frontend/` to `public/`
    - Run `git mv frontend public`.
    - Update the dev static path in `backend/server.js` and `scripts/make-pixel-assets.js`. Search the repository for any other `frontend` path reference in code and docs.
    - _Requirements: 1.1, 1.4_

  - [x] 2.2 Update every test path
    - Change the roughly 20 test files that use `path.join(ROOT, 'frontend')` to `public`. Find them with a search for `'frontend'` in `tests/`.
    - Run the full suite and fix remaining path failures.
    - _Requirements: 1.1, 15.1_

  - [x] 2.3 Add the shared CSP module, root `vercel.json` and delete Render files
    - Create `backend/middleware/cspDirectives.js` exporting the directive object. Make `helmet()` in `security.js` use it.
    - Create `scripts/sync-vercel-headers.js` that renders those directives and the other helmet headers into the `headers` block of a new root `vercel.json` (source `/(.*)`), with no external-host routes or rewrites.
    - Delete `frontend/vercel.json` (now `public/vercel.json`) and `render.yaml`.
    - _Requirements: 1.1, 4.1, 4.3, 4.6, 4.7_

  - [x] 2.4 Rewrite `tests/vercel-config.test.js`
    - At least 5 tests: `vercel.json` parses; has no proxy routes to an external host; every shared helmet header has the same value; the static-file `headers` rule matches `/(.*)`; `render.yaml` and `public/vercel.json` do not exist; no file under `backend/` or `tests/` contains `ORIGIN_SECRET` or `createOriginSecretCheck`.
    - Run them and report the result or the minimal fix.
    - _Requirements: 4.1, 4.2, 4.3, 4.4, 4.6, 4.7_

  - [x] 2.5 Write property test for header parity
    - **Property 8: vercel.json headers match the helmet header set for every shared header name**
    - **Validates: Requirements 4.6**

- [x] 3. Neon database layer
  - Read `requirements.md` and `design.md` first (Requirement 15.4).
  - [x] 3.1 Update the connection pool
    - In `backend/db/connection.js`, read `PG_POOL_MAX` with a default of 3 when `VERCEL === '1'` and 20 otherwise. Fall back to the default for non-numeric, zero or negative values.
    - Raise `connectionTimeoutMillis` to 5000.
    - Verify TLS certificates for Neon hosts. If the connection string already carries `sslmode`, leave `ssl` unset so the driver's own parsing is the only configuration.
    - Export a helper that resolves the pool size so tests can call it.
    - _Requirements: 3.1, 3.2, 3.3, 3.8_

  - [x] 3.2 Make migrations use the unpooled URL and move `checkSchema`
    - Add `requireUnpooledUrl(env)` to `backend/db/connection.js`. It prefers `DATABASE_URL_UNPOOLED`, falls back to `DATABASE_URL` only outside Vercel, and otherwise stops with a message that names the missing variable and no password.
    - Use it in `backend/db/init.js` and every `migrate-*.js` script.
    - Call `checkSchema` only from `backend/server.js`, never from `backend/app.js`.
    - _Requirements: 3.4, 3.5_

  - [x] 3.3 Write example and edge-case tests for the database layer
    - At least 5 tests: pool size default on Vercel is 3; default off Vercel is 20; `PG_POOL_MAX=abc`, `0` and `-4` fall back to the default; `requireUnpooledUrl` stops with a safe message when the variable is missing; it uses the unpooled URL when present; a Neon host with `sslmode` in the URL gets no second `ssl` setting; error text with the password goes through redaction.
    - Run them and report the result or the minimal fix.
    - _Requirements: 3.2, 3.3, 3.4, 3.5, 3.8_

  - [x] 3.4 Write property test for pool size
    - **Property 5: Pool size resolves from configuration with a safe default**
    - **Validates: Requirements 3.2**

  - [x] 3.5 Write property test for the missing unpooled URL
    - **Property 6: Missing unpooled URL during a migration always stops with a safe message**
    - **Validates: Requirements 3.5**

  - [x] 3.6 Write property test for credential redaction
    - **Property 7: Credential redaction never leaks the password**
    - **Validates: Requirements 3.8**

- [x] 4. Postgres-backed rate limiting
  - Read `requirements.md` and `design.md` first (Requirement 15.4).
  - [x] 4.1 Add the `rate_limit_hits` table
    - Add the table and the `window_start` index from the design to `backend/db/schema.sql`.
    - Add `backend/db/migrate-rate-limit.js` (idempotent, uses the unpooled URL helper from task 3.2) so an existing database gets the table.
    - _Requirements: 5.1_

  - [x] 4.2 Create the Postgres store
    - Create `backend/middleware/pgRateLimitStore.js` with `createPgStore({ limiterName, pool })` implementing `init`, `increment`, `decrement` and `resetKey`.
    - Compute `window_start` as `Math.floor(Date.now() / windowMs) * windowMs` and count with one `INSERT ... ON CONFLICT DO UPDATE ... RETURNING hits` upsert.
    - Run the old-row cleanup on roughly one call in 100.
    - On any store error, log the redacted error and return a result below the limit (fail open).
    - _Requirements: 5.1, 5.5, 5.6, 5.7_

  - [x] 4.3 Wire the store into the limiters
    - In `backend/middleware/security.js`, give `general`, `lookup` and `students` their own `limiterName` and the Postgres store. Keep the `RateLimit` header names, the `RATE_LIMITED` 429 envelope and the registration of `GET /api/health` before the general limiter.
    - _Requirements: 5.2, 5.3, 5.4, 5.8, 8.3_

  - [x] 4.4 Write example and edge-case tests for the rate limiter
    - At least 5 tests: the (N+1)th request gets 429 `RATE_LIMITED`; two limiter instances on one store share the count; a request in a new window starts at 1; a store error lets the request through and logs no secret; `/api/health` is never limited; `RateLimit` headers are present on limited routes; separate limiter names do not share counts.
    - Run them and report the result or the minimal fix.
    - _Requirements: 5.2, 5.3, 5.4, 5.5, 5.6, 5.7_

  - [x] 4.5 Write property test for the limit boundary
    - **Property 9: Rate limit boundary is enforced per visitor key**
    - **Validates: Requirements 5.2**

  - [x] 4.6 Write property test for header names
    - **Property 10: Limited responses always carry the same RateLimit header names**
    - **Validates: Requirements 5.3**

  - [x] 4.7 Write property test for health requests
    - **Property 11: `/api/health` is never rate limited**
    - **Validates: Requirements 5.4**

  - [x] 4.8 Write property test for store failure
    - **Property 12: A failing rate-limit store always fails open without leaking secrets**
    - **Validates: Requirements 5.5**

  - [x] 4.9 Write property test for shared counts
    - **Property 13: Shared store counts are consistent across independent limiter instances**
    - **Validates: Requirements 5.6**

  - [x] 4.10 Write property test for window reset
    - **Property 14: A new window always resets the count for that visitor**
    - **Validates: Requirements 5.7**

- [x] 5. Deployment documentation for Vercel and Neon, then Stage 1 checkpoint
  - Read `requirements.md` and `design.md` first (Requirement 15.4).
  - [x] 5.1 Rewrite `DEPLOY.md`
    - Cover: installing Neon through the Vercel Marketplace; running `db:init` and the migrations against `DATABASE_URL_UNPOOLED`; `pg_dump` from the Render External URL and `pg_restore` into Neon before the first deploy, with a row-count comparison for `students`, `colleges`, `applications` and `college_checklist_items`; an environment variable table (`DATABASE_URL`, `DATABASE_URL_UNPOOLED`, `PG_POOL_MAX`, `NODE_ENV`, and the Clerk variables marked as Stage 2); a smoke-test checklist; retiring Render after verification; a note that guest colleges saved on the old onrender.com domain do not carry over.
    - _Requirements: 3.6, 3.7, 4.5_

  - [x] 5.2 Remove Render-only content from tests and docs
    - Delete remaining Render-only tests and replace Render or proxy wording in `DEFAULTS-REVIEW.md`, the `README`, and `.env.example` files.
    - _Requirements: 4.2, 4.4, 4.5_

  - [x] 5.3 Write documentation checks
    - At least 5 tests: `DEPLOY.md` mentions `DATABASE_URL_UNPOOLED`, `pg_restore`, the onrender.com note and the smoke test; it does not mention `render.yaml` or `ORIGIN_SECRET`; no tracked file other than `DEPLOY.md`'s migration section mentions `onrender.com` as a deployment target.
    - Run them and report the result or the minimal fix.
    - _Requirements: 3.6, 3.7, 4.2, 4.5_

  - [x] 5.4 Checkpoint - Stage 1 complete
    - Ensure all tests pass, ask the user if questions arise.
    - Owner steps outside code, performed by the owner before Stage 2 starts: install Neon from the Vercel Marketplace, run init and migrations against the unpooled URL, copy the Render data with `pg_dump` and `pg_restore` and compare row counts, deploy, run the smoke test, then retire the Render service and database.
    - _Requirements: 14.1, 14.2_

- [ ] 6. Identity resolver in guest mode and ownership checks
  - Read `requirements.md` and `design.md` first (Requirement 15.4).
  - [~] 6.1 Add the student identity migration
    - Create `backend/db/migrate-student-identity.js` and update `backend/db/schema.sql`: add nullable unique `students.clerk_user_id`; convert `colleges.student_id` and `applications.student_id` to `UUID REFERENCES students(id)`.
    - Support `--report` as a dry run that lists every row whose `student_id` is not a UUID or matches no student, and changes nothing.
    - Back up the old values in a `student_id_legacy` column. Keep every unmatched row and report it. Never delete a row.
    - _Requirements: 6.8, 6.9, 7.9, 14.3_

  - [~] 6.2 Create the identity resolver and ownership helper
    - Create `backend/middleware/identity.js` with `createIdentityResolver({ verifyToken })`. In this task implement the guest path: no `X-Guest-Id` gives 401 `STUDENT_REQUIRED`; a malformed UUID gives 400 before any lookup; an unknown ID or an Account_Student ID gives 404 `NOT_FOUND` and creates no row; a Guest_Student is set as `req.student`. Leave the token path for task 7.2.
    - Create `backend/middleware/ownership.js` with `loadOwnedCollege(collegeId, studentId)` and `loadOwnedApplicationByCollege`. A missing record and a record owned by someone else must return the same result.
    - Never write the guest ID to logs.
    - _Requirements: 6.1, 6.4, 7.4, 7.5, 7.6, 7.7, 7.11_

  - [~] 6.3 Apply ownership checks in the controllers
    - Change `collegeController`, `checklistController`, `applicationController` and `deadlineController` to take the resolved `studentId` and call `loadOwnedCollege` before reading, updating or deleting. A foreign or missing record answers 404 `NOT_FOUND` with the same body.
    - Store the calling student as owner on college creation, and make `GET /api/colleges` return only that student's colleges.
    - _Requirements: 6.1, 6.2, 6.3, 6.4, 6.6, 6.7_

  - [~] 6.4 Mount the resolver on the routes
    - Mount the resolver with `required: true` on `/api/colleges`, `/api/applications`, `/api/deadlines` and checklist routes. Leave `POST /api/students`, `GET /api/lookup/*`, `GET /api/health` open.
    - Stop reading `studentId` from the URL, query string or body in `routes/colleges.js`, `routes/checklist.js`, `routes/applications.js` and `routes/deadlines.js`. Use `req.student.id`.
    - _Requirements: 6.5, 7.5, 8.1, 8.2_

  - [~] 6.5 Send the guest header from the browser
    - Update `public/js/api/client.js` so `request()` sends `X-Guest-Id` from the stored guest ID. Remove `studentId` from `getColleges`, `addCollege`, `createApplication` and every other call site. Keep the ID out of URLs.
    - Keep the guest ID in localStorage from `POST /api/students`.
    - _Requirements: 7.10, 8.6, 14.2_

  - [~] 6.6 Write example and edge-case tests for identity and ownership
    - At least 5 tests: student B gets 404 for student A's college, checklist item, application and deadline, identical to a nonexistent ID; a `studentId` in the body or query is ignored; no header gives 401 `STUDENT_REQUIRED`; a malformed UUID gives 400; an unknown guest ID gives 404 and creates no row; `GET /api/colleges` returns only the caller's colleges; the migration `--report` lists unmatched rows and deletes none; a guest created in Stage 1 still works after the migration.
    - Run them and report the result or the minimal fix.
    - _Requirements: 6.1, 6.2, 6.3, 6.4, 6.5, 6.6, 6.9, 7.4, 7.5, 7.6, 7.7, 14.3_

  - [~] 6.7 Write property test for ownership
    - **Property 15: Ownership check accepts the owner and rejects every other student identically to a nonexistent resource**
    - **Validates: Requirements 6.1, 6.2, 6.3, 6.4**

  - [~] 6.8 Write property test for spoofed student IDs
    - **Property 16: The calling student is taken only from resolved identity, never from the payload**
    - **Validates: Requirements 6.5, 6.7**

  - [~] 6.9 Write property test for college listing
    - **Property 17: Listing colleges returns exactly one student's own set**
    - **Validates: Requirements 6.6**

  - [~] 6.10 Write property test for the migration
    - **Property 18: The student-identity migration preserves every row and reports every mismatch without deleting**
    - **Validates: Requirements 6.9**

  - [~] 6.11 Write property test for guest resolution
    - **Property 21: A well-formed guest id with no Authorization resolves exactly that guest**
    - **Validates: Requirements 7.4**

  - [~] 6.12 Write property test for missing identity
    - **Property 22: Missing both identifiers always yields STUDENT_REQUIRED**
    - **Validates: Requirements 7.5**

  - [~] 6.13 Write property test for malformed guest IDs
    - **Property 23: A malformed guest id always yields 400 before any lookup**
    - **Validates: Requirements 7.6**

  - [~] 6.14 Write property test for unresolvable guest IDs
    - **Property 24: A well-formed but unresolvable guest id never creates a row**
    - **Validates: Requirements 7.7**

- [ ] 7. Clerk session verification on the API
  - Read `requirements.md` and `design.md` first (Requirement 15.4).
  - [~] 7.1 Add the Clerk dependency and config module
    - Install `@clerk/express`. Create `backend/config/clerk.js` with `getPublishableKey()`, the secret key accessor, and `getAuthorizedParties()` built from `VERCEL_PROJECT_PRODUCTION_URL`, `VERCEL_URL` and `VERCEL_BRANCH_URL` (each given `https://` when it has no scheme) plus `http://localhost:3000`, de-duplicated.
    - Add the Clerk variables to the `.env.example` files.
    - _Requirements: 9.2, 9.3_

  - [~] 7.2 Add the token path to the identity resolver
    - In `backend/middleware/identity.js`, verify `Authorization: Bearer` tokens through the injected `verifyToken` with `authorizedParties`. Any throw gives 401 `AUTH_INVALID` and never falls back to the guest identity. A wrong `azp` counts as invalid.
    - A valid token acts for the Account_Student whose `clerk_user_id` matches, and the `X-Guest-Id` header is ignored in that case.
    - Create the account row on first request with `INSERT ... ON CONFLICT (clerk_user_id) DO NOTHING` followed by a select, so concurrent first requests leave exactly one row. Fill `email` and `name` from the Clerk user, with `'Student'` as the name fallback.
    - Wire the real `verifyToken` from `@clerk/express` in `backend/app.js`. Never log tokens.
    - _Requirements: 7.1, 7.2, 7.3, 7.8, 7.9, 7.11, 9.2, 9.4_

  - [~] 7.3 Add `GET /api/auth/config`
    - Create `backend/routes/auth.js` returning only the publishable key. Answer 503 `CONFIG_ERROR` when it is missing. Mount it as an open route.
    - Confirm the config check from task 1.4 treats a missing Clerk key correctly for `/api/auth/config`.
    - _Requirements: 8.4, 8.5, 2.3_

  - [~] 7.4 Add Clerk hosts to the CSP in both places
    - In `backend/middleware/cspDirectives.js`, add the Clerk frontend API host (decoded from the publishable key), `challenges.cloudflare.com`, `*.protect.clerk.com:*`, `img.clerk.com` and `worker-src blob:` to the right directives.
    - Re-run `scripts/sync-vercel-headers.js` to update the root `vercel.json`.
    - _Requirements: 9.5_

  - [~] 7.5 Write example and edge-case tests for Clerk verification
    - At least 5 tests, with a fake injected verifier: a valid token resolves the account and ignores a guest header; an invalid token gives 401 `AUTH_INVALID` and does not fall back to the guest; the first request creates one account row; 10 concurrent first requests leave one row; `/api/auth/config` returns only the publishable key; a missing key gives 503; authorized parties include localhost and every present Vercel URL; the CSP contains each required Clerk entry in helmet and in `vercel.json`.
    - Run them and report the result or the minimal fix.
    - _Requirements: 7.1, 7.2, 7.3, 7.8, 7.9, 8.4, 8.5, 9.3, 9.4, 9.5_

  - [~] 7.6 Write property test for valid sessions
    - **Property 19: A valid session always resolves to the account for its Clerk user, regardless of a guest header**
    - **Validates: Requirements 7.1, 7.2**

  - [~] 7.7 Write property test for invalid tokens
    - **Property 20: An invalid or expired token never resolves any identity**
    - **Validates: Requirements 7.3**

  - [~] 7.8 Write property test for concurrent account creation
    - **Property 25: Concurrent first requests for one Clerk user create exactly one account**
    - **Validates: Requirements 7.8, 7.9**

  - [~] 7.9 Write property test for log safety
    - **Property 26: Session tokens and guest ids never appear in logged output**
    - **Validates: Requirements 7.11**

  - [~] 7.10 Write property test for the auth config endpoint
    - **Property 27: The auth config endpoint exposes the publishable key and nothing else**
    - **Validates: Requirements 8.4**

  - [~] 7.11 Write property test for authorized parties
    - **Property 28: Authorized parties are derived consistently from the Vercel environment**
    - **Validates: Requirements 9.3**

  - [~] 7.12 Write property test for the `azp` claim
    - **Property 29: A token's `azp` outside the authorized parties is always treated as invalid**
    - **Validates: Requirements 9.4**

  - [~] 7.13 Write property test for CSP entries
    - **Property 30: Required CSP source entries are present in both configurations**
    - **Validates: Requirements 9.5**

- [ ] 8. Browser Clerk loader and client headers
  - Read `requirements.md` and `design.md` first (Requirement 15.4).
  - [~] 8.1 Confirm the clerk-js@6 API in a scratch page
    - Build a scratch page, not shipped, that loads the `clerk-js@6` browser build from the Clerk frontend API host and logs which methods exist on `Clerk.client.signIn` and `signUp`: the newer `password()`, `verifications.sendEmailCode()`, `verifications.verifyEmailCode()` and `finalize()` shape, or the older `create()`, `attemptFirstFactor()`, `prepareVerification()` and `attemptVerification()` shape.
    - Record the answer in `design.md` (replace the "does not commit to one call shape" sentence in section 2.9 with the confirmed shape) and in a comment at the top of the login page script. This is the one permitted edit to `design.md` during implementation.
    - Delete the scratch page afterward.
    - _Requirements: 9.1, 9.6, 10.1_

  - [~] 8.2 Create the browser facade
    - Create `public/js/auth/clerk.js` exporting `getClerk`, `isSignedIn`, `getSessionToken` (fresh token per call), `getUserDisplayName`, `onAuthChange` and `signOut`.
    - Fetch the publishable key from `/api/auth/config`, decode the host from it, load the script from that host, and call `Clerk.load()`.
    - _Requirements: 8.4, 9.6_

  - [~] 8.3 Attach the Bearer token in `client.js`
    - Update `request()` in `public/js/api/client.js` to send `Authorization: Bearer <fresh token>` when signed in and `X-Guest-Id` otherwise. Send each only in headers, never in a URL.
    - _Requirements: 7.2, 7.10_

  - [~] 8.4 Add the guest fallback
    - When the Clerk script fails to load or `/api/auth/config` answers 503, make `getClerk()` resolve to `null` for the page lifetime. Keep guest mode working and show a message that accounts are unavailable.
    - _Requirements: 10.14, 14.2_

  - [~] 8.5 Write example and edge-case tests for the loader (jsdom)
    - At least 5 tests: script tag `src` uses the host decoded from the key; `onerror` makes `getClerk()` resolve to `null` without throwing; signed-in requests carry a fresh Bearer header; signed-out requests carry `X-Guest-Id`; neither value appears in a request URL; a config 503 leaves guest mode working with the unavailable message.
    - Run them and report the result or the minimal fix.
    - _Requirements: 7.10, 9.6, 10.14_

  - [~] 8.6 Write property test for the key host
    - **Property 31: The Clerk script host always matches the key's encoded host**
    - **Validates: Requirements 9.6**

- [ ] 9. Account button and logged-out screen
  - Read `requirements.md` and `design.md` first (Requirement 15.4).
  - [~] 9.1 Ask the owner for UI specifics, then wait
    - Ask the owner about the Account_Button look (size, colors, spacing, how it sits in the existing header), the 768px mobile layout of the header and Account_Menu, and the Logged_Out_Screen layout (full page or panel in place of the graveyard).
    - Do not build tasks 9.2 or 9.3 until the owner has answered.
    - _Requirements: 15.5, 11.1, 12.1_

  - [~] 9.2 Build the account button and menu
    - Create `public/js/ui/accountButton.js` and add the button markup and CSS to `public/index.html`, `public/deadlines.html` and `public/css/style.css`, following the owner's answers.
    - Show nothing while Clerk loads, "Log in" linking to `login.html?return=<current path>` for guests, and the name (truncated to 16 characters with an ellipsis) for signed-in users. Open an Account_Menu with "Log out". Escape closes the menu and returns focus. Everything works with the keyboard alone.
    - _Requirements: 11.1, 11.2, 11.3, 11.4, 11.5, 11.6, 11.8, 15.6_

  - [~] 9.3 Build the logged-out screen
    - Create `public/js/ui/loggedOutScreen.js`. After logout show "Log in to see your colleges" with "Log in" and "Continue as guest" buttons. "Log in" opens `login.html`. "Continue as guest" shows the browser's Guest_Graveyard and creates a Guest_Student first when none exists. Show no account college after logout.
    - _Requirements: 11.7, 12.1, 12.2, 12.3, 12.4, 12.5_

  - [~] 9.4 Write example and edge-case tests for the account UI (jsdom)
    - At least 5 tests: guests see "Log in" with the right link; loading state shows no text; a 16-character name is unchanged and a 17-character name is shortened; Escape closes the menu and focuses the button; "Log out" shows the logged-out screen with no account colleges; "Continue as guest" creates a guest when none exists; the controls are reachable by keyboard.
    - Run them and report the result or the minimal fix.
    - _Requirements: 11.2, 11.3, 11.5, 11.6, 11.8, 12.1, 12.3, 12.4, 12.5_

  - [~] 9.5 Write property test for name truncation
    - **Property 33: Account button name truncation is bounded and prefix-preserving**
    - **Validates: Requirements 11.3**

- [ ] 10. Login page: sign-in and sign-up
  - Read `requirements.md` and `design.md` first (Requirement 15.4).
  - [~] 10.1 Ask the owner for UI specifics, then wait
    - Ask the owner about the Auth_Dialog tab style (active and inactive "Log in" and "Sign up" tabs), where field-level error messages go (above or below the input, color or icon), and the 768px layout of the dialog.
    - Do not build tasks 10.2 or 10.3 until the owner has answered.
    - _Requirements: 15.5, 10.2, 10.9, 10.17_

  - [~] 10.2 Build the login page markup and styling
    - Create `public/login.html` with the night scenery and one `<dialog id="auth-dialog">` holding the tablist and two forms, using the existing dialog classes. Add the new dialog to the shared dialog selector lists in `public/css/style.css`. Include the "Continue with Google" button, "Forgot password?" link and an element with id `clerk-captcha` in the sign-up form.
    - Fit the dialog to the viewport at 768px wide or narrower with no horizontal scroll. Add no animation under `prefers-reduced-motion`.
    - _Requirements: 10.2, 10.3, 10.4, 10.16, 10.17, 15.6_

  - [~] 10.3 Implement sign-in and sign-up logic
    - Create `public/js/auth/loginPage.js` using the facade and the call shape recorded in task 8.1, with no Clerk prebuilt components.
    - Sign-up: start the sign-up, show the code field, complete it on a correct code and activate the session. Sign-in: show a code field when Clerk asks for an email code and complete the sign-in.
    - Show field errors next to the field and other errors in the dialog above the buttons. Disable submit buttons while a request runs.
    - After success go to the return page, or to the graveyard when none is known or when the return page is outside the app's own origin. Send an already signed-in visitor to the graveyard.
    - _Requirements: 10.1, 10.4, 10.5, 10.6, 10.9, 10.10, 10.11, 10.12, 10.13, 10.15_

  - [~] 10.4 Write example and edge-case tests for sign-in and sign-up (jsdom, mocked Clerk)
    - At least 5 tests: tab switching; sign-up shows the code field and `clerk-captcha`; a correct code completes sign-up; a sign-in requiring an email code shows the code field; a field error appears next to its field; a non-field error appears in the dialog; submit buttons are disabled during a request; a return URL on another origin goes to the graveyard; an already signed-in visitor is redirected.
    - Run them and report the result or the minimal fix.
    - _Requirements: 10.4, 10.5, 10.6, 10.9, 10.10, 10.11, 10.12, 10.13, 10.15_

  - [~] 10.5 Write property test for error placement
    - **Property 32: Field-specific errors always render next to their field**
    - **Validates: Requirements 10.9, 10.10**

- [ ] 11. Password reset and Google sign-in
  - Read `requirements.md` and `design.md` first (Requirement 15.4).
  - [~] 11.1 Implement the password reset flow
    - In `public/js/auth/loginPage.js` and `public/login.html`, make "Forgot password?" request a reset code by email, accept the code and a new password, and sign the visitor in.
    - _Requirements: 10.7_

  - [~] 11.2 Add Google sign-in and the callback page
    - Make "Continue with Google" start the Google redirect. Create `public/sso-callback.html` and its script to finish the sign-in with `Clerk.handleRedirectCallback()`, activate the session and redirect using the same return-page rules as task 10.3.
    - _Requirements: 10.8, 10.12, 10.15_

  - [~] 11.3 Write example and edge-case tests for reset and Google (jsdom, mocked Clerk)
    - At least 5 tests: "Forgot password?" requests a code; a correct code with a new password signs in; a wrong code shows an error; the Google button starts the redirect with the callback URL; the callback page activates the session and redirects; a callback failure shows a message and a link back to the login page; a foreign return URL goes to the graveyard.
    - Run them and report the result or the minimal fix.
    - _Requirements: 10.7, 10.8, 10.9, 10.15_

- [ ] 12. Guest merge
  - Read `requirements.md` and `design.md` first (Requirement 15.4).
  - [~] 12.1 Ask the owner about the merge dialog if anything is unresolved
    - Check the "Open UI decisions" section of `design.md`. If the Merge_Dialog copy beyond "Add these N colleges to your account?" or its button labels are unresolved, ask the owner and wait before building task 12.3.
    - _Requirements: 15.5, 13.11_

  - [~] 12.2 Build the merge endpoints
    - Create `backend/controllers/accountController.js` and `backend/routes/account.js`, mounted at `/api/account`.
    - `GET /api/account/guest-summary` returns `{ count }` of the guest's colleges.
    - `POST /api/account/merge-guest` requires a valid token and an `X-Guest-Id` naming a Guest_Student (401 `AUTH_INVALID`, 401 `STUDENT_REQUIRED`, 404 for an Account_Student or unknown ID, with no data changed). In one transaction, move each guest college whose `LOWER(TRIM(name))` does not match an account college, along with its application's `student_id`. Leave name duplicates with the guest. Roll back on any error and answer with the Error_Envelope. A repeated merge changes nothing and answers success.
    - _Requirements: 13.3, 13.4, 13.5, 13.6, 13.8, 13.9_

  - [~] 12.3 Build the merge dialog
    - Create `public/js/ui/mergeDialog.js`. After sign-in (including the SSO callback), call `guest-summary` and show "Add these N colleges to your account?" only when N is above 0. "Yes" calls `merge-guest`, then reloads the account's colleges. "No" changes nothing, so the dialog shows again at the next login. Use the existing dialog style.
    - _Requirements: 13.1, 13.2, 13.7, 13.10, 13.11, 15.6_

  - [~] 12.4 Write example and edge-case tests for the merge
    - At least 5 tests: merge moves colleges with their checklist items, application and deadline; a name duplicate stays with the guest; a forced failure rolls everything back; a second merge changes nothing and answers success; invalid token gives 401 `AUTH_INVALID`; missing guest ID gives 401 `STUDENT_REQUIRED`; a guest ID naming an account gives 404 with no changes; a guest with zero colleges shows no dialog; "No" leaves guest colleges and shows the dialog at next login.
    - Run them and report the result or the minimal fix.
    - _Requirements: 13.1, 13.2, 13.3, 13.4, 13.5, 13.6, 13.7, 13.8, 13.9_

  - [~] 12.5 Write property test for the dialog count
    - **Property 34: The merge dialog's guest count always matches the actual count, and appears only when positive**
    - **Validates: Requirements 13.1, 13.2**

  - [~] 12.6 Write property test for merge contents
    - **Property 35: A successful merge moves every non-duplicate guest college and its children, and leaves duplicates with the guest**
    - **Validates: Requirements 13.3, 13.5**

  - [~] 12.7 Write property test for merge rollback
    - **Property 36: A failed merge step leaves every guest resource exactly as it was**
    - **Validates: Requirements 13.4**

  - [~] 12.8 Write property test for repeated merges
    - **Property 37: Repeating a completed merge changes nothing and still reports success**
    - **Validates: Requirements 13.6**

  - [~] 12.9 Write property test for merge identity rules
    - **Property 38: The merge endpoint's identity and existence checks mirror the general identity rules**
    - **Validates: Requirements 13.8, 13.9**

- [ ] 13. Clerk documentation, spec updates and final checkpoint
  - Read `requirements.md` and `design.md` first (Requirement 15.4).
  - [~] 13.1 Add Clerk setup to `DEPLOY.md`
    - Document creating the Clerk development instance, enabling email and password, email-code verification and Google, copying the publishable and secret keys into the Vercel environment table, and the Authorized_Parties behavior for production and preview URLs. Note that a production instance, a custom domain and the owner's own Google OAuth credentials are out of scope.
    - _Requirements: 9.1, 9.3_

  - [~] 13.2 Update the root `design.md` and `requirements.md`
    - Update the root `design.md` and `requirements.md` so they describe the Vercel, Neon and Clerk architecture instead of the Render proxy. If the root `tasks.md` also changes, apply the same change to `.kiro/specs/add-college-db-majors-checklist/tasks.md`.
    - _Requirements: 4.5, 15.3_

  - [~] 13.3 Write documentation checks
    - At least 5 tests: `DEPLOY.md` names the Clerk variables, the development instance, Google sign-in and the Authorized_Parties note; the root `design.md` mentions Vercel, Neon and Clerk and not `render.yaml` or `ORIGIN_SECRET`; the two `tasks.md` pointer sections are identical.
    - Run them and report the result or the minimal fix.
    - _Requirements: 4.5, 9.1, 15.3_

  - [~] 13.4 Final checkpoint - Ensure all tests pass
    - Ensure all tests pass, ask the user if questions arise.
    - Owner steps outside code: set the Clerk variables in Vercel, run the migrations against the unpooled URL, deploy, then smoke test as a guest, sign up with an email code, sign in with Google, reset a password, log out to the logged-out screen, log in again and accept the guest merge.
    - _Requirements: 14.1, 14.3, 15.1_

## Notes

- Tasks marked with `*` are optional property tests and can be skipped for a faster MVP. Each feature still keeps its required example and edge-case tests.
- Each task references the specific requirements it satisfies.
- Properties 1 to 38 are each covered by exactly one optional sub-task.
- Each property test file lives under `tests/property/` and is named after its property number.
- Stage 1 (tasks 1 to 5) must be live before Stage 2 (tasks 6 to 13) begins.

## Task Dependency Graph

```json
{
  "waves": [
    { "id": 0, "tasks": ["1.1", "1.2"] },
    { "id": 1, "tasks": ["1.3", "1.4"] },
    { "id": 2, "tasks": ["1.5"] },
    { "id": 3, "tasks": ["1.6"] },
    { "id": 4, "tasks": ["1.7", "1.8", "1.9", "1.10"] },
    { "id": 5, "tasks": ["2.1"] },
    { "id": 6, "tasks": ["2.2"] },
    { "id": 7, "tasks": ["2.3"] },
    { "id": 8, "tasks": ["2.4"] },
    { "id": 9, "tasks": ["2.5", "3.1"] },
    { "id": 10, "tasks": ["3.2"] },
    { "id": 11, "tasks": ["3.3"] },
    { "id": 12, "tasks": ["3.4", "3.5", "3.6"] },
    { "id": 13, "tasks": ["4.1"] },
    { "id": 14, "tasks": ["4.2"] },
    { "id": 15, "tasks": ["4.3"] },
    { "id": 16, "tasks": ["4.4"] },
    { "id": 17, "tasks": ["4.5", "4.6", "4.7", "4.8", "4.9", "4.10"] },
    { "id": 18, "tasks": ["5.1"] },
    { "id": 19, "tasks": ["5.2"] },
    { "id": 20, "tasks": ["5.3"] },
    { "id": 21, "tasks": ["5.4"] },
    { "id": 22, "tasks": ["6.1"] },
    { "id": 23, "tasks": ["6.2"] },
    { "id": 24, "tasks": ["6.3"] },
    { "id": 25, "tasks": ["6.4"] },
    { "id": 26, "tasks": ["6.5"] },
    { "id": 27, "tasks": ["6.6"] },
    { "id": 28, "tasks": ["6.7", "6.8", "6.9", "6.10", "6.11", "6.12", "6.13", "6.14"] },
    { "id": 29, "tasks": ["7.1"] },
    { "id": 30, "tasks": ["7.2"] },
    { "id": 31, "tasks": ["7.3"] },
    { "id": 32, "tasks": ["7.4"] },
    { "id": 33, "tasks": ["7.5"] },
    { "id": 34, "tasks": ["7.6", "7.7", "7.8", "7.9", "7.10", "7.11", "7.12", "7.13"] },
    { "id": 35, "tasks": ["8.1"] },
    { "id": 36, "tasks": ["8.2"] },
    { "id": 37, "tasks": ["8.3"] },
    { "id": 38, "tasks": ["8.4"] },
    { "id": 39, "tasks": ["8.5"] },
    { "id": 40, "tasks": ["8.6"] },
    { "id": 41, "tasks": ["9.1"] },
    { "id": 42, "tasks": ["9.2"] },
    { "id": 43, "tasks": ["9.3"] },
    { "id": 44, "tasks": ["9.4"] },
    { "id": 45, "tasks": ["9.5"] },
    { "id": 46, "tasks": ["10.1"] },
    { "id": 47, "tasks": ["10.2"] },
    { "id": 48, "tasks": ["10.3"] },
    { "id": 49, "tasks": ["10.4"] },
    { "id": 50, "tasks": ["10.5"] },
    { "id": 51, "tasks": ["11.1"] },
    { "id": 52, "tasks": ["11.2"] },
    { "id": 53, "tasks": ["11.3"] },
    { "id": 54, "tasks": ["12.1"] },
    { "id": 55, "tasks": ["12.2"] },
    { "id": 56, "tasks": ["12.3"] },
    { "id": 57, "tasks": ["12.4"] },
    { "id": 58, "tasks": ["12.5", "12.6", "12.7", "12.8", "12.9"] },
    { "id": 59, "tasks": ["13.1"] },
    { "id": 60, "tasks": ["13.2"] },
    { "id": 61, "tasks": ["13.3"] },
    { "id": 62, "tasks": ["13.4"] }
  ]
}
```

# Design Document: Vercel + Neon Hosting Move and Clerk Accounts

## Overview

This design moves Spooky College Planner from a two-host deployment (Vercel frontend + Render API and Postgres) to a single Vercel project backed by Neon Postgres, then layers optional Clerk accounts on top of the existing guest flow. It implements requirements 1 through 15 of `requirements.md`.

The work splits into the same two stages the requirements describe:

- **Stage 1 — Hosting move** (Requirements 1-5, 13 only in the sense that Requirement 13's code ships in Stage 2; Stage 1 is Requirements 1-5): one Vercel project serves `public/` and runs the Express app as a Vercel Function; the database moves to Neon; the Render-proxy-only code (`render.yaml`, `frontend/vercel.json`, `originSecret` middleware) is removed; rate limiting moves from in-memory to a Postgres-backed store so it works across Vercel's independent function instances.
- **Stage 2 — Accounts** (Requirements 6-12): an identity-resolver middleware replaces the "trust whatever `studentId` the client sends" model with ownership checks tied to either a Clerk session or a guest UUID; a login page, account button, logged-out screen, and guest-merge flow are added to the frontend.

Both stages reuse the existing layering (`routes` → `controllers` → `db/connection`) and the existing error envelope (`{ success, data|error, code }`). No new framework is introduced; Clerk is integrated via `@clerk/express`'s token-verification helper on the backend and the `clerk-js` browser bundle loaded by script tag on the frontend (no build step, matching the project's vanilla-JS approach).

## Architecture

### 2.1 Hosting topology

```mermaid
graph TD
    subgraph Vercel Project
        SP[Static Pages: public/] 
        FN[Vercel Function: api/index.js -> backend/app.js]
    end
    Browser -->|GET /, /css, /js, /assets| SP
    Browser -->|/api/*| FN
    FN --> Neon[(Neon Postgres\nPooled connection)]
    FN --> Scorecard[College Scorecard API]
    FN --> Clerk[Clerk\nverifyToken]
    Migration[Migration scripts\nnpm run db:migrate] -->|Unpooled connection| Neon
```

`vercel.json` at the repository root declares the build (static files under `public/`, one serverless function for the API) and the response headers. No `routes`/`rewrites` proxy to an external host; Vercel's own router dispatches `/api/*` to the function and everything else to the static files, so `backend/middleware/cors.js`'s "same-origin" assumption (Requirement 1.6) continues to hold without configuration.

### 2.2 Express app split

`backend/server.js` currently builds the app, registers middleware, and calls `app.listen`. This design splits it in two:

- **`backend/app.js`** — pure module: creates the Express app, registers logging, security headers, CORS, body parsing, the config check, the Postgres-backed rate limiters, all routes, the 404 handler, and the error handler. Exports the app. Never calls `app.listen` or `process.exit`, and never calls `express.static` (Requirement 1.2, 1.5).
- **`backend/server.js`** — local-run entry point: requires `backend/app.js`, additionally mounts `express.static(path.join(__dirname, '..', 'public'))` when `NODE_ENV !== 'production'` (registered after the `/api` routes, as today), runs the existing `decideStart`/`testConnection`/`checkSchema` startup sequence, and calls `app.listen(PORT, HOST, ...)`. This is what `npm run dev` and `npm start` run (Requirement 1.4).
- **Root `index.js`** — `module.exports = require('./backend/app');`. Vercel's zero-config support for an Express app detects a default-exported (or `module.exports`-assigned) Express app at the project root and serves it as a single function for every path matched by the project's routing. This is the only new backend file at the repository root.
- **Fallback `api/index.js`** — if `npx vercel build` run during implementation does not detect the root `index.js` as the function (verified as an explicit task step, not assumed), the fallback is `api/index.js` with the same one-line export, plus a single rewrite in `vercel.json`: `{"source": "/api/(.*)", "destination": "/api"}`. Only one of the two layouts ships; the task that implements this records which one `vercel build`'s output confirmed.

This keeps `backend/app.js` as the single piece of code exercised by both `node --test` (via `require('../backend/app')` in tests, replacing today's pattern of requiring `server.js` indirectly) and the Vercel runtime, so there is one code path to test, matching Requirement 1's intent that production serves no page from Express.

### 2.3 Config check (Requirement 2)

A new `backend/middleware/configCheck.js` runs first among the `/api` middleware (after logging, before CORS is fine since CORS headers on a 503 are harmless, but it must run before routes and before the rate limiter touches the database). It is pure per-request logic over values resolved once at module load (env vars don't change mid-process):

```js
function buildConfigStatus(env) { // called once when app.js is built
  const db = checkDatabaseUrl(env); // reuses backend/db/startupChecks.js, extended with the Neon case
  const clerk = {
    secretKeyPresent: Boolean(env.CLERK_SECRET_KEY),
    publishableKeyPresent: Boolean(env.CLERK_PUBLISHABLE_KEY),
  };
  return { dbOk: db.ok, clerkOk: clerk.secretKeyPresent && clerk.publishableKeyPresent, dbMessage: db.message };
}
```

The middleware, given that status object:

1. Lets `GET /api/health` through unconditionally (Requirement 2.5).
2. If `!dbOk`, answers 503 `CONFIG_ERROR` for every other `/api` request and logs `dbMessage` once per process (a module-level flag, not once per request, to avoid log spam) — the message never contains the URL or password (Requirement 2.1, 2.2, 2.6).
3. If `dbOk` but `!clerkOk`, lets the request through only if the route does not need an account. "Needs an account" is determined the same way the identity resolver determines it: the request carries an `Authorization` header, or it targets a Stage-2-only route (`/api/account/*`). Guest-only routes (`POST /api/students`, `GET /api/lookup/*`, and any request with no `Authorization` header) pass through even when Clerk keys are absent (Requirement 2.3, 2.4).

This only runs when `process.env.VERCEL === '1'`; locally, `decideStart` in `server.js` continues to own startup-time checks (it already exits or warns before the port opens), so there is no duplicate 503 behavior in local development.

### 2.4 Database: Neon

- `connection.js`'s `Pool` is constructed from `DATABASE_URL` (the pooled URL in production) with `max` read from `PG_POOL_MAX`, defaulting to `3` when `VERCEL === '1'` and `20` otherwise (Requirement 3.2), and `connectionTimeoutMillis` lowered from 2000ms to 5000ms (serverless cold starts to Neon can be slower than a warm Render-to-Render hop).
- `parseSslOption` gains a `verify` path that is used automatically for Neon hosts (`*.neon.tech`), unless the connection string already carries `sslmode=require`/`sslmode=verify-full`, in which case the driver's own parsing of the query string is left alone and `ssl` is not separately set, avoiding the double-configuration the task notes warn about (Requirement 3.3).
- `backend/db/init.js` and every `migrate-*.js` script are changed to prefer `process.env.DATABASE_URL_UNPOOLED` over `DATABASE_URL`, falling back to `DATABASE_URL` only outside Vercel (so local development with one `DATABASE_URL` keeps working). When running on Vercel-provisioned Neon and `DATABASE_URL_UNPOOLED` is absent, the script exits with a message naming the missing variable and no password (Requirement 3.4, 3.5) — implemented as a small shared helper `requireUnpooledUrl(env)` in `backend/db/connection.js`, used by every migration script instead of duplicating the check.
- The Render→Neon data copy (Requirement 3.6, 3.7) is a manual operational runbook documented in `DEPLOY.md`, not code: `pg_dump --no-owner --no-privileges` from Render, `pg_restore` into Neon via the unpooled URL, then a row-count comparison query run by the owner. This design does not add an automated migration-verification endpoint; it is out of scope for application code per the requirement's own phrasing ("the owner SHALL use `pg_dump` and `pg_restore`").

### 2.5 Removal of Render/proxy code (Requirement 4)

Deleted outright: `render.yaml`, `frontend/vercel.json`, `backend/middleware/originSecret.js`, the `app.use('/api', createOriginSecretCheck())` line and the `createOriginSecretCheck` import in `backend/app.js` (moved from `server.js`), the `checkOriginSecret` function and `ORIGIN_SECRET_MIN_LENGTH`/`ORIGIN_SECRET_MESSAGES` export from `backend/db/startupChecks.js` (the `decideStart` function drops its secret-check branch), the `viaVercel` branch in `backend/middleware/security.js#clientKey` (the whole function collapses to always use `req.ip` via `ipKeyGenerator`, since `trust proxy` on Vercel already yields the real visitor IP — Vercel sets `X-Forwarded-For` and Express's `trust proxy` setting handles it the same way Render's did), and every test file that exercises any of the above (identified by `grep -rl originSecret tests/` and `grep -rl ORIGIN_SECRET tests/` during implementation).

`backend/db/migrate-majors-checklist.js` and `backend/db/migrate-unique-application.js` are unaffected (they are schema migrations, not proxy code).

The root `vercel.json` `headers` block is generated to match `backend/middleware/security.js`'s helmet directive set exactly for the headers helmet sets by default (`X-Content-Type-Options`, `X-Frame-Options`, `Referrer-Policy`, `Cross-Origin-Opener-Policy`, `Cross-Origin-Resource-Policy`, `Origin-Agent-Cluster`, `X-DNS-Prefetch-Control`, `X-Download-Options`, `X-Permitted-Cross-Domain-Policies`, `X-XSS-Protection`, `Strict-Transport-Security`) plus a `Content-Security-Policy` value kept in sync with the helmet CSP directives object except for the Clerk-related additions in Requirement 9.5 (Requirement 4.6). A single shared JS module, `backend/middleware/cspDirectives.js`, exports the directive object used both by `helmet()` in `app.js` and by a small build-time script (`scripts/sync-vercel-headers.js`, run manually and checked by a test, not on every request) that renders the same directives into the `Content-Security-Policy` string literal expected in `vercel.json`, so the two can't silently drift (Requirement 4.6, 9.5). `vercel.json`'s `headers` rule matches `/(.*)"` for the static files (Requirement 4.7); the API's own headers keep coming from `helmet()` inside the function response, unaffected by `vercel.json`.

### 2.6 Rate limiting: Postgres-backed store (Requirement 5)

`express-rate-limit` supports a pluggable store. A new `backend/middleware/pgRateLimitStore.js` implements the store interface (`increment(key)`, `decrement(key)`, `resetKey(key)`, `init(options)`) backed by one table:

```sql
CREATE TABLE IF NOT EXISTS rate_limit_hits (
  limiter_name VARCHAR(50) NOT NULL,
  key VARCHAR(255) NOT NULL,
  window_start TIMESTAMPTZ NOT NULL,
  hits INT NOT NULL DEFAULT 0,
  PRIMARY KEY (limiter_name, key, window_start)
);
CREATE INDEX IF NOT EXISTS idx_rate_limit_hits_window ON rate_limit_hits(window_start);
```

`increment(key)` runs one upsert per hit:

```sql
INSERT INTO rate_limit_hits (limiter_name, key, window_start, hits)
VALUES ($1, $2, $3, 1)
ON CONFLICT (limiter_name, key, window_start)
DO UPDATE SET hits = rate_limit_hits.hits + 1
RETURNING hits;
```

`window_start` is computed in application code as `Math.floor(Date.now() / windowMs) * windowMs`, giving every instance (and every one of Vercel's independently-scaled function invocations) the same fixed-window bucket boundary without needing a shared clock beyond normal NTP skew (Requirement 5.6, 5.7 — a request after the window boundary lands in a new `window_start` row, starting at `hits = 1`). A low-probability cleanup (`DELETE FROM rate_limit_hits WHERE window_start < now() - interval '1 hour'`) runs opportunistically, approximately once per 100 calls to `increment`, so the table doesn't grow without needing a cron job.

If any store query throws, `increment` logs the redacted error and returns a result that `express-rate-limit` treats as "under the limit" (`{ totalHits: 0, resetTime: new Date(windowStart + windowMs) }`), i.e. fail-open (Requirement 5.5). `limiters.general`, `limiters.lookup`, and `limiters.students` each get their own `limiter_name` so they don't share counts. `GET /api/health` stays registered before `app.use('/api', limiters.general)`, unchanged from today, so it's never limited (Requirement 5.4). The `RateLimit`/`RateLimit-Policy` header names stay as they are today (`standardHeaders: 'draft-7'`); only the store changes (Requirement 5.3).

### 2.7 Identity resolution and ownership (Requirements 6, 7, 8)

```mermaid
sequenceDiagram
    participant C as Client
    participant M as identityResolver
    participant Clerk as @clerk/express verifyToken
    participant DB as students table

    C->>M: Authorization: Bearer <token>? X-Guest-Id?
    alt Authorization present
        M->>Clerk: verifyToken(token, {authorizedParties})
        alt valid
            Clerk-->>M: {sub: clerkUserId}
            M->>DB: INSERT ... ON CONFLICT (clerk_user_id) DO NOTHING; SELECT
            DB-->>M: account student row
            M->>C: req.student = account row, continue
        else invalid/expired
            M->>C: 401 AUTH_INVALID
        end
    else no Authorization
        alt X-Guest-Id present
            M->>M: validate UUID shape
            alt not a UUID
                M->>C: 400
            else
                M->>DB: SELECT * FROM students WHERE id = $1 AND clerk_user_id IS NULL
                alt found
                    M->>C: req.student = guest row, continue
                else not found / is an account
                    M->>C: 404 NOT_FOUND
                end
            end
        else neither header
            M->>C: 401 STUDENT_REQUIRED
        end
    end
```

`backend/middleware/identity.js` exports `createIdentityResolver({ verifyToken })`, taking the Clerk verification function as a dependency (so tests inject a fake and never call the network — this is the "Clerk verification injected as a function" from the agreed plan). `app.js` wires it with `require('@clerk/express').verifyToken` in real use.

Routes are classified into three groups, each mounted with a different resolver mode:

- **Open** (no identity needed): `POST /api/students`, `GET /api/lookup/*`, `GET /api/health`, `GET /api/auth/config`.
- **Student-required** (Requirement 7.5 applies): `/api/colleges*`, `/api/applications*`, `/api/deadlines*`, `/api/account/*`. These mount `identityResolver({ required: true })`, which sets `req.student` or sends 401.
- Nothing is "optional-identity" — every non-open route requires a resolved student, matching the requirements (there is no "read as nobody" case for these resources).

An `ownership.js` helper centralizes the repeated "does this resource belong to `req.student`" check used by every controller:

```js
// backend/middleware/ownership.js
async function loadOwnedCollege(collegeId, studentId) {
  const { rows } = await query('SELECT ... FROM colleges WHERE id = $1 AND student_id = $2', [collegeId, studentId]);
  return rows[0] || null; // null covers "doesn't exist" and "exists but isn't yours" identically
}
```

Controllers (`collegeController`, `checklistController`, `applicationController`, `deadlineController`) are changed to take `studentId` as an explicit parameter (from `req.student.id`, never from `req.query`/`req.body`) and to resolve the owning college through `loadOwnedCollege` before acting, so a foreign-owned resource and a nonexistent one both produce the same `COLLEGE_NOT_FOUND`/`404` response (Requirement 6.4) — this reuses the existing `ChecklistError`-style pattern already in `checklistController.js`, generalized to the other three controllers. Routes (`colleges.js`, `checklist.js`, `applications.js`, `deadlines.js`) stop reading `studentId` from `req.query`/`req.body`; they read `req.student.id` instead (Requirement 6.5).

`colleges.student_id` and `applications.student_id` change from `VARCHAR(255)` to `UUID REFERENCES students(id)`. `students` gains `clerk_user_id VARCHAR(255) UNIQUE` (nullable — null for guests, so the unique constraint allows any number of guest rows while still enforcing one row per Clerk user per Requirement 7.9). A new migration script `backend/db/migrate-student-identity.js`:

1. Adds the `clerk_user_id` column (nullable, unique index `CREATE UNIQUE INDEX ... WHERE clerk_user_id IS NOT NULL` is unnecessary since `NULL <> NULL` in a standard unique index already allows multiple nulls).
2. For `colleges`/`applications`, reports (via `--report`, matching the existing `migrate-unique-application.js` convention) every `student_id` value that is not a valid UUID or does not match an existing `students.id`, without deleting anything.
3. Only when not run with `--report`, alters the column type to `UUID` using `student_id::uuid` for rows that parse, and leaves non-matching rows' column value as-is inside a text-preserving backup column (`student_id_legacy`) rather than deleting them, so Requirement 6.9's "keep every row ... and report each row it cannot match without deleting it" holds even for rows whose `student_id` was never a UUID at all.

Because `students.email` is currently `UNIQUE NOT NULL`, Account_Students need a value there too. This design keeps `email NOT NULL` and fills it from the Clerk user's primary email address at account-row creation (Clerk always supplies one for email/password and Google sign-in in this app's configuration); `name` is filled from Clerk's `first_name`/`username`/email local-part, falling back to `'Student'` exactly as the guest path does today. This avoids a schema change to `email`/`name` nullability and keeps the existing unique constraint meaningful (two different Clerk accounts can't collide on email either).

### 2.8 Clerk setup and auth config endpoint (Requirement 9)

`backend/routes/auth.js` adds `GET /api/auth/config`, returning `{ publishableKey }` only, 503 `CONFIG_ERROR` when unset (Requirement 8.4, 8.5). `backend/config/clerk.js` computes `authorizedParties` once at module load from `VERCEL_PROJECT_PRODUCTION_URL`, `VERCEL_URL`, `VERCEL_BRANCH_URL` (each prefixed with `https://` when present and not already carrying a scheme) plus the literal `http://localhost:3000`, de-duplicated (Requirement 9.3). `identity.js`'s injected `verifyToken` wrapper passes `{ authorizedParties }` to `@clerk/express`'s `verifyToken`, which already rejects a token whose `azp` claim isn't in that list by throwing; the resolver treats any throw from `verifyToken` as "invalid" → 401 `AUTH_INVALID` (Requirement 9.2, 9.4), with no special-casing needed beyond what `@clerk/express` already does.

`securityHeaders()`'s CSP directives gain, alongside the existing `'self'`-only lists: `script-src` and `connect-src` get the Clerk Frontend API host (read from the configured publishable key at startup, same decoding used by the frontend per Requirement 9.6) and `challenges.cloudflare.com`; `connect-src` and `frame-src` get `*.protect.clerk.com:*`; `img-src` gets `img.clerk.com`; a new `worker-src: ['blob:']` directive is added. `scripts/sync-vercel-headers.js` (2.5) renders the same additions into `vercel.json`'s CSP string, and a test diffs the two (Requirement 9.5).

### 2.9 Frontend auth client

`public/js/auth/clerk.js` is a new module, loaded by `index.html`/`deadlines.html`/`login.html`/`sso-callback.html` as a classic (non-module) `<script>` tag pointing at `https://<frontend-api-host>/npm/@clerk/clerk-js@6/dist/clerk.browser.js`, where `<frontend-api-host>` is decoded from the publishable key fetched from `GET /api/auth/config`. After the tag loads, `clerk.js` calls `window.Clerk.load()` and exposes a small facade used by the rest of the frontend:

```js
export async function getClerk() { /* resolves to the loaded Clerk instance, or null if the script failed to load */ }
export async function isSignedIn() { ... }
export async function getSessionToken() { ... } // fresh token per call, per Clerk's own caching
export async function getUserDisplayName() { ... }
export function onAuthChange(callback) { ... } // wraps Clerk.addListener
export async function signOut() { ... }
```

If the script tag's `onerror` fires, `getClerk()` resolves to `null` permanently for the page lifetime, and callers fall back to guest mode with a message that accounts are unavailable (Requirement 10.14). The exact Clerk JS API surface (whether this ships against the newer `signIn.password()`/`verifications.sendEmailCode()`/`finalize()` shape or the older `signIn.create()`/`attemptFirstFactor()` shape) is confirmed against the installed `@clerk/clerk-js` version as the first implementation step and recorded in a comment at the top of `login.html`'s script, per the agreed plan; this design does not commit to one call shape over the other.

`public/js/api/client.js` changes `request()` to attach `Authorization: Bearer <token>` when `isSignedIn()` is true (awaiting a fresh token per call, since Clerk tokens are short-lived) and otherwise to attach `X-Guest-Id` from the existing `getStudentId()`/localStorage value, replacing every call site that currently appends `?studentId=`/`studentId` in the body (`getColleges`, `addCollege`, `createApplication`, and implicitly every other endpoint that today relies on the body). `getColleges()` drops its `studentId` parameter; the server derives the student from the header. `createStudent()` (`POST /api/students`) is unaffected — it still takes no identity, since it's how a guest is minted.

### 2.10 Login page, account button, logged-out screen (Requirements 10, 11, 12)

`public/login.html` is a new page reusing `public/css/style.css`'s existing `<dialog>`/`.dialog-title`/`.form-field`/`.form-message`/`.btn` classes and the scenery markup pattern from `index.html`, with one `<dialog id="auth-dialog" class="auth-dialog">` added to the shared dialog selector lists at `style.css` lines ~559-579 and ~1146-1151 so it inherits the retro panel styling automatically. It contains two tab panels ("Log in", "Sign up") toggled by `role="tablist"` buttons, each with its own `<form>`, built and submitted through `public/js/auth/loginPage.js` calling the `clerk.js` facade — no Clerk prebuilt `<SignIn/>` component (Requirement 10.1). `public/sso-callback.html` is a minimal page that calls `Clerk.handleRedirectCallback()` and then redirects (Requirement 10.8).

`public/js/ui/accountButton.js` renders the header control on `index.html` and `deadlines.html`: while Clerk's state is loading it renders nothing (an empty placeholder reserving layout space, to satisfy "no name and no 'Log in' text" without a layout jump — Requirement 11.8); once resolved, it shows "Log in" linking to `login.html?return=<current path>` for guests, or the signed-in name (truncated to 16 characters with an ellipsis, `name.length > 16 ? name.slice(0, 15) + '…' : name`) opening a menu with "Log out" for accounts. The menu closes on Escape, returning focus to the button, and is reachable by keyboard (`Tab` to the button, `Enter`/`Space` to open, arrow keys or `Tab` within the menu) — exact visuals (button size/colors/placement details beyond "top right") are intentionally left open; see "Open UI decisions" below.

`public/js/ui/loggedOutScreen.js` renders in place of the graveyard when `clerk.js` reports "was signed in, now signed out" (tracked via `onAuthChange`), showing the required text and two buttons; "Continue as guest" calls the existing `getStudentId()` (creating a guest if none exists in this browser) and re-renders the normal graveyard view scoped to that guest (Requirement 12.1-12.5).

### 2.11 Guest merge (Requirement 13)

```mermaid
sequenceDiagram
    participant FE as Frontend (on sign-in)
    participant API as POST /api/account/merge-guest
    participant DB as Postgres (one transaction)

    FE->>API: Authorization: Bearer token, X-Guest-Id: <guestId>
    API->>DB: BEGIN
    API->>DB: SELECT guest colleges WHERE student_id = guestId
    API->>DB: SELECT account colleges WHERE student_id = accountId (for name-dedupe)
    loop each guest college
        alt LOWER(TRIM(name)) matches an existing account college
            API->>DB: leave guest college as-is (not moved)
        else
            API->>DB: UPDATE colleges SET student_id = accountId WHERE id = guestCollege.id
        end
    end
    API->>DB: COMMIT (or ROLLBACK on any error)
    API-->>FE: {success, data: {merged: N, skipped: M}}
```

`GET /api/account/guest-summary` (requires a Clerk session; reads `X-Guest-Id` from the request, 400 if missing/malformed, 404 if it doesn't name a Guest_Student) returns `{ count }`, the number of colleges owned by that guest — used to decide whether to show the Merge_Dialog and with what N (Requirement 13.1, 13.2).

`POST /api/account/merge-guest` requires both a valid session and an `X-Guest-Id` naming a Guest_Student (401 `AUTH_INVALID` / 401 `STUDENT_REQUIRED` per the same identity-resolver rules as every other student-required route, applied here to the guest header specifically; 404 if the guest id names an Account_Student or no Student — Requirement 13.8, 13.9). Inside one transaction (`connect()` + `BEGIN`/`COMMIT`/`ROLLBACK`, the same pattern `collegeController.deleteCollege` already uses):

- Guest colleges whose `LOWER(TRIM(name))` does not match any existing account college are re-pointed to the account student (`UPDATE colleges SET student_id = $account WHERE id = $college`). Their checklist items, application, and deadline move with them automatically because those tables key off `college_id`, not `student_id` — no separate update needed for `college_checklist_items`; `applications.student_id` is updated in the same statement set as a parallel `UPDATE applications SET student_id = $account WHERE college_id = $college`, kept consistent with `colleges.student_id` (Requirement 13.3).
- Guest colleges whose normalized name matches an existing account college are left untouched, still owned by the guest (Requirement 13.5 — this is the choice recorded in the agreed plan: the duplicate and its children stay with the guest rather than being deleted, so declining a future merge or re-running it is always safe).
- Any thrown error inside the transaction rolls back everything and the route answers the standard `Error_Envelope` (Requirement 13.4).
- Re-running the merge after a first success is naturally a no-op: every previously-moved college now has `student_id = account`, so the guest's remaining colleges (if any) are exactly the ones already skipped as duplicates last time, which skip again; the response still reports success with `merged: 0` (Requirement 13.6).

The frontend (`public/js/ui/mergeDialog.js`) calls `guest-summary` right after a successful sign-in (and after the SSO callback completes), shows the dialog when `count > 0` using the same `<dialog>` styling family, and on "Yes" calls `merge-guest` then reloads the account's college list; on "No" it does nothing further and the same check runs again at the next login because guest colleges that were skipped (duplicates) or never attempted (user said no) are still guest-owned (Requirement 13.7, 13.10, 13.11).

## Components and Interfaces

| Component | Responsibility | Key exports |
|---|---|---|
| `backend/app.js` | Builds the Express app (new) | `module.exports = app` |
| `backend/server.js` | Local run: statics, startup checks, listen (rewritten) | — |
| `index.js` (root) | Vercel entry point | `module.exports = require('./backend/app')` |
| `backend/middleware/configCheck.js` | 503 CONFIG_ERROR gate (new) | `createConfigCheck(env)` |
| `backend/middleware/identity.js` | Resolves `req.student` (new) | `createIdentityResolver({ verifyToken })` |
| `backend/middleware/ownership.js` | Shared "belongs to this student" lookups (new) | `loadOwnedCollege`, `loadOwnedApplicationByCollege` |
| `backend/middleware/pgRateLimitStore.js` | express-rate-limit Store backed by Postgres (new) | `createPgStore({ limiterName, pool })` |
| `backend/config/clerk.js` | Authorized parties, publishable key, Clerk host decoding (new) | `getAuthorizedParties()`, `getPublishableKey()` |
| `backend/controllers/accountController.js` | Guest summary + merge (new) | `getGuestSummary`, `mergeGuestIntoAccount` |
| `backend/routes/auth.js` | `GET /api/auth/config` (new) | router |
| `backend/routes/account.js` | `/api/account/guest-summary`, `/api/account/merge-guest` (new) | router |
| `backend/db/migrate-student-identity.js` | UUID/FK migration for `student_id`, add `clerk_user_id` (new) | CLI script |
| `public/js/auth/clerk.js` | Browser Clerk facade (new) | `getClerk`, `isSignedIn`, `getSessionToken`, `onAuthChange`, `signOut` |
| `public/js/auth/loginPage.js` | Login/sign-up form logic for `login.html` (new) | — |
| `public/js/ui/accountButton.js` | Header account control (new) | `initAccountButton()` |
| `public/js/ui/loggedOutScreen.js` | Logged-out view (new) | `initLoggedOutScreen()` |
| `public/js/ui/mergeDialog.js` | Guest merge prompt (new) | `checkAndOfferMerge()` |
| `public/login.html`, `public/sso-callback.html` | New pages | — |

Existing controllers (`collegeController`, `checklistController`, `applicationController`, `deadlineController`) keep their current exports but change their first parameter from a raw `studentId`/implicit trust to an explicit, already-resolved `studentId` string, and gain the ownership check described in 2.7. Existing routes (`colleges.js`, `checklist.js`, `applications.js`, `deadlines.js`, `students.js`, `lookup.js`) are mounted behind `identityResolver` where required, per 2.7's grouping.

## Data Models

```sql
-- students: clerk_user_id added, nullable, unique
ALTER TABLE students ADD COLUMN IF NOT EXISTS clerk_user_id VARCHAR(255) UNIQUE;

-- colleges / applications: student_id becomes a UUID FK (migrate-student-identity.js)
ALTER TABLE colleges ADD COLUMN student_id_uuid UUID REFERENCES students(id);
-- ... populate, verify, then rename student_id_uuid -> student_id, drop old column (script detail)
ALTER TABLE applications ADD COLUMN student_id_uuid UUID REFERENCES students(id);

-- rate limiting (Requirement 5)
CREATE TABLE IF NOT EXISTS rate_limit_hits (
  limiter_name VARCHAR(50) NOT NULL,
  key VARCHAR(255) NOT NULL,
  window_start TIMESTAMPTZ NOT NULL,
  hits INT NOT NULL DEFAULT 0,
  PRIMARY KEY (limiter_name, key, window_start)
);
CREATE INDEX IF NOT EXISTS idx_rate_limit_hits_window ON rate_limit_hits(window_start);
```

Updated entities:

- **students**: `id UUID`, `email VARCHAR(255) UNIQUE NOT NULL`, `name VARCHAR(255) NOT NULL`, `clerk_user_id VARCHAR(255) UNIQUE NULL`, `created_at`. `clerk_user_id IS NULL` ⇔ Guest_Student; `clerk_user_id IS NOT NULL` ⇔ Account_Student.
- **colleges**: `student_id UUID NOT NULL REFERENCES students(id)` (was `VARCHAR(255)`), all other columns unchanged.
- **applications**: `student_id UUID NULL REFERENCES students(id)` (was `VARCHAR(255)`; nullable preserved from today's schema since the column has no `NOT NULL` currently and no requirement adds one).
- **college_checklist_items**: unchanged — ownership flows through `college_id`, never duplicated onto this table.
- **rate_limit_hits**: new, described above.

`backend/config/clerk.js` data shape (not persisted, computed from env):

```ts
{
  publishableKey: string | null,
  secretKey: string | null,
  authorizedParties: string[], // e.g. ["https://spooky-college-planner.vercel.app", "https://spooky-college-planner-git-feat.vercel.app", "http://localhost:3000"]
}
```

## Correctness Properties

*A property is a characteristic or behavior that should hold true across all valid executions of a system — essentially, a formal statement about what the system should do. Properties serve as the bridge between human-readable specifications and machine-verifiable correctness guarantees.*

Properties are implemented with `tests/support/random.js`'s seeded `property(name, body, { runs })` helper (minimum 100 runs each), following the existing project convention — no new PBT dependency is introduced.

### Property 1: Unknown `/api` paths always get the NOT_FOUND envelope

For any string used as a sub-path under `/api` that matches none of the mounted routers, and for any of the HTTP methods GET/POST/PATCH/DELETE, requesting it returns status 404 with body `{ success: false, code: 'NOT_FOUND' }`.

**Validates: Requirements 1.7**

### Property 2: Non-API paths in production never serve a file

For any path string not starting with `/api`, when the app is built with `NODE_ENV=production`, requesting that path returns the JSON 404 envelope (not a static file, not `index.html`), because no `express.static` middleware is registered.

**Validates: Requirements 1.5**

### Property 3: Config check outcome depends only on configuration state and route category, not on unrelated request content

For any combination of (DATABASE_URL present/absent/localhost-like, Clerk keys present/absent) and any `/api` path other than `/api/health` carrying arbitrary random query strings, headers, and bodies: the response is 503 `CONFIG_ERROR` exactly when (DATABASE_URL is missing or localhost-like) OR (the route needs an account AND a Clerk key is missing); otherwise the request proceeds past the config check. The 503 response body never contains the configured `DATABASE_URL` value, password substring, or Clerk key substring.

**Validates: Requirements 2.1, 2.2, 2.3, 2.4, 2.6**

### Property 4: `/api/health` is always 200 regardless of configuration

For any combination of missing/invalid DATABASE_URL and missing Clerk keys, `GET /api/health` answers status 200.

**Validates: Requirements 2.5**

### Property 5: Pool size resolves from configuration with a safe default

For any value assigned to `PG_POOL_MAX` (valid positive integers, non-numeric strings, negative numbers, absent) and for `VERCEL` either `'1'` or unset, the resolved pool `max` equals the parsed positive integer when valid, otherwise `3` when `VERCEL === '1'` and `20` otherwise.

**Validates: Requirements 3.2**

### Property 6: Missing unpooled URL during a migration always stops with a safe message

For any environment object missing `DATABASE_URL_UNPOOLED` but containing arbitrary random strings (including strings containing the substring "password") assigned to other variables, `requireUnpooledUrl(env)` throws/returns a stop decision whose message names `DATABASE_URL_UNPOOLED` and contains none of the other injected string values.

**Validates: Requirements 3.5**

### Property 7: Credential redaction never leaks the password

For any randomly generated password string embedded in a fake `DATABASE_URL`, and for any error message containing that password as a substring, `redactCredentials` applied to that message never contains the original password substring in its output.

**Validates: Requirements 3.8**

### Property 8: vercel.json headers match the helmet header set for every shared header name

For all header names present in both the helmet-configured directive/header set and `vercel.json`'s static `headers` block (every name except the documented CSP Clerk additions), the two configurations assign the same value.

**Validates: Requirements 4.6**

### Property 9: Rate limit boundary is enforced per visitor key

For any visitor key (random string) and any configured max `N` (small integers 1-10) and window, sending `N` requests from that key all succeed, and the `(N+1)`th request within the same window answers 429 with `{ success: false, code: 'RATE_LIMITED' }`.

**Validates: Requirements 5.2**

### Property 10: Limited responses always carry the same RateLimit header names

For any sequence of 1 to N+5 requests from a random visitor key against a limited route, every response (allowed or limited) carries response headers with the same fixed set of names (`RateLimit`, `RateLimit-Policy`, etc. per the configured `standardHeaders` mode).

**Validates: Requirements 5.3**

### Property 11: `/api/health` is never rate limited

For any number of requests (1 to 500) sent rapidly from the same visitor key to `GET /api/health`, none of them returns 429.

**Validates: Requirements 5.4**

### Property 12: A failing rate-limit store always fails open without leaking secrets

For any simulated store error (including error messages containing a random fake secret substring), `increment()` resolves to a result that does not block the request, and the logged failure text never contains the injected secret substring.

**Validates: Requirements 5.5**

### Property 13: Shared store counts are consistent across independent limiter instances

For any interleaving of requests from one visitor key split across two independently constructed limiter instances sharing the same Postgres store, the total count enforced against the configured max equals the sum of requests seen by both instances, so the combined `(N+1)`th request is limited regardless of which instance receives it.

**Validates: Requirements 5.6**

### Property 14: A new window always resets the count for that visitor

For any visitor key and any configured window length, a request whose computed `window_start` differs from a prior request's `window_start` (simulated by advancing the clock past the window boundary) is counted starting from 1, never carrying over the prior window's count.

**Validates: Requirements 5.7**

### Property 15: Ownership check accepts the owner and rejects every other student identically to a nonexistent resource

For any two distinct students A and B and any college, checklist item, application, or deadline owned by A: a request from B to read/update/delete that resource receives the same status, body shape, and code as a request from B for a resource ID that does not exist at all, while the same request from A succeeds.

**Validates: Requirements 6.1, 6.2, 6.3, 6.4**

### Property 16: The calling student is taken only from resolved identity, never from the payload

For any resolved student and any college/application create-or-fetch request whose body or query string carries a `studentId` field set to a different (real or random) value, the operation always acts on behalf of the resolved student; the spoofed value is never stored or used to select a resource. A created college's stored `student_id` always equals the resolved student's id.

**Validates: Requirements 6.5, 6.7**

### Property 17: Listing colleges returns exactly one student's own set

For any random assignment of colleges across multiple students, `GET /api/colleges` for a given student returns exactly that student's colleges — same count and same set of IDs — regardless of how many colleges other students own.

**Validates: Requirements 6.6**

### Property 18: The student-identity migration preserves every row and reports every mismatch without deleting

For any generated set of `colleges`/`applications` rows whose `student_id` values are a mix of values that do and do not match an existing `students.id`, running the migration script leaves the total row count unchanged, converts every matching row's `student_id` to the matching UUID, and includes every non-matching row's original identifier in the script's reported list.

**Validates: Requirements 6.9**

### Property 19: A valid session always resolves to the account for its Clerk user, regardless of a guest header

For any valid (mock) session token naming a given `clerk_user_id`, and for any `X-Guest-Id` value present or absent alongside it (matching a real guest or not, well-formed or not), the identity resolver sets `req.student` to the Account_Student whose `clerk_user_id` matches the token, never erroring or falling back to the guest identity because of the guest header's content.

**Validates: Requirements 7.1, 7.2**

### Property 20: An invalid or expired token never resolves any identity

For any malformed, tampered, or expired token string, and any `X-Guest-Id` present or absent, the resolver answers 401 `AUTH_INVALID` and never sets `req.student` to a guest.

**Validates: Requirements 7.3**

### Property 21: A well-formed guest id with no Authorization resolves exactly that guest

For any existing Guest_Student id placed in `X-Guest-Id` with no `Authorization` header, the resolver sets `req.student` to that guest and no other student.

**Validates: Requirements 7.4**

### Property 22: Missing both identifiers always yields STUDENT_REQUIRED

For any request to a student-required route lacking both `Authorization` and `X-Guest-Id`, regardless of method, path, or body content, the response is 401 `STUDENT_REQUIRED`.

**Validates: Requirements 7.5**

### Property 23: A malformed guest id always yields 400 before any lookup

For any string that is not a syntactically valid UUID (random garbage, near-miss UUIDs, empty string) supplied as `X-Guest-Id` with no `Authorization`, the resolver answers 400 and performs no database lookup keyed on it.

**Validates: Requirements 7.6**

### Property 24: A well-formed but unresolvable guest id never creates a row

For any syntactically valid UUID that matches no student, and for any valid UUID that matches an existing Account_Student, used as `X-Guest-Id` with no `Authorization`: the resolver answers 404 `NOT_FOUND`, and the total row count in `students` is unchanged by the request.

**Validates: Requirements 7.7**

### Property 25: Concurrent first requests for one Clerk user create exactly one account

For any new (unused) `clerk_user_id` and any degree of concurrency from 1 to 10 simultaneous requests bearing a valid token for it, after all requests resolve, exactly one row exists in `students` with that `clerk_user_id`.

**Validates: Requirements 7.8, 7.9**

### Property 26: Session tokens and guest ids never appear in logged output

For any valid or invalid token string and any guest id value (including values crafted to resemble other log content), after the identity resolver handles a request using them, no line written to the process's logging function contains that exact value.

**Validates: Requirements 7.11**

### Property 27: The auth config endpoint exposes the publishable key and nothing else

For any configured publishable key value and any configured (but distinct) secret key value, `GET /api/auth/config`'s response body contains the publishable key under its documented field and contains no substring equal to the secret key.

**Validates: Requirements 8.4**

### Property 28: Authorized parties are derived consistently from the Vercel environment

For any combination of `VERCEL_PROJECT_PRODUCTION_URL`, `VERCEL_URL`, `VERCEL_BRANCH_URL` being present (random plausible hostnames) or absent, the computed authorized-parties list contains an `https://` origin for every one that was present, contains `http://localhost:3000` unconditionally, and contains no entry for a variable that was absent.

**Validates: Requirements 9.3**

### Property 29: A token's `azp` outside the authorized parties is always treated as invalid

For any token whose `azp` claim is a random origin string not present in the configured authorized-parties list, verification treats it as invalid (401 `AUTH_INVALID`); for any token whose `azp` is drawn from the configured list, verification proceeds to the normal valid-token path.

**Validates: Requirements 9.4**

### Property 30: Required CSP source entries are present in both configurations

For every entry in the fixed set `{Clerk Frontend API host, challenges.cloudflare.com, *.protect.clerk.com:*, img.clerk.com}` and the `worker-src: blob:` directive, both the helmet CSP directives object and the rendered `vercel.json` CSP string contain that entry.

**Validates: Requirements 9.5**

### Property 31: The Clerk script host always matches the key's encoded host

For any well-formed test publishable key (`pk_test_<base64url(host)>$`), decoding it and using the result as the script tag's host always reproduces the original encoded host exactly.

**Validates: Requirements 9.6**

### Property 32: Field-specific errors always render next to their field

For any field name among the known form fields and any message string returned by a mocked Clerk error, the rendered error text appears in that field's message slot; for a field name the page does not recognize, the message renders in the dialog's general message slot instead.

**Validates: Requirements 10.9, 10.10**

### Property 33: Account button name truncation is bounded and prefix-preserving

For any name string, the rendered label is the name unchanged when its length is 16 characters or fewer; otherwise the rendered label is the first 15 characters of the name followed by a single ellipsis character, and is never longer than 16 characters.

**Validates: Requirements 11.3**

### Property 34: The merge dialog's guest count always matches the actual count, and appears only when positive

For any number of guest colleges N generated for a browser's Guest_Student (including N = 0), the merge check shows the dialog if and only if N > 0, and when shown, the displayed count equals N exactly.

**Validates: Requirements 13.1, 13.2**

### Property 35: A successful merge moves every non-duplicate guest college and its children, and leaves duplicates with the guest

For any randomly generated guest college set (varying counts of checklist items, with or without an application/deadline) and any randomly generated account college set used to create name collisions: after a successful merge, every guest college whose normalized name did not collide now has `student_id` equal to the account's id (along with its application, if any), every checklist item under it is unchanged and still reachable by `college_id`, and every guest college whose normalized name did collide still has `student_id` equal to the guest's id.

**Validates: Requirements 13.3, 13.5**

### Property 36: A failed merge step leaves every guest resource exactly as it was

For any guest college set and any single step of the merge transaction forced to fail (random choice of which `UPDATE` throws), after the request completes, every guest college, application, and checklist item has the same `student_id`/`college_id`/content it had before the attempt, and the response is the standard error envelope.

**Validates: Requirements 13.4**

### Property 37: Repeating a completed merge changes nothing and still reports success

For any guest/account pair and any guest college set, calling merge twice in sequence results in the same final row ownership, the same set of IDs, and the same content as calling it once; the second call still answers with a success envelope.

**Validates: Requirements 13.6**

### Property 38: The merge endpoint's identity and existence checks mirror the general identity rules

For any invalid/expired token, the merge endpoint answers 401 `AUTH_INVALID`; for any valid token with a missing `X-Guest-Id`, it answers 401 `STUDENT_REQUIRED`; for any `X-Guest-Id` naming an Account_Student or no Student, it answers 404 and leaves every row in `colleges`, `applications`, and `college_checklist_items` unchanged.

**Validates: Requirements 13.8, 13.9**

## Error Handling

No change to the error envelope shape (`{ success: false, error, code }`) or to `backend/middleware/errorHandler.js`'s precedence rules (known status wins, 5xx messages are genericized, unknown errors are 500 `INTERNAL_ERROR`). New codes introduced by this feature:

| Code | Status | Where |
|---|---|---|
| `CONFIG_ERROR` | 503 | `configCheck.js` |
| `AUTH_INVALID` | 401 | `identity.js` |
| `STUDENT_REQUIRED` | 401 | `identity.js` |
| `NOT_FOUND` (reused) | 404 | `identity.js` (bad/unknown guest id), controllers (foreign-owned resource) |
| (400, no new code, reuses existing `BAD_REQUEST` default) | 400 | `identity.js` (malformed guest id UUID) |

`DatabaseUnavailableError`'s existing 503 `DATABASE_UNAVAILABLE` path is unaffected and takes precedence over `CONFIG_ERROR` only in the sense that `configCheck.js` runs before any query is attempted — a 503 from a bad `DATABASE_URL` is always `CONFIG_ERROR`, not `DATABASE_UNAVAILABLE`, because the config check never lets the request reach a query. A 503 from a *momentarily* unreachable, correctly-configured Neon database still surfaces as `DATABASE_UNAVAILABLE` from `connection.js`, unchanged from today.

The Postgres rate-limit store's failures are caught inside `pgRateLimitStore.js` itself and never propagate as an unhandled error (Requirement 5.5) — this mirrors `connection.js`'s `pingDatabase`'s existing "never rejects" convention.

The merge endpoint's transaction uses the same `BEGIN`/try/`ROLLBACK`-on-catch/`COMMIT` shape already used in `collegeController.deleteCollege` and `checklistController.addChecklistItem`, so a thrown error at any point (including a `DatabaseUnavailableError` mid-transaction) rolls back cleanly and is converted to the standard envelope by the route's existing `sendError` call.

Clerk-specific failures (network error loading `clerk-js`, `verifyToken` throwing for reasons other than an invalid token such as a Clerk outage) are treated the same as "invalid token" on the backend (401 `AUTH_INVALID`) — the design does not add a distinct "Clerk is down" status, since a stuck 401 degrades to the frontend's existing guest fallback rather than a hard failure. On the frontend, a failed `clerk-js` load is explicitly distinguished (Requirement 10.14) so the user sees "accounts are unavailable" rather than a silent guest fallback with no explanation.

## Testing Strategy

**Unit and example-based tests** (specific scenarios, edge cases, wiring):

- `backend/app.js` exports an app with no `listen`/`process.exit` side effects (import it and assert `typeof app.listen === 'function'` was never invoked during require — a smoke test).
- `backend/server.js` still starts locally and serves `public/` outside production (one integration-style test using `supertest` against a server started on an ephemeral port, replacing/extending the current pattern).
- Root `index.js` (or `api/index.js`, whichever `vercel build` confirms) re-exports the same app instance as `backend/app.js` — a reference-equality check.
- `vercel.json` parses as valid JSON and declares no `routes`/`rewrites` targeting an external host (grep-style assertion).
- Repository-content checks (Requirement 4.1-4.4): `render.yaml`, `frontend/vercel.json`, `backend/middleware/originSecret.js` do not exist; no file under `backend/` or `tests/` contains the strings `ORIGIN_SECRET` or `createOriginSecretCheck`.
- `configCheck.js`: `GET /api/health` is 200 under every bad-config combination (example cases backing Property 4); a specific "DATABASE_URL missing" case and a specific "Clerk keys missing, guest route" case each return the expected status (examples backing Property 3).
- `pgRateLimitStore.js`: `init`, `increment`, `decrement`, `resetKey` conform to the `express-rate-limit` store interface shape expected by that library's own type checks (a smoke test instantiating the limiter with the store).
- `migrate-student-identity.js --report`: run against a small fixture database and assert the printed report lists the expected unmatched rows (example, since the property test already covers the general shape).
- `identity.js`: example tests for each of the five response shapes (valid token, invalid token, guest found, guest malformed, neither header) using a mock `verifyToken`, each asserting the exact status/code.
- `accountController`: `guest-summary` returns `{count: 0}` for a guest with no colleges (edge case distinct from the N>0 property).
- `login.html`/`accountButton.js`/`loggedOutScreen.js`/`mergeDialog.js`: jsdom-based example tests per the project's existing frontend test convention (`tests/*.test.js` using jsdom, as `package.json`'s `devDependencies.jsdom` and `node --test` already support), covering each concrete UI step in Requirements 10-12 that the prework above classified as example-based rather than property-based (tab switching, Google button presence, verification code field appearing, forgot-password flow, disabled-while-loading state, redirect target resolution including the "outside own origin" case, reduced-motion check, 768px layout not overflowing).
- `clerk.js` facade: `onerror` on the script tag leaves `getClerk()` resolving to `null` and does not throw (Requirement 10.14).

**Property-based tests** (`tests/support/random.js`, ≥100 runs each, tagged `Feature: vercel-clerk-accounts, Property N: <text>` in a comment above each test): one `node --test` file per requirement group (`tests/configCheck.property.test.js`, `tests/rateLimit.property.test.js`, `tests/ownership.property.test.js`, `tests/identity.property.test.js`, `tests/mergeGuest.property.test.js`, etc.), each implementing the property named in "Correctness Properties" above, run against a real test Postgres database (the project's existing tests already assume one is reachable via `DATABASE_URL`, per `backend/db/testConnection.js`) with Clerk's `verifyToken` replaced by an injected fake per the design's dependency-injection point in `identity.js`.

Together, unit/example tests pin down the specific scenarios and edge cases named in the requirements, and property tests exercise the much larger space of visitor keys, student pairings, guest/account combinations, and configuration states where a boundary bug (off-by-one on a rate limit, a swapped student id, a missed rollback branch) is most likely to surface.

## Open UI decisions

Per workspace rule, the following visual specifics are **not** decided by this design and must be confirmed with the owner before the corresponding implementation tasks begin:

- Account button exact size, colors, and spacing at the top right of `index.html`/`deadlines.html`, and how it coexists with the existing header layout.
- Auth dialog tab styling (how the active/inactive "Log in"/"Sign up" tabs look) within the existing dialog visual language.
- Placement of field-level error messages within each form field (above/below the input, icon or color treatment) beyond "readable, next to that field."
- The 768px-and-narrower layout of the auth dialog (stacked vs. scrollable, button sizing) beyond "fits without horizontal scrolling."
- Logged-out screen layout (full-page vs. panel-in-place-of-graveyard sizing and spacing).
- Merge dialog exact copy beyond the required "Add these N colleges to your account?" sentence (e.g. supporting text, button labels beyond "Yes"/"No").

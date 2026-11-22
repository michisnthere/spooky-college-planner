# Add College: Database Connection, Majors and Supplemental Checklist Bugfix Design

## Overview

Adding a college fails with "Failed to create student: connect ECONNREFUSED ::1:5432; connect ECONNREFUSED 127.0.0.1:5432". The error comes from the Render deployment, which runs with `NODE_ENV=production`. That service's `DATABASE_URL` is either missing, so `pg` falls back to `localhost:5432`, or points at `localhost`. In both cases it is not the Internal Database URL of `spooky-planner-db`, and nothing listens on port 5432 inside the Render container.

The current code should exit in that state, yet the error is still served. At least one of these is true:

- (a) the deployed commit predates the exit-on-failure change;
- (b) `server.js` calls `app.listen` before `testConnection()`, so Render routes requests to the instance during the listen-then-exit crash loop;
- (c) the database went away after a good start, and `/api/health` does not touch the database, so Render's health check stays green.

The fix has five parts:

1. Startup and health (1.11 to 1.13, 2.20 to 2.22): in production, refuse a missing or local `DATABASE_URL`, test the database before `app.listen`, and exit with code 1 without ever listening when either check fails. Add `GET /api/ready`, which runs `SELECT 1` with a 2-second timeout and returns 503 when the database is unreachable, and point `render.yaml`'s `healthCheckPath` at it.
2. Connection and errors (secondary defect 1.3, plus 2.2 to 2.5): load env files by absolute path before the pool is created, log the database host and name (never the password) at startup, and return 503 `DATABASE_UNAVAILABLE` instead of the raw driver error.
3. Render (2.6 to 2.8): keep `render.yaml` wiring `DATABASE_URL` from `spooky-planner-db`, add a migration command, and document the Render-account steps in `DEPLOY.md` as manual steps for the user.
4. Add College changes: majors as removable chips in the form (up to 20, 100 characters each, case-insensitive dedupe, stored in a `TEXT[]` column on `colleges`), a per-college supplemental checklist below the status buttons in the detail view (new table with CRUD endpoints), a tombstone that shows only the name and the existing submitted checkmark, and removal of acceptance rate end to end, including a migration that drops the column.
5. Documentation: root `requirements.md`, `design.md`, `tasks.md`, `.kiro/steering/tech-stack.md`, `DEPLOY.md` and `backend/config/.env.example`.

## Glossary

- **Bug_Condition (C)**: The server runs with `NODE_ENV=production` and a `DATABASE_URL` that is missing, local or unreachable, and still accepts requests; or the database is unreachable and the health check reports success; or a database request fails and the client gets the raw driver error; or the env files that load depend on the working directory.
- **Property (P)**: A misconfigured production server never listens and exits with code 1 after a clear log message without credentials. The readiness check returns 503 when the database is unreachable. With a reachable database, Add College saves the student and college. With an unreachable database, the API answers 503 `DATABASE_UNAVAILABLE` with no credentials and the form keeps its data.
- **Preservation**: Behavior that must not change: local non-TLS connections, production exit on startup failure, non-production start even when the database is down, student reuse, lookup autofill of name, city and state, deadlines, state normalization, duplicate rejection, delete, form data kept on failure, and the `/api/health` and 404 envelopes.
- **F / F'**: The original code / the fixed code.
- **Local host**: A `DATABASE_URL` hostname of `localhost`, `127.0.0.1` or `::1`, compared case-insensitively, with IPv6 brackets and a trailing dot removed.
- **`checkDatabaseUrl(env)`**: New pure function in `backend/db/startupChecks.js`. It returns `{ ok: true }` or `{ ok: false, code, message }` for a missing, invalid, host-less or local `DATABASE_URL`. The message never contains the URL, user name or password.
- **`startServer()`**: New async function in `backend/server.js` that runs the URL check and the connection test, then calls `app.listen`.
- **`pingDatabase(timeoutMs)`**: New function in `backend/db/connection.js` that runs `SELECT 1` and resolves `true` or `false` within `timeoutMs`.
- **`/api/ready`**: New readiness route used as Render's health check. `/api/health` stays the liveness route.
- **`ALLOW_LOCAL_DATABASE_URL`**: Test-only switch. When `true`, the production URL check skips the local host rule (a missing URL is still refused). It is never set in `render.yaml` and a test enforces that.
- **`loadEnv`**: New function in `backend/config/env.js` that loads `<root>/.env` and then `backend/config/.env` by absolute path, without overriding variables that are already set.
- **`describeTarget`**: Existing function in `backend/db/connection.js` that returns `host/database` from `DATABASE_URL`.
- **`describeError`**: Existing function in `backend/controllers/studentController.js` that builds the message from an `AggregateError`; it produces the string the user sees.
- **`DatabaseUnavailableError`**: New error class (status 503, code `DATABASE_UNAVAILABLE`) raised for connection-level database failures.
- **Majors chips**: Removable pills in the Add College form, one per entered major.
- **Checklist item**: One row in `college_checklist_items`: free text plus a `done` flag, owned by one college.

## Bug Details

### Confirmed root cause

The Render web service `spooky-college-planner` runs with `NODE_ENV=production` and a `DATABASE_URL` that is missing or points at `localhost`, so it is not wired to `spooky-planner-db`'s Internal Database URL (1.4). The error keeps being served for one or more of these reasons:

- (a) **Older deployed commit.** A commit from before the exit-on-failure change keeps running, and it does not exit when the connection fails.
- (b) **Crash loop routing.** `server.js` calls `app.listen` first and runs `testConnection()` in the listen callback (1.11). The port is open for the length of the connection attempt, and requests that Render routes to the instance in that window fail with ECONNREFUSED. Render then restarts the process and the window opens again.
- (c) **Database gone after a good start.** The database becomes unreachable after a successful start. `/api/health` returns 200 without touching the database (1.12), so Render's health check never fails and the instance keeps serving errors.

No production check names the misconfiguration (1.13): a missing URL or a `localhost` URL is accepted and only shows up later as ECONNREFUSED.

Two defects in this project's code make the problem worse, but they do not cause it:

- **cwd-relative `.env` loading (1.3, secondary).** `server.js` line 4, `connection.js` line 5, `init.js`, `testConnection.js` and the `migrate-*.js` scripts load `./.env` relative to the working directory. `connection.js` creates the pool at require time, so whichever file happened to load first decides the target. Scripts run from another directory can start with no `DATABASE_URL`.
- **Raw driver error passed to the user.** `studentController.describeError` and the routes return `error.message` from `pg` with status 500, so the user sees socket details instead of "database unavailable".

Supporting evidence from read-only checks: the local server on port 3000 queries the local PostgreSQL without error, and `frontend/js/api/client.js` calls the same origin (`DEFAULT_BASE_URL = ''`), so the failing request is handled by the server that serves the page, which is the Render service.

### How the error string arises

1. The browser has no student ID in localStorage for the Render origin, so `getStudentId()` (`frontend/js/api/student.js`) calls `POST /api/students` on the same origin.
2. `createStudent()` runs an `INSERT` through the `pg` pool. With no `DATABASE_URL`, or a `localhost` one, `pg` targets `localhost:5432`. Node 24 resolves both `::1` and `127.0.0.1` and tries each (`autoSelectFamily`). Both refuse, so the driver rejects with an `AggregateError` whose `message` is empty and whose `errors` are `connect ECONNREFUSED ::1:5432` and `connect ECONNREFUSED 127.0.0.1:5432`.
3. `describeError()` joins the inner messages with `"; "` and the route returns 500 with `error: "Failed to create student: connect ECONNREFUSED ::1:5432; connect ECONNREFUSED 127.0.0.1:5432"`.
4. `saveErrorMessage()` in `frontend/js/ui/form.js` wraps it as "Could not add college: ... Your details are still here, so you can try again."

The database holds 57 student rows, and only 5 have colleges. This is explained without a reuse bug: localStorage is per origin (`localhost:3000`, `127.0.0.1:3000` and the Render URL each get their own student), and tests using `tests/support/backend.js` create students. No change to student reuse is planned (3.3). A task records the count before and after the fix's tests to confirm tests clean up.

### Bug Condition

**Formal Specification:**
```
FUNCTION isBugCondition(input)
  INPUT: input = { server: { nodeEnv, cwd, processEnv, envFiles, dbReachable(t) },
                   request: HTTP request at time t, or none for a startup-only check }
  OUTPUT: boolean

  env  := resolveEnv(input.server)       // what F loads: './.env' relative to cwd,
                                         // then backend/config/.env; processEnv wins
  url  := env.DATABASE_URL
  host := hostOf(url)                     // 'localhost' when url is unset or has no host
  prod := input.server.nodeEnv = 'production'

  misconfiguredProd := prod AND (url is unset OR isLocalHost(host) OR NOT dbReachable(start))
  servesWhileBroken := misconfiguredProd AND serverAcceptedConnection(input.server)
  healthBlind       := input.request.path = healthCheckPath
                       AND NOT dbReachable(input.request.t)
  rawDriverError    := input.request queries the database
                       AND NOT dbReachable(input.request.t)
  cwdDependent      := resolveEnv(server with cwd = <root>)
                       differs from resolveEnv(server with cwd = <root>/backend)

  RETURN servesWhileBroken OR healthBlind OR rawDriverError OR cwdDependent
END FUNCTION
```

On F, `servesWhileBroken` holds for every production start with a bad URL, because `app.listen` runs before the test. `healthBlind` holds because `/api/health` returns 200 without a query. `rawDriverError` returns status 500 with `ECONNREFUSED` text in `body.error`.

**Expected behavior on the bug inputs:**
```
FUNCTION expectedBehavior(result)
  INPUT: result of running F' on an input where isBugCondition holds
  OUTPUT: boolean

  IF misconfiguredProd THEN
    RETURN result.exitCode = 1
           AND result.acceptedConnections = 0
           AND result.log names the problem ('DATABASE_URL is not set',
               'DATABASE_URL points at localhost', or 'connection failed' with host/database)
           AND result.log contains no password, user name or full URL
  IF healthBlind THEN
    RETURN result.status = 503 AND result.body.code = 'DATABASE_UNAVAILABLE'
           AND result.elapsedMs <= 3000 AND result.body contains no credentials
  IF rawDriverError THEN
    RETURN result.status = 503 AND result.body.code = 'DATABASE_UNAVAILABLE'
           AND result.body.error contains no password, user, 'postgresql://' or 'ECONNREFUSED'
  IF cwdDependent THEN
    RETURN resolveEnv'(cwd = <root>) = resolveEnv'(cwd = <root>/backend)
END FUNCTION
```

### Examples

- Render, `NODE_ENV=production`, `DATABASE_URL` not set. F: the port opens, requests fail with the ECONNREFUSED string, then the process exits and restarts. F': the log shows "DATABASE_URL is not set. Set it to the Internal Database URL of spooky-planner-db.", the process exits with code 1, and the port never opens. The deploy fails, so the user sees the problem in Render's Events and Logs.
- Render, `DATABASE_URL=postgresql://postgres:***@localhost:5432/spooky_planner`. F: same as above. F': "DATABASE_URL points at localhost. Set it to the Internal Database URL of spooky-planner-db." and exit 1, no password in the log.
- Render, correct URL, the database stops after a good start. F: `/api/health` stays 200 and Add College shows the raw error. F': `/api/ready` returns 503 `DATABASE_UNAVAILABLE` within about 2 seconds, so Render's health check fails, and Add College shows "Could not add college: The database is unavailable right now. Your details are still here, so you can try again."
- `node backend/db/init.js` run with cwd `backend/` and no `DATABASE_URL` in the shell. F: `./.env` is not found and the pool uses pg defaults. F': the root `.env` loads by absolute path and the script reaches `localhost/spooky_planner`.
- Edge case: local development, `NODE_ENV=development`, `DATABASE_URL` on `localhost` with PostgreSQL running. Works today and must keep working; the local host rule applies only in production.
- Edge case: local development with PostgreSQL stopped. The server still starts and listens (3.13); `/api/health` returns 200 and `/api/ready` returns 503.

## Expected Behavior

### Preservation Requirements

**Unchanged Behaviors:**
- Local `DATABASE_URL` with `DATABASE_SSL` unset or `false` connects without TLS (3.1).
- In production, a failed startup connection test exits the process with code 1 (3.2). The only change is that the exit now happens before `app.listen`.
- A browser that has a student ID reuses it; no student is created per college add (3.3).
- Lookup autofills name, city and state from College Scorecard (3.4).
- Deadlines save, show days remaining and update (3.5).
- State codes and names normalize to the full state name (3.6).
- A duplicate college for the same student is rejected with 409 `DUPLICATE_COLLEGE` (3.7).
- Delete removes the college and its application, and now also its checklist items; majors go with the row (3.8).
- A failed add keeps the form data, including majors chips (3.9).
- Colleges saved before the change show with an empty majors list and an empty checklist (3.10).
- `/api/health` keeps its JSON (`status: 'Server is running'`, `timestamp`, `environment`) and status 200 while the database is reachable, and unknown `/api` paths keep the JSON 404 envelope (3.11).
- Existing tests that do not involve acceptance rate keep passing (3.12). Tests that start a production server against the local database add `ALLOW_LOCAL_DATABASE_URL=true`; their assertions do not change.
- Outside production, the server starts and listens even when the connection test fails or `DATABASE_URL` is on `localhost`, and logs the failure (3.13).
- Variables already in `process.env` (Render dashboard values, test overrides) still win over env files. `loadEnv` never overrides.

**Scope:**
All requests on a server whose database is reachable and whose env does not depend on cwd keep their current results, except for the requested feature changes (majors, checklist, acceptance rate removal) and the new `/api/ready` route. This includes:
- Health and 404 requests
- Lookup, deadline, application and status requests
- Development starts with any `DATABASE_URL`, reachable or not
- Mouse and keyboard use of the existing form fields and the detail dialog

## Hypothesized Root Cause

The configuration cause is confirmed (see Confirmed root cause). The code-level causes that let it reach users are:

1. **Listen before test (1.11)**: `app.listen(PORT, HOST, async () => { ... await testConnection() ... process.exit(1) })` opens the port before the database is checked. Each restart in Render's crash loop gives a window in which requests are accepted and fail.
2. **Health check blind to the database (1.12)**: `/api/health` returns 200 from a constant object. Render's `healthCheckPath` points at it, so neither a deploy nor a running instance is ever marked unhealthy for a database problem.
3. **No production URL check (1.13)**: nothing rejects a missing URL (pg then defaults to `localhost`) or a `localhost` URL, so the only signal is ECONNREFUSED on the first query.
4. **Raw driver error passed to the user**: controllers wrap `pg` errors as `Failed to ...: <message>` with status 500.
5. **cwd-relative env loading (1.3)**: `./.env` paths resolve against the working directory, and `connection.js` creates the pool at require time.
6. **Startup log hides the target on failure**: `testConnection()` prints `describeTarget()` only on success, so a failed start does not say which host was tried.

## Correctness Properties

Property 1: Bug Condition - Misconfigured deploys fail visibly and database outages are reported safely

_For any_ server start and request where isBugCondition returns true, the fixed server SHALL satisfy expectedBehavior: with `NODE_ENV=production` and a missing, local (`localhost`, `127.0.0.1`, `::1`) or unreachable `DATABASE_URL`, it SHALL log a message that names the problem and contains no password, user name or URL, SHALL exit with code 1, and SHALL never accept a connection; `/api/ready` SHALL answer 503 `DATABASE_UNAVAILABLE` within 3 seconds whenever the database is unreachable; any other database request SHALL answer 503 `DATABASE_UNAVAILABLE` with no credentials or `ECONNREFUSED` text while the frontend keeps the entered form data; and the resolved `DATABASE_URL` SHALL be the same for cwd = project root and cwd = `backend/`, loaded before the pool is created.

**Validates: Requirements 2.1, 2.2, 2.3, 2.4, 2.5, 2.6, 2.7, 2.20, 2.21, 2.22**

Property 2: Preservation - Non-buggy starts and requests are unchanged

_For any_ server start and request where isBugCondition returns false, the fixed code SHALL produce the same status, envelope, stored data and process behavior as the original code, apart from the requested additions (majors, checklist, `/api/ready`) and the removal of acceptance rate, preserving local non-TLS connections, production exit on startup failure, non-production start with an unreachable or local database, student reuse, lookup autofill of name, city and state, deadlines, state normalization, duplicate rejection, delete, form data on failure, and the `/api/health` and 404 envelopes.

**Validates: Requirements 3.1, 3.2, 3.3, 3.4, 3.5, 3.6, 3.7, 3.8, 3.9, 3.10, 3.11, 3.12, 3.13**

Property 3: Majors normalization and round trip

_For any_ list of strings entered as majors, the saved and returned `majors` array SHALL equal the input with each entry trimmed, empty entries removed, and case-insensitive duplicates removed keeping the first spelling and the entry order; a list with more than 20 distinct majors, or any major over 100 characters, SHALL be rejected with a clear message and nothing saved; and the detail view SHALL show exactly the saved list.

**Validates: Requirements 2.9, 2.10, 2.11**

Property 4: Checklist persistence and isolation

_For any_ sequence of add, check, uncheck and remove operations on checklist items across several colleges, reading a college's checklist SHALL return exactly the items whose operations targeted that college, with their last saved `done` state; text that is empty after trimming SHALL be rejected with 400 and not stored; deleting a college SHALL remove all of its items; and the checklist SHALL render below the status buttons in the detail view and nowhere in the Add College form.

**Validates: Requirements 2.12, 2.13, 2.14, 3.8**

Property 5: Tombstone shows only the name and the submitted checkmark

_For any_ college record (with or without majors, checklist items, location, state or legacy `acceptance_rate`), the tombstone's text content SHALL equal the trimmed college name (or "Unnamed college" when the name is blank), and the only other element SHALL be the existing submitted checkmark when the college is submitted.

**Validates: Requirements 2.15**

Property 6: Acceptance rate is gone

_For any_ college request body, including ones carrying `acceptanceRate` or `acceptance_rate`, the API SHALL accept or reject it exactly as it would without those fields, SHALL NOT store a rate, and no API response, lookup result, form field, missing-info prompt or detail view SHALL contain an acceptance rate; the migration SHALL drop `colleges.acceptance_rate` and leave the row count and all other column values unchanged.

**Validates: Requirements 2.16, 2.17, 2.18**

## Fix Implementation

### Changes Required

Assuming the root cause analysis is correct:

#### A. Startup order, URL check and readiness (1.11 to 1.13, 2.20 to 2.22)

**File**: `backend/db/startupChecks.js` (new)
- `LOCAL_HOSTS = ['localhost', '127.0.0.1', '::1']`.
- `checkDatabaseUrl(env = process.env)`:
  - `DATABASE_URL` unset, empty or whitespace → `{ ok: false, code: 'DATABASE_URL_MISSING', message: 'DATABASE_URL is not set. Set it to the Internal Database URL of spooky-planner-db.' }`.
  - `new URL()` throws → `DATABASE_URL_INVALID`, "DATABASE_URL is not a valid connection URL." (the value is not printed).
  - Empty hostname (for example `postgresql:///spooky_planner`, where pg would fall back to `PGHOST` or `localhost`) → `DATABASE_URL_NO_HOST`, "DATABASE_URL has no host. Set it to the Internal Database URL of spooky-planner-db."
  - Hostname, lowercased with `[`/`]` and a trailing `.` removed, in `LOCAL_HOSTS` → `DATABASE_URL_LOCALHOST`, "DATABASE_URL points at localhost (<host>). Set it to the Internal Database URL of spooky-planner-db." The host is printed because it holds no secret; user and password are not. Skipped when `env.ALLOW_LOCAL_DATABASE_URL === 'true'`.
  - Otherwise `{ ok: true }`.
- Pure function: no logging, no exit. That keeps it unit-testable.

**File**: `backend/db/connection.js`
- Add `pingDatabase(timeoutMs = 2000)`: `Promise.race([pool.query('SELECT 1').then(() => true), timer(timeoutMs).then(() => false)]).catch(() => false)`. The timer is cleared when the query settles. A hung query is bounded by the pool's existing `connectionTimeoutMillis: 2000`.

**File**: `backend/server.js`
- Wrap startup in `async function startServer()`:
  ```
  const urlCheck = checkDatabaseUrl(process.env)
  IF NOT urlCheck.ok AND isProduction THEN exitWithError(urlCheck.message)      // never listens
  IF NOT urlCheck.ok AND NOT isProduction AND urlCheck.code <> 'DATABASE_URL_LOCALHOST'
     THEN console.warn(urlCheck.message)                                        // 3.13: keep going
  IF ALLOW_LOCAL_DATABASE_URL = 'true' AND isProduction
     THEN console.warn('ALLOW_LOCAL_DATABASE_URL is set. Do not use it on Render.')
  connected := await testConnection()
  IF NOT connected AND isProduction
     THEN exitWithError('Exiting: the database connection failed in production.')
  app.listen(PORT, HOST, () => log port and environment)
  ```
- `exitWithError(message)` writes to stderr and calls `process.exit(1)` in the write callback, so the message reaches Render's log before the process ends (stderr writes to a pipe can be asynchronous).
- Outside production the order changes too (test, then listen), but the server still listens whatever the result, so 3.13 holds. The wait is bounded by the 2-second connection timeout.
- Add the readiness route next to `/api/health`, before the rate limiters, so Render's probe is never limited:
  ```
  GET /api/ready
    res.set('Cache-Control', 'no-store')
    ok := await pingDatabase(2000)
    200 { success: true,  status: 'ready', database: 'ok', timestamp }
    503 { success: false, status: 'Database unavailable', code: 'DATABASE_UNAVAILABLE',
          database: 'unavailable', timestamp }
  ```
  On failure the server logs "Readiness check failed for <describeTarget()>". The response never includes the error message, host, user or URL.
- `/api/health` is unchanged (3.11).

**Why a separate `/api/ready` instead of a database query in `/api/health`**: `/api/health` is the liveness signal several suites wait on while the database is intentionally unreachable in development (`production-hardening`, `error-handling-backend`, `tests/support/backend.js`). A database query there would make those suites time out and would change the 3.11 response. Splitting liveness (`/api/health`) from readiness (`/api/ready`) gives Render a health check that fails on a database outage and leaves the existing envelope alone. Requirement 2.21 allows either route.

**File**: `render.yaml`
- `healthCheckPath: /api/ready`. Render then waits for a successful readiness check before it routes traffic to a new deploy, and treats an instance whose check keeps failing as unhealthy (case c).
- Keep `DATABASE_URL` `fromDatabase: spooky-planner-db`, `property: connectionString` (the internal URL), `NODE_ENV=production` and `DATABASE_SSL=false`. Add a comment: "Do not override DATABASE_URL in the dashboard. It must be spooky-planner-db's Internal Database URL."
- No `preDeployCommand`: Render offers pre-deploy commands and Shell only on paid instance types, and this service is on the free plan. DEPLOY.md lists the paid-plan option.
- Never set `ALLOW_LOCAL_DATABASE_URL`.

**Render behavior after the fix**: if a new deploy has a bad `DATABASE_URL`, the process exits before listening, the deploy fails, and Render keeps the previous live instance. If that previous instance is the misconfigured one, it keeps serving errors until a deploy succeeds. The manual steps therefore fix `DATABASE_URL` before redeploying.

#### B. Env loading and connection log (1.3, 2.2, 2.3, 2.4)

**File**: `backend/config/env.js` (new)
- `loadEnv()` loads `path.join(__dirname, '..', '..', '.env')`, then `path.join(__dirname, '.env')`, with dotenv's default no-override. Runs once (module-level guard). Returns the list of files that existed, as absolute paths, for the startup log. Never returns values.
- On Render neither file exists (both are git-ignored), so the dashboard or Blueprint value is the only source.

**File**: `backend/db/connection.js`
- Replace `require('dotenv').config({ path: './.env' })` with `require('../config/env').loadEnv()` as the first statement, before `new Pool(...)`.
- `testConnection()` logs `Database: <describeTarget()>` and the TLS mode (`off`, `require`, `verify`) before the query, then success or failure. On failure it adds: "Check DATABASE_URL. Env files loaded: <paths or none>."
- Wrap the exported `query` and add `connect()` so connection-level failures are rethrown as `DatabaseUnavailableError` (see C). `deleteCollege` uses `connect()` instead of `pool.connect()`.

**File**: `backend/server.js`
- Replace both dotenv lines with `require('./config/env').loadEnv()` as the first statement.
- After a successful `testConnection()`, run a schema check (`SELECT column_name FROM information_schema.columns WHERE table_name = 'colleges'`, `to_regclass('college_checklist_items')`). If `majors` or the checklist table is missing, or `acceptance_rate` still exists, log "Database schema is out of date. Run npm run db:migrate." The server keeps running; production exit stays tied to the URL check and the connection test.

**Files**: `backend/db/init.js`, `backend/db/testConnection.js`, `backend/db/migrate-full-state-names.js`, `backend/db/migrate-unique-application.js`
- Replace cwd-relative dotenv calls with `require('../config/env').loadEnv()`.

#### C. Database unavailable message (2.5)

**File**: `backend/db/errors.js` (new)
- `isConnectionError(err)`: true for codes `ECONNREFUSED`, `ENOTFOUND`, `EAI_AGAIN`, `ETIMEDOUT`, `ECONNRESET`, `EHOSTUNREACH`, `ENETUNREACH`, PostgreSQL `57P01`, `57P03`, `3D000`, `28P01`, `28000`; for an `AggregateError` whose inner errors all match; and for pg's connect-timeout and "Connection terminated" messages.
- `class DatabaseUnavailableError extends Error` with `status = 503`, `code = 'DATABASE_UNAVAILABLE'`, `message = 'The database is unavailable right now'`, and the original error on `cause` for server logs.
- `wrapError(error, prefix)`: returns `error` unchanged when it is a `DatabaseUnavailableError` or has a known app `code` (such as `DUPLICATE_COLLEGE`), otherwise `new Error(prefix + error.message)`. Controllers use it in their catch blocks in place of `throw new Error(\`Failed to ...: ${error.message}\`)`.
- `sendError(res, error, fallbackStatus, fallbackCode)`: sends 503 `DATABASE_UNAVAILABLE` for that error, otherwise the route's current status and code. Used by every route file, so existing statuses stay as they are.

**File**: `backend/controllers/studentController.js`
- Keep the full error in the server log. Remove `describeError` from the client message path: a connection failure becomes `DatabaseUnavailableError`; any other failure keeps "Failed to create student: <message>".

**Frontend**: no change is needed for the message. `saveErrorMessage()` already appends "Your details are still here, so you can try again." The user sees "Could not add college: The database is unavailable right now. Your details are still here, so you can try again."

#### D. Render documentation and scripts (2.6, 2.7, 2.8)

**File**: `package.json`
- Add `"db:migrate": "node backend/db/migrate-majors-checklist.js"`.

**File**: `DEPLOY.md`
- Section 2 Option B: health check path `/api/ready`.
- Section 3 table: `DATABASE_URL` note "Must be the Internal Database URL of `spooky-planner-db`. In production the server refuses to start when it is unset or points at `localhost`, `127.0.0.1` or `::1`." Add `ALLOW_LOCAL_DATABASE_URL` as "(never set on Render; tests only)".
- Section 4: run `npm run db:init` and then `npm run db:migrate`.
- Section 5: check `/api/health` (200, `"status": "Server is running"`, `"environment": "production"`) and `/api/ready` (200, `"database": "ok"`). Explain that a deploy that exits at start now shows the reason as the last log line.
- Smoke test: replace "location and acceptance rate" with "location and state"; add "add two majors, reload, open the detail view and see both majors" and "add a checklist item below the status buttons, check it, reload, and see it still checked".
- New section "Fix the ECONNREFUSED error on Render (manual steps)". These need the user's Render account; the agent does not perform them:
  1. In the Render dashboard, open `spooky-planner-db`, then Info or Connect, and find the Internal Database URL. Do not paste it into chat, issues or commits.
  2. Open the web service `spooky-college-planner`, then Environment. If the service came from the Blueprint, `DATABASE_URL` must show as linked to `spooky-planner-db`. Remove any manual override and run Blueprint sync, which applies `fromDatabase`. If the service was made by hand, set `DATABASE_URL` to the Internal Database URL. Its host is Render's internal hostname for the database, not `localhost`, `127.0.0.1` or `::1`.
  3. On the same page, confirm `NODE_ENV=production` and `DATABASE_SSL=false` (the internal URL needs no TLS).
  4. Settings: confirm Health Check Path is `/api/ready`. The Blueprint sets it; a hand-made service needs the change by hand.
  5. Create or update the schema with `npm run db:migrate` (after `npm run db:init` on a new database). On a paid instance type, set the Pre-Deploy Command to `npm run db:migrate`, or run it in the service's Shell tab. On the free plan, run it from your machine with the External Database URL:
     ```powershell
     $env:DATABASE_URL = "<External Database URL of spooky-planner-db>"
     $env:DATABASE_SSL = "true"
     npm run db:init
     npm run db:migrate
     Remove-Item Env:DATABASE_URL, Env:DATABASE_SSL
     ```
     Run the migration before or as part of the redeploy, because the new code reads the `majors` column.
  6. Manual Deploy, then "Deploy latest commit". In Events, check that the deployed commit matches `git log -1 --format=%h` on your machine. This rules out cause (a).
  7. In Logs, expect `Database: <internal host>/spooky_planner` and "Database connection successful". If you see "DATABASE_URL is not set" or "DATABASE_URL points at localhost", go back to step 2.
  8. Open `https://<your-service>.onrender.com/api/health` (expect 200 and `"environment": "production"`) and `/api/ready` (expect 200 and `"database": "ok"`). Then add a college on the site.
- New section "Local development against the Render database": put the External URL in the root `.env` with `DATABASE_SSL=true`; switch back by restoring the localhost URL.

**File**: `backend/config/.env.example`
- Comments for both setups (local: `DATABASE_SSL=false`; Render external URL: `DATABASE_SSL=true`), a note that production refuses a local `DATABASE_URL`, and `ALLOW_LOCAL_DATABASE_URL` documented as tests only (commented out).

#### E. Schema and migration (2.9, 2.12, 2.17)

**Majors storage choice: a `TEXT[]` column on `colleges`.** Majors are a short list that is always read and written together with its college, has no attributes of its own, and is never queried across colleges. A column needs no join and no extra endpoints, `RETURNING` includes it, and deleting the college removes it. A `college_majors` table would add a join, a cascade and per-major endpoints for no current need. Case-insensitive uniqueness, which a table could enforce with an index, is handled by one normalization function on the server. If majors later need their own data (ranking, notes), moving the array into a table is a simple migration.

**Checklist storage: a table**, because items have their own id, a `done` flag and individual updates and deletes.

**File**: `backend/db/schema.sql` (fresh databases)
```sql
CREATE TABLE IF NOT EXISTS colleges (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  student_id VARCHAR(255),
  name VARCHAR(255) NOT NULL,
  state VARCHAR(50),
  location VARCHAR(255),
  majors TEXT[] NOT NULL DEFAULT '{}',
  scorecard_id VARCHAR(50),
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS college_checklist_items (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  college_id UUID NOT NULL REFERENCES colleges(id) ON DELETE CASCADE,
  text VARCHAR(200) NOT NULL CHECK (btrim(text) <> ''),
  done BOOLEAN NOT NULL DEFAULT false,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_checklist_college_id ON college_checklist_items(college_id);
```

**File**: `backend/db/migrate-majors-checklist.js` (new, follows `migrate-unique-application.js`)
- Loads env through `loadEnv()`, prints `describeTarget()`, supports `--report` (print current state, change nothing).
- Saves `id, name, acceptance_rate` of rows with a non-null rate to a JSON file in the OS temp folder before dropping.
- In one transaction: `ALTER TABLE colleges ADD COLUMN IF NOT EXISTS majors TEXT[] NOT NULL DEFAULT '{}'`; create the checklist table and index (`IF NOT EXISTS`); `ALTER TABLE colleges DROP COLUMN IF EXISTS acceptance_rate`; compare college row counts before and after and roll back on a mismatch.
- Safe to run again. Run order for an existing database: migrate first, then start the new code.

#### F. Backend API (2.9 to 2.14, 2.16, 2.18)

**File**: `backend/utils/majors.js` (new)
- `MAX_MAJORS = 20`, `MAX_MAJOR_LENGTH = 100`.
- `normalizeMajors(value)`: `undefined` or `null` → `[]`; not an array → throws "Majors must be a list of text"; any non-string entry → same error; trim, drop empty, dedupe case-insensitively (`toLocaleLowerCase('en-US')`) keeping the first spelling and order; then any entry over 100 characters → "Each major must be 100 characters or fewer"; more than 20 entries → "You can add up to 20 majors". Limits are checked after dedupe, so repeated spellings never count toward the 20.

**File**: `backend/controllers/collegeController.js`
- `COLLEGE_COLUMNS = 'id, student_id, name, state, location, majors, scorecard_id, created_at'`. Use it in `SELECT` and `RETURNING` instead of `*`, so no response can carry `acceptance_rate`, even on a database that has not been migrated yet.
- `addCollege` reads `name, state, location, majors, scorecardId` only and stores `normalizeMajors(majors)`. `acceptanceRate` and `acceptance_rate` are never read.
- `updateCollege` drops `acceptance_rate` from the `UPDATE`. Majors are display-only in the detail view (2.11 is a MAY), so `PATCH` ignores `majors`.
- `deleteCollege` also runs `DELETE FROM college_checklist_items WHERE college_id = $1` in its transaction, matching how it already deletes applications.

**File**: `backend/routes/colleges.js`
- `POST` destructures `studentId, name, state, location, majors, scorecardId`. Validation errors from `normalizeMajors` return 400 `ADD_ERROR` (current code for add validation) with the message above.

**File**: `backend/controllers/checklistController.js` (new) and `backend/routes/checklist.js` (new, `express.Router({ mergeParams: true })`, mounted at `/api/colleges/:collegeId/checklist` in `server.js` before `/api/colleges`)

| Method and path | Body | Success | Errors |
| --- | --- | --- | --- |
| `GET /api/colleges/:collegeId/checklist` | none | 200, items ordered by `created_at, id` | 400 `INVALID_ID` (not a UUID), 404 `COLLEGE_NOT_FOUND` |
| `POST /api/colleges/:collegeId/checklist` | `{ text }` | 201, the item | 400 `CHECKLIST_TEXT_REQUIRED` ("Enter text for the checklist item."), 400 `CHECKLIST_TEXT_TOO_LONG` (over 200), 400 `CHECKLIST_LIMIT` (over 50 items), 400 `INVALID_ID`, 404 `COLLEGE_NOT_FOUND` |
| `PATCH /api/colleges/:collegeId/checklist/:itemId` | `{ done }` (boolean) | 200, the item with new `updated_at` | 400 `INVALID_DONE` (not a boolean), 400 `INVALID_ID`, 404 `CHECKLIST_ITEM_NOT_FOUND` (also when the item belongs to another college) |
| `DELETE /api/colleges/:collegeId/checklist/:itemId` | none | 200, the deleted item | 400 `INVALID_ID`, 404 `CHECKLIST_ITEM_NOT_FOUND` |

All queries filter by both `college_id` and `id`, so one college's items can never be changed through another college's path. Item shape: `{ id, college_id, text, done, created_at, updated_at }`. All routes use `sendError`, so a database outage returns 503.

**File**: `backend/controllers/lookupController.js`
- Remove `latest.admissions.admission_rate` from `fields` and `acceptanceRate` from `formatCollege`.

#### G. Frontend (2.9 to 2.16)

**File**: `frontend/index.html`
- Add College form: remove the acceptance rate field. Add a Majors field after State: label "Intended majors", text input `#college-majors-input` (`maxlength` not set, so the over-limit message can show), button `#college-majors-add` ("Add"), list `#college-majors-list` (`role="list"`), message `#college-majors-message` (`role="status"`), and a hint "Press Enter or Add after each major. Up to 20."
- Detail dialog: remove the acceptance rate `dt/dd`. Add `<dt>Majors</dt><dd id="detail-majors">` ("None added" when empty). Add a "Supplemental checklist" section directly below the status buttons: `<ul id="detail-checklist-items">`, a form `#detail-checklist-form` with input `#detail-checklist-input` and an Add button, and `#detail-checklist-message` (`role="status"`).

**File**: `frontend/js/ui/majors.js` (new)
- `normalizeMajor(text)` and `addMajor(list, text)` with the same rules as the backend: trim; empty adds nothing; a case-insensitive duplicate adds nothing; over 100 characters shows "Each major must be 100 characters or fewer." and keeps the text in the input; a 21st major shows "You can add up to 20 majors." and keeps the text in the input.
- `initMajorsInput()`: Enter in `#college-majors-input` calls `preventDefault()` and adds a chip (so Enter never submits the form); the Add button does the same; each chip has the major as text (set with `textContent`) and a remove button with `aria-label="Remove <major>"`. Removing a chip clears the limit message. `getMajors()` returns the list; `clearMajors()` empties it.

**File**: `frontend/js/ui/form.js`
- Remove `acceptanceRate` from `IDS`, `MESSAGES.RATE_RANGE`, `autoFillForm`, `completeMissingInfo`, `getFormData` and `validateFormData`.
- `getFormData()` adds `majors: getMajors()`. Text still typed in the majors input but not added is added on submit, so it is not lost; if that text breaks a limit, the submit stops and shows the majors message.
- `resetForm()` calls `clearMajors()` only after a successful save; a failed save keeps the chips (3.9).

**File**: `frontend/js/ui/missing-info.js`
- Remove the `acceptanceRate` attribute and `MISSING_MESSAGES.RATE`. The dialog now covers location and state only.

**File**: `frontend/js/ui/modal.js`
- Remove `formatAcceptanceRate` and its display. Show majors joined with ", " in `#detail-majors`.
- New handlers in `initDetailModal`: `onChecklistLoad(college)`, `onChecklistAdd(college, text)`, `onChecklistToggle(college, item, done)`, `onChecklistRemove(college, item)`.
- On open: show "Loading checklist...", call `onChecklistLoad`, render items if the dialog still shows the same college.
- Add: trim; empty shows "Enter text for the checklist item." and sends no request; on success append the item and clear the input; on failure keep the text and show the error.
- Toggle: disable the checkbox while saving; on failure restore the previous state and show the error.
- Remove: remove the row only after the server confirms.
- Item text uses `textContent`. Each checkbox has a label with the item text.

**File**: `frontend/js/api/client.js`
- Add `getChecklist(collegeId)`, `addChecklistItem(collegeId, text)`, `updateChecklistItem(collegeId, itemId, done)`, `deleteChecklistItem(collegeId, itemId)`. Update doc comments to drop acceptance rate and add majors.

**File**: `frontend/js/app.js`
- `saveNewCollege` sends `majors: data.majors` and no `acceptanceRate`. Wire the checklist handlers to the client functions.

**File**: `frontend/js/ui/tombstone.js`
- The card already sets only the name as text, plus the decorative fog and the existing submitted checkmark. No new content is added, and any progress message is removed. Add a comment stating the rule (name plus submitted checkmark only), so majors and checklist data never reach the card.

**File**: `frontend/css/style.css`
- Remove the `#college-acceptance-rate` and `#detail-acceptance-rate` selectors. Add styles for chips and checklist rows using the existing parchment colors, pixel font and button borders.

#### H. Documentation (2.19)

- Root `requirements.md`: 3.1 detail view lists location, state, majors, deadline and checklist; 3.3 lookup fills location and state; add a section for majors chips (20 majors, 100 characters, case-insensitive dedupe) and the supplemental checklist below the status buttons; tombstones show only the name and the submitted checkmark.
- Root `design.md`: 3.1 components, 4.1 new checklist endpoints, `/api/ready` and majors on `POST /api/colleges`, 4.3 lookup fields, 5.1 schema (`majors TEXT[]`, `college_checklist_items`, no `acceptance_rate`), 5.2 index, 7.2 env loading by absolute path and the production startup checks, 7.3 migration step, 8.x error code `DATABASE_UNAVAILABLE`.
- Root `tasks.md`: a new section for this spec; strike acceptance rate from earlier acceptance criteria with a note.
- `.kiro/steering/tech-stack.md`: Scorecard used for location and state; schema focus adds majors and checklist items.

### Settled UI decision

Majors chips use the existing parchment-button style (parchment colors, pixel font and button borders), as described for `frontend/css/style.css` above. The user confirmed this choice, so no look-and-feel questions remain open.

## Testing Strategy

### Validation Approach

Tests use the existing `node:test` setup (`npm test` runs `tests/*.test.js`), `jsdom` for frontend modules, and `tests/support/backend.js` for live-server tests against the `.env` database. Each live test file uses its own port (3924 to 3927 for features, 3970 to 3979 for startup and readiness) and cleans up the students it creates; deleting colleges cascades to checklist items. Every feature below has at least five cases, including edge cases. First, surface the bug on unfixed code; then verify the fix and preservation.

### Exploratory Bug Condition Checking

**Goal**: Reproduce each part of the bug condition on unfixed code and confirm the root cause, before changing code.

**Test Plan**: Spawn `backend/server.js` with env values that match the Render misconfiguration and with different working directories. While each child runs, poll its port every 50 ms and record whether any TCP connection was accepted. These tests create no database rows, because the inserts fail.

**Test Cases**:
1. **Production listens before exiting**: `NODE_ENV=production`, `DATABASE_URL=postgresql://u:secretpw@db.invalid:5432/x` (`.invalid` never resolves). Unfixed code accepts at least one connection before it exits with code 1 (will fail on unfixed code: expects zero accepted connections).
2. **Production accepts a localhost URL**: `NODE_ENV=production`, `DATABASE_URL=postgresql://u:secretpw@localhost:1/x`. Unfixed code logs no message that names localhost and listens before exiting (will fail on unfixed code).
3. **Production accepts a missing URL**: `NODE_ENV=production`, `DATABASE_URL=''` (dotenv does not override an empty value). Unfixed code does not log "DATABASE_URL is not set" (will fail on unfixed code).
4. **Health check blind to the database**: `NODE_ENV=development`, unreachable URL. `/api/health` returns 200 and there is no readiness route (`/api/ready` returns the 404 envelope) (will fail on unfixed code: expects `/api/ready` 503).
5. **Raw driver error**: same server; `POST /api/students` returns 500 with `ECONNREFUSED ::1:1; connect ECONNREFUSED 127.0.0.1:1` (will fail on unfixed code: expects 503 and no `ECONNREFUSED`).
6. **Password leak guard**: the same responses and logs must not contain `secretpw` or `postgresql://` (passes on unfixed code; kept as a guard).
7. **Script from another cwd**: run `node backend/db/testConnection.js` with cwd = `backend/db` and no `DATABASE_URL` in env; unfixed code loads neither file by its cwd-relative path (may fail on unfixed code).

**Expected Counterexamples**:
- A production child that accepts connections and then exits with code 1.
- `/api/health` 200 and no readiness route while the database is unreachable.
- 500 with raw socket errors instead of 503 `DATABASE_UNAVAILABLE`.
- Possible causes: `app.listen` before `testConnection()`, a health route that does not query the database, no URL validation, raw driver messages passed through, cwd-relative dotenv paths.

### Fix Checking

**Goal**: For all inputs where the bug condition holds, the fixed server produces the expected behavior.

**Pseudocode:**
```
FOR ALL input WHERE isBugCondition(input) DO
  result := fixedServer(input)
  ASSERT expectedBehavior(result)
  // misconfigured production: exitCode = 1, acceptedConnections = 0, log names the problem
  // unreachable database: /api/ready = 503 within 3 s, other DB routes = 503 DATABASE_UNAVAILABLE
  // no response or log contains the password, user name, full URL or ECONNREFUSED text
  // resolveEnv is the same for cwd = root and cwd = backend
END FOR
```

### Preservation Checking

**Goal**: For all inputs where the bug condition does not hold, the fixed code produces the same result as the original.

**Pseudocode:**
```
FOR ALL input WHERE NOT isBugCondition(input) DO
  ASSERT originalServer(input) = fixedServer(input)   // modulo majors, checklist, /api/ready,
                                                       // acceptance rate removal
END FOR
```

**Testing Approach**: Property-based checks are recommended for preservation because they cover many inputs automatically. The project has no PBT library and the tech stack asks for minimal dependencies, so properties are written as seeded random-input loops in `node:test` (a small deterministic generator in `tests/support/random.js`, 200 cases per property, seed printed on failure).

**Test Plan**: Observe on unfixed code first: state normalization, duplicate rejection, deadline save, health and 404 envelopes, local non-TLS `parseSslOption`, and development start with an unreachable database. Then keep those tests green after the fix.

**Test Cases**:
1. **SSL options**: `parseSslOption` for unset, `false`, `true`, `require`, `verify` returns the same values as before.
2. **Env precedence**: a variable already in `process.env` is not overridden by `loadEnv` (Render dashboard values win).
3. **Duplicate and state behavior**: the existing `college-duplicate-backend`, `state-names` and `duplicate-application` tests pass unchanged apart from removed rate fields.
4. **Health and 404**: `static-hosting` and `production-hardening` tests pass unchanged; `/api/health` keeps `status: 'Server is running'`.
5. **Production exit**: the existing `production-hardening` test (production, `127.0.0.1:1`) still sees exit code 1, now from the URL check.
6. **Development start with a down database**: `NODE_ENV=development` with an unreachable or `localhost` URL still listens and `/api/health` answers 200 (3.13).
7. **Existing production suites**: `render-config` (TLS front on `127.0.0.1`) and `production-hardening` port 3946 add `ALLOW_LOCAL_DATABASE_URL=true` and otherwise keep their assertions; `render-config` checks `healthCheckPath: /api/ready`.

### Unit Tests

New test files are listed in brackets.

**Startup checks and readiness** [`tests/startup-health.test.js`, ports 3970 to 3979]
1. `checkDatabaseUrl`: unset, `''` and `'   '` → `DATABASE_URL_MISSING`; `'not a url'` → `DATABASE_URL_INVALID`; `postgresql:///spooky_planner` → `DATABASE_URL_NO_HOST`.
2. `checkDatabaseUrl` local hosts: `localhost`, `LOCALHOST`, `localhost.`, `127.0.0.1` and `[::1]` → `DATABASE_URL_LOCALHOST`; `dpg-abc123-a`, `db.example.com` and `127.0.0.2` → ok (boundary: only the three named hosts).
3. `checkDatabaseUrl` with `ALLOW_LOCAL_DATABASE_URL=true`: a localhost URL is ok, a missing URL is still refused.
4. Property: for 200 random user names and passwords (including `@`, `:` and percent-encoded characters), no `checkDatabaseUrl` message contains the user, the password or `://`.
5. Spawn production with `DATABASE_URL=''`: exit code 1 within 5 s, stderr contains "DATABASE_URL is not set", zero accepted connections during the run.
6. Spawn production with `postgresql://u:secretpw@localhost:5432/x`: exit 1, stderr contains "points at localhost", stdout and stderr do not contain `secretpw`, zero accepted connections.
7. Spawn production with `postgresql://u:secretpw@db.invalid:5432/x`: passes the URL check, the connection test fails, exit 1, zero accepted connections, log contains `Database: db.invalid/x` and no `secretpw`.
8. Spawn development with `postgres://nobody:none@127.0.0.1:1/none`: listens; `/api/health` 200 unchanged; `/api/ready` 503 with `code: 'DATABASE_UNAVAILABLE'` and `database: 'unavailable'`, body without `nobody`, `none@`, `postgres://` or `ECONNREFUSED`, and `Cache-Control: no-store`.
9. Spawn development against the real `.env` database: `/api/ready` 200 with `{ success: true, status: 'ready', database: 'ok' }`.
10. Database goes away after a good start: a TCP proxy in the test forwards to the real database; spawn production with `ALLOW_LOCAL_DATABASE_URL=true` and the proxy URL; `/api/ready` 200; close the proxy and destroy its sockets; `/api/ready` 503 within 3 s and the server is still running; restart the proxy on the same port; `/api/ready` 200 again.
11. Timeout edge case: a proxy that accepts connections but never answers; `/api/ready` returns 503 in under 3 s instead of hanging.
12. `/api/ready` is not rate limited: with `RATE_LIMIT_MAX=2`, 10 calls never return 429.
13. Config: `render.yaml` has `healthCheckPath: /api/ready` and no `ALLOW_LOCAL_DATABASE_URL`; `DEPLOY.md` mentions `Internal Database URL`, `NODE_ENV`, `db:migrate`, `Deploy latest commit`, `/api/health` and `/api/ready`.

**Connection and env** [`tests/db-connection-fix.test.js`]
1. `loadEnv` returns absolute paths and resolves the same files with cwd = root, `backend/` and the OS temp folder.
2. `loadEnv` does not override a pre-set `DATABASE_URL`.
3. Requiring `connection.js` after `process.chdir(os.tmpdir())` with `DATABASE_URL` deleted still gives `describeTarget() === 'localhost/spooky_planner'` (env loaded before the pool).
4. `loadEnv` with neither file present (temp copy of the module path) returns `[]` and does not throw.
5. Startup log of a spawned development server with an unreachable URL contains `Database: 127.0.0.1/x` and "failed", and not the password.
6. `npm start`-equivalent spawn with cwd `backend/` connects (log shows "successful").

**Database unavailable** [`tests/db-unavailable.test.js`]
1. `isConnectionError` is true for `ECONNREFUSED`, `ENOTFOUND`, `57P03`, `28P01` and an AggregateError of two `ECONNREFUSED`.
2. `isConnectionError` is false for `23505` (unique violation), `22P02` (bad UUID) and a plain validation error.
3. Spawned development server with an unreachable URL: `POST /api/students` → 503 `DATABASE_UNAVAILABLE`, body without `secretpw`, `postgresql://`, `ECONNREFUSED`.
4. Same server: `GET /api/colleges?studentId=<uuid>` and `POST /api/colleges/<uuid>/checklist` → 503.
5. Same server: `/api/health` → 200 and `/api/nope` → 404 envelope (edge: no database needed).
6. jsdom: a 503 from save keeps name, state, deadline and majors chips in the form and shows "Could not add college: The database is unavailable right now. Your details are still here, so you can try again."

**Majors** [`tests/majors.test.js`]
1. `normalizeMajors([' Biology ', 'biology', 'BIOLOGY', 'Chemistry'])` → `['Biology', 'Chemistry']`.
2. `normalizeMajors(undefined)` and `([])` → `[]`; `(['', '   '])` → `[]`.
3. `normalizeMajors('Biology')` and `([1])` throw "Majors must be a list of text".
4. Limits: exactly 20 majors and a 100-character major are accepted; 21 distinct majors throw "You can add up to 20 majors"; a 101-character major throws "Each major must be 100 characters or fewer"; 25 entries that dedupe to 20 are accepted.
5. jsdom: Enter in the majors input adds a chip and does not submit the form; the Add button adds a chip; empty and case-variant duplicate entries add nothing; the remove button removes only that chip.
6. jsdom: with 20 chips, a 21st shows "You can add up to 20 majors." and keeps the text in the input; a 101-character entry shows the length message and adds nothing.
7. Live [port 3924]: `POST /api/colleges` with majors returns and `GET` reloads the normalized array; a college created without `majors` returns `[]`; 21 majors → 400 `ADD_ERROR` and no college saved.
8. jsdom: the detail view shows "Biology, Chemistry", and "None added" for an empty list; chip text with `<b>` renders as text.

**Checklist** [`tests/checklist.test.js`, live on port 3925 plus jsdom]
1. POST then GET returns the item with `done: false`; PATCH `done: true` then GET shows `true`; PATCH `false` reverts.
2. POST with `''`, `'   '` or a missing `text` → 400 `CHECKLIST_TEXT_REQUIRED`, nothing stored; 201 characters → 400; exactly 200 → 201.
3. Isolation: an item of college A cannot be patched or deleted through college B's path (404), and B's list stays empty.
4. Invalid UUIDs → 400 `INVALID_ID`; unknown college → 404 `COLLEGE_NOT_FOUND`; `done: "yes"` → 400 `INVALID_DONE`.
5. Deleting the college removes its items (`SELECT COUNT(*) ... WHERE college_id = $1` is 0).
6. jsdom: the checklist section comes directly after the status buttons in document order.
7. jsdom: the detail view loads items, adds one (input clears), shows the empty-text message without a request, restores a checkbox when the toggle request fails, and a response for a previously opened college does not render into the current one.
8. jsdom: the Add College form contains no checklist elements.

**Tombstone** [`tests/tombstone.test.js`, extended]
1. A college with majors, checklist data and a legacy `acceptance_rate` shows only the name as text.
2. Blank and whitespace names show "Unnamed college".
3. A name containing `<img src=x>` renders as text, with no `img` element.
4. A submitted college shows the name plus the existing checkmark icon and no other text (`textContent` minus the check equals the name); an unsubmitted college has no checkmark.
5. Property: 200 random records (random names, extra fields) give `textContent === getTombstoneName(record)`.

**Acceptance rate removal** [`tests/acceptance-rate-removal.test.js`]
1. Static scan: no file under `frontend/` and `backend/` (except the migration and its test) contains `acceptance` or `admission_rate`.
2. `formatCollege` output has no `acceptanceRate` key and the Scorecard `fields` parameter has no admission rate.
3. Live [port 3926]: `POST /api/colleges` with `acceptanceRate: 42` and `acceptance_rate: 'abc'` succeeds as if they were absent; the response and `GET` have no rate key.
4. jsdom: the form, missing-info dialog and detail view have no rate input or label; `getFormData()` has no `acceptanceRate`.
5. `PATCH /api/colleges/:id` with only `acceptanceRate` changes nothing and returns no rate.

**Migration** [`tests/migrate-majors-checklist.test.js`, uses a throwaway schema]
1. In a temporary schema (`test_migrate_<random>`, selected through `options=-c search_path=...` in the URL), create the old `colleges` and `applications` tables, insert three colleges (one with a rate); run the migration; `acceptance_rate` is gone, `majors` is `{}` on every row, row count and other columns unchanged.
2. The checklist table exists with the foreign key and `ON DELETE CASCADE`.
3. Running the migration a second time succeeds and changes nothing.
4. `--report` changes nothing.
5. The backup JSON in the temp folder holds the one rate that was dropped.
6. The schema is dropped in `after()`, so no user data is touched.

### Property-Based Tests

- Startup: random `DATABASE_URL` values (unset, empty, invalid, no host, local hosts in random case with and without brackets and trailing dot, remote hosts, random credentials) give `checkDatabaseUrl` results that match a reference model, and no message contains the credentials (Property 1).
- Env resolution: random subsets of {root `.env`, `config/.env`, pre-set env var} × cwd {root, `backend/`, temp} give the same `DATABASE_URL` for every cwd (Property 1).
- Non-production starts: random `DATABASE_URL` values with `NODE_ENV` in {unset, `development`, `test`} never cause `checkDatabaseUrl` results to stop startup (the start decision is a pure function, tested without spawning) (Property 2).
- Majors: random lists of strings (spaces, case variants, empties, unicode, lengths 0 to 120, list sizes 0 to 30) satisfy the normalization and limit rules in the frontend and backend functions, and both functions give the same output or the same error (Property 3).
- Checklist: a random sequence of 30 add, toggle and remove operations over two colleges, compared with an in-memory model, matches after each step and after a reload (Property 4).
- Tombstone: random records always give name-only text, plus the checkmark only when submitted (Property 5).
- Acceptance rate: random college bodies with and without rate fields produce identical responses apart from ids and timestamps (Property 6).

### Integration Tests

- Full add flow in jsdom against a live server (port 3927): add a college with two majors and a deadline, reload the colleges, open the detail view, check the checklist sits below the status buttons, add two checklist items, check one, reload, verify state, delete the college, verify items are gone.
- Production start sequence against the real database through a local proxy (`ALLOW_LOCAL_DATABASE_URL=true`): the log shows the URL check, `Database: 127.0.0.1/spooky_planner`, "connection successful" and then "Server running", in that order; `/api/ready` is 200 on the first accepted request.
- Startup against an unreachable database in development: the server keeps running, logs the target, every database route answers 503, `/api/ready` answers 503, `/api/health` answers 200, and the form keeps data.
- Existing suites (`e2e-flow` with `E2E_LIVE=1`, `delete-persistence`, `past-dates`, `state-names`) updated to drop rate fields and still pass.
- Student count recorded before and after `npm test` is equal (tests clean up their students).

### Manual verification (user)

- Follow "Fix the ECONNREFUSED error on Render (manual steps)" in DEPLOY.md: set `DATABASE_URL` from `spooky-planner-db`'s Internal Database URL (Blueprint `fromDatabase` or the dashboard), keep `NODE_ENV=production`, run `npm run db:migrate` (pre-deploy command or Shell on a paid plan, otherwise from your machine with the External URL), deploy the latest commit, and check the startup log line.
- Open `/api/health` and `/api/ready` on the Render URL and expect 200 from both.
- Add a college with majors and a checklist item on the deployed site and on `localhost:3000`.

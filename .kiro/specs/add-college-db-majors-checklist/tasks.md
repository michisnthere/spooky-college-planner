# Implementation Plan

## Overview

This plan fixes the Add College ECONNREFUSED failure and bundles the requested Add College changes: majors chips, a per-college supplemental checklist, a name-only tombstone with the existing submitted checkmark, removal of acceptance rate, and the move of the database to Render. The root cause is confirmed: the Render deployment runs with `NODE_ENV=production` and a `DATABASE_URL` that is missing or points at `localhost`, and the server listens before it tests the database while `/api/health` never touches the database. It follows the exploratory bugfix workflow: explore the bug on unfixed code, capture preserved behavior, apply the fix, then validate.

Always re-read `.kiro/specs/add-college-db-majors-checklist/bugfix.md` and `design.md` before starting a task. Tests use `node:test`, `jsdom`, and `tests/support/backend.js`. Property-style tests use a seeded generator in `tests/support/random.js` (200 cases per property, seed printed on failure), because the stack asks for minimal dependencies. Each feature gets at least 5 test cases including edge cases; after running them, report the result or the minimal fix proposed for any failure.

## Tasks

- [x] 1. Write bug condition exploration test
  - **Property 1: Bug Condition** - Misconfigured production deploys serve requests, the health check is blind to the database, and database errors leak raw driver text
  - **CRITICAL**: This test MUST FAIL on unfixed code - failure confirms the bug exists
  - **DO NOT attempt to fix the test or the code when it fails**
  - **NOTE**: This test encodes the expected behavior - it will validate the fix when it passes after implementation
  - **GOAL**: Surface counterexamples that demonstrate the bug exists
  - **Scoped PBT Approach**: The bug is deterministic, so scope the property to concrete failing cases: production starts with a missing, `localhost` or unresolvable `DATABASE_URL`; a development server with an unreachable database; and scripts started from cwd = project root, `backend/` and `backend/db`
  - Create `tests/support/random.js` (small seeded generator: ints, strings with spaces/case variants/unicode, picks, subsets; seed printed on failure) for use by all property tests in this plan
  - Create `tests/db-bug-condition.test.js`. Spawn `backend/server.js` on a free port (check it is free first, e.g. 3928); while each child runs, poll its port every 50 ms and record whether any TCP connection was accepted. These tests create no database rows, because the inserts fail
  - Bug condition from design: `isBugCondition(input)` is true when `servesWhileBroken` (production with a missing, local or unreachable `DATABASE_URL` and the server accepted a connection) OR `healthBlind` (health check path requested while the database is unreachable) OR `rawDriverError` (a database request while the database is unreachable) OR `cwdDependent` (`resolveEnv` differs between cwd = `<root>` and cwd = `<root>/backend`)
  - Case 1 (listens before exiting, 1.11): `NODE_ENV=production`, `DATABASE_URL=postgresql://u:secretpw@db.invalid:5432/x`; assert exit code 1 and zero accepted connections
  - Case 2 (localhost accepted, 1.13): `NODE_ENV=production`, `DATABASE_URL=postgresql://u:secretpw@localhost:1/x`; assert stderr names localhost ("points at localhost"), exit code 1, zero accepted connections
  - Case 3 (missing URL accepted, 1.13): `NODE_ENV=production`, `DATABASE_URL=''` (dotenv does not override an empty value); assert stderr contains "DATABASE_URL is not set" and exit code 1
  - Case 4 (health blind, 1.12): `NODE_ENV=development`, unreachable URL `postgresql://u:secretpw@127.0.0.1:1/x`; assert `/api/health` is 200 and `/api/ready` is 503 with `code: 'DATABASE_UNAVAILABLE'` within 3 s
  - Case 5 (raw driver error, 1.1): same server; assert `POST /api/students` returns 503 with `code: 'DATABASE_UNAVAILABLE'` and an `error` without `secretpw`, `u:`, `postgresql://`, or `ECONNREFUSED`
  - Case 6 (password guard): stdout, stderr and every response body of cases 1 to 5 contain neither `secretpw` nor `postgresql://` (passes on unfixed code; kept as a guard)
  - Case 7 (startup log, 1.5): the case 4 server's startup output contains `Database: 127.0.0.1/x` and "failed", and not the password
  - Case 8 (cwd = `backend/`, 1.3): spawn `node server.js` from `backend/` with `DATABASE_URL` removed from the child env; the startup log names `localhost/spooky_planner`
  - Case 9 (script from another cwd, 1.3): run `node backend/db/testConnection.js` with cwd = `backend/db` and no `DATABASE_URL` in the child env; it reaches `localhost/spooky_planner`
  - Property loop: random subsets of {root `.env` present, `config/.env` present, pre-set `DATABASE_URL`} × cwd {root, `backend/`, OS temp} resolve the same `DATABASE_URL` for every cwd (use temp copies of the env files; never print values)
  - Expected Behavior asserted (from design `expectedBehavior`): misconfigured production → `exitCode = 1 AND acceptedConnections = 0 AND log names the problem AND log has no password, user or URL`; health check with an unreachable database → `status = 503 AND code = 'DATABASE_UNAVAILABLE' AND elapsedMs <= 3000`; other database requests → `status = 503 AND code = 'DATABASE_UNAVAILABLE' AND NOT containsAny(error, [password, user, 'postgresql://', 'ECONNREFUSED'])`; `resolveEnv(cwd=root) = resolveEnv(cwd=backend)`
  - Run test on UNFIXED code: `node --test tests/db-bug-condition.test.js`
  - **EXPECTED OUTCOME**: Test FAILS (this is correct - it proves the bug exists)
  - Document counterexamples found (for example "production child accepted N connections before exiting with code 1", "no log line names localhost or a missing DATABASE_URL", "/api/ready returns the 404 envelope", "POST /api/students returns 500 'Failed to create student: connect ECONNREFUSED ::1:1; connect ECONNREFUSED 127.0.0.1:1'")
  - Mark task complete when test is written, run, and failure is documented
  - _Requirements: 1.1, 1.3, 1.4, 1.5, 1.11, 1.12, 1.13, 2.1, 2.2, 2.3, 2.4, 2.5, 2.20, 2.21, 2.22_

- [x] 2. Write preservation property tests (BEFORE implementing fix)
  - **Property 2: Preservation** - Non-buggy starts and requests are unchanged
  - **IMPORTANT**: Follow observation-first methodology
  - Non-bug condition: the server's database is reachable and its env does not depend on cwd, or the server runs outside production (`isBugCondition` returns false)
  - Record the student row count (`SELECT COUNT(*) FROM students`) before running tests, for the checkpoint in task 4
  - Observe on UNFIXED code and record: `parseSslOption` results for unset, `false`, `true`, `require`, `verify`; state normalization (`CA` and `california` store "California"); duplicate add returns 409 `DUPLICATE_COLLEGE`; deadline save and update; `/api/health` JSON; JSON 404 envelope for `/api/nope`; production exit code 1 on startup connection failure; development start with an unreachable or `localhost` database; a reused student ID creates no new student
  - Create `tests/db-preservation.test.js` with:
    - SSL options: `parseSslOption` returns the observed values; local URL with `DATABASE_SSL` unset or `false` uses no TLS (3.1)
    - Env precedence: a value already in `process.env` is not overridden by env files (dashboard values win)
    - Production exit: `NODE_ENV=production` with `postgres://nobody:none@127.0.0.1:1/none` exits with code 1 (3.2; after the fix the exit comes from the URL check, the assertion is the same)
    - Development start (3.13): `NODE_ENV=development` with an unreachable URL and with a `localhost:1` URL still listens, and `/api/health` answers 200 with the observed JSON
    - Health and 404: envelopes equal the observed JSON (3.11)
    - Property loop: random state inputs (two-letter codes and full names in random case and padding) normalize to the observed full name (3.6)
    - Student reuse: adding two colleges with the same student ID leaves the student count unchanged (3.3)
  - Run the existing suites that do not involve acceptance rate (`state-names`, `college-duplicate-backend`, `duplicate-application`, `deadline-update`, `delete-persistence`, `static-hosting`, `production-hardening`, `render-config`, `student-error`) and record which pass
  - Run tests on UNFIXED code
  - **EXPECTED OUTCOME**: Tests PASS (this confirms baseline behavior to preserve)
  - Mark task complete when tests are written, run, and passing on unfixed code
  - _Requirements: 3.1, 3.2, 3.3, 3.4, 3.5, 3.6, 3.7, 3.8, 3.9, 3.10, 3.11, 3.12, 3.13_

- [x] 3. Fix for Add College database connection failure, plus majors, checklist, name-only tombstone and acceptance rate removal

  - [x] 3.1 Add the production `DATABASE_URL` check in `backend/db/startupChecks.js`
    - Create `backend/db/startupChecks.js` with `LOCAL_HOSTS = ['localhost', '127.0.0.1', '::1']` and the pure function `checkDatabaseUrl(env = process.env)` (no logging, no exit)
    - Unset, empty or whitespace `DATABASE_URL` → `{ ok: false, code: 'DATABASE_URL_MISSING', message: 'DATABASE_URL is not set. Set it to the Internal Database URL of spooky-planner-db.' }`
    - `new URL()` throws → `DATABASE_URL_INVALID`, "DATABASE_URL is not a valid connection URL." (value not printed)
    - Empty hostname (e.g. `postgresql:///spooky_planner`) → `DATABASE_URL_NO_HOST`, "DATABASE_URL has no host. Set it to the Internal Database URL of spooky-planner-db."
    - Hostname lowercased, with `[`/`]` and a trailing `.` removed, in `LOCAL_HOSTS` → `DATABASE_URL_LOCALHOST`, "DATABASE_URL points at localhost (<host>). Set it to the Internal Database URL of spooky-planner-db." (host only; never user or password)
    - `env.ALLOW_LOCAL_DATABASE_URL === 'true'` skips only the local host rule; a missing, invalid or host-less URL is still refused. This switch is test-only and never set in `render.yaml`
    - Otherwise `{ ok: true }`
    - Tested in 3.4 (`tests/startup-health.test.js` cases 1 to 4 and the startup property)
    - _Bug_Condition: isBugCondition(input) where prod AND (url is unset OR isLocalHost(host)) (misconfiguredProd)_
    - _Expected_Behavior: log names the problem ('DATABASE_URL is not set', 'DATABASE_URL points at localhost') with no password, user name or full URL (Property 1)_
    - _Preservation: the check never stops a non-production start (3.13)_
    - _Requirements: 1.13, 2.22, 3.13_

  - [x] 3.2 Run the URL check and connection test before `app.listen` in `startServer()`
    - In `backend/server.js`, wrap startup in `async function startServer()`: run `checkDatabaseUrl(process.env)`; in production a failed check calls `exitWithError(urlCheck.message)` and never listens; outside production log a warning for any failure other than `DATABASE_URL_LOCALHOST` and continue
    - When `ALLOW_LOCAL_DATABASE_URL=true` in production, warn "ALLOW_LOCAL_DATABASE_URL is set. Do not use it on Render."
    - Then `await testConnection()`; if it fails in production, `exitWithError('Exiting: the database connection failed in production.')`
    - Only then call `app.listen(PORT, HOST, ...)`; outside production the server listens whatever the result (3.13)
    - `exitWithError(message)` writes to stderr and calls `process.exit(1)` in the write callback, so the message reaches Render's log before the process ends
    - Tested in 3.4 (`tests/startup-health.test.js` cases 5 to 8)
    - _Bug_Condition: isBugCondition(input) where servesWhileBroken (app.listen before testConnection in production)_
    - _Expected_Behavior: exitCode = 1 AND acceptedConnections = 0 AND log names the problem without credentials (Property 1)_
    - _Preservation: production exit on startup failure kept (3.2); development still listens with a down or local database (3.13)_
    - _Requirements: 1.11, 2.20, 2.22, 3.2, 3.13_

  - [x] 3.3 Add `pingDatabase(2000)` and `GET /api/ready`, and point Render's health check at it
    - `backend/db/connection.js`: add `pingDatabase(timeoutMs = 2000)` as `Promise.race([pool.query('SELECT 1').then(() => true), timer(timeoutMs).then(() => false)]).catch(() => false)`, clearing the timer when the query settles
    - `backend/server.js`: add `GET /api/ready` next to `/api/health`, before the rate limiters; set `Cache-Control: no-store`; 200 `{ success: true, status: 'ready', database: 'ok', timestamp }` or 503 `{ success: false, status: 'Database unavailable', code: 'DATABASE_UNAVAILABLE', database: 'unavailable', timestamp }`; on failure log "Readiness check failed for <describeTarget()>". The response never includes credentials, host, URL or the error message
    - `/api/health` stays unchanged (3.11)
    - `render.yaml`: set `healthCheckPath: /api/ready`; keep `DATABASE_URL` `fromDatabase: spooky-planner-db` (`property: connectionString`), `NODE_ENV=production`, `DATABASE_SSL=false`; add the comment "Do not override DATABASE_URL in the dashboard. It must be spooky-planner-db's Internal Database URL."; never set `ALLOW_LOCAL_DATABASE_URL`; no `preDeployCommand` (free plan)
    - Tested in 3.4 (`tests/startup-health.test.js` cases 8 to 13)
    - _Bug_Condition: isBugCondition(input) where healthBlind (health check path requested while the database is unreachable)_
    - _Expected_Behavior: status = 503 AND code = 'DATABASE_UNAVAILABLE' AND elapsedMs <= 3000 AND no credentials in the body (Property 1)_
    - _Preservation: /api/health JSON and status unchanged while the database is reachable (3.11)_
    - _Requirements: 1.12, 2.21, 3.11_

  - [x] 3.4 Update the render-config test and add `tests/startup-health.test.js`
    - `tests/render-config.test.js`: add `ALLOW_LOCAL_DATABASE_URL=true` to the production server it starts on `127.0.0.1` (TLS front), keep its other assertions, and assert `healthCheckPath: /api/ready` and that `render.yaml` contains no `ALLOW_LOCAL_DATABASE_URL`
    - `tests/production-hardening.test.js`: add `ALLOW_LOCAL_DATABASE_URL=true` only to the port 3946 production server that uses the local database; assertions unchanged
    - Create `tests/startup-health.test.js` (ports 3970 to 3979) with the design's cases:
      1. `checkDatabaseUrl`: unset, `''` and `'   '` → `DATABASE_URL_MISSING`; `'not a url'` → `DATABASE_URL_INVALID`; `postgresql:///spooky_planner` → `DATABASE_URL_NO_HOST`
      2. Local hosts `localhost`, `LOCALHOST`, `localhost.`, `127.0.0.1`, `[::1]` → `DATABASE_URL_LOCALHOST`; `dpg-abc123-a`, `db.example.com`, `127.0.0.2` → ok
      3. `ALLOW_LOCAL_DATABASE_URL=true`: a localhost URL is ok, a missing URL is still refused
      4. Property: 200 random user names and passwords (including `@`, `:` and percent-encoded characters) never appear in a `checkDatabaseUrl` message, and no message contains `://`
      5. Spawn production with `DATABASE_URL=''`: exit 1 within 5 s, stderr contains "DATABASE_URL is not set", zero accepted connections
      6. Spawn production with `postgresql://u:secretpw@localhost:5432/x`: exit 1, stderr contains "points at localhost", no `secretpw` in stdout or stderr, zero accepted connections
      7. Spawn production with `postgresql://u:secretpw@db.invalid:5432/x`: URL check passes, connection test fails, exit 1, zero accepted connections, log contains `Database: db.invalid/x` and no `secretpw`
      8. Spawn development with `postgres://nobody:none@127.0.0.1:1/none`: listens; `/api/health` 200 unchanged; `/api/ready` 503 with `code: 'DATABASE_UNAVAILABLE'`, `database: 'unavailable'`, `Cache-Control: no-store`, body without `nobody`, `none@`, `postgres://` or `ECONNREFUSED`
      9. Spawn development against the real `.env` database: `/api/ready` 200 with `{ success: true, status: 'ready', database: 'ok' }`
      10. Database goes away after a good start: production with `ALLOW_LOCAL_DATABASE_URL=true` through a TCP proxy to the real database; `/api/ready` 200; close the proxy and destroy its sockets; `/api/ready` 503 within 3 s and the server still runs; restart the proxy on the same port; `/api/ready` 200 again
      11. Timeout edge case: a proxy that accepts but never answers; `/api/ready` returns 503 in under 3 s
      12. `/api/ready` is not rate limited: with `RATE_LIMIT_MAX=2`, 10 calls never return 429
      13. Config: `render.yaml` has `healthCheckPath: /api/ready` and no `ALLOW_LOCAL_DATABASE_URL`; `DEPLOY.md` mentions `Internal Database URL`, `NODE_ENV`, `db:migrate`, `Deploy latest commit`, `/api/health` and `/api/ready` (passes once 3.16 is done)
    - Property (non-production starts): random `DATABASE_URL` values with `NODE_ENV` in {unset, `development`, `test`} never make the pure start decision stop startup (Property 2)
    - Run `node --test tests/startup-health.test.js tests/render-config.test.js tests/production-hardening.test.js` and report results or the minimal fix proposed
    - _Bug_Condition: isBugCondition(input) where servesWhileBroken or healthBlind_
    - _Expected_Behavior: expectedBehavior(result) for misconfiguredProd and healthBlind (Property 1)_
    - _Preservation: production exit, development start and /api/health envelope unchanged (Property 2)_
    - _Requirements: 1.11, 1.12, 1.13, 2.20, 2.21, 2.22, 3.2, 3.11, 3.12, 3.13_

  - [x] 3.5 Load env files by `__dirname` and log the database target
    - Create `backend/config/env.js` with `loadEnv()`: load `path.join(__dirname, '..', '..', '.env')` then `path.join(__dirname, '.env')`, no override, module-level run-once guard, return the absolute paths that existed (never values)
    - Call `require('./config/env').loadEnv()` as the first statement of `backend/server.js`; call `require('../config/env').loadEnv()` as the first statement of `backend/db/connection.js` (before `new Pool`), `init.js`, `testConnection.js`, `migrate-full-state-names.js`, `migrate-unique-application.js`
    - `testConnection()` logs `Database: <describeTarget()>` and TLS mode (`off`, `require`, `verify`) before the query, then success or failure; on failure add "Check DATABASE_URL. Env files loaded: <paths or none>."
    - After a successful connection test in `startServer()`, check the schema (`majors` column, `college_checklist_items` table, no `acceptance_rate`) and log "Database schema is out of date. Run npm run db:migrate." when needed; production exit stays tied to the URL check and the connection test only
    - Tests in `tests/db-connection-fix.test.js` (at least 5, with edge cases): absolute paths and same files from cwd root, `backend/`, temp; no override of a pre-set `DATABASE_URL`; `connection.js` required after `process.chdir(os.tmpdir())` gives `localhost/spooky_planner`; neither file present returns `[]` without throwing; spawned development server with an unreachable URL logs `Database: 127.0.0.1/x` and "failed" without the password; spawn from `backend/` logs "successful"
    - Run the tests and report results or the minimal fix proposed
    - _Bug_Condition: isBugCondition(input) where cwdDependent, or the target is not logged on failure_
    - _Expected_Behavior: resolveEnv'(cwd = root) = resolveEnv'(cwd = backend), loaded before the pool; startup log shows host/database and result (Property 1)_
    - _Preservation: pre-set process.env wins; local non-TLS unchanged; production exit unchanged (Property 2)_
    - _Requirements: 1.2, 1.3, 1.5, 2.2, 2.3, 2.4, 3.1, 3.2_

  - [x] 3.6 Return 503 `DATABASE_UNAVAILABLE` with a credential-free message
    - Create `backend/db/errors.js` with `isConnectionError(err)` (codes `ECONNREFUSED`, `ENOTFOUND`, `EAI_AGAIN`, `ETIMEDOUT`, `ECONNRESET`, `EHOSTUNREACH`, `ENETUNREACH`, `57P01`, `57P03`, `3D000`, `28P01`, `28000`; AggregateError whose inner errors all match; pg connect-timeout and "Connection terminated" messages), `class DatabaseUnavailableError` (status 503, code `DATABASE_UNAVAILABLE`, message "The database is unavailable right now", original on `cause`), `wrapError(error, prefix)`, and `sendError(res, error, fallbackStatus, fallbackCode)`
    - Wrap the exported `query` in `connection.js` and add `connect()` so connection failures become `DatabaseUnavailableError`; `deleteCollege` uses `connect()`
    - `studentController.js`: log the full error server-side; remove `describeError` from the client message path
    - Use `wrapError` in every controller catch block and `sendError` in every route file, keeping current statuses and codes for other errors
    - Frontend: confirm `saveErrorMessage()` produces "Could not add college: The database is unavailable right now. Your details are still here, so you can try again." and the form keeps its data, including majors chips
    - Tests in `tests/db-unavailable.test.js` (at least 5, with edge cases): `isConnectionError` true for `ECONNREFUSED`, `ENOTFOUND`, `57P03`, `28P01`, AggregateError of two `ECONNREFUSED`; false for `23505`, `22P02`, a validation error; spawned development server with an unreachable URL returns 503 on `POST /api/students` without `secretpw`, `postgresql://`, `ECONNREFUSED`; `GET /api/colleges?studentId=<uuid>` and `POST /api/colleges/<uuid>/checklist` return 503; `/api/health` 200 and `/api/nope` 404 envelope without a database; jsdom 503 save keeps name, state, deadline and majors chips and shows the message above
    - Run the tests and report results or the minimal fix proposed
    - _Bug_Condition: isBugCondition(input) where rawDriverError (a database request while the database is unreachable)_
    - _Expected_Behavior: status 503, code DATABASE_UNAVAILABLE, no password, user, URL or ECONNREFUSED in the body; form data kept (Property 1)_
    - _Preservation: other errors keep their status and code, e.g. 409 DUPLICATE_COLLEGE; form data kept on any failure (Property 2)_
    - _Requirements: 1.1, 2.1, 2.5, 3.7, 3.9, 3.11_

  - [x] 3.7 Back up the database, then add the migration and `npm run db:migrate`
    - **Back up first**: before running any migration, run `pg_dump` of the local `spooky_planner` database to a file outside the repo (for example the OS temp folder), confirm the file is non-empty, and tell the user its path. Ask the user before running the migration against any database other than local
    - Update `backend/db/schema.sql` for fresh databases: `majors TEXT[] NOT NULL DEFAULT '{}'` on `colleges`, no `acceptance_rate`, new `college_checklist_items` table (`college_id UUID NOT NULL REFERENCES colleges(id) ON DELETE CASCADE`, `text VARCHAR(200) NOT NULL CHECK (btrim(text) <> '')`, `done BOOLEAN NOT NULL DEFAULT false`, timestamps) and `idx_checklist_college_id`
    - Create `backend/db/migrate-majors-checklist.js` following `migrate-unique-application.js`: `loadEnv()`, print `describeTarget()`, `--report` mode that changes nothing; save `id, name, acceptance_rate` of rows with a rate to a JSON backup in the OS temp folder; in one transaction add `majors`, create the checklist table and index (`IF NOT EXISTS`), drop `acceptance_rate` (`IF EXISTS`), compare college row counts and roll back on mismatch; safe to run again
    - Add `"db:migrate": "node backend/db/migrate-majors-checklist.js"` to `package.json`
    - Tests in `tests/migrate-majors-checklist.test.js` using a throwaway schema `test_migrate_<random>` via `options=-c search_path=...` (at least 5, with edge cases): old tables with three colleges (one with a rate) migrate with `acceptance_rate` gone, `majors` `{}` on every row, row count and other columns unchanged; checklist table has the foreign key with `ON DELETE CASCADE`; second run succeeds and changes nothing; `--report` changes nothing; backup JSON holds the dropped rate; schema dropped in `after()`
    - Run the tests, then run `npm run db:migrate` on the local database after the backup, and report results
    - _Bug_Condition: n/a (schema support for requested changes)_
    - _Expected_Behavior: acceptance_rate dropped without losing other data; majors and checklist storage exist (Property 6, Property 4)_
    - _Preservation: existing colleges remain with empty majors and checklist; delete removes items (3.8, 3.10)_
    - _Requirements: 2.6, 2.9, 2.12, 2.17, 3.8, 3.10_

  - [x] 3.8 Majors chip style confirmed with the user
    - Settled: majors chips look like the existing parchment buttons (same parchment colors, pixel font and button borders). 3.12 applies this style
    - Also settled in the design: max 20 majors, 100 characters each, case-insensitive dedupe; majors read-only in the detail view; checklist below the status buttons; tombstone keeps the existing submitted checkmark
    - No open UI questions remain; nothing in this task blocks other tasks
    - _Requirements: 2.9_

  - [x] 3.9 Backend majors
    - Create `backend/utils/majors.js` with `MAX_MAJORS = 20`, `MAX_MAJOR_LENGTH = 100` and `normalizeMajors(value)`: `undefined`/`null` → `[]`; non-array or non-string entry → "Majors must be a list of text"; trim, drop empty, dedupe case-insensitively (`toLocaleLowerCase('en-US')`) keeping the first spelling and order; then an entry over 100 characters → "Each major must be 100 characters or fewer"; more than 20 entries → "You can add up to 20 majors" (limits checked after dedupe)
    - `collegeController.js`: `COLLEGE_COLUMNS = 'id, student_id, name, state, location, majors, scorecard_id, created_at'` in every `SELECT` and `RETURNING`; `addCollege` stores `normalizeMajors(majors)`; `PATCH` ignores `majors` (read-only in the detail view)
    - `routes/colleges.js`: `POST` reads `studentId, name, state, location, majors, scorecardId`; majors validation errors return 400 `ADD_ERROR`
    - Tests in `tests/majors.test.js` (backend part, at least 5 with edge cases): `[' Biology ', 'biology', 'BIOLOGY', 'Chemistry']` → `['Biology', 'Chemistry']`; `undefined`, `[]`, `['', '   ']` → `[]`; `'Biology'` and `[1]` throw; 21 distinct entries and a 101-character entry throw while exactly 20 and 100 pass, and 25 entries that dedupe to 20 pass; live on port 3924 `POST` with majors returns and `GET` reloads the normalized array, a college without `majors` returns `[]`, and 21 majors → 400 `ADD_ERROR` with no college saved
    - **Property 3: Majors** - random string lists satisfy the normalization rules (seeded loop, 200 cases)
    - Run the tests and report results or the minimal fix proposed
    - _Expected_Behavior: saved majors equal the trimmed, non-empty, case-insensitively deduped input in order (Property 3)_
    - _Preservation: duplicate rejection, state normalization and deadlines unchanged (Property 2)_
    - _Requirements: 2.9, 2.10, 3.6, 3.7, 3.10_

  - [x] 3.10 Checklist CRUD API
    - Create `backend/controllers/checklistController.js` and `backend/routes/checklist.js` (`express.Router({ mergeParams: true })`), mounted at `/api/colleges/:collegeId/checklist` in `server.js` before `/api/colleges`
    - `GET` (200, ordered by `created_at, id`), `POST { text }` (201; 400 `CHECKLIST_TEXT_REQUIRED` "Enter text for the checklist item.", 400 `CHECKLIST_TEXT_TOO_LONG` over 200, 400 `CHECKLIST_LIMIT` over 50 items), `PATCH /:itemId { done }` (200; 400 `INVALID_DONE`), `DELETE /:itemId` (200, deleted item); 400 `INVALID_ID` for non-UUIDs, 404 `COLLEGE_NOT_FOUND`, 404 `CHECKLIST_ITEM_NOT_FOUND` (including items of another college); every query filters by both `college_id` and `id`; all routes use `sendError`
    - `deleteCollege` also deletes the college's checklist items in its transaction
    - Tests in `tests/checklist.test.js` (API part, live on port 3925, at least 5 with edge cases): POST then GET shows `done: false`, PATCH `true` then `false` round trips; `''`, `'   '`, missing `text` → 400 with nothing stored, 201 characters → 400, exactly 200 → 201; college A's item cannot be patched or deleted through college B's path and B's list stays empty; invalid UUIDs → 400, unknown college → 404, `done: "yes"` → 400; deleting the college leaves 0 items
    - **Property 4: Checklist** - a random sequence of 30 add, toggle and remove operations over two colleges matches an in-memory model after each step and after a reload
    - Run the tests and report results or the minimal fix proposed
    - _Expected_Behavior: per-college persistence and isolation, empty text rejected (Property 4)_
    - _Preservation: delete still removes the college and its application (3.8)_
    - _Requirements: 2.12, 2.13, 2.14, 3.8_

  - [x] 3.11 Remove acceptance rate from the backend
    - `lookupController.js`: remove `latest.admissions.admission_rate` from `fields` and `acceptanceRate` from `formatCollege`
    - `collegeController.js`: never read `acceptanceRate` or `acceptance_rate`; drop `acceptance_rate` from `UPDATE`
    - Tests in `tests/acceptance-rate-removal.test.js` (backend part, at least 5 with edge cases across 3.11 and 3.15): static scan of `backend/` (except the migration and its test) finds no `acceptance` or `admission_rate`; `formatCollege` has no `acceptanceRate` and `fields` has no admission rate; live on port 3926 `POST` with `acceptanceRate: 42` and `acceptance_rate: 'abc'` succeeds as if absent and the response and `GET` have no rate key; `PATCH` with only `acceptanceRate` changes nothing and returns no rate
    - **Property 6: Acceptance rate** - random college bodies with and without rate fields produce identical responses apart from ids and timestamps
    - Run the tests and report results or the minimal fix proposed
    - _Expected_Behavior: no rate stored or returned (Property 6)_
    - _Preservation: lookup still autofills name, city and state (3.4)_
    - _Requirements: 2.16, 2.18, 3.4_

  - [x] 3.12 Majors chips in the Add College form and read-only majors in the detail view
    - Style chips like the existing parchment buttons (confirmed in 3.8)
    - `frontend/index.html`: after State add label "Intended majors", `#college-majors-input` (no `maxlength`), `#college-majors-add` ("Add"), `#college-majors-list` (`role="list"`), `#college-majors-message` (`role="status"`), hint "Press Enter or Add after each major. Up to 20."; in the detail dialog add `<dt>Majors</dt><dd id="detail-majors">`
    - Create `frontend/js/ui/majors.js` with `normalizeMajor`, `addMajor`, `initMajorsInput`, `getMajors`, `clearMajors` (same rules as the backend; over 100 characters shows "Each major must be 100 characters or fewer." and a 21st major shows "You can add up to 20 majors.", both keeping the text in the input; Enter calls `preventDefault()` so it never submits; chips use `textContent`; remove button `aria-label="Remove <major>"`; removing a chip clears the limit message)
    - `form.js`: `getFormData()` adds `majors` and includes text still typed in the input (a limit violation stops the submit and shows the majors message); `resetForm()` clears chips only after a successful save
    - `modal.js`: show majors joined with ", ", or "None added" when empty; `app.js` sends `majors: data.majors`
    - `style.css`: chip styles matching the existing parchment buttons (parchment colors, pixel font, button borders), as confirmed in 3.8
    - Tests in `tests/majors.test.js` (frontend part, at least 5 with edge cases): Enter adds a chip without submitting; Add button adds a chip; empty and case-insensitive duplicate entries add nothing; with 20 chips the 21st shows the limit message and keeps the text; a 101-character major shows the length message and adds nothing; remove removes only that chip; detail view shows "Biology, Chemistry" and "None added"; `<b>` in a major renders as text; frontend and backend normalizers give the same output or the same error for random lists (Property 3)
    - Run the tests and report results or the minimal fix proposed
    - _Expected_Behavior: majors shown as removable chips, saved, and shown read-only in the detail view (Property 3)_
    - _Preservation: failed save keeps chips and other form data (3.9)_
    - _Requirements: 2.9, 2.10, 2.11, 3.9_

  - [x] 3.13 Checklist UI in the detail view
    - `index.html`: "Supplemental checklist" section directly below the status buttons with `#detail-checklist-items`, `#detail-checklist-form`, `#detail-checklist-input`, Add button, `#detail-checklist-message` (`role="status"`); nothing added to the Add College form
    - `client.js`: `getChecklist`, `addChecklistItem`, `updateChecklistItem`, `deleteChecklistItem`
    - `modal.js`: handlers `onChecklistLoad`, `onChecklistAdd`, `onChecklistToggle`, `onChecklistRemove`; "Loading checklist..." on open and render only if the same college is still shown; empty text shows "Enter text for the checklist item." with no request; on add success append and clear input, on failure keep the text and show the error; disable the checkbox while saving and restore it on failure; remove the row only after the server confirms; item text via `textContent`, each checkbox labelled
    - `app.js`: wire handlers to the client functions; `style.css`: checklist row styles with the existing parchment colors, pixel font and button borders
    - Tests in `tests/checklist.test.js` (jsdom part, at least 5 with edge cases): the checklist section comes directly after the status buttons in document order; loads and renders items; add clears the input; empty text shows the message without a request; failed toggle restores the checkbox; a late response for a previously opened college does not render into the current one; the Add College form has no checklist elements; item text with HTML renders as text
    - Run the tests and report results or the minimal fix proposed
    - _Expected_Behavior: checklist managed only in the detail view, below the status buttons, and persisted per college (Property 4)_
    - _Preservation: status buttons and deadline update in the detail view unchanged (3.5)_
    - _Requirements: 2.12, 2.13, 2.14, 3.5_

  - [x] 3.14 Tombstone shows only the college name and the submitted checkmark
    - `frontend/js/ui/tombstone.js`: keep only the name as text, plus the decorative fog and the existing submitted checkmark; remove any progress message; add a comment stating the rule (name plus submitted checkmark only) so majors and checklist data never reach the card
    - Extend `tests/tombstone.test.js` (at least 5 with edge cases): a college with majors, checklist data and a legacy `acceptance_rate` shows only the name; blank and whitespace names show "Unnamed college"; `<img src=x>` in a name renders as text with no `img` element; a submitted college shows the name plus the checkmark and no other text; an unsubmitted college has no checkmark
    - **Property 5: Tombstone** - 200 random records give `textContent === getTombstoneName(record)`, with the checkmark only when submitted
    - Run the tests and report results or the minimal fix proposed
    - _Expected_Behavior: tombstone text equals the trimmed name or "Unnamed college"; the only other element is the submitted checkmark (Property 5)_
    - _Preservation: existing tombstone tests pass_
    - _Requirements: 2.15_

  - [x] 3.15 Remove acceptance rate from the frontend and tests
    - `index.html`: remove the rate field from the Add College form and the rate `dt/dd` from the detail dialog
    - `form.js`: remove `acceptanceRate` from `IDS`, `MESSAGES.RATE_RANGE`, `autoFillForm`, `completeMissingInfo`, `getFormData`, `validateFormData`
    - `missing-info.js`: remove the `acceptanceRate` attribute and `MISSING_MESSAGES.RATE` (dialog covers location and state only)
    - `modal.js`: remove `formatAcceptanceRate` and its display; `client.js`: update doc comments; `style.css`: remove `#college-acceptance-rate` and `#detail-acceptance-rate` selectors
    - Update existing tests that reference acceptance rate (for example `form.test.js`, `missing-info.test.js`, `modal.test.js`, `college-lookup.test.js`, `add-college.test.js`, `e2e-flow.test.js`) to drop rate fields without weakening other assertions
    - Tests in `tests/acceptance-rate-removal.test.js` (frontend part): static scan of `frontend/` finds no `acceptance` or `admission_rate`; jsdom form, missing-info dialog and detail view have no rate input or label; `getFormData()` has no `acceptanceRate`; lookup autofill still fills name, location and state
    - Run the tests and report results or the minimal fix proposed
    - _Expected_Behavior: no form field, prompt or detail view shows a rate (Property 6)_
    - _Preservation: lookup autofill of name, city and state; missing-info for location and state (3.4)_
    - _Requirements: 2.16, 3.4, 3.12_

  - [x] 3.16 Update DEPLOY.md and `.env.example` with the Render manual steps
    - `DEPLOY.md` Section 2 Option B: health check path `/api/ready`
    - Section 3 table: `DATABASE_URL` note "Must be the Internal Database URL of `spooky-planner-db`. In production the server refuses to start when it is unset or points at `localhost`, `127.0.0.1` or `::1`."; add `ALLOW_LOCAL_DATABASE_URL` as "(never set on Render; tests only)"
    - Section 4: run `npm run db:init` and then `npm run db:migrate`
    - Section 5: check `/api/health` (200, `"status": "Server is running"`, `"environment": "production"`) and `/api/ready` (200, `"database": "ok"`); explain that a deploy that exits at start shows the reason as the last log line
    - Smoke test: replace "location and acceptance rate" with "location and state"; add "add two majors, reload, open the detail view and see both majors" and "add a checklist item below the status buttons, check it, reload, and see it still checked"
    - New section "Fix the ECONNREFUSED error on Render (manual steps)", marked as user steps that need the user's Render account and that the agent does not perform:
      1. Open `spooky-planner-db`, then Info or Connect, and find the Internal Database URL. Do not paste it into chat, issues or commits
      2. Open the web service `spooky-college-planner`, then Environment, and check the `DATABASE_URL` host: it must be Render's internal hostname for the database, not `localhost`, `127.0.0.1` or `::1`. For a Blueprint service, `DATABASE_URL` must show as linked to `spooky-planner-db`; remove any manual override and run Blueprint sync. For a hand-made service, set `DATABASE_URL` to the Internal Database URL
      3. On the same page, confirm `NODE_ENV=production` and `DATABASE_SSL=false`
      4. Settings: confirm Health Check Path is `/api/ready` (set by hand for a hand-made service)
      5. Run `npm run db:migrate` (after `npm run db:init` on a new database): Pre-Deploy Command or Shell on a paid instance type; on the free plan, from the user's machine with the External Database URL and `DATABASE_SSL=true` using the PowerShell block from design section D, removing the variables afterwards. Run it before or as part of the redeploy, because the new code reads the `majors` column
      6. Manual Deploy, then "Deploy latest commit"; in Events check the deployed commit matches `git log -1 --format=%h`
      7. In Logs, expect `Database: <internal host>/spooky_planner` and "Database connection successful"; on "DATABASE_URL is not set" or "DATABASE_URL points at localhost", go back to step 2
      8. Open `https://<your-service>.onrender.com/api/health` (200, `"environment": "production"`) and `/api/ready` (200, `"database": "ok"`), then add a college on the site
    - New section "Local development against the Render database": External URL in root `.env` with `DATABASE_SSL=true`; switch back by restoring the localhost URL
    - `backend/config/.env.example`: comments for both setups (local `DATABASE_SSL=false`; Render External URL `DATABASE_SSL=true`), a note that production refuses a local `DATABASE_URL`, and `ALLOW_LOCAL_DATABASE_URL` documented as tests only (commented out)
    - Do not perform any Render-account step; they are manual steps for the user
    - Extend `tests/env-config.test.js` (at least 5 with edge cases): `DEPLOY.md` lists the manual steps including the Environment-tab host check, `NODE_ENV=production`, `/api/ready`, `db:migrate`, `DATABASE_SSL=true` and "Deploy latest commit"; the smoke test has no acceptance rate; `.env.example` documents both setups, comments out `ALLOW_LOCAL_DATABASE_URL` and holds no real password; `package.json` has `db:migrate`
    - Run the tests (including `tests/startup-health.test.js` case 13) and report results or the minimal fix proposed
    - _Expected_Behavior: documented, verified path to the Render database (Property 1)_
    - _Preservation: local non-TLS development keeps working (3.1)_
    - _Requirements: 2.6, 2.7, 2.8, 3.1_

  - [x] 3.17 Update root documentation and steering
    - Root `requirements.md`: detail view lists location, state, majors, deadline and checklist; lookup fills location and state; add a section for majors chips (20 majors, 100 characters, case-insensitive dedupe) and the supplemental checklist below the status buttons; tombstones show only the name and the submitted checkmark; no acceptance rate
    - Root `design.md`: components, checklist endpoints, `/api/ready` and majors on `POST /api/colleges`, lookup fields, schema (`majors TEXT[]`, `college_checklist_items`, no `acceptance_rate`), index, env loading by absolute path and the production startup checks, migration step, `DATABASE_UNAVAILABLE` error code
    - Root `tasks.md`: new section for this spec; strike acceptance rate from earlier acceptance criteria with a note
    - `.kiro/steering/tech-stack.md`: Scorecard used for location and state; schema focus adds majors and checklist items
    - Verify with a scan that none of these files still describes acceptance rate as a current feature
    - _Requirements: 2.19_

  - [x] 3.18 Verify bug condition exploration test now passes
    - **Property 1: Expected Behavior** - Misconfigured deploys fail visibly and database outages are reported safely
    - **IMPORTANT**: Re-run the SAME test from task 1 - do NOT write a new test
    - The test from task 1 encodes the expected behavior
    - When this test passes, it confirms the expected behavior is satisfied
    - Run `node --test tests/db-bug-condition.test.js`
    - **EXPECTED OUTCOME**: Test PASSES (confirms bug is fixed)
    - _Requirements: 2.1, 2.2, 2.3, 2.4, 2.5, 2.20, 2.21, 2.22_

  - [x] 3.19 Verify preservation tests still pass
    - **Property 2: Preservation** - Non-buggy starts and requests are unchanged
    - **IMPORTANT**: Re-run the SAME tests from task 2 - do NOT write new tests
    - Run `node --test tests/db-preservation.test.js` and the existing suites recorded in task 2
    - **EXPECTED OUTCOME**: Tests PASS (confirms no regressions)
    - Confirm all tests still pass after fix (no regressions)
    - _Requirements: 3.1, 3.2, 3.3, 3.4, 3.5, 3.6, 3.7, 3.8, 3.9, 3.10, 3.11, 3.12, 3.13_

- [-] 4. Checkpoint - Ensure all tests pass
  - Run the full suite with `npm test` (and `E2E_LIVE=1` for `e2e-flow` against the local server on port 3927)
  - Run the integration flows from the design: add a college with two majors and a deadline, reload, open the detail view, check the checklist sits below the status buttons, add two checklist items, check one, reload, verify, delete the college, verify items are gone; production start through a local proxy logs the URL check, `Database: 127.0.0.1/spooky_planner`, "connection successful" and "Server running" in that order, and `/api/ready` is 200 on the first accepted request
  - Compare the student row count with the count recorded in task 2; they must be equal (tests clean up their students)
  - Report to the user: pass/fail per feature with case counts, any failure with the minimal fix proposed, the backup file paths from 3.7, the Render manual steps still pending in `DEPLOY.md` (including the `DATABASE_URL` host check in the Environment tab), and confirmation that the majors chips use the parchment-button style settled in 3.8
  - Ensure all tests pass, ask the user if questions arise.

## Notes

- No open UI questions remain. The user confirmed that majors chips look like the existing parchment buttons (3.8, applied in 3.12), so no task waits on user input.
- Non-blocking: the user checks the `DATABASE_URL` host in the Render Environment tab as part of the manual steps in `DEPLOY.md` (3.16, step 2). Implementation does not wait for it.
- Always back up before migrating (3.7). Run the migration before starting the new code on an existing database.
- Render-account steps are manual steps for the user, documented in `DEPLOY.md` (3.16). The agent does not perform them.
- `ALLOW_LOCAL_DATABASE_URL` is test-only. It must never appear in `render.yaml`; `tests/render-config.test.js` and `tests/startup-health.test.js` enforce that.
- Live test ports: 3924 majors, 3925 checklist, 3926 acceptance rate removal, 3927 integration, 3970 to 3979 startup and readiness; pick and check a free port for the exploration test.

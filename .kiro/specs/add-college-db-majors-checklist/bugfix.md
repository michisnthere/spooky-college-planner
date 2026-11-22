# Bugfix Requirements Document

## Introduction

Adding a college fails with: "Could not add college: Failed to create student: connect ECONNREFUSED ::1:5432; connect ECONNREFUSED 127.0.0.1:5432. Your details are still here, so you can try again." The error persists after the user restarts the backend with `npm start` from `backend/`.

The user opens the app on the Render (`*.onrender.com`) site, and the Render web service has `NODE_ENV=production`. The error is confirmed to come from the Render deployment. ECONNREFUSED to `::1:5432` and `127.0.0.1:5432` means the Render service's DATABASE_URL is either missing, so `pg` falls back to `localhost:5432`, or points at `localhost` (for example copied from the local `.env`). In both cases it is not the Internal Database URL of the Render PostgreSQL database `spooky-planner-db`. The user did not report the DATABASE_URL host.

`backend/server.js` calls `app.listen` first and runs `testConnection()` afterwards, and exits with code 1 only when that test fails in production. With `NODE_ENV=production` the process should therefore exit at startup. The user still sees the error, which means at least one of the following is true:

- (a) the deployed commit predates the exit-on-failure change;
- (b) Render briefly routes requests to the instance during the listen-then-exit crash and restart loop;
- (c) the database becomes unreachable after a successful start, and nothing detects it, because `/api/health` does not touch the database.

Root cause: Render's DATABASE_URL is not wired to `spooky-planner-db`, combined with one of (a), (b), or (c). Loading `./.env` relative to the current working directory is still a real defect (clause 1.3), but it does not cause this error.

This spec fixes the connection failure and makes misconfigured deploys fail visibly. It also lets the app run against the Render-hosted PostgreSQL database while keeping local development working. It bundles the changes the user requested to the Add College flow: multiple majors per college (up to 20, 100 characters each), a supplemental checklist per college shown below the status buttons in the detail view, a tombstone that shows only the college name and the existing submitted checkmark, and removal of acceptance rate from the whole app.

Steps that need the user's Render account are manual steps for the user: setting DATABASE_URL on the web service from `spooky-planner-db`'s Internal Database URL (through the Blueprint or the dashboard), redeploying the latest commit, and running the migration against the Render database.

## Bug Analysis

### Current Behavior (Defect)

1.1 WHEN the user submits the Add College form and the server cannot reach PostgreSQL THEN the system fails at student creation and shows "Failed to create student: connect ECONNREFUSED ::1:5432; connect ECONNREFUSED 127.0.0.1:5432"

1.2 WHEN the user restarts the backend with `npm start` from `backend/` THEN the system still shows the ECONNREFUSED error on Add College, because the app the user opens is served by the Render deployment, not the local server

1.3 WHEN the server is started from a working directory other than the project root THEN the system resolves `./.env` against that directory, so which database settings it loads depends on where it was started (a real defect, but not the cause of the reported error)

1.4 WHEN the Render web service runs with DATABASE_URL missing or pointing at `localhost` instead of the `spooky-planner-db` Internal Database URL THEN the system connects to localhost:5432, where no PostgreSQL is listening, and every database request on the Render site fails with ECONNREFUSED (confirmed root cause)

1.5 WHEN the server starts and the database connection test fails outside production THEN the system keeps running and only logs the failure, so the user does not learn which database host was tried until a request fails

1.6 WHEN the user wants the database hosted on Render instead of their PC THEN the system has no documented, verified path for pointing local and deployed servers at the Render database and creating the schema there

1.7 WHEN the user adds a college THEN the system offers no way to record the majors the student is interested in

1.8 WHEN the user wants to track supplemental application items for a college THEN the system offers no per-college checklist

1.9 WHEN a college is shown as a tombstone THEN the system may show more than the college name and submitted checkmark (such as a progress message)

1.10 WHEN the user adds, looks up, completes missing info for, or views a college THEN the system asks for, autofills, stores, returns, or displays an acceptance rate, which the user no longer wants

1.11 WHEN the server starts in production THEN the system calls `app.listen` before testing the database, so a misconfigured instance can accept and fail requests before it exits

1.12 WHEN the database is unreachable (at startup or after a successful start) THEN `/api/health` still reports the service as healthy, because it does not check the database, so Render's health check does not catch the problem

1.13 WHEN the server starts in production with DATABASE_URL missing or pointing at `localhost`, `127.0.0.1`, or `::1` THEN the system accepts the setting and only fails later with ECONNREFUSED, without a message that names the misconfiguration

### Expected Behavior (Correct)

2.1 WHEN the user submits the Add College form and the configured database is reachable THEN the system SHALL create or reuse the student and save the college without a connection error

2.2 WHEN the user restarts the backend with `npm start` from `backend/` or from the project root THEN the system SHALL load the same database settings in both cases and connect to the configured database

2.3 WHEN the server loads environment files THEN the system SHALL resolve them relative to the project files, not the current working directory, and SHALL load them before the connection pool is created

2.4 WHEN the server starts THEN the system SHALL log the database host and database name it is using (never the password) and whether the connection succeeded, so the user can tell which server and database are in use

2.5 WHEN the database cannot be reached during a request THEN the system SHALL return an error that tells the user the database is unavailable, without exposing credentials, and SHALL keep the entered form data

2.6 WHEN the app is deployed with `render.yaml` THEN the system SHALL connect the web service to the Render PostgreSQL database `spooky-planner-db` through its Internal Database URL and SHALL create or migrate the schema (including the new majors and checklist storage and the acceptance rate removal) on that database

2.7 WHEN a developer runs the server locally against the Render database THEN the system SHALL connect using the Render external connection string with TLS enabled through DATABASE_SSL, as documented in DEPLOY.md and `backend/config/.env.example`

2.8 WHEN a step needs the user's Render account (setting the web service's DATABASE_URL from `spooky-planner-db`'s Internal Database URL through the Blueprint or dashboard, redeploying the latest commit, copying connection strings, running the migration against Render) THEN the documentation SHALL list it as a manual step for the user, and the agent SHALL NOT perform it

2.9 WHEN the user fills in the Add College form THEN the system SHALL provide a majors input in the form where the student types one major and presses Enter or an Add button, SHALL show each entered major as a removable chip, SHALL allow zero or more majors, and SHALL save the listed majors with that college when the form is submitted

2.10 WHEN majors are entered THEN the system SHALL trim each major, ignore empty entries, ignore case-insensitive duplicates within the same college, accept at most 20 majors per college and at most 100 characters per major, and SHALL reject a major beyond those limits with a clear message without saving it

2.11 WHEN the user opens a college's detail view THEN the system SHALL show its majors, and MAY also let the user add and remove majors there; the Add College form SHALL remain the required entry point for majors

2.12 WHEN the user opens a college's detail view THEN the system SHALL show its supplemental checklist below the status buttons and let the user add a free-text item, check or uncheck it to mark it done, and remove it; the checklist SHALL be managed only in the detail view and SHALL NOT appear in the Add College form

2.13 WHEN a checklist item is added with empty or whitespace-only text THEN the system SHALL reject it with a clear message and SHALL NOT save it

2.14 WHEN a checklist item is checked, unchecked, added, or removed THEN the system SHALL save the change for that college only, and SHALL show the saved state after a page reload

2.15 WHEN a college is shown as a tombstone THEN the system SHALL show the college name and keep the existing submitted checkmark, and SHALL show nothing else (no majors, checklist progress, or other message)

2.16 WHEN the user adds, looks up, completes missing info for, or views a college THEN the system SHALL NOT ask for, autofill, store, return, or display an acceptance rate

2.17 WHEN the database is migrated THEN the system SHALL drop the `acceptance_rate` column from `colleges` without losing any other college data

2.18 WHEN an API client sends `acceptanceRate` or `acceptance_rate` in a college request THEN the system SHALL ignore it and SHALL NOT include an acceptance rate in any response

2.19 WHEN the changes are complete THEN the root `requirements.md`, `design.md`, and `tasks.md`, `.kiro/steering/tech-stack.md`, and the tests SHALL reflect majors, the checklist, the name-only tombstone, and the removal of acceptance rate

2.20 WHEN the server starts in production THEN the system SHALL test the database connection before calling `app.listen`, and SHALL exit with a non-zero code without ever accepting requests if the test fails, so a misconfigured deploy fails Render's deploy instead of serving requests

2.21 WHEN `/api/health` (or a new readiness endpoint used as Render's health check) is requested and the database cannot be reached THEN the system SHALL report the database as unavailable with a non-success status, so Render's health check catches the problem, and SHALL NOT expose credentials in the response

2.22 WHEN the server starts in production with DATABASE_URL missing or pointing at `localhost`, `127.0.0.1`, or `::1` THEN the system SHALL refuse to start, SHALL log a clear message that names the problem (for example "DATABASE_URL is not set" or "DATABASE_URL points at localhost; set it to the Render database's Internal Database URL") without printing credentials, and SHALL exit with a non-zero code

### Unchanged Behavior (Regression Prevention)

3.1 WHEN the server runs locally with DATABASE_URL pointing to local PostgreSQL and DATABASE_SSL unset or false THEN the system SHALL CONTINUE TO connect without TLS

3.2 WHEN the server runs in production and the database connection fails at startup THEN the system SHALL CONTINUE TO exit so the host restarts it

3.3 WHEN a returning browser already has a student ID THEN the system SHALL CONTINUE TO reuse that student and SHALL NOT create a new student on each college add (note: the database holds 57 student rows; the design phase should check whether students are being recreated instead of reused)

3.4 WHEN the user looks up a college by name THEN the system SHALL CONTINUE TO autofill name, location (city), and state from the College Scorecard API

3.5 WHEN the user adds a college with a deadline THEN the system SHALL CONTINUE TO save the deadline, show days remaining, and allow the deadline to be updated

3.6 WHEN the user enters a state as a two-letter code or a full name THEN the system SHALL CONTINUE TO normalize and store the full state name

3.7 WHEN the user tries to add a college that the student already has THEN the system SHALL CONTINUE TO reject the duplicate application

3.8 WHEN the user deletes a college THEN the system SHALL CONTINUE TO remove it and its application, and SHALL also remove its majors and checklist items

3.9 WHEN a college add fails for any reason THEN the system SHALL CONTINUE TO keep the entered form data so the user can try again

3.10 WHEN existing colleges were saved before this change THEN the system SHALL CONTINUE TO show them, with an empty majors list and an empty checklist

3.11 WHEN `/api/health` is requested while the database is reachable, or an unknown `/api` path is requested THEN the system SHALL CONTINUE TO return the health JSON with a success status and the JSON 404 envelope respectively

3.12 WHEN the existing tests that do not involve acceptance rate run THEN the system SHALL CONTINUE TO pass them

3.13 WHEN the server runs outside production (including with a localhost DATABASE_URL) THEN the system SHALL CONTINUE TO start and listen even if the database connection test fails, logging the failure instead of exiting

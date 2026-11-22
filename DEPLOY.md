# Deploying to Render

One Render web service serves the API and the frontend. A Render PostgreSQL database stores the data. `render.yaml` describes both.

## Known limitation: no login

The app has no user accounts. Anyone who has a student UUID can read and change that student's data. The UUID is random and stays in the browser's localStorage, so it works like a secret link, but it is not real access control. Do not store anything sensitive. Adding login is a later task.

## Before you start

- A GitHub (or GitLab) account and a Render account.
- A College Scorecard API key from https://api.data.gov/signup/.
- Node 24 locally (`package.json` pins `24.x`, and Render reads that field).

## 1. Create the repository

1. Commit the project, including `package-lock.json` (it is no longer ignored) and `render.yaml`. `.env` files are ignored and must stay out of git.
2. Create an empty repository on GitHub and push the project to it.

## 2. Create the database and the service

Option A, Blueprint (uses `render.yaml`):

1. In the Render dashboard choose New, then Blueprint, and select the repository.
2. Render shows the web service `spooky-college-planner` and the database `spooky-planner-db`. Enter a value for `COLLEGE_SCORECARD_API_KEY` when asked (it is `sync: false`, so it is never stored in the file).
3. Apply the Blueprint.

Option B, by hand:

1. New, then PostgreSQL. Name `spooky-planner-db`, database `spooky_planner`, user `spooky`, plan Free.
2. New, then Web Service, pick the repository. Runtime Node, build command `npm ci`, start command `npm start`, health check path `/api/ready`, plan Free. `/api/ready` answers 200 only when the database responds, so Render does not route traffic to a deploy that cannot reach it.
3. Set the environment variables below.

## 3. Environment variables

| Variable | Value | Notes |
| --- | --- | --- |
| `NODE_ENV` | `production` | Turns on trust proxy, `upgrade-insecure-requests`, and exit-on-database-failure. |
| `DATABASE_URL` | Internal Database URL of `spooky-planner-db` | Must be the Internal Database URL of `spooky-planner-db`. In production the server refuses to start when it is unset or points at `localhost`, `127.0.0.1` or `::1`. The Blueprint wires this from the database; do not override it in the dashboard. |
| `DATABASE_SSL` | `false` | The internal URL needs no TLS. Use `true` with the External Database URL. |
| `COLLEGE_SCORECARD_API_KEY` | your key | Secret. Set in the dashboard. |
| `PORT` | (do not set) | Render provides it. The server listens on it and binds `0.0.0.0`. |
| `CORS_ORIGIN` | (leave unset) | The frontend is served by the same host. Set it only to allow another site to call the API. |
| `ALLOW_LOCAL_DATABASE_URL` | (never set on Render; tests only) | Lets automated tests start a production server against a local database. |
| `RATE_LIMIT_*` | (optional) | `RATE_LIMIT_MAX` (default 300), `RATE_LIMIT_LOOKUP_MAX` (60), `RATE_LIMIT_WINDOW_MS` (900000), `RATE_LIMIT_STUDENTS_MAX` (10), `RATE_LIMIT_STUDENTS_WINDOW_MS` (3600000). |

The full list is in `backend/config/.env.example`.

## 4. Create and migrate the tables (init.js, then the migration)

The free web service has no shell, so run `npm run db:init` and then `npm run db:migrate` from your own machine against the database's External Database URL. In PowerShell, from the project root:

```powershell
$env:DATABASE_URL = "<External Database URL from the Render dashboard>"
$env:DATABASE_SSL = "true"
npm run db:init
npm run db:migrate
Remove-Item Env:DATABASE_URL, Env:DATABASE_SSL
```

`npm run db:init` runs `node backend/db/init.js`. The script is safe to repeat: every statement uses `IF NOT EXISTS`. It creates `students`, `colleges`, `applications` and `college_checklist_items` with full state names (`VARCHAR(50)`) and the unique index on `applications.college_id`.

`npm run db:migrate` runs `node backend/db/migrate-majors-checklist.js`. It adds the `majors` column, creates the checklist table and drops the old `acceptance_rate` column in one transaction, after saving any dropped rates to a JSON backup in your temp folder. It is safe to run again. Add `-- --report` to see what it would change without changing anything. Run it before the new code serves traffic, because the new code reads the `majors` column.

On a paid instance type you can set the Pre-Deploy Command to `npm run db:migrate`, or run both commands from the service's Shell tab with `DATABASE_SSL` left at `false`.

Keep the External Database URL out of chat, issues and commits. It contains the password.

## 5. Check the deploy

1. Wait for the deploy to show Live. If the service exits at start, open the logs. In production the server checks `DATABASE_URL` and tests the database connection before it listens, and it exits with code 1 if either fails. The last log line names the reason, for example "DATABASE_URL is not set", "DATABASE_URL points at localhost (localhost)" or "Exiting: the database connection failed in production." The log shows the database host and name (`Database: <host>/<database>`) but never the user or password.
2. Open `https://<your-service>.onrender.com/api/health`. Expect status 200 and JSON with `"status": "Server is running"` and `"environment": "production"`. This check does not touch the database.
3. Open `https://<your-service>.onrender.com/api/ready`. Expect status 200 and JSON with `"database": "ok"`. A 503 with `"code": "DATABASE_UNAVAILABLE"` means the server is up but cannot reach the database; follow the next section.

## Fix the ECONNREFUSED error on Render (manual steps)

These are manual steps for you. They need your Render account, and the agent does not perform them. Follow them when adding a college fails with ECONNREFUSED or "The database is unavailable right now".

1. In the Render dashboard, open `spooky-planner-db`, then Info or Connect, and find the Internal Database URL. Do not paste it into chat, issues or commits.
2. Open the web service `spooky-college-planner`, then Environment, and check the `DATABASE_URL` host. It must be Render's internal hostname for the database, not `localhost`, `127.0.0.1` or `::1`. If the service came from the Blueprint, `DATABASE_URL` must show as linked to `spooky-planner-db`; remove any manual override and run Blueprint sync, which applies `fromDatabase`. If the service was made by hand, set `DATABASE_URL` to the Internal Database URL.
3. On the same page, confirm `NODE_ENV=production` and `DATABASE_SSL=false` (the internal URL needs no TLS).
4. Settings: confirm Health Check Path is `/api/ready`. The Blueprint sets it; a hand-made service needs the change by hand.
5. Create or update the schema with `npm run db:migrate` (after `npm run db:init` on a new database). On a paid instance type, set the Pre-Deploy Command to `npm run db:migrate`, or run it in the service's Shell tab. On the free plan, run it from your machine with the External Database URL and `DATABASE_SSL=true`:
   ```powershell
   $env:DATABASE_URL = "<External Database URL of spooky-planner-db>"
   $env:DATABASE_SSL = "true"
   npm run db:init
   npm run db:migrate
   Remove-Item Env:DATABASE_URL, Env:DATABASE_SSL
   ```
   Run the migration before or as part of the redeploy, because the new code reads the `majors` column.
6. Manual Deploy, then "Deploy latest commit". In Events, check that the deployed commit matches `git log -1 --format=%h` on your machine.
7. In Logs, expect `Database: <internal host>/spooky_planner` and "Database connection successful". If you see "DATABASE_URL is not set" or "DATABASE_URL points at localhost", go back to step 2.
8. Open `https://<your-service>.onrender.com/api/health` (expect 200 and `"environment": "production"`) and `/api/ready` (expect 200 and `"database": "ok"`). Then add a college on the site.

## Local development against the Render database

To run the server on your machine against the Render database, put the External Database URL of `spooky-planner-db` in the root `.env` and turn on TLS:

```
DATABASE_URL=<External Database URL of spooky-planner-db>
DATABASE_SSL=true
NODE_ENV=development
```

Start the server with `npm run dev` and check that the log shows `Database: <external host>/spooky_planner` and "Database connection successful". To switch back, restore the localhost URL (`postgresql://user:<password>@localhost:5432/spooky_planner`) and set `DATABASE_SSL=false`. The `.env` file is ignored by git; keep the External Database URL out of commits.

## 6. Post-deploy smoke test

- [ ] `/` loads the graveyard with no errors in the browser console.
- [ ] `/deadlines.html` loads.
- [ ] `/api/nope` returns JSON `{"success":false,"error":"Route not found","code":"NOT_FOUND"}`, not a web page.
- [ ] Add a college by typing a name. The lookup fills in location and state.
- [ ] Add two majors, reload, open the detail view and see both majors.
- [ ] Add a checklist item below the status buttons, check it, reload, and see it still checked.
- [ ] Refresh the page. The tombstone is still there.
- [ ] Set a deadline on the college and reload the deadline page.
- [ ] Delete the test college.
- [ ] Response headers include `content-security-policy`, `x-content-type-options` and `strict-transport-security`.

## Notes

- The free database may expire (Render deletes free PostgreSQL instances after a fixed period unless you upgrade). Check the dashboard for the expiry date, and move to a paid plan or export the data before then.
- The free web service sleeps after a period without traffic. The first request after a sleep takes a while.
- Rate limits are counted in memory per instance, so they reset on every restart. That is enough for one instance.
- Content security policy: the pages load only their own scripts and styles. If you point `SPOOKY_API_BASE_URL` at another host, add that host to `connect-src` in `backend/middleware/security.js`.

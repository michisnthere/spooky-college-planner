# Deploying: frontend on Vercel, API and database on Render

Vercel hosts the static frontend (`frontend/`). One Render web service runs the API, and a Render PostgreSQL database stores the data. `render.yaml` describes the Render side and `frontend/vercel.json` the Vercel side.

The browser only talks to the Vercel domain. Vercel serves the pages and forwards every `/api/*` request to the Render API, adding the header `x-origin-secret`. The API answers 403 to `/api` requests without the right secret, so it only serves requests that came through Vercel. `/api/health` and `/api/ready` stay open for Render's health check. The Render service serves no pages: `/` on the `onrender.com` URL returns a JSON 404. Outside production the same server also serves `frontend/`, for local development (see Local development against the Render database).

```
Browser --> Vercel (pages, /js, /css)
        --> Vercel /api/* --(x-origin-secret, X-Forwarded-For: visitor)--> Render API --> Render PostgreSQL
```

## Known limitation: no login

The app has no user accounts. Anyone who has a student UUID can read and change that student's data. The UUID is random and stays in the browser's localStorage, so it works like a secret link, but it is not real access control. Do not store anything sensitive. Adding login is a later task.

## Before you start

- A GitHub (or GitLab) account, a Render account and a Vercel account.
- A College Scorecard API key from https://api.data.gov/signup/.
- Node 24 locally (`package.json` pins `24.x`, and Render reads that field).
- An origin secret: a random value of at least 32 characters, shared by Vercel and Render. Generate one in PowerShell and keep it out of chat, issues and commits:
  ```powershell
  -join ((1..64) | % { '{0:x}' -f (Get-Random -Max 16) })
  ```

## 1. Create the repository

1. Commit the project, including `package-lock.json` (it is no longer ignored), `render.yaml` and `frontend/vercel.json`. `.env` files are ignored and must stay out of git.
2. Create an empty repository on GitHub and push the project to it.

## 2. Create the database and the API service on Render

Option A, Blueprint (uses `render.yaml`):

1. In the Render dashboard choose New, then Blueprint, and select the repository.
2. Render shows the web service `spooky-college-planner` and the database `spooky-planner-db`. Enter values for `COLLEGE_SCORECARD_API_KEY` and `ORIGIN_SECRET` when asked (both are `sync: false`, so they are never stored in the file).
3. Apply the Blueprint.

Option B, by hand:

1. New, then PostgreSQL. Name `spooky-planner-db`, database `spooky_planner`, user `spooky`, plan Free.
2. New, then Web Service, pick the repository. Runtime Node, build command `npm ci`, start command `npm start`, health check path `/api/ready`, plan Free. `/api/ready` answers 200 only when the database responds, so Render does not route traffic to a deploy that cannot reach it.
3. Set the environment variables below.

`frontend/vercel.json` forwards `/api` to `https://spooky-college-planner.onrender.com`. If your service has a different URL, change the `dest` of the `/api/(.*)` route in `frontend/vercel.json` to match.

## 3. Environment variables

Render (web service `spooky-college-planner`):

| Variable | Value | Notes |
| --- | --- | --- |
| `NODE_ENV` | `production` | Turns on trust proxy, `upgrade-insecure-requests`, and exit-on-misconfiguration. |
| `DATABASE_URL` | Internal Database URL of `spooky-planner-db` | Must be the Internal Database URL of `spooky-planner-db`. In production the server refuses to start when it is unset or points at `localhost`, `127.0.0.1` or `::1`. The Blueprint wires this from the database; do not override it in the dashboard. |
| `DATABASE_SSL` | `false` | The internal URL needs no TLS. Use `true` with the External Database URL. |
| `COLLEGE_SCORECARD_API_KEY` | your key | Secret. Set in the dashboard. |
| `ORIGIN_SECRET` | your origin secret | Secret, at least 32 characters, the same value as in Vercel. In production the server refuses to start when it is unset or too short. |
| `PORT` | (do not set) | Render provides it. The server listens on it and binds `0.0.0.0`. |
| `CORS_ORIGIN` | (leave unset) | The browser calls `/api` on its own Vercel domain, so no CORS is needed. Set it only to allow another site to call the API directly. |
| `ALLOW_LOCAL_DATABASE_URL` | (never set on Render; tests only) | Lets automated tests start a production server against a local database. |
| `RATE_LIMIT_*` | (optional) | `RATE_LIMIT_MAX` (default 300), `RATE_LIMIT_LOOKUP_MAX` (60), `RATE_LIMIT_WINDOW_MS` (900000), `RATE_LIMIT_STUDENTS_MAX` (10), `RATE_LIMIT_STUDENTS_WINDOW_MS` (3600000). Counted per visitor IP: for requests with the right `x-origin-secret`, the API reads the visitor IP from the first `X-Forwarded-For` entry, which Vercel sets. |

Vercel (project settings, Environment Variables):

| Variable | Value | Environments |
| --- | --- | --- |
| `ORIGIN_SECRET` | the same origin secret | Production and Preview. Preview deployments without it get 403 from every API call. |

The full list for the API is in `backend/config/.env.example`.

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

## 5. Host the frontend on Vercel and check the deploy

1. In Vercel choose Add New, then Project, and import the repository.
2. Set Root Directory to `frontend` and Framework Preset to "Other". Leave the build command empty and the output directory at its default: the frontend is plain static files and needs no build. Vercel reads `frontend/vercel.json` from that directory.
3. Before the first deploy, add `ORIGIN_SECRET` under Settings, then Environment Variables, for both the Production and Preview environments. A change to the variable takes effect on the next deploy.
4. Deploy, and wait for both the Vercel deployment and the Render service to show Ready and Live.
5. Render: if the service exits at start, open the logs. In production the server checks `DATABASE_URL`, then `ORIGIN_SECRET`, then tests the database connection before it listens, and it exits with code 1 if any of them fails. The last log line names the reason, for example "DATABASE_URL is not set", "DATABASE_URL points at localhost (localhost)", "ORIGIN_SECRET is not set", "ORIGIN_SECRET is shorter than 32 characters" or "Exiting: the database connection failed in production." The log shows the database host and name (`Database: <host>/<database>`) but never the user, password or secret.
6. Open `https://<your-service>.onrender.com/api/health`. Expect status 200 and JSON with `"status": "Server is running"` and `"environment": "production"`. This check does not touch the database.
7. Open `https://<your-service>.onrender.com/api/ready`. Expect status 200 and JSON with `"database": "ok"`. A 503 with `"code": "DATABASE_UNAVAILABLE"` means the server is up but cannot reach the database; follow the next section.
8. Open `https://<your-service>.onrender.com/api/colleges?studentId=x`. Expect 403 with `"code": "FORBIDDEN_ORIGIN"`, because the request did not come through Vercel. Open `https://<your-service>.onrender.com/` and expect the JSON 404.
9. Open `https://<your-app>.vercel.app/api/health` and expect the same 200 as step 6, now through the Vercel proxy. Then run the smoke test below on the Vercel URL.

## Moving an existing Render-only deploy to Vercel

Do the steps in this order. Render deploys every push, and the new API code exits at start without `ORIGIN_SECRET`, so the secret goes on Render before the code does. The old code ignores the variable, so adding it early is safe.

1. Generate the origin secret (see Before you start).
2. On Render, add `ORIGIN_SECRET` to the web service's environment variables and save. The old code restarts and keeps working.
3. Push the new code. Render deploys it. From then on the `onrender.com` URL serves only the API, so the site has no pages until step 4 is done.
4. Create the Vercel project as in section 5, steps 1 to 4, with the same `ORIGIN_SECRET`.
5. Run section 5, steps 6 to 9, and the smoke test.

If a Render deploy fails at start, Render keeps the previous deploy live, and the log names the reason (section 5, step 5).
Saved colleges are not carried over. The student ID lives in each browser's localStorage, and localStorage belongs to one domain, so a visitor who used the `onrender.com` site starts with an empty graveyard on the Vercel domain. Their rows stay in the database.

## Fix the ECONNREFUSED error on Render (manual steps)

These are manual steps for you. They need your Render account, and the agent does not perform them. Follow them when adding a college fails with ECONNREFUSED or "The database is unavailable right now".

1. In the Render dashboard, open `spooky-planner-db`, then Info or Connect, and find the Internal Database URL. Do not paste it into chat, issues or commits.
2. Open the web service `spooky-college-planner`, then Environment, and check the `DATABASE_URL` host. It must be Render's internal hostname for the database, not `localhost`, `127.0.0.1` or `::1`. If the service came from the Blueprint, `DATABASE_URL` must show as linked to `spooky-planner-db`; remove any manual override and run Blueprint sync, which applies `fromDatabase`. If the service was made by hand, set `DATABASE_URL` to the Internal Database URL.
3. On the same page, confirm `NODE_ENV=production` and `DATABASE_SSL=false` (the internal URL needs no TLS), and that `ORIGIN_SECRET` is set.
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
8. Open `https://<your-service>.onrender.com/api/health` (expect 200 and `"environment": "production"`) and `/api/ready` (expect 200 and `"database": "ok"`). Then add a college on the Vercel site.

## Local development against the Render database

To run the server on your machine against the Render database, put the External Database URL of `spooky-planner-db` in the root `.env` and turn on TLS:

```
DATABASE_URL=<External Database URL of spooky-planner-db>
DATABASE_SSL=true
NODE_ENV=development
```

Start the server with `npm run dev` and check that the log shows `Database: <external host>/spooky_planner` and "Database connection successful". To switch back, restore the localhost URL (`postgresql://user:<password>@localhost:5432/spooky_planner`) and set `DATABASE_SSL=false`. The `.env` file is ignored by git; keep the External Database URL out of commits.

Outside production (`NODE_ENV` is not `production`) the server also serves the frontend, so `npm run dev` and then `http://localhost:3000/` opens the app against the local API. Leave `ORIGIN_SECRET` unset locally: the local pages call `/api` without the `x-origin-secret` header, so with it set every API call answers 403.

## 6. Post-deploy smoke test

Run it on the Vercel URL (`https://<your-app>.vercel.app`), and once on a preview deployment URL.

- [ ] `/` loads the graveyard with no errors in the browser console, including no Content Security Policy errors.
- [ ] `/deadlines.html` loads.
- [ ] `/api/nope` returns JSON `{"success":false,"error":"Route not found","code":"NOT_FOUND"}`, not a web page.
- [ ] Add a college by typing a name. The lookup fills in location and state.
- [ ] Add two majors, reload, open the detail view and see both majors.
- [ ] Add a checklist item below the status buttons, check it, reload, and see it still checked.
- [ ] Refresh the page. The tombstone is still there.
- [ ] Set a deadline on the college and reload the deadline page.
- [ ] Delete the test college.
- [ ] Page response headers include `content-security-policy`, `x-content-type-options` and `strict-transport-security`.
- [ ] API responses include a `RateLimit` header, and its remaining count goes down only for your own requests, not for every visitor's.

## Notes

- The free database may expire (Render deletes free PostgreSQL instances after a fixed period unless you upgrade). Check the dashboard for the expiry date, and move to a paid plan or export the data before then.
- The free web service sleeps after a period without traffic. The first request after a sleep takes a while, and can be longer than the frontend's 5-second request timeout.
- Rate limits are counted in memory per instance, so they reset on every restart. That is enough for one instance.
- Preview deployments forward to the same Render API, so they read and write the production database.
- Content security policy: the pages get theirs from `frontend/vercel.json`, and the API keeps its own in `backend/middleware/security.js`. Keep the two the same; `tests/vercel-config.test.js` checks that they match. The pages call only their own domain, so `connect-src` stays `'self'`.
- To rotate the origin secret, change it in Vercel and redeploy, then change it on Render. API calls fail with 403 between the two steps, so do them back to back.

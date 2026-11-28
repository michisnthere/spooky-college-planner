# Requirements Document

## Introduction

Spooky College Planner currently runs its frontend on Vercel and its API and PostgreSQL database on Render. Vercel proxies `/api` to Render with an `x-origin-secret` header. Students are anonymous: the frontend creates a student with `POST /api/students`, keeps the UUID in localStorage, and sends it as `?studentId=` or a body field. Only `GET /api/colleges` filters by student. Every other college, checklist, application and deadline route acts on a college ID with no ownership check.

This feature moves the whole application to one Vercel project, moves the database to Neon Postgres, removes the Render proxy work, and adds optional user accounts through Clerk. Guests keep working without an account. Accounts can merge a browser's guest colleges into the account.

Delivery happens in two stages. Stage 1 puts Vercel and Neon live with guest mode only (Requirements 1 to 5, 13). Stage 2 adds ownership checks, identity, Clerk sign-in, the account button, the logged-out screen and the guest merge (Requirements 6 to 12).

Out of scope: a Clerk production instance or custom domain, the owner's own Google OAuth credentials, email verification links, and multi-factor authentication beyond Clerk's email-code step. Saved guest colleges from the old onrender.com domain do not carry over to the Vercel domain, because localStorage belongs to one domain. This limitation is accepted.

## Glossary

- **App**: The Spooky College Planner application as a whole, hosted as one Vercel project at a `*.vercel.app` address.
- **API**: The Express 4 application serving the `/api` routes, run as one Vercel Function.
- **Vercel_Function**: The single serverless function that exports the Express app without calling `app.listen` and without calling `process.exit`.
- **Static_Pages**: The HTML, CSS, JavaScript, font and image files served from the `public/` directory.
- **Local_Server**: The Express process started by `npm run dev`, which serves the pages and the API outside production.
- **Database**: The Neon Postgres database provisioned through the Vercel Marketplace.
- **Pooled_URL**: The Neon connection URL that goes through Neon's connection pooler, used by the API at runtime.
- **Unpooled_URL**: The Neon direct connection URL, used only by migrations.
- **Pool**: The `pg` connection pool the API uses, with a configurable maximum size.
- **Config_Check**: The per-request check that required environment variables are present and valid when the API runs on Vercel.
- **CONFIG_ERROR**: The error code in the JSON error envelope for a 503 response caused by missing or invalid configuration.
- **Rate_Limiter**: The component that counts requests per visitor and answers 429 when a limit is exceeded.
- **Rate_Limit_Store**: The Postgres table that holds the Rate_Limiter counts so every function instance shares them.
- **Student**: A row in the `students` table. A Student is either an Account_Student or a Guest_Student.
- **Account_Student**: A Student whose `clerk_user_id` is set.
- **Guest_Student**: A Student whose `clerk_user_id` is empty.
- **Clerk_User_Id**: The unique Clerk user identifier stored in `students.clerk_user_id`.
- **Session_Token**: The Clerk session token sent as `Authorization: Bearer <token>`.
- **Guest_Id**: The UUID of a Guest_Student, sent in the `X-Guest-Id` request header.
- **Identity_Resolver**: The API middleware that decides which Student a request acts for.
- **Unmatched_Row**: A row of `colleges` or `applications` whose `student_id` names no row of `students`.
- **Ownership_Check**: The API check that a college, checklist item, application or deadline belongs to the calling Student.
- **Auth_Config_Endpoint**: The route `GET /api/auth/config`.
- **Clerk**: The hosted authentication service, used in development mode for this feature.
- **Publishable_Key**: The Clerk publishable key, which is safe to expose to browsers.
- **Authorized_Parties**: The list of origins Clerk accepts as the `azp` claim of a Session_Token.
- **CSP**: The Content-Security-Policy response header.
- **Login_Page**: The page `login.html` with the custom pixel-art sign-in and sign-up forms.
- **SSO_Callback_Page**: The page `sso-callback.html` that finishes the Google redirect.
- **Auth_Dialog**: The single retro dialog box on the Login_Page holding the "Log in" and "Sign up" tabs.
- **Account_Button**: The header control at the top right of `index.html` and `deadlines.html`.
- **Account_Menu**: The small retro menu that opens from the Account_Button for a signed-in user.
- **Logged_Out_Screen**: The "Log in to see your colleges" screen shown after logout.
- **Guest_Graveyard**: The set of colleges belonging to the browser's Guest_Student.
- **Merge_Dialog**: The retro dialog that asks "Add these N colleges to your account?".
- **Merge_Endpoint**: The API route that moves a Guest_Student's colleges into an Account_Student.
- **Frontend**: The vanilla HTML, CSS and JavaScript pages in `public/`.
- **Error_Envelope**: The JSON body `{ success: false, error, code }` used for API errors.

## Requirements

### Requirement 1: Single Vercel project hosting

**User Story:** As the owner, I want the pages and the API on one Vercel project, so that I run one deployment and no separate API host.

#### Acceptance Criteria

1. THE App SHALL serve the Static_Pages from the `public/` directory of one Vercel project at a `*.vercel.app` address.
2. WHERE the App runs on Vercel, THE Vercel_Function SHALL export the Express app without calling `app.listen` and without calling `process.exit`.
3. WHEN a request to a path beginning with `/api` reaches Vercel, THE App SHALL route the request to the Vercel_Function.
4. WHEN the owner runs `npm run dev` outside production, THE Local_Server SHALL serve the Static_Pages and the API from one process on port 3000.
5. WHILE the App runs in production, THE Express app SHALL serve no page or static file itself.
6. WHEN a browser requests a page from the App, THE Frontend SHALL call the API at relative `/api` paths on the same origin.
7. WHEN a request to any path beginning with `/api` matches no route, THE App SHALL return status 404 with the Error_Envelope code `NOT_FOUND`, regardless of the HTTP method.
8. WHEN a request uses an HTTP method that no route defines for an existing `/api` path, THE App SHALL return status 404 with the Error_Envelope code `NOT_FOUND` and SHALL NOT return status 405.

### Requirement 2: Misconfiguration handling on Vercel

**User Story:** As the owner, I want a misconfigured deployment to answer clearly instead of crashing, so that I can find the problem from the logs.

#### Acceptance Criteria

1. IF `DATABASE_URL` is missing on Vercel, THEN THE Config_Check SHALL answer each `/api` request except `/api/health` with status 503 and code `CONFIG_ERROR`, and SHALL log the reason without any secret value.
2. IF `DATABASE_URL` names `localhost`, `127.0.0.1` or `::1` on Vercel, THEN THE Config_Check SHALL answer each `/api` request except `/api/health` with status 503 and code `CONFIG_ERROR`, and SHALL log the reason without the password.
3. IF the Clerk secret key or the Publishable_Key is missing on Vercel, THEN THE Config_Check SHALL answer each request that needs an account with status 503 and code `CONFIG_ERROR`, and SHALL log the reason without any secret value.
4. IF the Clerk keys are missing on Vercel, THEN THE API SHALL continue to answer guest requests that need no account.
5. THE API SHALL answer `GET /api/health` with status 200 on Vercel even when Config_Check reports an error.
6. WHEN the Config_Check answers 503, THE API SHALL return the Error_Envelope without any URL, user, password, secret or key in the body.
7. WHEN the API returns an Error_Envelope with code `CONFIG_ERROR`, THE API SHALL return a body that contains no hostname or host-like string of any kind in any field.

### Requirement 3: Neon Postgres database

**User Story:** As the owner, I want the data on Neon through the Vercel Marketplace, so that the database lives next to the functions.

#### Acceptance Criteria

1. THE API SHALL connect to the Database through the Pooled_URL.
2. THE Pool SHALL use a maximum size read from configuration, with a default of 3 connections on Vercel.
3. THE API SHALL connect to the Database over TLS with certificate verification enabled.
4. WHEN a migration runs, THE migration script SHALL connect through the Unpooled_URL.
5. IF the Unpooled_URL is missing when a migration runs, THEN THE migration script SHALL stop with a message that names the missing variable and no password.
6. WHEN the owner copies the existing Render data to the Database, THE owner SHALL use `pg_dump` and `pg_restore`.
7. WHEN the owner copies the existing Render data to the Database, THE restore SHALL complete with the row count of each of `students`, `colleges`, `applications` and `college_checklist_items` in the Database equal to the row count of the same table in the Render database.
8. WHEN the Database has been verified after the copy, THE owner SHALL retire both the Render web service and the Render database.
9. THE owner SHALL treat the Render retirement as complete only when the Render web service and the Render database are both retired, and retiring only one of them SHALL NOT satisfy criterion 8.
10. THE API SHALL NOT include the connection URL or password in any log line or response body.

### Requirement 4: Removal of the Render and proxy work

**User Story:** As the owner, I want the Render proxy setup removed, so that the repository describes only what runs.

#### Acceptance Criteria

1. THE repository SHALL NOT contain `render.yaml`.
2. THE repository SHALL NOT contain the origin-secret middleware, the origin-secret startup check or the `ORIGIN_SECRET` variable in code or example environment files.
3. THE repository SHALL NOT contain the proxy routes of `frontend/vercel.json`.
4. THE repository SHALL NOT contain the tests that cover the origin-secret middleware, the origin-secret startup check or the proxy routes.
5. THE repository documentation SHALL describe the Vercel and Neon deployment in place of the Render and proxy deployment.
6. THE root `vercel.json` SHALL set the same security headers that helmet sets in production, other than the CSP differences listed in Requirement 12.
7. WHEN a response is served from the Static_Pages, THE App SHALL include the security headers of the root `vercel.json`.

### Requirement 5: Shared rate limits in Postgres

**User Story:** As the owner, I want rate limits that work across function instances, so that serverless scaling does not reset the counts.

#### Acceptance Criteria

1. THE Rate_Limiter SHALL store its counts in the Rate_Limit_Store in the Database.
2. WHEN the request count of a visitor within the current window exceeds the configured limit, THE Rate_Limiter SHALL answer status 429 with the Error_Envelope code `RATE_LIMITED`.
3. WHILE the request count of a visitor within the current window is at or below the configured limit, THE Rate_Limiter SHALL allow the request and SHALL NOT answer status 429.
4. THE Rate_Limiter SHALL update each count with a single atomic operation in the Rate_Limit_Store, so that the stored count is the authoritative count across all function instances.
5. THE Rate_Limiter SHALL send the standard `RateLimit` headers on limited routes with the same names as before this feature.
6. THE Rate_Limiter SHALL NOT limit `GET /api/health`.
7. IF a Rate_Limit_Store operation fails, THEN THE Rate_Limiter SHALL allow the request and SHALL log the failure without secret values.
8. WHEN two function instances receive requests from the same visitor, THE Rate_Limiter SHALL count both requests against the same limit.
9. WHEN a counting window ends, THE Rate_Limiter SHALL reset the count for that visitor.
10. WHILE the App runs on Vercel, THE Rate_Limiter SHALL identify the visitor from the client address that Vercel provides.

### Requirement 6: Ownership of records

**User Story:** As a student, I want only my own colleges to be readable and changeable by me, so that no one else can see or change them.

#### Acceptance Criteria

1. WHEN a request reads, updates or deletes a college, THE Ownership_Check SHALL confirm the college belongs to the calling Student.
2. WHEN a request reads, adds, updates or removes a checklist item, THE Ownership_Check SHALL confirm the owning college belongs to the calling Student.
3. WHEN a request reads, creates, updates or deletes an application or a deadline, THE Ownership_Check SHALL confirm the owning college belongs to the calling Student.
4. IF a record belongs to another Student, THEN THE API SHALL answer status 404 with the Error_Envelope code `NOT_FOUND`, identical to the answer for a record that does not exist.
5. THE API SHALL take the calling Student only from the Identity_Resolver and SHALL ignore a `studentId` in the URL, query string or request body.
6. WHEN `GET /api/colleges` runs, THE API SHALL return only the colleges of the calling Student.
7. WHEN a college is created, THE API SHALL store the calling Student as its owner.
8. THE Database SHALL store `student_id` of `colleges` and `applications` as a UUID that references `students(id)`.
9. WHEN the migration script runs, THE migration script SHALL check every row of `colleges` and `applications` for a `student_id` that names no row of `students` (an Unmatched_Row) before it changes the schema.
10. IF the migration script finds one or more Unmatched_Rows, THEN THE migration script SHALL log each Unmatched_Row, list each Unmatched_Row in its report output, leave the table schema and all data unchanged without converting the `student_id` column or adding the foreign key, and exit with a non-zero status and a "not applied" result until the owner resolves the Unmatched_Rows.
11. THE migration script SHALL keep each Unmatched_Row in its original table with its original `student_id`, and SHALL NOT delete it or move it to another table.
12. WHEN the migration script finds no Unmatched_Row, THE migration script SHALL convert `student_id` of `colleges` and `applications` to a UUID and add the foreign key to `students(id)`.

### Requirement 7: Request identity

**User Story:** As a student, I want to use the app as a guest or as a signed-in account, so that I choose whether to create an account.

#### Acceptance Criteria

1. WHEN a request carries a valid Session_Token, THE Identity_Resolver SHALL act for the Account_Student whose Clerk_User_Id matches the token.
2. WHEN a request carries a valid Session_Token and an `X-Guest-Id` header, THE Identity_Resolver SHALL act for the Account_Student.
3. IF a request carries an invalid or expired Session_Token, THEN THE Identity_Resolver SHALL answer status 401 with code `AUTH_INVALID` and SHALL NOT fall back to the guest identity.
4. WHEN a request carries no Session_Token and an `X-Guest-Id` header naming a Guest_Student, THE Identity_Resolver SHALL act for that Guest_Student.
5. IF a request carries neither a Session_Token nor a Guest_Id, THEN THE Identity_Resolver SHALL answer status 401 with code `STUDENT_REQUIRED`.
6. IF the `X-Guest-Id` header is not a well-formed UUID, THEN THE Identity_Resolver SHALL answer status 400.
7. IF the `X-Guest-Id` header names no Student, or names an Account_Student, THEN THE Identity_Resolver SHALL answer status 404 with code `NOT_FOUND` and SHALL NOT create a Student.
8. WHEN the first request of a Clerk_User_Id arrives, THE Identity_Resolver SHALL create exactly one Account_Student for it.
9. WHEN concurrent first requests of the same Clerk_User_Id arrive, THE Database SHALL hold exactly one Account_Student for that Clerk_User_Id, enforced by a unique constraint on `students.clerk_user_id`.
10. THE Frontend SHALL send the Session_Token and the Guest_Id only in request headers and SHALL NOT place either in a URL.
11. THE API SHALL NOT write a Session_Token or a Guest_Id to logs.

### Requirement 8: Open routes and auth configuration

**User Story:** As a visitor, I want to start as a guest and look up colleges without signing in, so that I can try the app first.

#### Acceptance Criteria

1. THE API SHALL accept `POST /api/students` without a Session_Token or Guest_Id and SHALL create a Guest_Student.
2. THE API SHALL accept `GET /api/lookup` requests without a Session_Token or Guest_Id.
3. THE Rate_Limiter SHALL limit `POST /api/students` and the college lookup routes.
4. WHEN `GET /api/auth/config` runs, THE Auth_Config_Endpoint SHALL return the Publishable_Key and no other Clerk value.
5. IF the Publishable_Key is missing, THEN THE Auth_Config_Endpoint SHALL answer status 503 with code `CONFIG_ERROR`.
6. THE Frontend SHALL keep the Guest_Id returned by `POST /api/students` in localStorage and send it in the `X-Guest-Id` header.

### Requirement 9: Clerk setup

**User Story:** As the owner, I want Clerk working in development mode on vercel.app, so that I can test accounts before buying a domain.

#### Acceptance Criteria

1. THE App SHALL use a Clerk development instance with email and password sign-in, email-code verification, and Google sign-in enabled.
2. THE API SHALL verify each Session_Token with the Clerk secret key and the Authorized_Parties.
3. THE Authorized_Parties SHALL contain the production Vercel URL, the preview Vercel URLs of the project, and `http://localhost:3000`.
4. IF a Session_Token has an `azp` claim outside the Authorized_Parties, THEN THE API SHALL treat the token as invalid.
5. THE CSP of the helmet configuration and of the root `vercel.json` SHALL allow the Clerk frontend API host, `challenges.cloudflare.com`, `*.protect.clerk.com:*`, `img.clerk.com`, and `worker-src blob:`.
6. THE Frontend SHALL load the Clerk JavaScript directly from the exact Clerk frontend API host named by the Publishable_Key.
7. THE Frontend SHALL NOT load the Clerk JavaScript through a first-party proxy domain.

### Requirement 10: Login page

**User Story:** As a student, I want a pixel-art login page, so that signing in fits the look of the app.

#### Acceptance Criteria

1. THE Login_Page SHALL build its forms with Clerk's JavaScript API and SHALL NOT use Clerk's prebuilt components.
2. THE Login_Page SHALL show one Auth_Dialog in the existing retro dialog style on the night scenery, with a "Log in" tab and a "Sign up" tab.
3. THE Auth_Dialog SHALL show a "Continue with Google" button, an email field, a password field, and a "Forgot password?" link on the "Log in" tab.
4. WHEN the visitor submits the sign-up form, THE Login_Page SHALL start the Clerk sign-up, show a code field for the emailed verification code, and show an element with the id `clerk-captcha`.
5. WHEN the visitor enters a correct verification code, THE Login_Page SHALL complete the sign-up and activate the session.
6. WHEN the visitor submits the sign-in form and Clerk requires an email code, THE Login_Page SHALL show a code field and complete the sign-in when the visitor enters a correct code.
7. WHEN the visitor chooses "Forgot password?", THE Login_Page SHALL request a reset code by email, accept the code and a new password, and sign the visitor in.
8. WHEN the visitor chooses "Continue with Google", THE Login_Page SHALL start the Google redirect, and THE SSO_Callback_Page SHALL finish the sign-in and activate the session.
9. IF Clerk answers a request with a validation error for a field (for example a wrong password, an incorrect code or a weak password), THEN THE Login_Page SHALL show a readable message next to that field and SHALL remain in the Auth_Dialog.
10. IF Clerk answers a request with a validation error that belongs to no field, THEN THE Login_Page SHALL show the message in the Auth_Dialog above the buttons and SHALL remain in the Auth_Dialog.
11. WHILE a Clerk request runs, THE Login_Page SHALL disable the submit buttons of the Auth_Dialog.
12. WHEN a sign-in or sign-up succeeds, THE Login_Page SHALL send the visitor back to the page the visitor came from, or to the graveyard when no page is known.
13. WHEN a visitor who is already signed in opens the Login_Page, THE Login_Page SHALL send the visitor to the graveyard.
14. IF the Clerk JavaScript fails to load, THEN THE Frontend SHALL stay in guest mode and show the message "Accounts are unavailable right now."
15. IF a Clerk API call fails because of a network error or a Clerk server error (no response, or an HTTP 5xx response), THEN THE Login_Page SHALL fall back to guest mode and show the message "Accounts are unavailable right now." instead of a request-level error.
16. THE Login_Page SHALL treat a Clerk validation response (criteria 9 and 10) as a Clerk answer and not as a failure under criterion 15, and SHALL NOT fall back to guest mode for it.
17. IF the return page is outside the App's own origin, THEN THE Login_Page SHALL send the visitor to the graveyard.
18. WHEN the operating system requests reduced motion, THE Login_Page SHALL run no animation.
19. WHILE the viewport is 768px wide or narrower, THE Auth_Dialog SHALL fit the viewport width without horizontal scrolling.

### Requirement 11: Account button

**User Story:** As a student, I want to see my sign-in state in the header, so that I can log in or out from any page.

#### Acceptance Criteria

1. THE Account_Button SHALL appear at the top right of `index.html` and `deadlines.html`.
2. WHILE the visitor is a guest, THE Account_Button SHALL show the text "Log in" and SHALL link to `login.html`.
3. WHILE the visitor is signed in, THE Account_Button SHALL show the visitor's name, shortened with an ellipsis when it exceeds 16 characters.
4. WHEN a signed-in visitor activates the Account_Button, THE Frontend SHALL open the Account_Menu containing a "Log out" item.
5. WHEN the visitor presses Escape while the Account_Menu is open, THE Frontend SHALL close the menu and return focus to the Account_Button.
6. THE Account_Button and the Account_Menu SHALL be operable with the keyboard alone.
7. WHEN the visitor chooses "Log out", THE Frontend SHALL ask Clerk to end the session.
8. WHEN Clerk confirms that the session has ended, THE Frontend SHALL show the Logged_Out_Screen.
9. WHILE Clerk has not yet confirmed that the session has ended, THE Frontend SHALL keep showing the current page and SHALL NOT show the Logged_Out_Screen.
10. IF Clerk fails to end the session, THEN THE Frontend SHALL keep the visitor signed in and show the message "Log out failed. Please try again."
11. WHILE Clerk is loading, THE Account_Button area SHALL be completely blank, with no name, no "Log in" text, no spinner and no skeleton placeholder.

### Requirement 12: Logged-out screen

**User Story:** As a student who logged out, I want to choose between logging in and continuing as a guest, so that I am never silently shown the wrong colleges.

#### Acceptance Criteria

1. WHEN Clerk confirms that the visitor's session has ended, THE Frontend SHALL show the Logged_Out_Screen with the text "Log in to see your colleges", a "Log in" button, and a "Continue as guest" button.
2. WHEN the visitor chooses "Log in", THE Frontend SHALL open the Login_Page.
3. WHEN the visitor chooses "Continue as guest", THE Frontend SHALL show the Guest_Graveyard of the browser's Guest_Student.
4. IF the browser has no Guest_Student when the visitor chooses "Continue as guest", THEN THE Frontend SHALL create one and show an empty Guest_Graveyard.
5. THE Frontend SHALL NOT show any account college after logout.

### Requirement 13: Guest merge

**User Story:** As a student who built a list as a guest, I want to move it into my account at login, so that I do not lose my work.

#### Acceptance Criteria

1. WHEN a visitor logs in and the browser's Guest_Student has one or more colleges, THE Frontend SHALL show the Merge_Dialog with the text "Add these N colleges to your account?", where N is the number of guest colleges.
2. WHEN a visitor logs in and the browser's Guest_Student has zero colleges, THE Frontend SHALL show no Merge_Dialog.
3. WHEN the visitor chooses "Yes", THE Merge_Endpoint SHALL move the guest colleges with their checklist items, applications and deadlines into the Account_Student in one database transaction.
4. IF any step of the merge fails, THEN THE Merge_Endpoint SHALL roll back the transaction, leave every guest college unchanged, and answer with the Error_Envelope.
5. WHEN a guest college has the same name as a college the Account_Student already has, THE Merge_Endpoint SHALL keep the account's copy and SHALL NOT add the guest copy to the account.
6. WHEN the Merge_Endpoint receives a request for a merge that already completed, THE Merge_Endpoint SHALL change no data and answer success.
7. WHEN the visitor chooses "No", THE Frontend SHALL keep the colleges as guest colleges in that browser and SHALL show the Merge_Dialog again at the next login.
8. THE Merge_Endpoint SHALL require both a valid Session_Token and an `X-Guest-Id` header naming a Guest_Student, and SHALL answer 401 `AUTH_INVALID` for an invalid token and 401 `STUDENT_REQUIRED` for a missing guest ID.
9. IF the Merge_Endpoint receives a Guest_Id that names an Account_Student or no Student, THEN THE Merge_Endpoint SHALL answer status 404 and change no data.
10. WHEN a merge succeeds, THE Frontend SHALL reload the account's colleges and show the merged colleges.
11. THE Merge_Dialog SHALL use the existing retro dialog style.

### Requirement 14: Delivery order

**User Story:** As the owner, I want the hosting move to go live before accounts, so that each step can be checked on its own.

#### Acceptance Criteria

1. THE delivery plan SHALL release the Vercel and Neon hosting with guest mode (Requirements 1 to 5) before any account feature (Requirements 6 to 13).
2. WHEN Stage 1 is released, THE App SHALL let a guest create, view, update and delete colleges, checklists, applications and deadlines as before this feature.
3. WHEN Stage 2 is released, THE App SHALL keep every Guest_Student created in Stage 1 working through the `X-Guest-Id` header.
4. IF a Guest_Student created in Stage 1 does not work through the `X-Guest-Id` header after Stage 2 is released, THEN THE owner SHALL block or roll back the Stage 2 release until guest continuity is restored.

### Requirement 15: Testing and workflow

**User Story:** As the owner, I want every feature tested and the plan documents kept in sync, so that changes are verified and traceable.

#### Acceptance Criteria

1. THE project SHALL include at least 5 automated tests for each requirement group that adds behavior, including edge cases, run with `node --test` and jsdom for Frontend code.
2. WHEN tests fail, THE implementer SHALL report the output and the minimal fix proposed.
3. WHEN `tasks.md` in the repository root changes, THE implementer SHALL apply the same change to `.kiro/specs/add-college-db-majors-checklist/tasks.md`.
4. THE implementer SHALL read `requirements.md` and `design.md` before implementing any task from `tasks.md`.
5. WHEN a task changes the look or layout of a page, THE implementer SHALL ask the owner for specifics before building, covering the Account_Button look, the 768px layout, the tab style and the error placement.
6. THE Frontend SHALL use the existing pixel-art dialog style for every new dialog and SHALL respect the operating system's reduced-motion setting.

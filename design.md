# Spooky College Planner - Technical Design

## 1. System Overview

Spooky College Planner is a web application that helps students organize and track their college application process through a visual "graveyard" metaphor. The system combines a creative UI with practical application management features, including an auto-fill college lookup, deadline tracking with zombie animations, and a visual college comparison interface.

## 2. Architecture

### 2.1 High-Level Architecture

The system is built using a client-server architecture with separation of concerns:

**Frontend (HTML/CSS/Vanilla JavaScript)**
- Graveyard visualization and tombstone cards
- Deadline page (separate page, opened from the Deadline Tracker tombstone) with zombie progression
- Add College dialog containing the auto-fill form
- Detail view modal

**Backend (Node.js + Express)**
- RESTful API for data management
- College Scorecard API integration
- Database query layer

**Database (PostgreSQL)**
- Persistent storage for students, colleges, and application data

### 2.2 Data Flow

1. **College Lookup**: User enters college name → Frontend queries backend → Backend queries College Scorecard API → Returns name, city and state → Frontend auto-fills form
2. **Add College**: User submits form (name, state, location, majors, deadline) → Backend validates, normalizes majors and stores → Frontend updates graveyard display
3. **Checklist**: User opens the detail view → Frontend loads `GET /api/colleges/:collegeId/checklist` → Add, toggle and remove call the checklist endpoints, and the list updates after the server confirms
4. **Update Deadline**: User enters/edits deadline → Backend calculates remaining days → Frontend animates zombie position
5. **Mark Submitted**: User clicks submit button → Backend updates status → Frontend triggers completion animation
6. **Delete College**: User opens the detail view and clicks Delete college → Frontend asks for confirmation → `DELETE /api/colleges/:id` → On success the detail view closes, the tombstone and the deadline lane are removed, and the college's checklist items are deleted with it. On failure the detail view stays open and shows the error.

## 3. Frontend Architecture

### 3.1 Pages & Components

**Main Dashboard**
- Graveyard container (horizontally scrollable)
- Tombstone cards (one per college)
- "Add College" tombstone that opens the add-college dialog
- "Deadline Tracker" tombstone that opens deadlines.html

**Tombstone Card Component** (`tombstone.js`)
- Shows only the college name as text (trimmed, or "Unnamed college" when blank), set with `textContent`
- The existing submitted checkmark once the application is submitted, plus the decorative fog
- Nothing else: no majors, checklist progress or other message. A comment in `tombstone.js` states this rule
- Click to expand detail view
- No delete button on the card (delete lives in the detail view)

**Detail View Modal** (`modal.js`)
- College location
- State
- Majors (`#detail-majors`), read-only, joined with ", ", or "None added" when empty
- Deadline countdown
- Application status buttons
- Supplemental checklist, directly below the status buttons: `#detail-checklist-items`, the form `#detail-checklist-form` with `#detail-checklist-input` and an Add button, and `#detail-checklist-message` (`role="status"`). Handlers passed to `initDetailModal`: `onChecklistLoad`, `onChecklistAdd`, `onChecklistToggle`, `onChecklistRemove`. On open it shows "Loading checklist..." and renders the items only if the same college is still shown. Empty text shows "Enter text for the checklist item." and sends no request. A successful add appends the item and clears the input; a failed add keeps the text and shows the error. A checkbox is disabled while it saves and is restored on failure. A row is removed only after the server confirms. Item text uses `textContent`, and each checkbox has a label
- Red "Delete college" button below the status box. It asks for confirmation, then deletes. On success the modal closes and the tombstone is removed. On failure the modal stays open and shows the error in its message line. The button is disabled while the request runs.

**Deadline Tracker Component**
- Horizontal timeline
- Zombie icon that moves based on deadline proximity
- Target completion line
- Days remaining label
- Plants vs. Zombies-style lawn lanes on the deadlines.html page, with one lane per tracked college
- Each lane: a wooden sign with the college name at the bottom-left, the zombie (which starts just right of the sign), a plain sunflower at the right end, and a days-remaining label between the zombie and the sunflower
- "Mark as completed" button per lane: plays a zombie death animation, replaces the zombie with a tombstone dated with the completion date, and sets the application status to submitted
- Days remaining at 0: the sunflower is replaced with a tombstone that reads "deadline has passed"

**Missing-Info Dialog**
- Opens after a lookup when location or state is missing
- One input per missing detail, with validation. The user can fill them in or skip.

**Auto-Fill Form** (`form.js`)
- Search input with autocomplete
- Location and state fields (auto-populated)
- Majors chips (see below), after State
- Deadline date picker
- Submit button
- `getFormData()` returns name, location, state, majors and deadline. A failed save keeps every field and the chips; `resetForm()` clears the chips only after a successful save

**Majors Chips** (`majors.js`)
- Label "Intended majors", input `#college-majors-input` (no `maxlength`, so the length message can show), button `#college-majors-add` ("Add"), list `#college-majors-list` (`role="list"`), message `#college-majors-message` (`role="status"`), hint "Press Enter or Add after each major. Up to 20."
- Enter calls `preventDefault()` and adds a chip, so it never submits the form. The Add button does the same
- Same rules as the backend `normalizeMajors`: trim, ignore empty entries, ignore case-insensitive duplicates (`toLocaleLowerCase('en-US')`) keeping the first spelling, at most 20 majors and 100 characters each. Over a limit shows "You can add up to 20 majors." or "Each major must be 100 characters or fewer." and keeps the text in the input
- Each chip shows the major with `textContent` and has a remove button labelled "Remove <major>". Removing a chip clears the limit message
- Chips use the existing parchment-button style (parchment colors, pixel font, button borders)
- Exports `normalizeMajor`, `addMajor`, `initMajorsInput`, `getMajors`, `clearMajors`

### 3.2 Styling Approach

- **Theme**: Night graveyard. The header uses dark purple with orange highlights. The graveyard ground is grass, with muted gray-green tombstones on it. The night sky sits above the graveyard. The moon is a detailed CSS element with craters and a glow. Dialogs use a parchment surface.
- **Text legibility**: No white outline around letters. Bright text on a dark background uses a soft dark shadow (--text-shadow-bright). Dark text on a stone uses a light letterpress edge (--text-emboss-stone). The deadline page heading is bright.
- **Layout**: Flexbox for responsive design, with a single breakpoint at 768px
- **Scrolling**: Horizontal scroll for graveyard and deadline tracker
- **Animations**: CSS keyframes in animations.css: zombieWalk (looping walk), cardReveal (tombstone rises from the grass), zombieDefeat (zombie falls backward, with a dirt particle burst), modalFadeIn, stoneRumble (and stoneRumbleTap, the same motion for taps) and fogDrift. Animations use only transform and opacity. All animations are disabled under prefers-reduced-motion.

### 3.3 Tombstone Shape System

Each tombstone is a single element with a shape modifier class, for example `.tombstone--rounded`, `.tombstone--pointed`, `.tombstone--cross`, `.tombstone--slab`, and `.tombstone--arched`. Each shape is styled in CSS with layered gradients, borders, and shadows, plus carved-detail and weathering pseudo-elements.

**Future ranking categories (not implemented in the current release):**
- A `getTombstoneShape(college)` function returns the shape modifier for a college.
- Colleges in the top 10 category use one shape, colleges in the top 50 category use a different shape, and all other colleges use the default shape.
- The ranking source is not yet defined. The College Scorecard data does not provide a rank, so the source must be chosen before this feature is built.

### 3.4 Visual Polish Design (shipped, then restyled)

These features implement requirements section 3.5. Their structure (scenery layers, parallax module, wobble, fog layers, gate rule) is still current. Their look was replaced by the pixel-art redesign in section 3.6: the fonts, the blur, the soft shadows and the smooth SVG art described below are no longer used. They are CSS, small SVG files and small vanilla JavaScript modules. There are no new runtime dependencies.

- **Fonts**: Fraunces for headers and large text, Plus Jakarta Sans for body and small text. `--font-display` is `"Fraunces", Georgia, "Times New Roman", serif` and `--font-body` is `"Plus Jakarta Sans", system-ui, -apple-system, "Segoe UI", Roboto, sans-serif`. Both are variable woff2 files in `frontend/fonts/`, declared with `@font-face` and `font-display: swap`. They are served from the same origin, so the content security policy (`font-src 'self'`) needs no change. `body` uses `--font-body`. `h1` to `h4` and `.tombstone` use `--font-display`.
- **Text without an outline**: there is no white outline. `--text-shadow-bright` (a soft dark shadow, `0 1px 2px` at 0.75 opacity) is used on bright text over the dark sky: the header, tagline, back link, deadline lane labels and messages.
- **Embossed text**: three variables built from layered `text-shadow`.
  - `--text-emboss`: bright text on the dark sky. A faint light edge above and a dark offset shadow below right. Used on the page title and the deadline page heading.
  - `--text-emboss-stone`: dark text on a stone. A light edge below and a dark edge above. Used on tombstone names.
  - `--text-emboss-parchment`: dialog titles. Light edge above, dark edge below, so the letters look pressed in.
- **Parallax**: a fixed `.scenery` container is the first child of `<body>` on both pages. It has `z-index: 0`, `pointer-events: none` and `aria-hidden="true"`. `.main-content` has `z-index: 1`, so the page paints above it.
  - Layers, far to near, with `data-parallax-speed`: moon 0.03 (CSS disc and craters, built from two pseudo-elements), clouds 0.08, hills 0.15, trees and graveyard silhouettes 0.3. The clouds, hills and trees are SVG files in `frontend/assets/`.
  - The tiled layers are one tile (1200, 1600 and 1400 px) wider than the screen. `parallax.js` moves them by `scroll * speed` and wraps the result with a modulo of the tile width, so the artwork never runs out. The moon has no tile and stops at 80 px of sideways travel. Vertical travel stops at 120 px, which is why the layers extend `--scenery-overscan` (8rem) below the screen.
  - `frontend/js/ui/parallax.js` adds the window scroll and `#graveyard.scrollLeft`. Scroll events do not bubble, so one capturing listener on the document hears both. Updates are batched with `requestAnimationFrame` and write `translate3d` only. With reduced motion on, the module leaves the layers at rest.
  - On the index page, `.main-content--graveyard` pushes the graveyard to the bottom of the screen, so the hills and trees stand directly behind it.
- **Wobbly stones**: on `.tombstone:hover` and `:focus-visible`, the `stoneRumble` keyframe plays for 0.45s. It rotates the stone between -1.5 and 1.5 degrees (never beyond 2) with small `translateY` jolts, pivoting on `transform-origin: 50% 100%` so the base stays on the ground. The keyframe reads `--stone-lift`, which hover sets to `-6px`, so the stone stays raised while it rumbles. On touch screens `frontend/js/ui/wobble.js` adds `.tombstone--wobble` when a touch or pen click lands on a stone. That class plays the identical motion under the name `stoneRumbleTap`, so it restarts on every tap. The class is removed on `animationend`, with a 700 ms fallback timer kept per stone. Mouse clicks are ignored because hover covers them.
- **Gate dividers**: `frontend/assets/gate-divider.svg` is one repeating unit (thin vertical bars, spearhead tips, a scrollwork medallion) drawn only in `#2E323E`. The bars are 24 units apart, including across the tile edge, so the tiles join without a seam. A global `hr` rule in style.css uses the file as a `repeat-x` background with no border, and adds a faint light edge so it shows on the dark sky. The pages have no `<hr>` today, so no dividers are placed. Any `<hr>` added later is styled with no extra markup.
- **Ground fog**: each stone has a `.tombstone__fog` span with `aria-hidden="true"`, created by `createFog()` in `tombstone.js` for college stones and written into `index.html` for the Add College and Deadline Tracker stones. It is wider than the stone (`left` and `right` of -25%), spills below the base, ignores the pointer, and is a blurred set of radial gradients (`filter: blur(7px)`, set once and never animated). The `fogDrift` keyframe moves it with `translateX` between -8% and 8% and fades the opacity between 0.75 and 1, over 24 seconds, alternating. Neighboring cards use negative `animation-delay` values so they drift out of step. A shared `.scenery__fog` strip behind the graveyard uses the same keyframe over 45 seconds.
- **Constraints**: keyframes still animate only `transform` and `opacity`. The single 768px breakpoint still holds. Every new animated selector is listed in the `prefers-reduced-motion` block at the end of animations.css, which an automated test enforces.

### 3.5 Delete From the Detail View

Delete lives in the detail dialog, not on the tombstone card.

- `index.html` has `#detail-delete-button` ("Delete college", class `btn btn--delete`) inside `.detail-danger`, after the status box and the message line. It is red (`#b81d1d` gradient, white text).
- `modal.js` takes an `onDelete(college)` callback in `initDetailModal`. The button is disabled when no callback exists, and `aria-label` is set to `Delete <college name>` each time the dialog opens. A click disables the button, awaits the callback, and closes the dialog only when the callback resolves `true`. A result of `false` (cancelled or failed) keeps the dialog open. A thrown error shows `Could not delete: <reason>` in `#detail-status-message`. The button is enabled again afterwards. A late answer is ignored if another college has been opened by then.
- `graveyard.js` exports `requestDeleteCollege(college)`. It asks `confirm()`, ignores a second request for the same college while one runs, calls the `onDelete` callback from `initGraveyard`, and removes the card only after that succeeds. It returns `true` when the college was deleted.
- `app.js` wires both together. `deleteCollegeOnServer` calls `DELETE /api/colleges/:id` (a 404 counts as already deleted), clears the cached deadline, and removes the lane from the deadline tracker. If a delete fails while the dialog is open, `showDeleteError` writes the message inside the dialog. Otherwise it goes above the graveyard.
- The "zombie falls on the card" animation sits at `bottom: 0.5rem` of the card, since there is no button under the stone.

### 3.6 Pixel-Art Visual Identity (implemented)

This implements requirements section 3.6, and replaces the blurred and soft details of section 3.4 above. Where 3.4 and this section differ, this section is current: the fonts, the moon, the mist, the stones, the shadows and the gate are now pixel art. Behaviour, data and API are unchanged.

**Decisions**
- Pixel art replaces every blur, glow and soft gradient.
- Fonts: Silkscreen (title, buttons, small labels), Pixelify Sans (headings, tombstone names, dialog titles), Plus Jakarta Sans (body, forms, details). Fraunces is removed.
- Orange (header, highlights, submit button) and red (Delete button) stay for now, to be reviewed after the owner has seen the look.
- The Plants vs. Zombies lawn stays, drawn in pixel art.

**Pixel grid and art**
- One art pixel is 4 CSS px (`--px`). Every sprite is an SVG file in `frontend/assets/`, drawn on an integer grid by `scripts/make-pixel-assets.js` (`npm run assets`) with `shape-rendering="crispEdges"`, and shown with `image-rendering: pixelated`. The tool uses fixed palettes and a seeded random generator, so a rerun writes identical files. A test regenerates the files into a temporary folder and compares them byte for byte.
- Files: `moon`, `clouds`, `hills`, `trees` (twisted trees, crosses, headstones, iron fence, ornamental gate, bushes, plants), `ground` (grass, flowers and a cobblestone path), `mist` and `mist-strip`, the stones (`stone-rounded` and its `-add`, `-deadline` and `-submitted` edge colours, `stone-slab`, `stone-pointed`, `stone-cross`, `stone-arched`, `stone-mini`), `stone-wear` (cracks, chips, moss), `gate-divider`, `lawn`, `zombie`, `sunflower`.
- Hard edges everywhere: no `blur()`, no radial or conic gradients, no `border-radius`, and every shadow has a blur of 0. The sky and the header are flat colour bands (hard-stop linear gradients). Tests enforce all of this.

**Palette** (CSS variables in `:root`): navy, charcoal, indigo and purple for the night; royal blue, electric blue, cyan, teal and lavender for the environment; pixel yellow and magenta for accents. Text and controls reach 4.5:1 contrast. A test computes the WCAG ratio for 22 text and background pairs, including the three stone shading bands.

**Components**
- **Tombstones**: the stone sprite is the `::before` of `.tombstone`, drawn as a nine-slice `border-image` (76 px corners, 64 px base), so the outline and corners keep their size while the stone grows with the name. `::after` lays the wear sprite over it. Each shape modifier has its own sprite. The Add College (orange), Deadline Tracker (purple) and submitted (green) stones swap only the edge colour. A hard `drop-shadow` with no blur grounds the stone.
- **Mist**: dithered pixels at two opacities (a 4 x 4 Bayer pattern), thickest at the bottom. The card mist and the shared strip are tiles that slide sideways in 4 px steps.
- **Interface**: dialogs are dark indigo dialogue boxes with a pale 4 px border, a royal-blue inner frame and an 8 px hard drop shadow. Buttons use Silkscreen and have five distinct states: default (raised, with a hard shadow), hover (electric blue), focus (a yellow 4 px frame), active (pressed down 4 px) and disabled (flat and dim). The pressed status button is pixel yellow. Fields are dark with a lavender-blue border and a yellow focus frame. The ink colours live in `:root`, so the form, the list and the details share one scheme.
- **Lawn**: lanes use a checkered lawn tile. The zombie is now a single element whose background is the zombie sprite (`buildZombie` no longer creates body-part spans). The sunflower is an 18 x 18 sprite (4.5rem) with no text, aligned to the right edge of the lane end. At the finish the zombie ends 4rem past the walking path, which stops 9.5rem from the edge, so the 4.5rem sunflower and the 0.5rem edge gap leave room between them and the zombie never overlaps the sunflower. A test checks this arithmetic from the CSS, including the walk bob. The college name is on a wooden sign (`lane-sign.svg`, a nine-slice board, and `lane-sign-post.svg`) at the bottom-left of the lane. The sign is 8.5rem wide, and the walking path starts 9.5rem from the left, so the zombie never covers it. `laneSignLayout(name)` in deadline-tracker.js picks the font size and line count from the length of the name: it tries one, two, then three balanced lines, takes the first that allows at least 0.75rem, and otherwise the largest size possible, never below 0.6rem and never above 1.1rem, rounded down to 0.05rem. The estimate uses 0.62em per character against 6rem of text width, a little generous, so the text never spills out. The sign shows at most four lines, with an ellipsis for anything longer, and its title holds the full name. The days label sits on a dark chip so it stays readable on the bright lawn.

**Motion**
- Every animation and transition uses `steps()` timing, and keyframe moves are multiples of 4 px, so motion reads as frames. The rumble holds each pose (`steps(1, end)`) and still tilts at most 1.5 degrees. The reveal rises in five steps. The zombie walks in four frames and moves along its rail in 16 steps. The card mist moves 4 px per step over 24 seconds, the background strip 4 px per step over 45 seconds.
- `parallax.js` rounds every layer offset to a whole art pixel (`PIXEL = 4`), so the scenery never shimmers.
- Everything stays in the reduced-motion block.

### 3.7 Easter Eggs: Owner Decisions

These are the owner's answers to the task 58 questions for requirements section 3.8. Task 66 expands this section with the component design.

- **Setting**: a small pixel-style toggle in the page header on both `index.html` and `deadlines.html`. It is on by default for new visitors.
- **Frequency**: the scheduler checks every 30 seconds with a 15% chance per check. At least 2 minutes must pass after the previous event ends or is dismissed before another can start.
- **Scope of "jumpscare"**: every event stays in the background behind interactive content. Nothing ever covers the screen or the foreground.
- **Easter egg tombstones**: 3 decorative, unlabeled tombstones in the graveyard scenery, each with its own hidden pixel-art animation: a skeleton hand pops up from the dirt, waves and sinks back; a ghost rises out of the stone and floats away; bats fly out. Each is keyboard-focusable with an accessible label. College, Add College and Deadline Tracker tombstones are unchanged.
- **Sound**: in scope. An opt-in sound toggle sits next to the events toggle in the header. It is off by default and plays sound only after a user gesture.

## 4. Backend Architecture

### 4.1 API Endpoints

All routes are under `/api`. Any unknown `/api` path returns the JSON 404 envelope, never an HTML page.

**Health and Readiness**
- GET /api/health - Liveness: server status and environment. Does not touch the database. Not rate limited.
- GET /api/ready - Readiness, and Render's health check path. Runs `SELECT 1` through `pingDatabase(2000)`. Returns 200 `{ success: true, status: 'ready', database: 'ok', timestamp }` when the database answers within 2 seconds, otherwise 503 `{ success: false, status: 'Database unavailable', code: 'DATABASE_UNAVAILABLE', database: 'unavailable', timestamp }`. Sends `Cache-Control: no-store`. Registered before the rate limiters, so it is never limited. The response never includes the error, host, user or URL; a failure logs "Readiness check failed for <host>/<database>". `/api/health` stays separate because test suites use it as a liveness signal while the database is intentionally down.

**Students**
- POST /api/students - Create an anonymous student. The browser stores the returned ID in localStorage. Has its own tight rate limit.

**College Management**
- GET /api/colleges?studentId=<id> - Retrieve the student's saved colleges
- POST /api/colleges - Add a new college. Body: `studentId, name, state, location, majors, scorecardId`. `majors` is an optional array of strings, normalized by `normalizeMajors()` in `backend/utils/majors.js` (trim, drop empty, case-insensitive dedupe keeping the first spelling and order, then at most 20 majors of at most 100 characters). A majors error returns 400 `ADD_ERROR` with "Majors must be a list of text", "Each major must be 100 characters or fewer" or "You can add up to 20 majors", and nothing is saved. Returns 409 `DUPLICATE_COLLEGE` when the student already has that college. `acceptanceRate` and `acceptance_rate` are ignored.
- PATCH /api/colleges/:collegeId - Update college details (name, state, location). `majors` is ignored here, because majors are read-only in the detail view.
- DELETE /api/colleges/:collegeId - Remove a college, its application and its checklist items in one transaction
- Every college response uses the column list `id, student_id, name, state, location, majors, scorecard_id, created_at`, so no response carries an acceptance rate.

**Supplemental Checklist** (`routes/checklist.js`, mounted at `/api/colleges/:collegeId/checklist` before `/api/colleges`)

| Method and path | Body | Success | Errors |
| --- | --- | --- | --- |
| `GET /api/colleges/:collegeId/checklist` | none | 200, items ordered by `created_at, id` | 400 `INVALID_ID`, 404 `COLLEGE_NOT_FOUND` |
| `POST /api/colleges/:collegeId/checklist` | `{ text }` | 201, the item | 400 `CHECKLIST_TEXT_REQUIRED` ("Enter text for the checklist item."), 400 `CHECKLIST_TEXT_TOO_LONG` (over 200 characters), 400 `CHECKLIST_LIMIT` (over 50 items), 400 `INVALID_ID`, 404 `COLLEGE_NOT_FOUND` |
| `PATCH /api/colleges/:collegeId/checklist/:itemId` | `{ done }` (boolean) | 200, the item with a new `updated_at` | 400 `INVALID_DONE`, 400 `INVALID_ID`, 404 `CHECKLIST_ITEM_NOT_FOUND` (also for another college's item) |
| `DELETE /api/colleges/:collegeId/checklist/:itemId` | none | 200, the deleted item | 400 `INVALID_ID`, 404 `CHECKLIST_ITEM_NOT_FOUND` |

Item shape: `{ id, college_id, text, done, created_at, updated_at }`. Text is trimmed before it is saved. Every item query filters by both `college_id` and `id`, so one college's items cannot be read or changed through another college's path. An add locks the college row, so concurrent adds cannot pass the 50-item limit. All checklist routes return 503 `DATABASE_UNAVAILABLE` during a database outage.

**College Lookup (Scorecard Integration)**
- GET /api/lookup/college?name=<collegeName> - Search the U.S. College Scorecard API. Has its own rate limit.

**Applications and Status**
- POST /api/applications - Create the application for a college (deadline and status). Returns 409 for a second application on one college.
- GET /api/applications/:collegeId - Read the application
- PATCH /api/applications/:collegeId/status - Update application status (for example "submitted")

**Deadline Tracking**
- GET /api/deadlines/:collegeId - Get deadline info (remaining days, zombie position)
- PATCH /api/deadlines/:collegeId - Update the deadline date

### 4.2 Request/Response Format

All endpoints return JSON:

**Success Response**
```json
{
  "success": true,
  "data": { /* entity data */ },
  "message": "Operation completed"
}
```

**Error Response**
```json
{
  "success": false,
  "error": "Error message",
  "code": "ERROR_CODE"
}
```

### 4.3 External API Integration

**U.S. College Scorecard API**
- Endpoint: https://api.data.gov/ed/collegescorecard/v1/schools.json
- Query parameters: school name, API key, `fields=id,school.name,school.state,school.city`, `per_page=10`
- Response fields used: `id`, `school.name`, `school.state` (converted to the full state name) and `school.city` (the location). No admissions data is requested.

### 4.4 Business Logic

**Deadline Calculation**
```
zombieProgress = (daysElapsed / totalDays) * 100
zombiePosition = (zombieProgress / 100) * trackWidth
```

**Completion Animation Trigger**
- When application status = "Submitted", remove zombie and show completion state

## 5. Database Schema

### 5.1 Tables

**students**
```
id (UUID, primary key, default gen_random_uuid())
email (varchar 255, unique, not null)   -- a unique placeholder, there is no sign-in yet
name (varchar 255, not null)
created_at (timestamp)
```

**colleges**
```
id (UUID, primary key)
student_id (varchar 255)                 -- holds students.id, no foreign key constraint
name (varchar 255, not null)
state (varchar 50)                       -- full name, such as "Massachusetts"
location (varchar 255)
majors (TEXT[], not null, default '{}')  -- normalized list, at most 20 entries of 100 characters
scorecard_id (varchar 50, for API reference)
created_at (timestamp)
```

The `acceptance_rate` column was dropped by `migrate-majors-checklist.js`. Majors are a `TEXT[]` column rather than a table, because they are always read and written with their college, have no attributes of their own, and are never queried across colleges. The case-insensitive uniqueness is enforced by `normalizeMajors()` on the server.

**college_checklist_items**
```
id (UUID, primary key, default gen_random_uuid())
college_id (UUID, not null, foreign key → colleges, ON DELETE CASCADE)
text (varchar 200, not null, CHECK (btrim(text) <> ''))
done (boolean, not null, default false)
created_at (timestamp)
updated_at (timestamp)
```

**applications**
```
id (UUID, primary key)
student_id (varchar 255)
college_id (UUID, not null, foreign key → colleges, ON DELETE CASCADE)
status (varchar 50: pending, submitted, accepted, rejected, waitlisted; default pending)
deadline_date (date)
days_remaining (int)
submitted_at (timestamp, nullable)
created_at (timestamp)
updated_at (timestamp)
```

### 5.2 Key Indexes

- colleges.student_id - For fast retrieval of a student's colleges
- applications.student_id - For fast retrieval of a student's applications
- applications.college_id - For deadline queries
- applications.college_id (unique) - One application per college
- applications.deadline_date - For deadline ordering
- college_checklist_items.college_id (`idx_checklist_college_id`) - For loading one college's checklist

`backend/db/init.js` runs `schema.sql` and is safe to repeat. `migrate-full-state-names.js` and `migrate-unique-application.js` bring older databases up to date.

### 5.3 Migration: Majors, Checklist and Acceptance Rate Removal

`backend/db/migrate-majors-checklist.js` (`npm run db:migrate`) brings an existing database up to date. It is safe to run again.
- Prints the database host and name (never the password). `--report` prints the current state and changes nothing.
- Saves `id, name, acceptance_rate` of every row that had a rate to a JSON file in the OS temp folder before the column is dropped.
- In one transaction: adds `colleges.majors TEXT[] NOT NULL DEFAULT '{}'` (existing colleges get an empty list), creates `college_checklist_items` and `idx_checklist_college_id` (`IF NOT EXISTS`), drops `colleges.acceptance_rate` (`IF EXISTS`), and rolls back if the college row count changes.
- Run order for an existing database: back up, migrate, then start the new code, because the new code reads the `majors` column.
- After a successful connection test at startup, the server checks the schema (`majors` present, checklist table present, `acceptance_rate` gone). If it is out of date it logs "Database schema is out of date. Run npm run db:migrate." and keeps running.

## 6. File Structure

```
spooky-college-planner/
├── frontend/
│   ├── index.html
│   ├── deadlines.html
│   ├── css/
│   │   ├── style.css (fonts, theme, layout, scenery, stones, dialogs)
│   │   └── animations.css (zombie, reveal, rumble, fog, reduced motion)
│   ├── fonts/ (self-hosted woff2: Silkscreen, Pixelify Sans, Plus Jakarta Sans)
│   ├── assets/ (pixel-art SVG sprites, see section 3.6)
│   ├── vercel.json (Vercel hosting: security headers, /api proxy to Render with x-origin-secret)
│   └── js/
│       ├── app.js (main app controller)
│       ├── api/
│       │   ├── client.js (API communication)
│       │   └── student.js (anonymous student ID)
│       └── ui/
│           ├── graveyard.js (graveyard rendering, delete request)
│           ├── tombstone.js (tombstone card and fog)
│           ├── deadline-tracker.js (zombie lanes)
│           ├── modal.js (detail view, majors, supplemental checklist, delete button)
│           ├── form.js (add-college form)
│           ├── majors.js (majors chips)
│           ├── missing-info.js (dialog for details the lookup could not find)
│           ├── states.js (state names)
│           ├── parallax.js (scenery layers)
│           └── wobble.js (tap rumble on touch screens)
├── backend/
│   ├── server.js (Express setup, routes, origin-secret check; static frontend outside production only)
│   ├── routes/ (colleges, checklist, applications, deadlines, lookup, students)
│   ├── controllers/ (one per route file)
│   ├── middleware/
│   │   ├── errorHandler.js
│   │   ├── cors.js
│   │   ├── originSecret.js (x-origin-secret check, req.viaVercel)
│   │   └── security.js (helmet, rate limits keyed on the visitor IP)
│   ├── db/
│   │   ├── connection.js (PostgreSQL pool, DATABASE_SSL, testConnection, pingDatabase, checkSchema)
│   │   ├── errors.js (DatabaseUnavailableError, wrapError, sendError)
│   │   ├── startupChecks.js (checkDatabaseUrl, checkOriginSecret, decideStart)
│   │   ├── init.js, schema.sql, migrate-*.js (migrate-majors-checklist.js is npm run db:migrate)
│   │   └── testConnection.js
│   ├── utils/ (dates.js, states.js, majors.js)
│   └── config/ (env.js, .env.example)
├── tests/ (node --test, jsdom, a live backend for the API tests)
├── render.yaml (Render blueprint: API service and database)
├── DEPLOY.md (Vercel and Render steps)
└── package.json
```

## 7. Development Workflow

### 7.1 Setup Steps

1. Install Node 24 and run `npm ci`. Dependencies: express, pg, cors, dotenv, axios, helmet, express-rate-limit, morgan. Dev: jsdom.
2. Configure PostgreSQL locally.
3. Copy `backend/config/.env.example` to `.env` in the project root and fill it in.
4. Create the tables with `npm run db:init`. On a database created before majors and the checklist, back it up and run `npm run db:migrate` (section 5.3).
5. Start the server with `npm start` (port 3000, or `PORT`). Outside production Express also serves the frontend, so open http://localhost:3000/. Leave `ORIGIN_SECRET` unset locally, because the local pages send no `x-origin-secret` header.
6. Run the tests with `npm test`.

### 7.2 Environment Variables

```
DATABASE_URL=postgresql://user:password@localhost:5432/spooky_planner
DATABASE_SSL=false                  # true for a hosted database's external URL
COLLEGE_SCORECARD_API_KEY=your_api_key_here
NODE_ENV=development                # production turns on trust proxy and the startup checks below
PORT=3000                           # the host sets this in production
CORS_ORIGIN=                        # optional, extra allowed origins, comma separated
# ORIGIN_SECRET=<64 hex characters>  # production: required, at least 32 characters, same value as in Vercel; unset locally
RATE_LIMIT_MAX / RATE_LIMIT_LOOKUP_MAX / RATE_LIMIT_WINDOW_MS
RATE_LIMIT_STUDENTS_MAX / RATE_LIMIT_STUDENTS_WINDOW_MS
# ALLOW_LOCAL_DATABASE_URL=true     # tests only; never set on Render
```

**Env loading.** `backend/config/env.js` exports `loadEnv()`, which loads `<root>/.env` and then `backend/config/.env` by absolute path (built from `__dirname`), so the settings are the same whatever directory the server or a script starts from. dotenv never overrides a value already in `process.env`, so values from the Render dashboard or Blueprint win. It runs once per process and returns the paths of the files that existed, never their values. It is the first statement of `server.js`, `connection.js` (before the pool is created), `init.js`, `testConnection.js` and every `migrate-*.js` script. On Render neither file exists, because both are git-ignored.

**Startup order** (`startServer()` in `server.js`):
1. `decideStart(process.env)` runs `checkDatabaseUrl()` from `backend/db/startupChecks.js`, a pure function. It refuses an unset or blank `DATABASE_URL` ("DATABASE_URL is not set. Set it to the Internal Database URL of spooky-planner-db."), an unparsable one ("DATABASE_URL is not a valid connection URL."), one with no host, and one whose host is `localhost`, `127.0.0.1` or `::1` after lowercasing and removing brackets and a trailing dot ("DATABASE_URL points at localhost (<host>). ..."). Messages name the host at most, never the user, password or URL. `ALLOW_LOCAL_DATABASE_URL=true` skips only the local-host rule, and in production it logs "ALLOW_LOCAL_DATABASE_URL is set. Do not use it on Render." After the URL, `checkOriginSecret()` refuses an unset or blank `ORIGIN_SECRET` ("ORIGIN_SECRET is not set. ...") and one shorter than 32 characters after trimming ("ORIGIN_SECRET is shorter than 32 characters. ..."). Its messages never contain the value. Outside production an unset secret is normal and gives no warning; a short one gives a warning.
2. In production a failed check writes the message to stderr and exits with code 1 before the port opens. Outside production the server warns (no warning for a localhost URL) and continues.
3. `testConnection()` logs `Database: <host>/<database> (TLS: off|require|verify)`, then "Database connection successful" or "Database connection failed" with "Check DATABASE_URL. Env files loaded: <paths or none>." In production a failure exits with code 1 ("Exiting: the database connection failed in production.") without listening.
4. After a successful connection, `checkSchema()` warns when the schema is out of date (section 5.3).
5. Only then `app.listen(PORT, '0.0.0.0')`. Outside production the server listens whatever the result of steps 1 to 4.

### 7.3 Deployment (frontend on Vercel, API and database on Render)

Vercel hosts `frontend/` as plain static files with no build (Root Directory `frontend`, Framework Preset "Other"). `frontend/vercel.json` uses `routes` only, because `routes` cannot be combined with `rewrites` or `headers`: a first route for every path adds the security headers with `continue: true`, the `/api/(.*)` route forwards to `https://spooky-college-planner.onrender.com/api/$1` with a `request.headers` transform that sets `x-origin-secret` from the Vercel environment variable `ORIGIN_SECRET`, and `{ "handle": "filesystem" }` serves the files. `op: set` replaces any header the visitor sent, so the secret cannot be supplied from outside. The API client uses relative URLs, so the browser only talks to its own Vercel domain and no CORS setup is needed. Preview deployments work the same way when `ORIGIN_SECRET` is set for the Preview environment, and they share the production API and database.

One Render web service runs the Express API, with a Render PostgreSQL database. In production Express serves no static files, so `/` on Render returns the JSON 404. Outside production it serves `frontend/` for local development. `render.yaml` describes the service and the database, with `DATABASE_URL` taken from the database and `COLLEGE_SCORECARD_API_KEY` and `ORIGIN_SECRET` entered in the dashboard (`sync: false`). `DATABASE_URL` comes from `fromDatabase: spooky-planner-db` (`property: connectionString`, the Internal Database URL) and must not be overridden in the dashboard; `NODE_ENV=production` and `DATABASE_SSL=false`. The health check path is `/api/ready`, so Render waits for the database before routing traffic to a new deploy and marks an instance unhealthy when the database goes away. In production the server refuses to start with a missing or local `DATABASE_URL`, a missing or short `ORIGIN_SECRET`, or a failed connection test, so a misconfigured deploy fails instead of serving errors. `render.yaml` never sets `ALLOW_LOCAL_DATABASE_URL` and has no `preDeployCommand` (free plan). `DEPLOY.md` has the steps: run `npm run db:init` once, then `npm run db:migrate` before or with the deploy that adds majors and the checklist. Steps that need the Render or Vercel account (checking `DATABASE_URL` in the Environment tab, running the migration against Render, "Deploy latest commit", creating the Vercel project, setting `ORIGIN_SECRET` on both) are manual steps for the owner. When moving from the old single-host deploy, `ORIGIN_SECRET` goes on Render before the new code is pushed, because the new code exits at start without it. A visitor's student ID lives in localStorage, which belongs to one domain, so saved colleges from the `onrender.com` site do not appear on the Vercel domain.

## 8. Error Handling & Validation

### 8.1 Frontend Validation

- College name must not be empty
- Deadline date must be today or later (a date in the past is rejected before any request)
- API calls include timeout handling (5s)

### 8.2 Backend Validation

- Duplicate college check per student
- Valid date formats
- Majors: an array of strings, at most 20 after dedupe, each at most 100 characters (400 `ADD_ERROR`)
- Checklist: non-blank text of at most 200 characters, at most 50 items per college, `done` must be a boolean, ids must be UUIDs
- `acceptanceRate` and `acceptance_rate` in a request are ignored
- API rate limiting consideration for Scorecard API

### 8.3 Error Recovery

- If Scorecard API fails, show user message and allow manual entry
- Network errors display retry button
- Database errors logged server-side
- A failed save keeps the form data, including the majors chips

### 8.4 Database Unavailable (`DATABASE_UNAVAILABLE`)

`backend/db/errors.js` turns database connection failures into one safe error.
- `isConnectionError(err)` is true for the codes `ECONNREFUSED`, `ENOTFOUND`, `EAI_AGAIN`, `ETIMEDOUT`, `ECONNRESET`, `EHOSTUNREACH`, `ENETUNREACH` and PostgreSQL `57P01`, `57P03`, `3D000`, `28P01`, `28000`; for an `AggregateError` whose inner errors all match; and for pg's connect-timeout and "Connection terminated" messages.
- `DatabaseUnavailableError` has status 503, code `DATABASE_UNAVAILABLE` and the message "The database is unavailable right now". The driver error stays on `cause` for the server log only.
- The exported `query()` and `connect()` in `connection.js` rethrow connection failures as `DatabaseUnavailableError`. Controllers use `wrapError(error, prefix)`, which keeps that error and app errors with a known code (`DUPLICATE_COLLEGE`, `DUPLICATE_APPLICATION`) and prefixes anything else. Routes use `sendError(res, error, status, code)`, which sends 503 `DATABASE_UNAVAILABLE` for an outage and the route's own status and code otherwise.
- The client never sees the password, user name, URL or the raw driver text such as `ECONNREFUSED`. The Add College form shows "Could not add college: The database is unavailable right now. Your details are still here, so you can try again." and keeps its data.

## 9. Performance Considerations

- **Database queries**: Use indexes on student_id and college_id
- **API caching**: Cache Scorecard API results to reduce external calls (not implemented yet. The lookup rate limit protects the external API for now.)
- **Frontend rendering**: Lazy load detail views to keep initial load light
- **Scrolling performance**: Use CSS transforms for smooth horizontal scrolling

## 10. Security Considerations

- **Input validation**: Sanitize user inputs (college names, dates, states). College names are written to the page with `textContent`, never `innerHTML`.
- **CORS**: The browser calls `/api` on its own Vercel domain and Vercel forwards it, so the requests are same-origin and need no configuration. Locally, Express serves the pages and the API from one host. `CORS_ORIGIN` lists any extra allowed origins.
- **Origin secret**: `backend/middleware/originSecret.js` runs on `/api` after `/api/health` and `/api/ready` and before the rate limiters. When `ORIGIN_SECRET` is set, a request without a matching `x-origin-secret` header gets 403 `{ success: false, error: 'Forbidden', code: 'FORBIDDEN_ORIGIN' }`, and a matching one is marked `req.viaVercel = true`. The header and the secret are compared as SHA-256 digests with `crypto.timingSafeEqual`, so any length is safe. The secret is read once at startup, and rejected requests are logged without the header value or the query string. With it unset (local development only) every request passes.
- **Security headers**: helmet with a content security policy that allows only the app's own scripts, styles, fonts and images (`'self'`, plus `data:` images and inline styles set at runtime). `upgrade-insecure-requests` is on in production. On Vercel the pages get the same headers from `frontend/vercel.json`, and `tests/vercel-config.test.js` checks that they match helmet's production headers directive for directive.
- **Rate limiting**: express-rate-limit, counted in memory per client IP. A general limit on `/api`, a tighter one on `/api/lookup`, and the tightest on `POST /api/students`. Over the limit returns 429 with the code `RATE_LIMITED`. `trust proxy` is set to one hop in production. For a request marked `req.viaVercel`, the limits count the leftmost `X-Forwarded-For` entry, which Vercel sets to the visitor's IP, so visitors do not share Vercel's address. Every other request, or one whose leftmost entry is not a valid IP, uses `req.ip`. Both go through `ipKeyGenerator`, which groups IPv6 addresses by /56. A spoofed `X-Forwarded-For` without the secret is refused before any limit runs.
- **Environment secrets**: Keep API keys, the database URL and `ORIGIN_SECRET` in `.env` or the host's settings, never in git. Logs show only the database host and name.
- **SQL injection prevention**: Use parameterized queries with the pg library.
- **Known limitation, no login**: anyone with a student UUID can read and change that student's data. The UUID is random and stays in the browser's localStorage, so it works like a secret link, but it is not access control. User authentication is listed under future enhancements.

## 11. Testing Strategy

### 11.1 Unit Tests
- API endpoint logic (request validation, response format)
- Database query functions
- Deadline calculation logic

### 11.2 Integration Tests
- Scorecard API integration
- Full workflow: college lookup → add → track deadline → submit

### 11.3 E2E Tests (Manual/Automation)
- Graveyard display renders correctly
- Zombie animation tracks deadline properly
- Detail view modal opens and closes
- Deleting a college from the detail view removes it, and it stays gone after a refresh
- Automated: `npm test` runs the whole suite (jsdom for the frontend, a live backend and database for the API)

## 12. Future Enhancements

- User authentication (login/signup)
- Multiple student profiles
- Notes per college
- Email deadline reminders
- Export application timeline
- Mobile app version

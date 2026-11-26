requirements.md
# [name placeholder] - Requirements

## 1. Project Goal
[name placeholder] is a web application designed to help students organize college research into a visual format to simplify tracking and comparison. 

## 2. User Stories
As a high school student, I want to view my college research in a consolidated space so that I can clearly compare school stats and details.
As a student managing multiple applications, I want to see my schools represented visually as tombstones so that managing my list feels doable.

## 3. Functional Requirements

### 3.1 Graveyard Layout & Tombstones
The system shall render a horizontally scrollable graveyard interface displaying a tombstone card for each saved college. When a college is added, its tombstone shall rise up out of the grass with a reveal animation. The graveyard also shall display two special tombstones: an "Add College" tombstone, which opens a dialog containing the add-college form, and a "Deadline Tracker" tombstone, which opens the separate deadline page.
When a user clicks on a specific tombstone card, the system shall display a zoomed-in detail view showing the college's location, state, majors, deadline, and supplemental checklist (section 3.7). A tombstone card shall show only the college name, plus the existing submitted checkmark once the application is submitted. Tombstone cards shall not carry a delete button. The detail view shall have a red Delete button below the application status box. After the user confirms, the system shall delete the college, close the detail view and remove the tombstone. If the delete fails, the detail view shall stay open and show the error.

### 3.2 Plants vs. Zombies Deadline Tracker
The system shall display, on the separate deadline page, a horizontal deadline track where a zombie icon advances progressively toward a target line as the application deadline draws closer. The deadline page shall be styled to resemble the lawn screen of the Plants vs. Zombies game, with horizontal lanes of grass and a zombie that walks along the lane toward the target. The deadline page shall show one lane per tracked college. Each lane has its own zombie, drawn in detail, that walks from the left toward a sunflower at the right end of the lane. The college name is written on a pixel-art wooden sign standing in the grass at the bottom-left end of the lane. The text size follows the length of the name: short names are shown large on one line, and longer names are smaller and wrap onto up to four lines, so the name always fits on the sign. The sunflower shows no text. The zombie shall never overlap the sunflower, including when the deadline is one day away. The days remaining appear on the space between the zombie and the sunflower. When the user clicks "Mark as completed" on a lane, the system shall play a zombie death animation, replace the zombie's position with a tombstone showing the completion date, and record the application as submitted. When days remaining reaches 0, the system shall replace the sunflower with a tombstone that reads "deadline has passed."
When a user inputs or updates a college deadline, the system shall calculate the remaining days and automatically position the zombie icon along the timeline track.
When a user marks an application status as "Submitted", the system shall trigger a completion animation (e.g., removing or defeating the zombie icon). The defeat animation shall make the zombie fall backward and shed a short burst of dirt particles.

### 3.3 Feature Area: Auto-Fill College Lookup
When a user types and selects a college name in the input form, the system shall query the external U.S. College Scorecard API to fetch institutional data.
The system shall automatically populate form fields with the retrieved data, namely the school's location (city) and state, reducing manual data entry.
If a college name is not found in the database or the API request fails, the system shall notify the user and allow them to manually enter the location and state.
The system shall not ask for, autofill, store, return, or display an acceptance rate anywhere in the application. An API request that sends `acceptanceRate` or `acceptance_rate` is accepted as if the field were absent.

### 3.4 Night Graveyard Theme & Tombstone Variety

The system shall render the graveyard ground as grass, with muted gray-green tombstones standing on it. The night sky shall appear above the graveyard. The system shall render the moon as a detailed pixel-art element with surface craters and a glow made of hard-edged rings (see section 3.6).
The system shall render the header in dark purple with orange highlights. Orange (header and highlights) and red (the Delete button) stay for now, and will be reviewed once the pixel-art look has been seen. The system shall render dialogs in colors that contrast with the page background, so they remain visible against it.
The system shall keep all text legible without a white outline around the letters. Bright text on a dark background uses a hard-edged dark shadow. Dark text on a stone uses a light letterpress edge instead of an outline.
The system shall render each tombstone with detailed styling, including stone edges, carved detail, weathering, and shadows.
The system shall render tombstones in a variety of shapes, including at least rounded-top, pointed-top, cross, slab, and arched shapes.
In a future release, the system shall assign each tombstone a shape based on the college's ranking category, so that colleges in the top 10 and colleges in the top 50 display different shapes. The ranking data source is not yet defined and is out of scope for the current release.

### 3.5 Visual Polish: Typography, Depth & Atmosphere

Section 3.6 (pixel-art visual identity) takes precedence over this section wherever they differ. In particular, every blurred gradient, soft glow and soft shadow described here is replaced by hard-edged pixel art, and the fonts follow section 3.6.5.

**Fonts.** The system shall set the title, buttons and small labels in Silkscreen, section headings, tombstone names and dialog titles in Pixelify Sans, and body and smaller paragraph text in Plus Jakarta Sans (section 3.6.5). Each font shall have a fallback stack so text stays readable while the font loads. Fraunces is no longer used.

**Embossed typography.** The system shall render headers and other large display text with an embossed look, as if pressed or raised from the surface, using layered highlights and hard-edged one-pixel-step shadows (no blur). The embossing shall keep the text legible against its background and shall not use a white outline.

**Parallax scenery.** The system shall render the night scenery in several layers that move at different speeds as the user scrolls, so that distant layers move slower than near layers. From farthest to nearest the layers are: the glowing moon, faint clouds, hills, and twisted trees with graveyard silhouettes, all drawn as pixel art. Layer positions move in whole-pixel steps. The layers shall sit behind the tombstones and shall not block clicks or reduce text legibility. Both the page scroll and the graveyard's sideways scroll move the layers, on every page. Under reduced motion the layers shall stay fixed in place.

**Wobbly stones.** When the pointer hovers over a tombstone card, the system shall tilt that card by 1 to 2 degrees with a short, subtle "earth rumble" motion, as if something were knocking from underneath. The card shall settle back when the pointer leaves. On touch screens, tapping a card shall play the same motion once. The motion shall not change the card's click target or move neighboring cards.

**Victorian gate dividers.** The system shall style every horizontal rule (<hr>) as a custom pixel-art border in place of a plain line. The border shall be inspired by Victorian cemetery gates, with thin vertical bars, spearhead tips and delicate scrollwork, drawn in dark charcoal (#2E323E) on the pixel grid. The border shall scale to the width of its container and repeat sideways. The current pages contain no <hr>, so no dividers are added yet. The style applies to any <hr> added in the future.

**Drifting ground fog.** The system shall place a semi-transparent pixel-art mist layer over the bottom of the tombstone cards that drifts slowly and horizontally, so the stones look like they rise out of mist. The mist is built from hard-edged stepped and dithered bands. It shall not use blur or soft gradients, and its drift moves in whole-pixel steps. Each tombstone card has its own fog layer, and one shared fog strip also drifts in the background behind the graveyard. The fog shall not intercept clicks and shall not hide the text on a card.

All new motion (parallax, wobble, fog) shall use only transform and opacity, and shall be disabled when the operating system requests reduced motion.


### 3.6 Pixel-Art Visual Identity

#### 3.6.1 Overall Visual Style

The system shall use a cohesive retro 16-bit pixel-art visual style inspired by classic RPG and adventure games.

The visual style shall be applied consistently across the homepage, college detail views, dialogs, and deadline tracker.
All pixel art shall sit on one pixel grid of 4 CSS px. Edges shall be hard, with no blur, no anti-aliased curves and no soft gradients, so no element is blurred or smoothed.

The interface shall use actual pixel-art graphics or deliberately constructed pixel-style elements rather than applying pixelation filters to existing illustrations.

The visual environment shall communicate a cozy, whimsical, and slightly spooky nighttime graveyard atmosphere.

The system shall avoid realistic photography, painterly illustrations, and generic modern dashboard styling.

#### 3.6.2 Color Palette

The system shall use a dark nighttime color palette consisting primarily of deep navy, charcoal, indigo, and purple.

Environmental elements shall incorporate royal blue, electric blue, cyan, teal, and muted lavender.

Interactive elements shall use high-contrast accent colors, including pixel yellow, magenta, and electric blue.

Orange (header, highlights) and red (the Delete button) are kept for now, as agreed. The palette will be reviewed after the pixel-art look has been seen.
Text and interactive controls shall reach a contrast ratio of at least 4.5:1 against their backgrounds.

#### 3.6.3 Pixel-Art Environment

The homepage shall display a cohesive pixel-art graveyard environment.

The environment shall include (on the homepage, with the sky, moon, clouds and hills also shown on the deadline page):
- A pixel-art moon with visible craters.
- Layered clouds.
- Twisted trees.
- Cemetery fences and an ornamental gate.
- Distant hills and graveyard silhouettes.
- A stone pathway.
- Grass, bushes, and decorative vegetation.

The environment shall use multiple visual layers to create a sense of depth.

Environmental scenery shall remain behind interactive content and shall not obstruct user interactions.

#### 3.6.4 Pixel-Art Tombstones

All college tombstones shall visually belong to the pixel-art environment.

Each tombstone shall use pixel-style outlines, shading, highlights, and stone details.

The system shall support the existing tombstone shape variants (college tombstones use the rounded one today, as in section 3.3):
- Rounded.
- Pointed.
- Cross.
- Slab.
- Arched.

College names shall remain readable when displayed on tombstones.

The Add College and Deadline Tracker tombstones shall remain visually distinguishable from college tombstones while following the same visual style.

#### 3.6.5 Typography

The system shall use two pixel-style display fonts. Silkscreen is used for the application title, buttons and small interface labels. Pixelify Sans is used for section headings, tombstone names and dialog titles.

The system shall use a readable non-pixel font (Plus Jakarta Sans) for longer descriptions, forms, and detailed college information. All three fonts are served from the application itself.

Typography shall remain legible across supported viewport sizes.

#### 3.6.6 Retro Game Interface

Interactive controls, dialogs, and status indicators shall follow a retro RPG-inspired visual language.

Interface elements shall use pixel-style borders, shadows, and appropriately contrasting colors.

Buttons shall provide visually distinct default, hover, focus, active, and disabled states.

Dialogs and notifications shall resemble retro game dialogue boxes while preserving their existing functionality.

#### 3.6.7 Animation

Existing animations shall be adapted to the pixel-art visual style.

The system shall preserve:
- Tombstone reveal animations.
- Tombstone wobble interactions.
- Background parallax.
- Environmental fog and cloud movement.
- Zombie walking animations.
- Zombie defeat animations.

All animations shall respect the user's reduced-motion preference.

#### 3.6.8 Consistency

The pixel-art visual language shall be applied consistently across all application pages.

The deadline tracker keeps the Plants vs. Zombies lawn theme from section 3.2, drawn in pixel art: the lawn lanes, the zombie, the sunflower and the tombstone markers are all pixel sprites on the same grid and palette as the rest of the application. It shall not retain a visually unrelated design.

The visual redesign shall not change existing application functionality, data, API contracts, or business logic.
The look of the pixel-art redesign is accepted when the owner has reviewed screenshots of the homepage, a detail view, the add-college dialog and the deadline page.

### 3.7 Majors, Supplemental Checklist & Name-Only Tombstones

#### 3.7.1 Majors

The Add College form shall include an "Intended majors" input after the State field. The student types one major and presses Enter or the Add button, and the major appears as a removable chip. Pressing Enter in the majors input shall never submit the form. Chips shall look like the existing parchment buttons (parchment colors, pixel font, button borders).

A college may have zero or more majors. The system shall trim each major, ignore empty entries, and ignore duplicates that differ only in letter case, keeping the first spelling and the order entered. A college shall have at most 20 majors, and each major shall be at most 100 characters. A major beyond either limit shall be rejected with a clear message ("You can add up to 20 majors." or "Each major must be 100 characters or fewer.") and its text shall stay in the input. Text still typed in the input when the form is submitted is added as a major.

The majors shall be saved with the college. The detail view shall show them read-only, joined with commas, or "None added" when there are none. Colleges saved before majors existed show "None added". If saving fails, the chips and the other form fields shall keep their values.

#### 3.7.2 Supplemental Checklist

The detail view shall show a "Supplemental checklist" section directly below the application status buttons. The user can add a free-text item, check or uncheck it to mark it done, and remove it. The checklist shall be managed only in the detail view and shall not appear in the Add College form.

An item with empty or whitespace-only text shall be rejected with "Enter text for the checklist item." and not saved. An item shall be at most 200 characters, and a college shall have at most 50 items.

Each change shall be saved for that college only, and the saved state shall show after a page reload. A checkbox shall be disabled while its change is saved and shall return to its previous state if the save fails. A removed item shall disappear only after the server confirms. Deleting a college shall also delete its majors and checklist items.

#### 3.7.3 Tombstones

A college tombstone shall show only the college name (or "Unnamed college" when the name is blank) and, once the application is submitted, the existing submitted checkmark. It shall show no majors, checklist progress, or other message.

#### 3.7.4 Database Availability

When the database cannot be reached, the system shall tell the user "The database is unavailable right now" without exposing credentials, and shall keep the entered form data. In production the server shall refuse to start when `DATABASE_URL` is missing or points at `localhost`, `127.0.0.1` or `::1`, or when the database connection test fails, and shall log the reason without the password.



### 3.8 Easter Eggs and Jumpscare Events
#### 3.8.1 General Requirements
The system shall support optional, randomized spooky events that enhance the retro pixel-art graveyard atmosphere.
These events shall function as decorative Easter eggs and shall not interfere with the application's primary functionality.
Jumpscares shall use pixel-art sprites and animations consistent with the existing visual design system.
#### 3.8.2 Background Ghost Encounter
The system shall occasionally display a pixel-art ghost in the background scenery.
The ghost shall:
- Appear from behind a tree or another decorative environmental element.
- Briefly move across the scene.
- Disappear after its animation completes.
- Remain behind interactive interface components.
The event shall occur randomly rather than on every page load.
#### 3.8.3 Haunted Eyes
The system may display a pair of glowing pixel-art eyes within the background scenery.
The eyes shall briefly appear, blink, and disappear without blocking interactive content.
#### 3.8.4 Interactive Tombstone Easter Egg
The system shall support designated decorative tombstones that trigger hidden spooky animations when clicked.
The event shall not interfere with college tombstone interactions or application functionality.
#### 3.8.5 Event Frequency
Randomized spooky events shall:
- Have a configurable probability of occurring.
- Have a minimum cooldown between consecutive events.
- Avoid repeating immediately after dismissal.
- Never trigger while the user is interacting with a form, dialog, or important application action.
#### 3.8.6 Accessibility and User Controls
The system shall provide a setting to enable or disable randomized spooky events.
Sound effects shall be disabled by default and require explicit user activation.
When the operating system requests reduced motion, the system shall not run any spooky events or their animations (see section 4). Spooky events shall never use flashing or strobing effects.
Jumpscare animations shall not obstruct essential interface elements or prevent user interaction.
#### 3.8.7 Performance
Spooky events shall use lightweight assets and animations.
Events shall not cause significant layout shifts, scrolling interruptions, or performance degradation.
## 4. Non-Functional Requirements
The frontend shall be built using standard HTML, CSS, and vanilla JavaScript without heavy UI frameworks.
The frontend shall use a single responsive breakpoint at 768px. This value may be adjusted after testing. The frontend shall disable all animations when the operating system requests reduced motion.
The backend shall be built using Node.js with a PostgreSQL database.

### 4.1 Hosting
The frontend shall be hosted on Vercel as static files. The API and the PostgreSQL database shall stay on Render. The browser shall only talk to the Vercel domain: Vercel shall forward every `/api` request to the Render API, so no CORS setup is needed.

The Render API shall answer only requests that came through Vercel. Vercel shall add a shared secret header to every `/api` request it forwards, and the API shall reject `/api` requests without the correct secret with 403. `/api/health` and `/api/ready` shall stay open for Render's health check. In production the server shall refuse to start when the secret is missing or shorter than 32 characters, and shall never log the secret.

Rate limits shall be counted per visitor IP, not per Vercel server. Preview deployments on Vercel shall work like production and use the same API and database.

In production the Render server shall serve no pages or static files. Outside production it shall also serve the frontend, so the app can be run locally from one server against the local API.

Saved colleges from the old Render-hosted site do not carry over to the Vercel domain, because the student ID is kept in the browser's localStorage for one domain. This is accepted.


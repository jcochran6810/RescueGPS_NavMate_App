# Engineering notes

Moved word for word from CLAUDE.md on 2026-12-22. Read the note for a subsystem before changing it.
The rules every session needs stayed in CLAUDE.md.

- **A leg completes two ways, and the second one has a condition on it.**
  `src/lib/steer.ts` advances when the boat is inside the arrival circle (a
  crew setting, 50/100/150 ft, floored at the fix's own accuracy) **or** when
  it has passed abeam of the mark *and is still heading down the leg*. That
  last clause is load-bearing: the function used to refuse a plane-crossing
  test outright so that "a boat that has to abort a turn and come round again
  should be given the same point back". The heading check is what preserves
  that, and `steer.test.ts` holds both cases so the reasoning cannot be lost.
- **`src/lib/routing.ts` prefers marked channels, and the cost must never dip
  below 1.** `astar`'s octile heuristic is admissible *and consistent* only
  while every step costs at least 1; the closed-set pruning depends on the
  second. So a preference is always a penalty on the cells you want avoided,
  never a discount on the cells you want used. Two words to keep apart in that
  file: **edge** means the bank of navigable water (a geometric proxy),
  **channel** means a charted DRGARE or FAIRWY. They were once both called
  "channel" and it made the file unreadable.
- **The compass reads true north, and that is not cosmetic.** `src/lib/geomag.ts`
  is the World Magnetic Model (WMM2025) evaluated on the device, checked against
  all 100 of NOAA's published test values in `geomag.test.ts`. Every bearing
  elsewhere in NavMate is true, worked from coordinates; a magnetometer is
  magnetic, and on either US coast those differ by 10–20°. Two conventions on
  one screen is how a crew ends up steering 15° off, so the dial is corrected
  rather than captioned with a warning. The model expires in **2030** —
  `modelValidity()` says so on screen, and replacing it means swapping the four
  coefficient tables for the next release. Do not "simplify" it to a dipole: the
  non-dipole field is exactly the part that matters near a coast.
- **A phone compass is not `360 - alpha`.** `src/lib/heading.ts` builds the full
  rotation matrix and picks what counts as "pointing" from how the phone is being
  held — the top edge of the screen when it is flat, the back of the phone when it
  is held up to read — because `alpha` is the azimuth of the top edge, and a phone
  held up has its top edge pointing at the sky where every direction is the same
  direction. The band between the two holds is placed where the two answers agree,
  so crossing it moves nothing. There is one unavoidable 180° flip, at top-edge
  pointing straight down, and it is put where nobody holds a phone. Screen
  rotation is part of this, not a correction bolted on after.
- **"The readings keep changing" is both a broken magnetometer and a turning
  boat.** `headingWander` fits a straight line through the recent readings and
  reports the residual, so a turn at any rate fits the line and a jittering sensor
  does not. The first version measured how far the readings moved and called a
  hard turn a fault — the browser drive is what caught it.
- **Sections are history entries.** `src/lib/sections.ts` is the one list of
  sections (name, icon, group); `src/store/useSection.ts` holds the one on
  screen and drives `src/lib/backStack.ts`, which keeps the browser history in
  step so the phone's back button goes to the previous screen. Move between
  sections with `goTo(id)`, never local state, or back stops working. Any new
  overlay (sheet, panel, full-screen view) calls `useBackDismiss(open, close)`
  — `Sheet` already does — so back closes it before changing the page. The
  menu's and a closed sheet's leftover entries are *stale* and stepped over;
  `backStack.test.ts` holds the orderings that broke it while it was written.
  The search is four sections (`incident`, `datum`, `search`, `clues`) sharing
  `DatumTab`'s records and handlers via its `section` prop.
- **Icons are generated from two masters.** `brand/emblem.png` is the
  RescueGPS cross, `brand/logo.png` the whole logo with the wordmark. Both have
  their navy field knocked out to transparency, so the artwork takes the colour
  of whatever is behind it instead of carrying a rectangle of its own.
  `scripts/make-icons.mjs` derives everything under `public/` from them on
  every build: the launcher icons opaque on the app background (`#06131f`, the
  `body` colour in `src/index.css`), and `emblem-192`/`logo` transparent for
  in-app use. Replace a master to change the artwork — never hand-edit the PNGs
  under `public/`, they are build output. The masters live outside `public/` on
  purpose: anything in there is published and precached. If the app background
  ever changes, `APP_BG` in the script has to change with it.
- **A search report is one search, whoever sends it and however often.**
  `src/lib/searchReport.ts` turns "Searched, nothing found" or "Found" into a
  row of the command system's `search_efforts` and the same report as a
  `field_events` row (what command reads before its database has the table).
  The id is worked out from the task and the time (`stableId`, the same rule as
  the command system's): change one and the other must change with it. A river
  segment's report goes **before** the segment's mark
  (`useSearchAreas.flushMarks` waits for it), because command starts its own
  record of the segment from the mark and would lose how much was done. The
  crew never gives a chance of detection or a sweep width: those are command's.
- **`asset_tracks.extras.searching` decides what counts as searched water.**
  `searchingNow` in `src/store/useIncidentShare.ts` stamps every shared fix with
  whether this crew had tapped Searching. Command counts only that part of the
  track, so a crew that never taps it has no as-searched track.

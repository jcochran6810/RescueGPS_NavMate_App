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
- **A chart layer that failed is not empty water.** `fetchChartFeatures`
  (`src/lib/chart.ts`) names every layer with a piece that did not load, of any
  kind, and `LoadedRegion.unread` keeps the names per box and band: only those
  are asked for again, the route says what it was not checked for
  (`ChartFeatures.unread` → `RoutePlan.chartGaps`), and the area is never called
  whole until they are in. A layer the service cut short at its limit is the
  other case (`cut`): said, but not asked for again, because the answer is the
  same. Never plan a retry with a bare `force`: it drops the chart already held.
- **A bridge is closed only to a boat too tall for it.** `src/lib/overhead.ts`
  turns every span known to be too low (charted height above high water, less 2 ft)
  into a hazard before the router sees the chart (`chartForHeight`), so plans,
  re-checks and the live checks all keep out from under it. Always pass the
  router the chart as published plus `heightM`, never a chart already closed. A
  span with no charted height is not closed: it is named on the leg, and gone
  round when that is no real detour. A boat with no height set (0) closes
  nothing and is told it was not checked. Where a finer chart draws the same
  bridge, the coarse chart's single figure for the whole of it is dropped.
- **One search picture.** Every screen takes the LKP, the conditions and the
  datum from `src/lib/searchDatum.ts` (`useSearchPicture`, `useSearchDatum`).
  Never look for "the newest environment record" or "the newest LKP" yourself:
  wind, current and water temperature each come from the newest record that
  holds them, a corrected LKP is the one typed in last (not the one with the
  latest time seen), and the incident's own LKP counts too.
- **When they went into the water is worked out in one place** (`wentInMs`,
  `incidentTimeAfter` and `searchLkp` in `src/lib/searchDatum.ts`). Blank on the
  crew's position means "the same as the time last seen", so a position
  corrected to an earlier time takes the clock back with it. A time on the
  incident that differs from the one the crew typed was corrected there since,
  and counts. Read the field yourself and the two survival clocks part again.
- **The datum is worked out over every reading, not the last one.**
  `computeDatumFromHistory` cuts the time adrift at each reading. Its left and
  right datums can lie outside the drift error, so a search covers
  `searchRadiusNM`, or two areas when they are 4 total errors apart or more
  (reported from IAMSAR Volume II, not read there; COMDTINST 16130.2I, H.3.7(d),
  uses the same limit for the start error of the next drift update). The drift
  error of 30 % of the way is an older planning figure, not current US doctrine.
  With neither wind nor current the drift is
  unknown and there is no radius to offer.
- **A pattern being steered does not move.** `useSearchPlan` freezes the legs when
  the crew presses Steer. New drift, a new LKP or a changed setting never
  re-lays them: the card says how far the datum has moved and asks. It is
  steered from any screen (`useOwnPattern`), so nothing about it may live in the
  Search tab. A plan made with no incident open is dropped a day after it was
  last touched. Every screen that steers takes its fix from `useLiveFix`, which
  says when the GPS is lost.
- **Berthing charts are asked for on top of the other bands, depths first.**
  NOAA has 63 of them, and 22 of those ports have no harbour or approach chart
  (Huron and Ashtabula, Ohio). Where a box has no berthing depths there is no
  such chart, and nothing else of that band is asked for. `encLive.test.ts`
  holds the layer names to lists saved from the live service on 2026-12-28.
- **Survival is the command system's model, words and colours.** One person must
  not have two survival times. `src/lib/survival.shared.json` holds 216 answers
  from command's own code (its `scripts/write-survival-shared.mjs`), and
  `src/lib/survival.words.json` what command's strip says for 1371 cases, read
  off its screen (`node scripts/write-survival-words.mjs <command's frontend
  folder>`). `survivalWords.render.test.ts` renders the strip and the card here
  from the same rows and compares words, colour, danger and every time. After a
  change at command make both files again; never edit them by hand. The rules
  behind it: the printed table is never stretched except by an immersion suit;
  without a life jacket, or when nobody knows, there is no countdown and the
  strip is red; what nobody has said is left out. A search for something else
  than a person counts nothing until somebody says there may be a person in the
  water (`maySomebodyBeInTheWater`). "No life jacket" is
  `has_life_jacket = false` with `life_jacket_type = 'none'`; `false` alone
  means nobody said.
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
- **One SOS is one alarm, however many rows it is.** An SOS is a `field_events`
  row plus a message `sos:<id>` to the person in charge (who may not be able to
  read the row); a position found later is a second row with
  `extras.follows_sos`, a false alarm a row with `extras.cancels_sos` plus
  `sos-cancel:<id>`. `src/lib/sos.ts` (`openAlarms`) puts them together: answered
  once is answered, and only the sender can take one back. A new screen that
  reads any of these rows goes through it, or the same SOS sounds twice. Never
  add an upper limit to the retries of the alarm row itself.
- **What was read is remembered on the phone first.** The database cannot mark a
  message to everyone as read for one person until its `field_message_reads`
  table is live, so `useMessages.seen` decides what covers the screen and the
  server row only adds to it. Clearing it brings every emergency back.
- **Orders from command may carry lines meant for a computer.**
  `src/lib/taskOrders.ts` is the one reader of `field_assignments.instructions`:
  the words for the crew, and `@track:` (GeoJSON, longitude first) as the line to
  steer. A track that cannot be read says so; it is never replaced by legs laid
  on the phone, which could be a different search.
- **Two questions about who is signed in.** `currentUserId()` says whose phone
  this is and is what a store asks before it *keeps* something: it answers from
  the stored sign-in, also when that has run out of signal, and for 12 hours
  (`KEEP_OPEN_MS`) after the server ended it. `signedInId()` says whom the server
  accepts right now and is asked before anything is *sent or read*. Never use
  `getSession()` in a store: out of signal it says nobody is there, and a read
  without a sign-in comes back empty and wipes the list on the screen.
- **Signing out works without the server.** The phone forgets the note of who it
  belongs to and the stored sign-in at once, then tells the server with the token
  it had. Another tab sees the note go and signs out too, so the note is removed
  only when a person signs out by hand, never when a sign-in ends by itself.
  While a store still holds the last person's data its `visible()` is empty.
- **One queue engine.** `src/lib/opQueue.ts` (`drain`) sends every queue. No
  answer (`isNoAnswer`: no signal, a gateway page, a sign-in that ran out) keeps
  the work for as long as it takes; only a refusal counts, and after three it is
  set aside with its reason. A change that touched no row is a refusal: ask for
  the row back and use `changedNothing`.
- **Every kind of unsent work is in `KINDS` in `src/lib/unsent.ts`.** The badge in
  the header, the sign-out warning, "Sync now" and the "Not accepted" cards read
  that list and nothing else. A new store that queues adds itself there, or its
  refused writes vanish without a word again.
- **A record belongs to the crew that made it.** The database lets only that crew
  or a team admin change it. `mayChange` hides what would be refused;
  `src/lib/markers.ts` saves another crew's pick-up of a drift marker as a full
  row of its own and shows both as one marker; `src/lib/adopt.ts` has each phone
  put its own crew's earlier records on a search that was opened later.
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
- **"Nothing changed" is only believed from someone signed in.** A sign-in that
  runs out in the middle of a pass makes every update change nothing, which looks
  like a refusal. `believed` asks again before it counts.
- **No request may hold a queue for ever.** Into a dying signal a request can hang
  for many minutes. `src/lib/supabase.ts` gives one up after a minute, as no
  answer. Photos are not given up, so they have their own pass (`syncAll.ts`) that
  the queues never wait for.
- **A record whose search is gone stays off the next one.** When command discards
  a search the database keeps its records without one, exactly like a record made
  before any search. `useSarRecords.leftBehind` tells them apart; without it a
  test's last known position went onto the next real search (`src/lib/adopt.ts`).
- **A search report is one search, whoever sends it and however often.**
  `src/lib/searchReport.ts` turns "Searched, nothing found" or "Found" into a
  row of the command system's `search_efforts` and the same report as a
  `field_events` row (what command reads when its database has no place for the
  search yet; the crew is then told it is in command's log only). The id is
  worked out from the task and the time (`stableId`, the same rule as the
  command system's): change one and the other must change with it. A river
  segment's report goes **before** the segment's mark (`marksWaitFor` in
  `useSearchAreas`), because command starts its own record of the segment from
  the mark and would lose how much was done. The crew never gives a chance of
  detection or a sweep width: those are command's.
- **The reports queue is the one queue with work of two writes.** `send` in
  `src/store/useSearchReports.ts` hands back what is `left` after a part got
  through, so nothing goes twice; and `NotYet` when the crew is not on that
  search: kept for as long as it takes and shown as not received, never thrown
  away and never called received, though the entry itself was taken.
- **A task's status is read back after it is sent** (`landed` in
  `useAssignments`): the database keeps a "found" against a lesser report, and
  the phone then shows what is kept, not what it sent.
- **`asset_tracks.extras.searching` decides what counts as searched water.**
  `searchingNow` in `src/store/useIncidentShare.ts` stamps every shared fix with
  whether this crew had tapped Searching. Command counts only that part of the
  track, so a crew that never taps it has no as-searched track.
- **A typed coordinate is read whole or refused.** `parseCoord`
  (`src/lib/coords.ts`) matches the complete text, so nothing in it can be
  skipped: a second letter, a sign behind the number, a comma ("29,42" is 29.42
  or 29 degrees 42 minutes) or a word beside it is a refusal. `readBoxes` takes
  one number a box, none left out in the middle, and asks for the minutes when
  only whole degrees are in. The incident wizard's rows (`src/lib/wizard/rows.ts`)
  read their positions through the same two functions, as the command system's
  own strict reader does on its side.
- **"Wearing a life jacket" has three answers.** No is `has_life_jacket: false`
  with `life_jacket_type: 'none'`; not known is null, and is written, because the
  column starts at false. A false on its own is a question nobody answered.
  `jacketOf` and `jacketColumns` (`src/lib/survival.ts`) are the only reader and
  writer; the wizard's camelCase answers go through the same two.
- **A person found is a status, a time and a place.** `readFound` and
  `foundPatch` (`src/lib/victim.ts`) write `victims.status` with `located_at`,
  `located_lat` and `located_lng` together, for any person on the search, and
  clear the three when it is taken back. A place that is not known stays null.
  The status words are the command system's own (its `utils/subjects.js`).
  "Seen, not picked up yet" leaves the survival clock running.
- **What was said about a place goes with that place.** The words for the area,
  the circle and "exact" are about one position. Whatever else writes `lkp_lat`
  spreads `forgetPlace` (`src/lib/wizard/incidentRow.ts`) into the same patch, or
  "north jetty" stands beside a point three miles out. Another app may leave them
  standing, so `wordsForPlace` checks them against the record on reading.
- **"A similar search was just opened" is one rule in two apps.**
  `similarSearch.js` and its cases in `src/lib/wizard/` are RescueGPS's files,
  byte for byte: change them there. It compares only with the searches this phone
  has (`useIncidents.visible()`); `useSimilarWatch` reads the same list more often
  and never asks for more of it. It says so and stops nobody: no merging.
- **Not known is a value for the time of the last known position.** `lkp_time`
  and `lkp_history.time` may be null, and the screens say "time not known". The
  time the row was changed is never shown in its place. `latestLkp` orders such
  a row by when it was entered (`created_at`), and `loadLkp` asks for the rows in
  that order, because the database sorts an empty time in front of every other.
- **An incident is created once.** `useIncidents` sends a create with
  `ignoreDuplicates`: a retry whose first answer was lost must not put back the
  position or the status that command has changed since.
- **Not on the search.** `sendToSearch` (`src/store/useIncidents.ts`) wraps the
  first write of a waypoint and a field record: refused with 42501, a team
  member is put on the team's search and it is sent once more, then the reason
  given is "You are not on this search". Leaving a search sends the queues first
  (`sendBeforeLeaving`, `src/lib/syncAll.ts`) and asks when something is left.
- **A line in a GPX file is kept whole or not at all.** `src/lib/gpxImport.ts`
  reads routes and tracks into saved routes, which are checked for the boat when
  they are opened. A line with one unreadable point is left out: joining its
  neighbours would draw a leg nobody planned. Two stretches of a track stay two
  lines. More than 250 points are thinned, at most 100 m from the line in the
  file, and the screen says by how much. Imported lines never push out a route
  the crew saved.
- **A sector search is run in the order command draws it.** Straight on through
  the datum into the next triangle, every turn 120 degrees to the right:
  courses 0, 120, 240, 240, 0, 120, 120, 240, 0 from the first leg. The shared
  numbers, worked by hand, are in `src/lib/search.test.ts`. An expanding square
  laid on the phone from command's outline sets off east, as command's does.
- **Two answers sit among the medical conditions without being one.** "age is an
  estimate" and "body size: child" have no column of their own. The Person card
  says them with the age and the size ("about 9 · child size"). NavMate asks the
  database only who has those two entries and never reads the medical list
  itself, so nobody's medical detail is kept on a phone. The same words are in
  the command system's `incidentStore.js`.
- **A write to the phone's storage never throws.** Every store that keeps
  something uses `phoneStorage` (`src/lib/phoneStorage.ts`). When the phone is
  full it lets go of what can be read again (tide stations, ended searches),
  then writes a store without the lists the server has too, then keeps it in
  memory and says so (`StorageBanner`). A new store that keeps such a list adds
  its name to `COPIES` there, and to `PER_SEARCH` when it is per search.
- **Leaving a search is work that waits.** It is kept in `useIncidents.leaving`
  and sent last (`sendLeaving`), after what the crew recorded there: command
  takes nothing more from them for that search afterwards.
- **A search that ends hands nothing over by itself.** When the open one ends
  the crew chooses the next (`SearchEnded`); until then what they record has no
  search on it. The position sharing that started for a search stops with it
  (`src/lib/autoTrack.ts`).
- **Other crews' records are shown, not used.** `src/lib/otherCrews.ts` lists
  every crew's clues, positions and markers on the search. The datum works from
  this crew's own (`recordsForSearch`), as before.
- **Command's weather, drift run and unit row are read beside the crew's own.**
  `commandConditions.ts` takes each value from the newest hour that has it (3 h
  for weather, 12 h for water temperature). Only the survival clock uses it: the
  water temperature while the crew has none of its own, and it says "from
  command", and the wave height, which this app has no box for.
  `driftAreas.ts` holds the shape of the `drift.areas` key command publishes; an
  hour outside the run is never drawn from its neighbour.
- **A person's size is kept in both sets of columns.** Command reads
  centimetres and kilograms, this app writes feet, inches and pounds as well:
  a measure goes whole, in both (`src/lib/bodySize.ts`).
- **How much was searched is never filled in.** Command multiplies by it. The
  report asks for it; Complete claims nothing.
- **Routes are planned in a worker.** `findRoute` and `findAlternatives`
  (`src/lib/routePlanner.ts`) run `planRoute` and `planAlternatives` in
  `src/workers/route.worker.ts`; the store never calls those two itself. The
  boat is steered along the old route meanwhile, so every answer is checked
  against `seq` when it comes, and a re-route is joined where the boat is then.
  The chart goes over once per features object and the index built on it comes
  back with the route (`adoptChartIndex`), because the checks on every fix look
  in one on the screen's thread. A newer request ends the one running. Without a
  worker the same code runs on the screen's thread, which is what the tests do:
  a planner function that needs a store, the page or a setting would be right
  in the tests and wrong in the worker.
- **A tide belongs to the place it is for.** `tideAtPlace` (`src/lib/tides.ts`)
  gives a destination the table of the station nearest it, within 25 NM, and
  otherwise says there is none or it is not on the phone. The 25 NM is our own
  figure, not a published one. A leg out of the station's reach gets no tide.
- **The strip a lookout covers is the published one, always.** `sweepWidthNM`
  (`src/lib/search.ts`) is the small boat width of Table H-19 for the visibility
  (COMDTINST 16130.2I, February 2026), times the worse of sea and wind (Table
  H-10: over 3 ft or 15 kn half, over 5 ft or 25 kn a quarter), times a tenth at
  night (H.4.2.3(a)(4), an upper limit, bare eyes, no light on the object).
  Command reads the same tables. There used to be a second table of our own for
  clear weather and for night, with no source and too wide. Under 1 NM nothing is
  published and the 1 NM width is taken down in proportion, which the screen
  calls our own estimate. Visibility not entered counts as clear, and is said.
  Never round the width before the chance is worked out: 0.0075 would be 0.01.
- **Where the book has two rules, the one that finds a person more surely.**
  `suggestedSpacing`: 0.1 NM lanes for a person (H.5.4.4, first search without a
  plan), in proportion over 0.5 NM of probable error, not one sweep width (0.3).
  Where the crew types how far out to search, that radius counts as 1.1 errors.
  0.1 NM is also the closest a boat can steer, so that floor comes last.
  `suggestedSectorRadiusNM`: legs of twice the sweep width (3.4.2.1(c)), not the
  IMO's 2 to 5 NM; held at 2 NM for rafts and boats, whose width is large. A
  sector's chance uses coverage 2.86 W / R. The screen names the rule.
- **A marker's pick-up is judged before it is used.** `pickedUp` and
  `markerDrift` (`src/lib/markers.ts`) hold the whole time in the water to the
  rule "Record drift here" has, with the worse of the two fixes. One refused
  keeps where and when it was picked up and no drift; the last reading taken in
  the water is offered instead.
- **No route over the 180 degree line.** The planner, the chart boxes and the map
  all take longitude as a plain number, so a passage across it is refused before
  any chart is read (`crossesDateLine`, `src/lib/routing.ts`).
- **"Re-route now" is outside the automatic limit.** It neither uses up one of the
  re-routes allowed in two minutes nor puts the next one off
  (`rerouteNow`, `src/store/useNavigation.ts`).
- **Day or night is read from the sun, not the clock.** `isDaylight`
  (`src/lib/sun.ts`) takes its height at that moment and place, so a phone set to
  another zone, and a place where it does not set, are both right.
- **Everything pressed is 44 px, and one rule sees to it.** `src/index.css` sets
  the smallest height and width of every button, select and file input outside
  Tailwind's layers, so a size class cannot make one smaller. `short:` is a phone
  held sideways: bars slim, maps no higher than what is left. The bottom bar is
  in the flow of the page, so nothing needs to leave room for it.
  `scripts/drive-screens.mjs` measures all of this in a browser on four sizes.
- **A number a person types is read by `readNumber`** (`src/lib/typedNumber.ts`):
  "1,5" is one and a half, "1,500" is asked about, words are not zero. A value no
  sea has is asked about by `askAboutConditions`, never changed.
- **The waypoints of a search are command's too.** Command saves one with the
  search and no team. A screen that lists or picks waypoints asks
  `useWaypointsHere`, never the team filter alone.
- **A clue says how its place is known.** `position_source` is `gps`, `map` or
  `typed`; the last two are estimates and the description says so
  (`src/lib/clues.ts`). A clue without a place keeps asking for one.
- **A task for any crew is taken on the server, not in the queue.** `take`
  (`src/store/useAssignments.ts`) calls `navmate_take_task`
  (`database/integration/s76d_nav_take_a_task.sql`), where one statement decides
  who has it. Out of signal two crews would both believe it is theirs, so it is
  never kept to send later.
- **KML writes longitude first.** `src/lib/kmlImport.ts` reads it through the same
  strict parser as every other file; lines follow the rule for GPX above. Areas
  are counted and said, not read.
- **A photo has no place or time of its own.** The strip under a saved one
  (`src/lib/photoExport.ts`) says whose they are, the waypoint's or the clue's.
- **The track is sent by the app, not the page.** Android slows the page's
  network after about five minutes with the screen off. `src/lib/pocketFetch.ts`
  takes the track and the hourly sign-in renewal past it, and answers like
  `fetch`, "Failed to fetch" included, because the queues tell no signal from a
  refusal by it. Nothing else goes that way.

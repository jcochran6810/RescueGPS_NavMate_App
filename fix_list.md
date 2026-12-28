# Fix list

Outstanding fixes, TODOs, and known issues for NavMate.

Add new items at the top. Use the format:

- [ ] YYYY-MM-DD — short description (file_path:line if relevant)

## Open

- [ ] 2026-12-22 — Browser drives (`scripts/drive-*.mjs`): let the test server
      answer 404 for `/_vercel/*`. Since Web Analytics was added it serves the
      HTML page there and "no page errors" fails (checked on
      `drive-navigation.mjs`: 41/42, and 42/42 with that change).

### 2026-11-23 — Android app (sideloaded APK)

- [ ] **Add the signing-key secrets** (`ANDROID.md` → The signing key). Until
      they exist every APK is signed with a throwaway key, so an update needs
      the old app uninstalled first — losing waypoints/queue on that phone.
- [ ] **Run the APK on a real Android phone**: background tracking with the
      screen locked for 10+ minutes; the notification shows; positions keep
      reaching command. Never run on a device — built in CI only.
- [x] 2026-12-28 — **Uploads after 5 minutes in the background.** Android
      throttles the WebView's network then (plugin README). The track and the
      hourly sign-in renewal now go through CapacitorHttp
      (`src/lib/pocketFetch.ts`). Still to be seen on a real phone: lock it for
      15 minutes and watch the boat keep moving on command's map.
- [x] 2026-12-28 — Android 13+: POST_NOTIFICATIONS is asked for when tracking
      starts (`NoticesPlugin.java`). Tracking runs without it and says so.
- [ ] Hosting the APK where crews can reach it: GitHub Releases on a private
      repo need a GitHub login, so for now the APK is passed on by hand.
- [ ] iPhone: not built (needs a Mac + Apple Developer account).

- [ ] 2026-10-06 — **Two browser drives fail on `main` as well as on the new
      navigation** (checked by building `main` and running them): the chart
      drive times out waiting for the "From" label (`scripts/drive-chart.mjs:273`
      — the Plan-a-course sheet changed the plotter's layout) and the
      waypoint-add drive cannot find the plotter's "To: Waypoint" chip. The
      drives need updating to the current chart screen; the app is not broken.
- [ ] 2026-10-06 — **New navigation not yet tried on a phone.** Back button,
      bottom bar and search steps are driven in Chromium at 320 and 390 px
      (`scripts/drive-navigation.mjs`, 42 checks). Check the Android back
      gesture and the installed iPhone app (which has no back button — the ←
      in the header is its only one).

### 2026-10-02 — NavMate ⇄ RescueGPS integration audit

A check of every feature meant to work in both directions, run against the
live shared database as the three real accounts (rolled-back transactions):
**56/56 checks pass** after the fixes below. What was broken, now fixed:

- [x] **Command incidents were being taken for field incidents.** Since
      2026-09-30 the RescueGPS wizard writes `incidents.client_id` (its own
      save key), and NavMate used "has a client_id" to mean "opened in the
      field" — so every phone pulled in every command incident, and a crew
      with no team could adopt one as its own search (tagging its waypoints,
      tracks and records to it). The load is now scoped to the crew's own and
      their teams' field incidents (`incidentScopeFilter`, `isFieldCreated` in
      `src/lib/incident.ts`); a command incident appears once joined.
- [x] **Teammates were never on their own team's search.** Only an incident's
      creator becomes a participant, and everything command sends is read by
      participation — so for every teammate but the creator the unit was
      refused (42501) and assignments, messages, search areas and the unit map
      read empty, and a hazard report was refused. Team members now join their
      team's incident directly (`navmate_join_incident`, migration
      `20261002000000`, applied) and the app does it automatically
      (`useIncidents.ensureParticipant`).
- [x] **Leaving a search and coming back failed** (RescueGPS's participant
      guard refused the re-activation). Fixed in the same migration.
- [x] **The GPS track upload could jam for two hours.** A re-sent fix that had
      already landed made the whole batch fail RLS (`asset_tracks` has no
      UPDATE policy). Now `ignoreDuplicates`; fixes are also stamped with their
      owner, kept when the search ends, and flushed on reconnect.
- [x] **Search areas and assigned segments never drew.** `geography` columns
      arrive as EWKB hex, not GeoJSON; NavMate now decodes it
      (`polygonFromEwkbHex`).
- [x] **Command's LKP never reached the field.** NavMate read `lkp_history`,
      which only NavMate's own fan-out writes; it now reads the incident row
      (`commandLkp`) and follows the incident live (closed / suspended / new IC
      / moved LKP) — `useIncidents.subscribeIncident` + a 60 s re-read.
- [x] **An LKP saved on a joined search silently diverged** (RLS refused the
      incident update as "0 rows"); NavMate now only patches incidents it may
      change (`canUpdateIncident`) — the LKP still reaches command as a record.
- [x] **Victim edits could blank what command entered**; a correcting save now
      sends only filled-in values (`victimUpdatePatch`), on the first victim.
- [x] **Field messages never showed as unread to the IC and could never be
      marked read.** New messages go "To command" (the incident's current IC)
      by default, "To everyone" on request (`messageRecipient`).
- [x] **Conditions logged before an incident had an LKP never reached
      command** (its copy needs a position). Readings now carry where they
      were taken (`observationPosition`). No past readings were lost.
- [x] **On the RescueGPS side.** Assignment areas were sent as GeoJSON, which
      a `geography` column refuses — the 2D "New Search Assignment" always
      failed and the other two writers dropped the area (0 assignments had
      ever landed). A parallel RescueGPS session fixed exactly this on its
      `main` (`86747b9`, `utils/geoWire.js`: EWKT out, EWKB in) while this
      audit ran, and it also added hazard reporting from the command map in
      the shape NavMate reads (lat/lng + `active`). Two more, from branch
      `claude/navmate-integration-audit` (`da02732`), **merged to RescueGPS
      `main` as `6a8aafb` on 2026-10-02**: field check-in stored the incident
      password in plain text, so NavMate could never join those incidents —
      now hashed through `navmate_set_incident_password`; and the message list
      loaded the oldest 200 messages, not the newest.

Still open from the audit:

- [x] 2026-10-02 — **Merge the RescueGPS branch** `claude/navmate-integration-audit`
      into its `main` — done, fast-forward to `6a8aafb` (frontend 1552/1552,
      backend 440/440, build PASS). Field check-in password incidents can be
      joined from NavMate, and the command message list keeps the newest 200.
- [ ] 2026-10-02 — **Run the two-app checklist in browsers and on a phone.** The
      database level passes; the apps have never been driven together (the
      sandbox blocks supabase.co and both sites). `integ_handshake.E2E` stays
      `started` until then.
- [ ] 2026-10-02 — **`search_areas` has no writer in the command app** — it draws
      areas as assignment segments (which NavMate now shows). NavMate's area
      layer stays empty until command writes that table.
- [ ] 2026-10-02 — **Known limits, not bugs:** a broadcast's `read_at` is one
      column, so the first unit to read it marks it read for everyone; Realtime
      cannot filter DELETE events, so a row command deletes stays on the phone
      until the next full load (command cancels rather than deletes today).

- [ ] 2026-09-28 — **Merged mid-verification to save usage.** The safety-corridor
      planner (keep N ft from shallows, channel centreline, turn room) was merged
      after its previous iteration (v4) passed the full Galveston acceptance run
      (564 voyages: 0 major/critical with honest GPS + competent helm; plan audits
      clean). The final tweak (v5: more corner room) was only checked at plan level
      (Galveston margins p5 29.5 m, median 48.8 m; lengths within 0.4 % of v4);
      its full voyage run and the upper-bay voyage run were NOT completed. Re-run
      the rc8 harness (scratchpad) on main before relying on it.
- [ ] 2026-09-28 — **fmc-125 goes the long way.** 0.75 m boat, 10 m stand-off,
      eastbound start (29.634428,-94.889325) → (29.700335,-95.001038): planned safe
      but 16.9 NM round instead of ~9.7 NM through Five Mile Cut since the v5
      corner-room change (src/lib/routing.corridor.test.ts documents it).
- [ ] 2026-09-28 — **Vessel 'keep from shallows' column not applied.** Migration
      supabase/migrations/20260928000000_navmate_vessel_shallow_margin.sql is
      written but NOT applied; the app stores the value locally per boat until it is.

- [ ] 2026-09-28 — **Turn-by-turn navigation: confirm on the water.** Everything
      was verified in simulation on real Galveston ENC data and in headless
      browser drives (see CLAUDE.md session log 2026-09-28), never on a boat.
      First trips: check the route against a paper chart, keep a lookout, and
      note any "Round waypoint N first", "Slow down" or re-route that looks wrong.
- [ ] 2026-09-28 — **Sluggish helm at speed.** In the final acceptance run a
      helm that reads the card every 3–5 s and turns slowly oscillated ±40–70 m
      after turns at 20–45 kn and grounded in 8/94 voyages (card guidance itself
      was sensible). Candidates: widen the lateral depth margin with planned
      speed, earlier "shallows ahead on your heading" at high speed, damped
      STEER changes. Leg near 29.3535,-94.8113 (10.8 m from the 1.0 m band).
- [ ] 2026-09-28 — **STEER flip-flop on very poor GPS (±50–60 m).** The course
      alternates 150–180° between holding the leg and steering back to the line
      from the poor fix. Hold the leg course whenever accuracy exceeds the
      off-track distance.
- [x] 2026-09-28, fixed 2026-12-28 — **Route planning speed.** planRoute takes
      0.5–2.4 s on a laptop for ≤7 NM passages and ran on the main thread. It
      runs in a worker now (`src/lib/routePlanner.ts`). Not timed on a phone.
- [x] 2026-09-28, fixed 2026-12-28 — **Re-route back-off after a long
      deviation** leaves up to ~50 s of "Off the route — re-routing if you stay
      off" without a re-route (limit 2 per 2 min). The limit stays; the card has
      a "Re-route now" button for the wait.

- [x] 2026-09-24 — **Auto-routing drew a straight line because it only ever
      asked one chart band — FIXED in code, confirm on the water.** Measured
      through the live `/api/enc` relay (via the Vercel connector, since the
      sandbox cannot reach NOAA): the relay works, the service paths in
      `ENC_BANDS` are right, `DRVAL1` is the field name, and layer names match
      `ROLE_PATTERNS`. The real fault: ENC bands are **not nested**. Galveston
      has 501 harbour-band depth areas and **zero** approach-band features of
      any kind, and the planner picked exactly one band by span — approach,
      because the padded box around even a 1 NM hop is >4 NM, so the harbour
      band was never chosen. Empty sea → `coverage: 'none'` → straight line.
      Fix: `fetchChartArea` (`src/lib/chart.ts`) asks every band from harbour
      down to one coarser than the span (`bandsForSpan`) and `rasterise`
      (`src/lib/routing.ts`) lets the most detailed chart win per cell — a
      naive shoalest-wins merge still failed, because the coastal band draws
      the Galveston Channel as land. Replayed on the real Galveston data:
      Galveston Channel → Galveston Bay now plots a 5.1 NM charted course
      east round Pelican Island instead of a straight line over it. Also:
      NOAA's rock layer is `Underwater_Awash_Rock`, which the pattern missed.
      Still to see: a route plotted on a phone, and whether piles/hazards on
      the harbour band trip `exceededTransferLimit` over larger boxes.
- [x] 2026-09-24 — **Chart queries are not cached offline.** The
      `navmate-charts` CacheFirst rule in `vite.config.ts` matches
      `encdirect.noaa.gov`, but in the browser every ENC query goes to the
      same-origin `/api/enc` relay, so the rule never sees them. Adding
      `/api/enc` needs care: an ArcGIS error arrives as HTTP 200 and would be
      cached for 30 days. **Fixed 2026-09-24:** `api/enc.js` now re-issues an
      ArcGIS error-at-200 as a `502` (`no-store`, NOAA's body intact, header
      `x-enc-relay: arcgis-error`), which also keeps it out of Vercel's edge
      cache, where it used to sit for a day. A new rule, `ENC_QUERY_RULE`
      (`src/lib/encCache.ts`, imported by `vite.config.ts`), caches
      same-origin `/api/enc` in its own `navmate-enc` cache: NetworkFirst with
      a 10 s timeout (fresh chart when online, stored one when not), 200s
      only, 1500 entries (20 saved areas × ~45 requests), 30 days.
      `defaultFetcher` reads the ArcGIS message back out of the 502. Verified
      the rule in the built `dist/sw.js`; tests in `encCache.test.ts` and
      `encRelay.test.ts`. **Still unconfirmed on a real device** — Playwright
      cannot exercise service-worker fetches (see the offline item below).
      Known limits: the cache is keyed by the exact query URL, so an offline
      re-plot hits only when it asks for the same box as before — the same
      route, or one inside an area still loaded in memory (`covers()` in
      `useChartData`). A *different* route in the same waters after an app
      restart pads to a different box and misses. And NetworkFirst hands
      back a live 502 rather than the stored copy when NOAA answers with an
      error while online; only a network failure or timeout falls back.

- [ ] 2026-09-19 — **Four things can only be answered on a real phone.** The
      build is now driven under touch emulation (`scripts/drive-mobile.mjs`),
      which caught the press-menu click-through, but emulation stops short of:
      the compass against a real magnetometer; whether iOS Safari's motion
      prompt now appears on opening the Compass page with no button to press;
      the service worker's offline path (Playwright route stubs do not
      intercept SW fetches, so every drive blocks service workers); and
      whether a 500 ms press feels right to a thumb in wet gloves.

- [x] 2026-09-19 — **Anyone signed in can insert themselves as a participant
      of any incident.** *Closed 2026-09-24 by the integration contract's R8
      (RescueGPS-owned, applied with the operator's approval): self-insert is
      refused, joining goes through `navmate_join_incident`, and a
      participant can only leave, never change their own role.* `incident_participants`' INSERT policy is
      `user_id = auth.uid() OR you are the IC`, which is the command system's
      own policy and predates NavMate. `navmate_join_incident` is the honest
      door — it checks the password in the database and files a request where
      the incident wants approval — but a hand-made REST call can still bypass
      it and self-insert. Narrowing that policy would be narrowing a shared
      one, and their app inserts participants through it, so this is recorded
      rather than changed. Same shape as the `profiles` and "org-scoped
      incidents read" findings: their policy, their posture, NavMate does not
      depend on it.

- [x] 2026-09-19 — **`victims` is readable and writable by every signed-in
      user.** *Closed 2026-09-24 by R8: `victims` is now scoped to
      `integ_can_read_incident(incident_id)`.* The command system's `victims_incident_scoped` policy is
      effectively "the incident exists", on a table carrying medical
      conditions, injuries and descriptions of named people. NavMate now
      writes that table from the field, so more rows go into it. Not NavMate's
      policy to tighten unilaterally — but worth raising with whoever owns the
      command side, and the reason `useVictims` names its columns explicitly
      rather than selecting `*`.

- [ ] 2026-09-19 — **The tide-aware depth toggle has never been seen with a
      live tide table** (it was drawn in a browser on 2026-12-28 from a made-up
      one). NOAA's
      tide service is blocked from the build sandbox, so with no predictions
      `tideHeightNow` returns null, the toggle does not appear and no drive has
      exercised it. The arithmetic is unit-tested (exact at both extremes,
      midpoint halfway, null outside the predictions); its appearance and
      wording on a boat are not.

- [ ] 2026-09-19 — **Live incident sharing has only met one device.** The
      `asset_tracks` write path, the 20-second unit poll and the stale-unit
      fading were verified in the database as two real accounts, but never
      with two phones on two boats. Unknowns: whether the 15-second publish
      interval is right for a search at speed, and how the buffer behaves
      across a long period out of coverage.

- [x] 2026-09-19, fixed 2026-12-28 — **Two screens still keep their own distance unit.** The
      Live tracking and ETA tabs have their own NM/mi/km pickers that predate
      the Settings section and now sit alongside it. They work, but a crew can
      set one thing in two places — either wire them to `useUnits` or remove
      them.

- [ ] 2026-09-13 — **Nothing tells this repository whether a deploy actually
      succeeded.** The `vercel.json` schema failure was caught only because the
      user happened to look at the Vercel dashboard; twelve deployments had
      failed by then and `main` looked perfectly healthy from inside the repo.
      `src/lib/vercel-config.test.ts` closes that specific hole, but the
      general one is open: any Vercel-side build failure (a dependency that
      installs differently there, a function that will not bundle, a limit hit)
      is still invisible here. The cheap version is a habit rather than code —
      **after any merge to `main`, check the deployment state** (the Vercel MCP
      `list_deployments` shows it in one call, and the end-session protocol is
      the natural place for it). The thorough version is a GitHub check that
      fails the merge on a failed production deploy.

- [ ] 2026-09-13 — **The compass has never run against a real magnetometer.**
      Everything in this session was driven with synthetic
      `DeviceOrientationEvent`s in headless Chromium, which exercises the real
      code path but not a real sensor. Three things can only be settled on
      hardware:
      - **Is Android's `deviceorientationabsolute` referenced to magnetic
        north?** It is documented and implemented as a geomagnetic reference,
        and the whole true-north correction rests on it. If any device turns
        out to report true north already, the correction would be applied
        twice and the dial would be out by double the variation — on an iPhone
        this is not in doubt (Apple documents `webkitCompassHeading` as
        magnetic), so the check is an Android one. Put the phone next to a
        known bearing and compare.
      - **Do iOS's `webkitCompassAccuracy` values land sensibly** on the
        good/fair/poor bands (≤15°, ≤30°, worse)? Apple's figure is a claimed
        error in degrees, and a negative value means unusable.
      - **Are the wander thresholds right for a real sensor's noise floor?**
        8° RMS for "poor" and 4° for "fair" were chosen against synthetic
        noise. A real magnetometer's quiet-state scatter may want them moved;
        too tight and the card cries wolf, too loose and it never warns.
- [ ] 2026-09-13 — **The magnetic model expires in 2030.** `src/lib/geomag.ts`
      carries WMM2025, valid 2025.0–2030.0. Past that the secular-variation
      terms are an extrapolation that degrades every year. `modelValidity()`
      already says so on the compass card, so it will not fail silently;
      replacing it is swapping the four coefficient tables for the next
      release (NOAA NCEI publish it as public-domain data) and updating the
      test values in `geomag.test.ts` to match. The expansion itself does not
      change.
- [ ] 2026-09-13 — **The compass lags about 8° during a 45°/s turn**, measured
      in `scripts/drive-compass.mjs`. That is rate × the smoother's time
      constant and it is a deliberate trade: less smoothing means a needle that
      will not settle in a shaking hand. It recovers to within 2° a second
      after steadying, which is when the number is read, and realistic boat
      turn rates (10–20°/s) give about 5°. If it ever proves annoying, the fix
      is a rate-aware filter (alpha-beta) rather than simply opening the gain —
      and that brings its own overshoot at the end of a turn.

- [ ] 2026-09-13 — **Set the Supabase Auth URLs.** The domain moves are done
      (see Done below); this half is not, and it is the half with the trap in
      it. Auth → URL Configuration: **Site URL
      `https://rescuegps.stationinsight.com`** (the command system has no
      explicit redirect and depends on the fallback; NavMate always sends its
      own origin, so it does not care), and allow-list the bare origin *and*
      `/**` for **both** hosts. Leaving `navmate.stationinsight.com` off that
      list is the trap: an un-allow-listed redirect is silently replaced with
      the Site URL, so a crew member resetting a password in NavMate would land
      in the command dashboard. Also still worth checking: whether "Confirm
      email" is on, and whether the sender is custom SMTP rather than the
      rate-limited built-in. Full detail in `DEPLOYMENT.md`.
- [ ] 2026-09-13 — **A NavMate incident is readable by every signed-in user on
      the project.** (NavMate no longer leans on it: since 2026-10-02 its
      incident list says whose incidents it wants instead of taking whatever
      RLS returns.) The command system's `"Org-scoped incidents read
      (transitional)"` policy returns true whenever `organization_id is null`,
      which is how NavMate creates one — so its team scoping is advisory on
      read, not enforced. Same shape as the `profiles` item above and the same
      answer: it is the command system's policy and its posture to change
      (the name says "transitional"), NavMate does not rely on it, and
      tightening it would not break anything here. Worth doing before more than
      one department is on the database.
- [x] 2026-09-13 — **Command-created incidents are invisible to NavMate.**
      *Closed: the join flow (2026-09-19) brings a command incident in once it
      is joined, and since 2026-10-02 the load is scoped explicitly rather than
      by `client_id is not null`, which stopped meaning "field-created" when
      the command wizard began writing `client_id`.*
- [ ] 2026-09-13 — **Not NavMate's, but worth telling whoever owns the command
      repo:** `frontend/src/config/config.js` defaults `SUPABASE_URL` to
      `https://grcsrldrkryrfjsildej.supabase.co`, a project ref that is not in
      the Supabase org at all. The client that matters
      (`frontend/src/services/supabase.js`) reads `import.meta.env` with no
      fallback and goes `null` — "running in local/demo mode" — when the
      variable is missing, so the deployment must be setting
      `VITE_SUPABASE_URL` to `ekhvfypxuxskjglwwoqh`. Worth confirming in the
      Vercel env vars and deleting the stale default before it misleads
      someone. Its `tiles.noaaCharts` also still points at
      `tileservice.charts.noaa.gov`, the NOAA raster service that has been shut
      down.
- [ ] 2026-09-13 — **Every signed-in user can read every row of `profiles` on
      this project.** The command system's own policy, `"Authenticated users
      can view all profiles"`, predates NavMate and was verified still in force
      (a NavMate crew member read all 5 profile rows in the access checks).
      That table carries `push_token_fcm`, `push_token_apns`,
      `emergency_contact_name`, `emergency_contact_phone` and
      `clearance_level`. Adding NavMate accounts to this project therefore
      widens who can read them. NavMate itself does **not** rely on that policy
      — teammate names come from `navmate_team_profiles()`, which returns
      id/full_name/call_sign and nothing else — so the policy can be tightened
      to the command system's real need without breaking NavMate. Worth doing
      before crew accounts outnumber command accounts.
- [ ] 2026-09-13 — Leaked-password protection is disabled on the RescueGPS
      project (Supabase Auth can check new passwords against
      HaveIBeenPwned). One toggle in the dashboard.
- [ ] 2026-09-13 — `admin_metrics()` and `admin_list_users()` count and list
      **both** applications' users, because `auth.users` is shared. Correct
      while one person administers both; if that stops being true, they need an
      "is a NavMate user" predicate (a row in `team_members`, probably).
- [ ] 2026-09-13 — The NavMate accounts on the new project
      (`<owner account>`, `<admin account>`) are
      the command system's existing logins — they already existed there, so
      nothing was created and **their passwords were not touched**. If the
      NavMate passwords from the old project were different, they are gone with
      that project; use the command-system passwords or reset from the app.

- [ ] 2026-09-13 — **Exercise the chart plotter's NOAA services in a real
      browser.** Same wall as the tides and the imagery: the build sandbox's
      proxy 403s `gis.charttools.noaa.gov`, `encdirect.noaa.gov` and
      `tiles.openseamap.org`, so every one of them was stubbed. What is
      confirmed: the EPSG:3857 tile bbox against independently computed
      Mercator metres, the GetMap parameter shape, layer matching against a
      captured `MapServer/layers?f=json` payload, `exceededTransferLimit`
      quadrant splitting, GeoJSON *and* Esri JSON geometry parsing, and a
      31-check headless drive of the production build (tap-to-pick, a route
      round a stubbed bar at 2.94 NM against 2.40 NM direct, legs, ETA,
      steering, save-as-waypoints, and a dead ENC service degrading to a
      warned straight line). What is **not** confirmed:
      - that the NCDS WMS answers those exact GetMap parameters, and which
        `layers=` list is right (currently `0,1,2,3,4,5,6,7` — if the chart
        comes back blank or wrong, `GetCapabilities` is the thing to read);
      - that ENC Direct's layer names match the patterns in
        `ROLE_PATTERNS` (`src/lib/chart.ts`) for every usage band, and that
        `enc_approach` exists under that name;
      - that `DRVAL1` is the field name in every band;
      - whether any of the three hosts send `Access-Control-Allow-Origin`.
        All three are set `crossOrigin: false` and the SW rule accepts opaque
        responses (`statuses: [0, 200]`), so tiles should draw either way —
        but the ENC **queries** are `fetch`, and those genuinely need CORS. If
        the plotter says "no charted depths" everywhere with CORS errors in the
        console, that is the cause, and it needs a proxy this app does not
        have.
- [x] 2026-09-13, moved to a worker 2026-12-28 — Measure the route plot on a real phone. A 114 000-cell grid
      (rasterise + chamfer + A* + string-pull) runs in ~60 ms in the test
      suite on this machine, which is why `src/lib/routing.ts` runs inline
      rather than in a Web Worker. If a mid-range phone hitches noticeably on
      **Plot course**, moving `planRoute` into a worker is a contained change.
- [ ] 2026-09-13 — The chart plotter's offline story is **untested**, because
      Playwright route stubs do not intercept service-worker fetches and the
      drive blocks SWs entirely. The `navmate-charts` CacheFirst rule
      (`vite.config.ts`) is what is supposed to make a saved area work with no
      signal; confirm in a real browser that re-plotting a route in an area
      already visited works with the network off. Related: there are now two
      tile caches sharing one device budget — see the storage item below.
- [ ] 2026-09-13 — **The pass-abeam half of the arrival rule is unit-tested
      only.** `shouldAdvance` (`src/lib/steer.ts`) completes a leg either
      inside the arrival circle or on passing the mark while still heading
      down the leg. The circle is exercised in the browser drive; the abeam
      path is not, because a scripted position cannot easily produce a
      believable course over ground through the tracker's Kalman filter, and
      the drive's boat holds station rather than running. It depends on
      `fix.heading`, which on many devices is derived by the filter rather
      than reported — so the first real test is a boat running a route at
      speed. If legs stop advancing in the field, check whether a heading is
      present at all: with none, the rule deliberately falls back to the
      circle alone.
- [x] 2026-09-13 — **Confirm what the chart service actually does, now the
      app can say.** **Answered 2026-09-24 — see the auto-routing item at the
      top of Open.** Reported from the water: auto-plot draws a straight line
      through land, which means `planRoute` fell back — the router never got a
      chart. Three causes were indistinguishable until now (unreachable /
      renamed layers / genuinely no coverage); the app now names which, and
      ENC queries go through the `/api/enc` relay so CORS can no longer be the
      cause. **What remains unconfirmed is whether the relay reaches NOAA at
      the service paths in `ENC_BANDS`** — `enc_harbour` and friends have
      never been resolved for real, because the sandbox proxy denies every
      NOAA host. Once deployed, plot a course and read the chart card: a 404
      through the relay means the service path is wrong; a 502 means the relay
      itself could not reach NOAA; a named layer failure means
      `ROLE_PATTERNS` needs updating. Vercel's function logs carry the same
      answer.
- [ ] 2026-09-13 — **The marked-channel layers have never been seen for real.**
      `FAIRWY` (fairways) and `PILPNT` (piles) are matched by name at runtime
      like the existing eight roles, and are as unverified as those are — the
      proxy 403s `encdirect.noaa.gov`. If NOAA names its fairway layer
      something the pattern misses, the channel preference simply stays inert
      and the router behaves as it did before, which is the safe direction to
      fail (and is a tested requirement, not an assumption). Worth confirming
      the real names per usage band along with the item above. Also: piles are
      high-cardinality — a busy harbour can return thousands — so this may trip
      `exceededTransferLimit` and start showing the "chart query hit its limit"
      warning on routes that never showed it before. That is honest, not a
      regression, but it will look like one.
- [ ] 2026-09-13 — **The channel preference only sees inside the routing
      grid**, whose margin is `max(1 NM, 35% of the direct distance)` clamped
      to 20 NM (`MARGIN_FRACTION` in `src/lib/routing.ts`). A marked channel
      worth using that lies outside that box is invisible to the planner.
      Widening the margin changes `cellM` and therefore the geometry of every
      existing route, so it was deliberately not done inside the channel
      change.
- [ ] 2026-09-13 — **Measure the channel-aware plot on a real phone.** The
      penalty makes the octile heuristic weaker (it under-estimates by up to
      the penalty ratio where a channel is charted but the course runs outside
      it), so A* expands more. Saturation bounds it and `hasChannels`
      short-circuits the whole thing where nothing is marked — which is most
      of the coast — but the worst case is a box with a channel in one corner
      and a passage that ignores it. Same lever as before if it hitches:
      `MAX_SIDE`, or move `planRoute` into a worker.
- [ ] 2026-09-13 — `Segmented` in `src/components/ui.tsx` was extracted from
      **14 hand-rolled copies across 7 files** and is currently used only by
      the new code and the Chart tab. The copies in `TrackTab`, `AdminTab`,
      `SearchTab`, `EtaTab` and `DataTab` still set no `aria-pressed` and no
      group role, so their selected option is styled but never announced.
      Swapping them is mechanical; it was left out of the chart change because
      those screens have no browser coverage.
- [x] 2026-09-13, fixed 2026-12-28 — A bridge or overhead cable too low for the
      boat closes the water under it (`src/lib/overhead.ts`). Before that:
      bridges were read for air draft but did not block a
      route. `src/lib/chart.ts` matched the bridge layers and
      `clearsHeight()` in `src/lib/vessel.ts` did the comparison, but nothing
      wired a low span into the router as an obstruction. A boat with a real
      air draft could be routed under a bridge it does not fit under. Still to
      check: the names and heights on NOAA's live bridge and cable layers.

- [x] 2026-08-06 — *Obsolete since the databases merged (2026-09-13) and the
      integration contract (2026-09-24): the apps share the tables live; the
      handoff export remains as a file for anyone without access.*
      **Incident handoff to RescueGPS is export-only for now.**
      NavMate's `incidents` table mirrors rescuegps-navigator-pro's column
      names and CHECK lists (see the migration comment in
      `supabase/migrations/20260806150000_navmate_incidents.sql`), and the
      "Handoff to command" button exports the incident + LKP history + drift
      cards + clues in that system's exact table shapes. The live tie-in —
      command adopting a field incident over the wire — needs either the
      database merge (tracked below) or an import screen on the command
      side. The two databases are still separate projects.
- [ ] 2026-08-06 — Incident + search-pattern flows verified only against a
      stubbed backend (this sandbox blocks `*.supabase.co`, as ever). The
      stub now *accepts* writes and serves them back — which is how the
      synced-record-vanishes bug was found — but the real RLS on
      `incidents` (team member update, admin delete) has not been exercised
      with live accounts. Same bucket as the existing signed-in-flow item.

- [ ] 2026-08-06 — **Exercise the satellite imagery against the real Esri
      service in a browser.** The build sandbox's proxy 403s
      `server.arcgisonline.com`, exactly as it does NOAA, so every tile in
      this session's verification came from a stubbed 256 px PNG. What is
      confirmed: the tile arithmetic against independently computed Web
      Mercator values, that the app requests `{z}/{y}/{x}` row-before-column
      for the right tile, that tiles paint and decode, and that a dead
      imagery link degrades to a drawn track with a banner. What is not:
      that Esri serves those exact URLs with `Access-Control-Allow-Origin`
      (the `<img crossOrigin="anonymous">` in `src/lib/tiles.ts` assumes it —
      if imagery is blank in the field with CORS errors in the console, drop
      `crossOrigin` on `SATELLITE`/`LABELS` and accept opaque, quota-hungry
      cache entries), and that zoom 19 has coverage everywhere the crews work.
- [ ] 2026-08-06 — Decide how much imagery a device may keep. (Now two
      datasets: `navmate-imagery` at 2000 entries / 90 days and
      `navmate-charts` at 1500 / 30 days.) The service
      worker caches tiles for 90 days, capped at 2000 entries
      (`vite.config.ts`), which is roughly 40–60 MB at Esri's tile sizes;
      `purgeOnQuotaError` clears the lot if the device pushes back. There is
      no per-area management and no "how much am I holding" figure in the UI.
      Worth revisiting once someone has actually saved a few operating areas.

- [ ] 2026-08-06 — Tracking still stops when the app is not on screen. The
      tracker now takes a screen wake lock while running
      (`src/store/useTracker.ts`), which covers a phone left face-up in a
      pocket-free hand, but a browser tab that is backgrounded or a screen
      the user actively locks stops delivering fixes, and the track simply
      has a hole in it. A real fix means a background geolocation API no
      browser gives a web app; the honest alternatives are saying so in the
      UI (done — the tracker says when the screen is held awake) or an
      installed-PWA periodic sync, which does not give positions either.

- [ ] 2026-08-05 — **Confirm where the `planner` exposed-schema setting came
      from.** From ~20:30 to ~21:21 UTC today every REST request 503'd:
      the `authenticator` role had `pgrst.db_schemas = public,
      graphql_public, planner`, no `planner` schema exists, and PostgREST
      crash-looped on its schema cache (postgres logged `schema "planner"
      does not exist` every 32 s). Fixed by resetting the role setting to
      `public, graphql_public`. `planner` is a RescueGPS-side schema name —
      if it was added in Dashboard → Settings → API → "Exposed schemas",
      remove it there too or the dashboard may re-apply it; if a planner
      schema is actually wanted for the shared-database future, create the
      schema first, then expose it.

- [ ] 2026-08-05 — SAR record photos. `sar_records` (clues especially) has no
      photo path yet; the clue card tells the crew to stamp a waypoint for
      photographs. Wiring clues to the photo bucket needs a storage-policy
      change (the team-read policy joins `waypoints`, not `sar_records`).
- [ ] 2026-08-05 — Photos staged offline live in memory only (upload
      automatically on reconnect while the app stays open, and the UI says
      so). Surviving an app reload needs the IndexedDB item below.
- [ ] 2026-08-05 — An op the server refuses is now set aside after 3 attempts
      (visible, with Retry/Discard in the Data tab) instead of wedging the
      queue. A network-level 403 from a proxy/captive portal classifies as
      "refused" too — recoverable via Retry, but if it shows up in the field
      the classification in `src/lib/retry.ts` may need a PostgREST-code
      check.
- [ ] 2026-08-05 — When the RescueGPS and NavMate databases merge:
      `sar_records.team_id` maps to incident participation, `lon` to `lng`,
      and each `kind`'s payload projects onto `lkp_history` /
      `field_events` / `field_drift_data` / `weather_snapshots`. The
      migration comment in
      `supabase/migrations/20260805210000_navmate_sar_records.sql` documents
      the mapping.

- [ ] 2026-08-05 — The Supabase project is on a plan that **pauses when idle**,
      and the first request after a wake gets PostgREST's `PGRST002`
      ("Could not query the database for the schema cache. Retrying.") for
      anywhere up to a minute. The app now retries transient errors rather
      than surfacing that (`src/lib/retry.ts`), which covers the common case,
      but a crew opening the app cold at an incident should not be waiting on
      a cold start at all. Decide whether this project needs a plan that stays
      warm before anyone relies on it operationally.
- [x] 2026-08-05 — ~~There is a second Supabase project in the org named
      `rescuegps-production`… Confirm the other one is not wanted and delete
      it.~~ **RETRACTED 2026-09-13 — do not delete it.** That project is
      `ekhvfypxuxskjglwwoqh`, now named "RescueGPS", and it is the one NavMate
      and the command system both run on. The project this item told you to
      keep (`puzwcsrtqtbutypzozvu`) is the one that is no longer NavMate's.
- [ ] 2026-08-05 — Exercise the **NOAA tide calls in a real browser**. The build
      sandbox's proxy returns 403 for `api.tidesandcurrents.noaa.gov`, so the
      two live endpoints have never run: the station list and the hi/lo
      predictions. The parsers are unit-tested against the documented payload
      shapes and tolerate `lat`/`lng`/`lon` naming, but the field names in the
      real station feed are unconfirmed (`src/lib/tides.ts`). If the card says
      "Unexpected station list from NOAA", that is the thing to check first.
- [ ] 2026-08-05 — The tide station list is a **one-off ~1.5 MB download** on
      first use. It is cached for 30 days and makes nearest-station lookups
      work offline afterwards, but it is a poor first experience on a weak
      cellular link. A pre-slimmed list shipped in the bundle would fix it.
- [ ] 2026-08-05 — Compass headings are **magnetic, not true**, on both
      platforms, and the app says so rather than correcting them —
      declination needs the WMM model, which is too large to justify so far.
      (An earlier note here claimed iOS reports true north; Apple documents
      `webkitCompassHeading` as relative to magnetic north, and the label
      was corrected on 2026-08-05.) Decide whether the difference matters
      enough to carry the model.
- [ ] 2026-08-05 — Point the **GitHub default branch** at `main`. It is still
      `claude/rescuegps-subdomain-setup-gchtnn`, which is why the Vercel
      import picked that branch for production. Vercel is fixed; GitHub is
      not. Settings → Branches. Affects new clones, PR bases and any future
      import.
- [ ] 2026-08-05 — Verify the commit-signature claim before acting on it.
      Vercel's deployment metadata reports `90498e6` as
      `githubCommitVerification: "verified"`, which contradicts the
      2026-08-03 note below. Check the commit list in the GitHub UI; if they
      are verified, drop the item rather than retrofitting anything.
- [ ] 2026-08-03 — Decide whether commits need to be GPG/SSH-signed. Recorded
      as unsigned and Unverified on GitHub (author email correct, signature
      missing), but see the item above — that may not be true. Retrofitting
      means rewriting history, so it gets more expensive the longer it waits.
- [ ] 2026-08-03 — Decide whether "Confirm email" stays on in Supabase Auth,
      and set up custom SMTP if it does (the built-in sender is rate-limited
      and not for production).
- [ ] 2026-08-03 — Exercise the signed-in flow in a real browser: signup, team
      create/join, waypoint sync, photo upload. Never run end-to-end — the
      build sandbox blocks outbound traffic to `*.supabase.co`.
- [ ] 2026-08-03 — Photos still require a connection at save time. A waypoint
      can now have photos attached after the fact — from the stamp panel or
      from Edit on any waypoint — so nothing is lost by stamping offline and
      coming back. But the bytes themselves are never queued, because
      localStorage is not sized for photographs; the UI says so plainly.
      Queuing them properly needs IndexedDB (src/store/useWaypoints.ts).


## Done

- [x] 2026-09-13 — **The command system could not see NavMate's incidents.**
      Its dashboard subscribes to `incidents` to "detect new incidents from
      other users (e.g. field app)" while NavMate wrote `navmate_incidents`, so
      that subscription could never fire. Merged in migration
      `20260913041316`: `lkp_lat`/`lkp_lng` lost NOT NULL (NavMate opens an
      incident before the LKP is known), `client_id` and `team_id` were added,
      two additive RLS policies give NavMate team-member update and scoped
      delete, `sar_records.incident_id` was repointed and `navmate_incidents`
      dropped. Done at the only cheap moment — it held 0 rows and nothing
      referenced it. The command system's 4 incidents, its constraints, its
      triggers and its own policies were untouched; opening an incident in the
      field now also makes the crew member a participant and initial IC through
      their existing trigger.

- [x] 2026-09-13 — **The two domains are moved.** Verified through the Vercel
      API rather than assumed: `navmate.stationinsight.com` is on
      `rescuegps-navmate` (`prj_QkHXnAngwdCSZwz1S0qAVeDNPvJT`, production
      deploy `fb0ece7`, READY) and `rescuegps.stationinsight.com` is on
      `rescuegps-navigator-pro` (`prj_KEOHsBii7KDFIGEYjBMrF0ACWmpu`). The
      Supabase Auth URL half of that item is still open above.

- [x] 2026-09-13 — **The moved-address banner is retired**, prompted by the
      handover actually landing: a phone's NavMate icon opened the command
      system, which is a PWA install bound to the origin it came from and not
      a bug. `MovedNotice` only ever rendered on
      `rescuegps.stationinsight.com`, so once NavMate stopped being served
      there it could never appear again. Deleted along with its two call sites
      in `src/App.tsx` and the three drive checks that had to re-serve `dist/`
      under the old hostname to exercise it (54 → 51). Anyone still holding an
      old install gets told directly — there is no longer any address the app
      can reach them from.

- [x] 2026-08-03 — Attach a custom domain to the `rescuegps-navmate` Vercel
      project. Confirmed done on 2026-09-13 — it held
      `rescuegps.stationinsight.com`. **Superseded the same day:** that address
      was handed to the RescueGPS command system and NavMate moved to
      `navmate.stationinsight.com`. See the open item at the top for the
      handover order.

- [x] 2026-09-13 — **The NavMate database was gone.** The project the app
      compiled in (`puzwcsrtqtbutypzozvu`) had been repurposed into an
      unrelated notes app, taking every NavMate table and account with it;
      found when the vessels migration failed with `relation "public.teams"
      does not exist`. Resolved by re-homing NavMate onto
      `ekhvfypxuxskjglwwoqh` ("RescueGPS"), alongside the command system:
      three `navmate_rehome_*` migrations plus `navmate_vessels`, all applied
      and verified (command side untouched — `incidents` still 4 rows,
      `asset_tracks` 26, their `handle_new_user` intact). Note the project
      rename alone did **not** carry the schema across; it had to be built.

- [x] 2026-08-06 — No map view. Live tracking now draws on Esri World Imagery
      (`src/components/SatelliteMap.tsx`), with the north-up plot kept as the
      `Plot only` view that fetches nothing. The offline story that held this
      up: tiles are cached by the service worker cache-first, and the map has
      a button that pulls the surrounding area down before the signal goes.
      See the open item above for what is still unverified against the live
      service.

- [x] 2026-08-05 — Rename the Supabase project from `plan-review-repeat` to
      `RescueGPS NavMate`. Confirmed done — the management API reports the
      project name as `RescueGPS NavMate`.

- [x] 2026-08-03 — Deploy to Vercel. Project `rescuegps-navmate`
      (`prj_QkHXnAngwdCSZwz1S0qAVeDNPvJT`) was created by the user from the
      GitHub import on 2026-08-05. The 403 was a token permission limit and
      still applies to sessions here — project creation stays manual.
- [x] 2026-08-05 — Set the Vercel production branch to `main`. Note it lives
      under Settings → **Environments** → Production, not Settings → Git;
      DEPLOYMENT.md's path was out of date.

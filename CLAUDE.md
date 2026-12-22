# CLAUDE.md — RescueGPS NavMate

The field app a rescue crew installs on a phone: position, waypoints, search patterns, chart plotter.
Vite + React 19 + TypeScript on Vercel (`navmate.stationinsight.com`), an Android APK of the same code
(Capacitor), Supabase behind both. **Crews act on what it shows: accuracy first.**

**Standard:** development-standards v1.0.3. This file holds the rules every session needs and stays
under 12 KB. Read the rest when the task needs it:

| Need | File |
|---|---|
| Last session, carry-over, history | `docs/claude/SESSION_LOG.md` (174 KB: read the top entry, search the rest) |
| Why a subsystem is built the way it is | `docs/claude/ENGINEERING_NOTES.md` |
| Known issues | `fix_list.md` (47 KB: search it for the area you are changing) |
| Features · deployment · Android and signing key | `README.md` · `DEPLOYMENT.md` · `ANDROID.md` |

**This repository is public.** Never write a password, key, email address or crew member's name in it.

**Two apps, one database.** `rescuegps.stationinsight.com` is the RescueGPS command system
(`jcochran6810/rescuegps-navigator-pro`, its own repo and Vercel project). They share the Supabase
project `ekhvfypxuxskjglwwoqh` and nothing else. NavMate is the field app: capture must always succeed
offline, and sync is always the thing that waits. It hardcodes no hostname (auth redirects use
`window.location.origin`); only the Android app names the live site (`VITE_PUBLIC_ORIGIN`).

## Branch model

- `main` is the **release branch**: every push to it deploys the live site and publishes an Android
  release, and every phone is then offered "Update now". Land once per session, not per change.
- Sessions work on `claude/<slug>` from `origin/main`. Pushing it starts **no CI and no Vercel
  build**. For a preview, end the commit subject with `[preview]`.
- **Every session branch ends merged into `main`**, or the user is told it is pending.

## Start-session protocol

Every session works on top of the current `origin/main`. On the web the SessionStart hook does it:
a branch only **behind** is fast-forwarded; only **ahead** is kept (earlier work, never discarded);
**ahead and behind**, detached, on `main`, or dirty at startup → `⛔ SESSION-START BLOCKER`. It then
runs type check, lint and tests and shows the latest session-log entry.

**Turn 1, every session:** if the hook context starts with `⛔ SESSION-START BLOCKER`, stop, relay it
and ask. If there is no hook context, do `docs/claude/START_SESSION_LOCAL.md`. Ahead with behind = 0
is earlier work on this branch: say so, continue.

## During session

Commit often; push checkpoints freely (they cost nothing). Before every push, for what you changed:

```bash
npm run typecheck && npm run lint && npm test    # Node 24, as on Vercel
npm run build                                    # also regenerates the icons
```

`npm run dev` starts the dev server. `scripts/drive-*.mjs` drive the built app in a browser.

## End-session protocol

On **"end session"** (or "wrap up", "merge this", "ship it"), land everything on `main`:

1. **Commit** all work, then run the four commands above.
2. **Session log**: add `### YYYY-MM-DD — <branch>` at the top of `## Session log` in
   `docs/claude/SESSION_LOG.md`: what changed, what was not checked, what carries over. Commit.
3. **Contain `main`**: `git fetch origin && git merge-base --is-ancestor origin/main HEAD`; if that
   fails, `git merge origin/main`, resolve, run the commands again. A genuinely ambiguous conflict:
   stop and ask. `git push -u origin <branch>`.
4. **Gate** that exact commit:
   `gh api -X POST repos/jcochran6810/RescueGPS_NavMate_App/actions/workflows/android.yml/dispatches -f ref=<branch>`
   When it finishes,
   `bash scripts/ci/verify-gate.sh jcochran6810/RescueGPS_NavMate_App <sha> "Web (typecheck + lint + tests + build)" "Android APK"`
   must print `GATE GREEN`. Red, skipped, cancelled or missing = do not land: fix, push, gate again.
5. **Land** (fast-forward only): `git fetch origin main`; if it moved, back to step 3. Note the current
   Vercel production deployment as the rollback point, then `git push origin <branch>:main`.
6. **Check production**: Vercel Ready on the landed SHA, the site answers 200 and `/version.json`
   shows that SHA; the `main` run published `android-v1.0.N`. If the site is broken, roll back in
   Vercel and tell the user.
7. **Confirm** the landed hash, the gate run, and one sentence on what landed.

"Don't merge yet" → still commit, push, update the log, and remind the user it is pending. Never
force-push `main`; never land without a green gate on that commit; keep merged branches.

## Rules before changing code

- **Coordinate parsing is deliberately strict.** `src/lib/coords.ts` rejects
  ambiguous input rather than guessing — a wrong coordinate that looks
  plausible is the worst possible failure for a rescue crew. Do not "fix"
  a rejection by making the parser lenient without a test proving the input
  is unambiguous. **`src/components/CoordInput.tsx` is the one place a
  coordinate is typed** — Waypoints, the waypoint editor, the LKP card and the
  Chart tab all use it. It never parses anything itself: each format lays out
  its own boxes and joins them into a canonical string `parseCoord` already
  accepts, so the strict rules keep firing and there is no second parser to
  drift. Keep it that way. (The Convert tab is deliberately not a caller — it
  is a converter showing three formats at once, not a position picker.)
- **Supabase keys are compiled in on purpose.** `src/lib/supabase.ts` falls
  back to the project URL and publishable key. Both are publishable; RLS is
  the security boundary. Never add a service-role key to this repo.
- **RLS is the security model.** Any schema change needs matching policies in
  a migration under `supabase/migrations/`, applied to project
  `ekhvfypxuxskjglwwoqh` ("RescueGPS"). `anon` must have no policy on any
  table.
- **The database is shared with the RescueGPS command system.** Read
  `supabase/migrations/README.md` before touching schema. Three rules follow
  from it: the `20260803`–`20260806` migrations are history and must never be
  replayed here; `profiles` belongs to both applications, so NavMate reuses it
  and never alters it (NavMate's `callsign` is that table's `call_sign`, and
  teammate names come from `navmate_team_profiles()` rather than a policy);
  and NavMate-internal helper functions are prefixed `navmate_` so they cannot
  silently replace a same-named function of the command system's — which is
  exactly what `create or replace function handle_new_user()` would have
  done.
- **`incidents` is shared with the command system**, as of migration
  `20260913041316`. NavMate writes the same table the command dashboard
  subscribes to. Two rules follow: never `select('*')` from it — it carries
  ~50 columns including `incident_password_hash`, and NavMate's cache is
  persisted to localStorage, so the column list is named explicitly in
  `src/store/useIncidents.ts`; and NavMate loads only the crew's own and their
  teams' **field** incidents (`incidentScopeFilter` + `isFieldCreated` in
  `src/lib/incident.ts`), plus a command incident once the crew has joined it.
  `client_id is not null` stopped meaning "opened in the field" on 2026-09-30,
  when the command wizard started writing its own save key there — see the
  shared-tables bullet below.
- **Four things about the shared tables that have each broken a two-way
  feature once** (integration audit, 2026-10-02):
  1. `incidents.client_id` is **not** a NavMate marker: the command wizard
     writes its own save key there. NavMate's is the incident's own id
     (`isFieldCreated`), and the incident list says whose incidents it wants
     (`incidentScopeFilter`) — RLS lets every signed-in user read every
     incident, so "whatever comes back" is everyone's.
  2. Command data is read by **participation**. A teammate on the team's
     search must be a participant (`ensureParticipant` →
     `navmate_join_incident`), or every assignment, message, area and unit
     reads empty for them.
  3. `geography` columns (`search_areas.polygon`, `field_assignments.segment_geom`)
     **arrive as EWKB hex** and **accept EWKT, not GeoJSON** — on both apps.
  4. A refused UPDATE comes back as **success with 0 rows**. Before writing a
     row another app owns, check the write can land (`canUpdateIncident`), and
     never `upsert` without `ignoreDuplicates` into a table with no UPDATE
     policy (`asset_tracks`, `field_messages`, `incident_hazards`) — a replay
     fails RLS and takes the batch with it.
- **Waypoint writes go through an offline queue** (`src/store/useWaypoints.ts`).
  A failed op stays queued and stops the queue — order matters between ops on
  the same row.

**Read the note in `docs/claude/ENGINEERING_NOTES.md` first when you touch:**

- `src/lib/steer.ts` — passing abeam completes a leg only while still heading down it.
- `src/lib/routing.ts` — every step costs at least 1: penalise what to avoid, never discount.
- `src/lib/geomag.ts`, `src/lib/heading.ts` — every bearing is **true** north; the model expires in 2030.
- Sections, back button, overlays — move with `goTo(id)`; every overlay calls `useBackDismiss`.
- Icons — replace the masters in `brand/`; never edit PNGs under `public/`.
- `vercel.json` — no comment keys: an unknown key fails the deploy (`DEPLOYMENT.md`).
- `.github/workflows/android.yml` — never rename it: its run number is the Android version code.

Layout: `src/lib/` (maths, import/export, Supabase client) · `src/store/` (Zustand) ·
`src/components/` · `src/tabs/` (one screen per section, listed in `src/lib/sections.ts`) ·
`supabase/migrations/` · `android/` · `api/enc.js` (chart relay) · `scripts/`.

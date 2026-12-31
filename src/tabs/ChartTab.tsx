import { useEffect, useMemo, useRef, useState } from 'react'
import { useWaypointsHere } from '@/hooks/useWaypointsHere'
import { useFormat } from '@/hooks/useFormat'
import { useNow } from '@/hooks/useNow'
import { useTracker } from '@/store/useTracker'
import { useWaypoints } from '@/store/useWaypoints'
import { useIncidentUnits } from '@/hooks/useIncidentUnits'
import { useIncidentOverlay } from '@/hooks/useIncidentOverlay'
import { useTeams } from '@/store/useTeams'
import { useVessels } from '@/store/useVessels'
import { useChartData } from '@/store/useChartData'
import { useIncidents } from '@/store/useIncidents'
import { useTides } from '@/store/useTides'
import { useHeading } from '@/store/useHeading'
import { useNavigation, type Place } from '@/store/useNavigation'
import { useNavUi } from '@/store/useNavUi'
import { useOnline } from '@/hooks/useOnline'
import { useMayChange } from '@/hooks/useMayChange'
import { toast } from '@/store/useToast'
import { formatPlace } from '@/lib/placeText'
import { useCoordFormat } from '@/store/useCoordFormat'
import { formatDuration, formatEtaClock, haversineNM, NM_TO_METERS } from '@/lib/geo'
import {
  DEFAULT_SHALLOW_MARGIN_M,
  fuelForHours,
  readVesselField,
  safeDepthM,
  isOldHeight,
  shallowMarginOf,
  VESSEL_DEFAULTS,
  VESSEL_LIMITS,
  type NewVessel,
  type Vessel,
} from '@/lib/vessel'
import {
  formatTideClock,
  formatTideHeight,
  stationReaches,
  tideAtPlace,
  tideHeightNow,
  tideNow,
  TIDE_STATION_MAX_NM,
  type TideExtreme,
} from '@/lib/tides'
import { FEET_TO_M } from '@/lib/units'
import { ROUTE_ARRIVAL_FT_CHOICES, routeArrivalFt, type ArrivalFt } from '@/lib/steer'
import {
  arrivalSettingNote,
  bearingText,
  declinationFor,
  failureFrame,
  hasRoute,
  legRows,
  needsConfirmation,
  planFailureView,
  routeMarks,
  routeSegments,
  routeOptionsView,
  routeSummary,
  type FailureAction,
} from '@/lib/navView'
import { SatelliteMap, type MapBase } from '@/components/SatelliteMap'
import { NavCard } from '@/components/NavCard'
import { PlanCourseSheet, PlanCoursePickBar } from '@/components/PlanCourseSheet'
import { CourseEndRow } from '@/components/CourseEnds'
import { Route, X } from 'lucide-react'
import { usePlanCourse } from '@/store/usePlanCourse'
import { navigateTo } from '@/store/navigateTo'
import { RouteActions, SavedRoutesSheet } from '@/components/RouteActions'
import { openSavedRoute } from '@/store/openSavedRoute'
import { useSavedRoutes } from '@/store/useSavedRoutes'
import { EtaSpeedPicker } from '@/components/EtaSpeedPicker'
import { useEtaSpeed } from '@/store/useEtaSpeed'
import { resolveEtaSpeed } from '@/lib/etaSpeed'
import { readNumber } from '@/lib/typedNumber'
import { MPS_TO_KNOTS } from '@/lib/units'
import { Button, Card, Field, Label, Segmented, Spinner } from '@/components/ui'

/**
 * Chart plotter — pick a destination, see the route, press Start.
 *
 * The flow is Google Maps', because that is the flow every crew already
 * knows. "Navigate here" from anywhere in the app (a waypoint, a long press on
 * any map, the Datum worksheet's "Take me there") plans a route from the
 * boat's live position at once and lands here showing it. Start steers it;
 * the card at the top then says which waypoint is next, the bearing and
 * distance to it, and when the boat gets in. Leave the route and it re-plans
 * from where the boat is.
 *
 * This screen owns NONE of that state. The destination, the plan, where the
 * boat is along it and whether the crew has accepted a best-effort route live
 * in `useNavigation` (store/useNavigation.ts), driven by the GPS from
 * `useNavigationEngine` whichever tab is open — so looking at the tide table
 * mid-passage no longer loses the route. What is here is layout, and the
 * local choices that only matter on this screen (base layer, which end a chart
 * tap is setting, an open sheet).
 *
 * Three things it is careful about:
 *
 * **It never draws a line it has not checked.** A route is drawn leg by leg
 * from the planner's points or not at all. With no honest route the map shows
 * no line, and the card says why in plain words, what to change, and Retry.
 *
 * **A route that is not fully safe looks it.** Flagged legs are red on the
 * map and in the list, with their least depth or stand-off, and the crew has
 * to say "I understand" before it can be steered. Shallow stretches at the
 * very ends are dotted: "check depth here".
 *
 * **It plans at chart datum, and says what the data is.** Tide is beside the
 * route, never in it; NOAA ENC is for display, not a certified navigation
 * product, and the note under every route says so.
 */

const NO_TIDE: TideExtreme[] = []

/** Which end of the route a chart tap is filling in. */
export function ChartTab() {
  const fmt = useFormat()
  const fix = useTracker((s) => s.fix)
  const trail = useTracker((s) => s.trail)
  const arrivalFt = useTracker((s) => s.arrivalFt)
  const setArrivalFt = useTracker((s) => s.setArrivalFt)
  // Everyone else on this search, drawn on the map below.
  const units = useIncidentUnits()
  const commandPicture = useIncidentOverlay()
  const online = useOnline()
  const activeTeamId = useTeams((s) => s.activeTeamId)

  const vessels = useVessels()
  const boat = vessels.active(activeTeamId)
  const scopeBoats = vessels.inScope(activeTeamId)

  const chartStatus = useChartData((s) => s.status)
  const chartCoverage = useChartData((s) => s.features.coverage)
  const createWaypoint = useWaypoints((s) => s.create)
  const incident = useIncidents((s) => s.activeIncident(activeTeamId))
  const tides = useTides()
  const refreshTides = tides.refreshDest
  const bearingPref = useHeading((s) => s.reference)
  const format = useCoordFormat((s) => s.format)

  const dest = useNavigation((s) => s.dest)
  const origin = useNavigation((s) => s.origin)
  const plan = useNavigation((s) => s.plan)
  const status = useNavigation((s) => s.status)
  const logicalTarget = useNavigation((s) => s.targetIdx)
  const roundIdx = useNavigation((s) => s.roundIdx)
  // The point actually being steered for: the turn point still to be
  // rounded, while the card says "Round waypoint N first".
  const targetIdx =
    status === 'navigating' && roundIdx != null && logicalTarget != null && roundIdx < logicalTarget
      ? roundIdx
      : logicalTarget
  const navError = useNavigation((s) => s.error)
  const confirmed = useNavigation((s) => s.confirmed)
  const lastPlannedAt = useNavigation((s) => s.lastPlannedAt)
  const replan = useNavigation((s) => s.replan)
  const startNav = useNavigation((s) => s.start)
  const confirmBestEffort = useNavigation((s) => s.confirmBestEffort)
  const clearNav = useNavigation((s) => s.clear)
  const routes = useNavigation((s) => s.routes)
  const routeIdx = useNavigation((s) => s.routeIdx)
  const shorterNote = useNavigation((s) => s.shorterNote)
  const selectRoute = useNavigation((s) => s.selectRoute)
  const etaMode = useEtaSpeed((s) => s.mode)
  const etaCustomKn = useEtaSpeed((s) => s.customKn)

  const [base, setBase] = useState<MapBase>('chart')
  const [seamarks, setSeamarks] = useState(true)
  const [editing, setEditing] = useState(false)
  const [adding, setAdding] = useState(false)
  const mayChange = useMayChange()
  const [showSaved, setShowSaved] = useState(false)
  const savedCount = useSavedRoutes((s) => s.routes.length)
  const plan_ = usePlanCourse()
  const planDispatch = plan_.dispatch
  /** Pick a point on the chart for the plan being set up. */
  const planPicking = plan_.open && plan_.method === 'map'
  const now = useNow(30_000)
  const setCardInView = useNavUi((s) => s.setCardInView)
  /** The steering card, at the very top while steering. */
  const navTopRef = useRef<HTMLDivElement>(null)
  /** The route summary and Start, in preview. */
  const ctaRef = useRef<HTMLDivElement>(null)

  // Loading once on mount is enough; the store is offline-first and the cache
  // is what plans routes.
  const loadVessels = vessels.load
  useEffect(() => {
    void loadVessels()
  }, [loadVessels])

  // The tide at the destination — information beside the route, never an
  // input to it. Read again when the destination moves or the signal is back.
  useEffect(() => {
    if (dest) void refreshTides(dest.lat, dest.lon)
  }, [dest?.lat, dest?.lon, online, refreshTides])

  const waypoints = useWaypointsHere()

  const steering = status === 'navigating' || status === 'arrived'
  const routeOk = hasRoute(plan)
  const mustConfirm = needsConfirmation(plan)

  /*
   * The card is the first thing on the page while steering — but Start sits
   * below the map, and pressing it left the page scrolled where it was, the
   * card 650 px above the top of the screen: no bearing, no distance, no
   * ETA anywhere in view. So the page goes to the top when steering starts
   * (and when this tab opens mid-passage), and while the card is scrolled out
   * of view the one-line banner is put up at the bottom of this tab too.
   */
  useEffect(() => {
    if (!steering) return
    if (typeof window !== 'undefined' && typeof window.scrollTo === 'function') {
      window.scrollTo({ top: 0 })
    }
  }, [steering])
  // A new plan (or "no route") brings its summary and Start into view — the
  // page may still be scrolled from the tab "Navigate here" came from.
  useEffect(() => {
    if (status !== 'preview' && status !== 'failed') return
    ctaRef.current?.scrollIntoView?.({ block: 'nearest', behavior: 'smooth' })
  }, [status, lastPlannedAt])
  useEffect(() => {
    if (!steering) {
      setCardInView(true)
      return
    }
    const el = navTopRef.current
    if (!el || typeof IntersectionObserver === 'undefined') return
    const io = new IntersectionObserver(
      ([entry]) => setCardInView(entry.isIntersecting),
      { threshold: 0.2 },
    )
    io.observe(el)
    return () => {
      io.disconnect()
      setCardInView(true)
    }
  }, [steering, setCardInView])

  /*
   * The route as the map draws it. Previewing: framed whole, every leg
   * "ahead". Steering: following the boat, legs behind faded, the leg being
   * run bright, the waypoint being steered to ringed.
   */
  const shownTarget = steering ? targetIdx : null
  const navRoute = useMemo(() => {
    if (!plan || !routeOk) return null
    return {
      segments: routeSegments(plan, shownTarget),
      marks: routeMarks(plan.points, shownTarget),
      view: (steering ? 'follow' : 'fit') as 'follow' | 'fit',
      fitKey: lastPlannedAt,
    }
  }, [plan, routeOk, shownTarget, steering, lastPlannedAt])

  const declination = useMemo(
    () =>
      bearingPref === 'magnetic' && plan && plan.points.length > 0
        ? declinationFor(plan.points[0].lat, plan.points[0].lon)
        : null,
    [bearingPref, plan],
  )
  const rows = useMemo(
    () => (plan ? legRows(plan.legs, { formatDepth: (m) => fmt.depth(m) }) : []),
    [plan, fmt],
  )
  // The ETA speed the crew chose, for the route before it is started: the
  // boat is usually tied up, so "current" says it is not moving and works
  // the time at cruise.
  const etaChoice = useMemo(
    () =>
      resolveEtaSpeed({
        mode: etaMode,
        sogKn: fix?.speed != null && Number.isFinite(fix.speed) ? fix.speed * MPS_TO_KNOTS : null,
        cruiseKn: boat?.cruise_speed_kn ?? null,
        topKn: boat?.max_speed_kn ?? null,
        customKn: etaCustomKn,
        unit: fmt.units.speed,
      }),
    [etaMode, fix?.speed, boat?.cruise_speed_kn, boat?.max_speed_kn, etaCustomKn, fmt],
  )
  const summary = useMemo(
    () =>
      plan && routeOk
        ? routeSummary(plan, {
            cruiseKn: boat?.cruise_speed_kn ?? null,
            now: now.getTime(),
            formatLength: fmt.length,
            eta: etaChoice,
          })
        : null,
    [plan, routeOk, boat?.cruise_speed_kn, now, fmt, etaChoice],
  )
  // The routes on offer — only while they are the routes of the plan shown.
  const offered = routes && plan && routes.some((r) => r.plan === plan) ? routes : null
  const options = useMemo(
    () => routeOptionsView(offered, routeIdx, { speedKn: etaChoice.speedKn, formatLength: fmt.length }),
    [offered, routeIdx, etaChoice.speedKn, fmt],
  )
  const mapOptions = useMemo(
    () =>
      !steering && offered
        ? options
            .filter((o) => !o.selected)
            .map((o) => ({ idx: o.idx, points: offered[o.idx].plan.points, chip: o.chip, flagged: o.flagged }))
        : [],
    [steering, offered, options],
  )

  /** Start steering; if the store refuses, say why. */
  function start() {
    if (!startNav()) {
      const s = useNavigation.getState()
      // Away from a start chosen by hand: the store is re-planning from here,
      // and the new route will say so when it is shown.
      if (s.status === 'planning') return
      toast(s.error ?? 'Nothing to steer yet.', 'error')
    }
  }

  async function saveRoute() {
    if (!plan || !routeOk) return
    let saved = 0
    for (let i = 1; i < plan.points.length; i++) {
      const p = plan.points[i]
      const last = i === plan.points.length - 1
      const w = await createWaypoint({
        name: last ? (dest?.label ?? 'Destination') : `Turn ${i}`,
        lat: p.lat,
        lon: p.lon,
        note: `Chart plotter route · leg ${i} of ${plan.legs.length}`,
        team_id: activeTeamId,
      })
      if (w) saved++
    }
    toast(
      `${saved} point${saved === 1 ? '' : 's'} saved as waypoints${online ? '' : ' — offline, will sync'}`,
      saved > 0 ? 'success' : 'error',
    )
  }

  /**
   * Open "Plan a course" — at the step asked for, with what is set already
   * filled in, so "Change" from the plotter changes one end and keeps the
   * other.
   */
  function openPlan(step?: 'start' | 'dest') {
    planDispatch({
      type: 'open',
      start: dest ? (origin ? { kind: 'place', place: origin, how: 'map' } : { kind: 'here' }) : null,
      dest: dest ? { place: dest, how: 'map' } : null,
    })
    if (step) planDispatch({ type: 'change', end: step })
  }
  /** "Create route": plan it; mid-passage, ask first (as "Navigate here" does). */
  function createRoute(to: Place, from: Place | null) {
    void navigateTo(to, undefined, from).then((ok) => {
      if (!ok) return
      window.scrollTo?.({ top: 0 })
    })
  }

  /** What a button under "No route" does. */
  function act(a: FailureAction) {
    if (a === 'retry') void replan('retry')
    else if (a === 'edit-boat' || a === 'add-boat') setEditing(true)
    else if (a === 'pick-dest') openPlan('dest')
    else if (a === 'change-start') openPlan('start')
  }

  const destTide = useMemo(
    () => (dest ? tideAtPlace(dest, tides.stations, [tides.dest, tides.here()], now) : null),
    [dest, tides, now],
  )
  const tideExtremes = destTide?.state === 'ok' ? destTide.extremes : NO_TIDE
  const destStation =
    destTide?.state === 'ok'
      ? `${destTide.station.name}, ${fmt.length(destTide.station.distanceNM)} from the destination`
      : ''
  const tide = useMemo(() => tideNow(now, tideExtremes), [now, tideExtremes])

  /*
   * The water over chart datum right now, and whether the crew wants it added
   * to what they are reading.
   *
   * Display only, and the distinction is load-bearing: `routing.ts` plans at
   * chart datum on purpose, because a route that depends on the tide being in
   * is a grounding waiting for a delay, a wrong prediction or a northerly
   * blowing the water out. So this changes the numbers on the card and never
   * the ones the router used — and the card says which it is showing, every
   * time, rather than leaving a crew to remember which way the toggle was set.
   */
  const [withTide, setWithTide] = useState(false)
  const tideFt = useMemo(() => tideHeightNow(now, tideExtremes), [now, tideExtremes])
  const tideOffsetM = withTide && tideFt != null ? tideFt * FEET_TO_M : 0
  /** The tide at the destination says nothing about a leg far from its station. */
  const tideReaches = (n: number) =>
    destTide?.state === 'ok' && stationReaches(destTide.station, [plan?.points[n - 1], plan?.points[n]])

  /**
   * The passage at each speed the boat has.
   *
   * A coxswain's real question is not "how long" but "how long if I push it".
   * Fuel is shown on the cruise row only: `fuel_burn_gph` is burn **at
   * cruise**, and burn climbs steeply with speed.
   */
  const paces = useMemo(() => {
    if (!plan || !routeOk || !boat) return []
    const out: { id: string; label: string; kn: number; hours: number; fuel: number | null }[] = []
    const add = (id: string, label: string, kn: number, fuel: boolean) => {
      if (!(kn > 0) || out.some((r) => r.kn === kn)) return
      const hours = plan.totalNM / kn
      out.push({ id, label, kn, hours, fuel: fuel ? fuelForHours(boat, hours) : null })
    }
    add('cruise', 'cruise', boat.cruise_speed_kn, true)
    add('top', 'flat out', boat.max_speed_kn, false)
    return out
  }, [plan, routeOk, boat])

  const failure =
    status === 'failed' || (plan && !routeOk && status !== 'planning')
      ? planFailureView({
          error: navError,
          plan,
          hasBoat: !!boat,
          online,
          originSet: origin !== null,
        })
      : null

  // A team boat is its admins' and its creator's to change.
  const ourBoat = !boat || mayChange(boat)
  const boatCard = (
    <Card className="p-3">
      <div className="flex items-center justify-between gap-2">
        <div className="min-w-0">
          <span className="block text-xs font-semibold tracking-wide text-slate-400 uppercase">
            Boat
          </span>
          {boat ? (
            <span className="block truncate text-sm text-slate-100">
              <span className="font-semibold">{boat.name || 'Unnamed boat'}</span>
              <span className="text-slate-300">
                {' · needs '}
                {fmt.depth(safeDepthM(boat))}
                {' · '}
                {boat.cruise_speed_kn} kn
              </span>
            </span>
          ) : (
            <span className="block text-sm text-slate-300">
              Add your boat — nothing is planned without a draft.
            </span>
          )}
        </div>
        {scopeBoats.length > 0 && ourBoat ? (
          <Button
            variant="ghost"
            className="shrink-0 px-3"
            onClick={() => setEditing((v) => !v)}
          >
            {editing ? 'Done' : 'Edit'}
          </Button>
        ) : null}
      </div>

      {boat && !(editing && ourBoat) && (
        <OldHeightQuestion key={boat.id} boat={boat} onChange={() => (ourBoat ? setEditing(true) : setAdding(true))} />
      )}

      {scopeBoats.length > 1 && (
        <div className="mt-2 grid grid-cols-2 gap-1.5">
          {scopeBoats.map((v) => (
            <button
              key={v.id}
              onClick={() => vessels.setActive(v.id)}
              aria-pressed={v.id === boat?.id}
              className={
                'min-h-11 rounded-lg border px-2 py-1.5 text-left text-xs font-semibold ' +
                (v.id === boat?.id
                  ? 'border-sky-400/60 bg-sky-500/15 text-sky-300'
                  : 'border-white/10 text-slate-300 hover:bg-white/5')
              }
            >
              {v.name || 'Unnamed boat'}
              <span className="block font-normal text-slate-400">
                {fmt.depth(v.draft_m)} draft
              </span>
            </button>
          ))}
        </div>
      )}

      {/* A wrong draft plans a wrong route: a crew that may not change the
          team's boat can still plan with its own. */}
      {!ourBoat && (
        <div className="mt-2 flex items-center justify-between gap-2">
          <p className="text-xs text-slate-400">
            Wrong figures? A team admin can change this boat. You can add your own and plan with that.
          </p>
          <Button variant="ghost" className="shrink-0 px-3" onClick={() => setAdding((v) => !v)}>
            {adding ? 'Cancel' : 'Add boat'}
          </Button>
        </div>
      )}
      {!ourBoat && adding && <VesselForm key="add" vessel={null} teamId={activeTeamId} onDone={() => setAdding(false)} />}

      {((editing && ourBoat) || scopeBoats.length === 0) && (
        <VesselForm
          key={boat?.id ?? 'new'}
          vessel={boat}
          teamId={activeTeamId}
          onDone={() => setEditing(false)}
        />
      )}
      {boat && ourBoat && (editing || scopeBoats.length === 0) ? (
        <p className="mt-2 text-[11px] text-slate-400">
          Saving the boat re-plans the route for its new draft, stand-off and speed.
        </p>
      ) : null}
    </Card>
  )

  /*
   * What the crew needs the moment a destination is set: that a route is
   * being found; or why there is none, with what to change; or the summary,
   * any red box, and Start. Placed above the map.
   */
  const redReason = mustConfirm && plan ? (plan.confirmReason ?? plan.warnings[0] ?? null) : null
  // What the chart was missing goes beside Start, where it is read before the
  // boat moves; the rest of the notes are with the legs.
  const chartGaps = status === 'preview' ? (plan?.chartGaps ?? []) : []
  const bridges = status === 'preview' ? (plan?.overheadNotes ?? []).filter((w) => w !== redReason) : []
  const amberWarnings = plan
    ? plan.warnings.filter((w) => w !== redReason && !chartGaps.includes(w) && !bridges.includes(w))
    : []
  const previewCta =
    status === 'planning' || failure || (plan && routeOk && summary) ? (
      <Card>
        {status === 'planning' ? (
          <p className="flex items-center gap-2 text-sm text-slate-200" role="status">
            <Spinner />
            {`Finding a safe route from ${origin ? origin.label.toLowerCase() : 'your position'}…`}
          </p>
        ) : null}

        {/* No honest route: no line, the plain reason, what to change, Retry. */}
        {failure ? (
          <div>
            <p className="text-base font-semibold text-red-100">{failure.title}</p>
            <p className="mt-1 rounded-lg border border-red-400/40 bg-red-500/10 px-3 py-2 text-sm text-red-100">
              {failure.reason}
            </p>
            {failure.hints.map((h) => (
              <p
                key={h}
                className="mt-1.5 rounded-lg border border-amber-400/30 bg-amber-500/5 px-3 py-2 text-xs text-amber-100"
              >
                {h}
              </p>
            ))}
            <div className="mt-2 grid grid-cols-2 gap-2">
              {failure.actions.map((a) => (
                <Button
                  key={a}
                  variant={a === 'retry' || a === 'add-boat' ? 'primary' : 'ghost'}
                  className={a === 'retry' ? 'col-span-2' : ''}
                  onClick={() => act(a)}
                >
                  {ACTION_LABEL[a]}
                </Button>
              ))}
            </div>
          </div>
        ) : null}

        {plan && routeOk && summary && !steering ? (
          <>
            {/* The summary, Google-Maps style, and the one button that matters. */}
            <p className="tnum text-xl font-semibold text-slate-50">{summary.line}</p>
            {dest ? <p className="truncate text-xs text-slate-400">to {dest.label}</p> : null}
            {summary.etaLabel ? (
              <p
                className={
                  'tnum mt-0.5 text-xs font-semibold ' +
                  (etaChoice.notMoving ? 'text-amber-200' : 'text-slate-300')
                }
              >
                {summary.etaLabel}
              </p>
            ) : null}
            <EtaSpeedPicker
              cruiseKn={boat?.cruise_speed_kn ?? null}
              topKn={boat?.max_speed_kn ?? null}
              className="mt-2"
            />

            {options.length > 1 ? (
              <div className="mt-3">
                <span className="mb-1 block text-xs font-semibold tracking-wide text-slate-400 uppercase">
                  Routes
                </span>
                <div role="radiogroup" aria-label="Routes to choose from" className="grid gap-1.5">
                  {options.map((o) => (
                    <button
                      key={o.idx}
                      type="button"
                      role="radio"
                      aria-checked={o.selected}
                      onClick={() => selectRoute(o.idx)}
                      className={
                        'min-h-11 min-w-0 rounded-lg border px-3 py-1.5 text-left ' +
                        (o.selected
                          ? o.flagged
                            ? 'border-red-400/70 bg-red-500/15'
                            : 'border-sky-400/70 bg-sky-500/15'
                          : 'border-white/10 opacity-70 hover:bg-white/5')
                      }
                    >
                      <span className="tnum flex flex-wrap items-baseline justify-between gap-x-2 text-sm font-semibold text-slate-100">
                        <span>{o.name}</span>
                        <span className="text-xs font-normal text-slate-300">{o.line}</span>
                      </span>
                      <span
                        className={
                          'block truncate text-xs ' + (o.flagged ? 'text-amber-200' : 'text-emerald-200')
                        }
                      >
                        {o.chip}
                      </span>
                    </button>
                  ))}
                </div>
                <p className="mt-1 text-[11px] text-slate-400">
                  Tap a faded line on the chart to compare it. A route that bends your
                  boat’s rules needs “I understand” before Start.
                </p>
              </div>
            ) : null}

            {shorterNote && routeIdx === 0 ? (
              <p className="mt-2 rounded-lg border border-amber-400/40 bg-amber-500/10 px-3 py-2 text-xs text-amber-100">
                {shorterNote}
              </p>
            ) : null}

            {navError && status === 'preview' ? (
              <p className="mt-2 rounded-lg border border-amber-400/40 bg-amber-500/10 px-3 py-2 text-xs text-amber-100">
                {navError}
              </p>
            ) : null}

            {mustConfirm ? (
              <div className="mt-2 rounded-lg border border-red-400/50 bg-red-500/10 px-3 py-2 text-sm text-red-100">
                <strong className="font-semibold">Not a fully safe route.</strong>{' '}
                {redReason ?? 'No route keeps your depth and stand-off the whole way.'}{' '}
                The legs that break them are red on the map and below.
              </div>
            ) : null}

            {bridges.length > 0 ? (
              <div className="mt-2 space-y-1.5 rounded-lg border border-amber-400/60 bg-amber-500/15 px-3 py-2 text-sm text-amber-100">
                {bridges.map((w) => (
                  <p key={w}>{w}</p>
                ))}
              </div>
            ) : null}

            {chartGaps.length > 0 ? (
              <div className="mt-2 rounded-lg border border-amber-400/60 bg-amber-500/15 px-3 py-2 text-sm text-amber-100">
                {chartGaps.map((w) => (
                  <p key={w} className="mb-1.5">
                    {w}
                  </p>
                ))}
                <Button variant="ghost" className="w-full" onClick={() => void replan('retry')}>
                  Load the chart again
                </Button>
              </div>
            ) : null}

            {status === 'preview' ? (
              mustConfirm && !confirmed ? (
                <Button
                  variant="danger"
                  className="mt-3 min-h-14 w-full text-base"
                  onClick={() => {
                    // Accepting one route's problems is not accepting the next
                    // one's — the store forgets this with every new plan.
                    confirmBestEffort()
                    start()
                  }}
                >
                  I understand — start anyway
                </Button>
              ) : (
                <Button
                  variant={mustConfirm ? 'danger' : 'primary'}
                  className="mt-3 min-h-14 w-full text-lg"
                  onClick={start}
                >
                  Start
                </Button>
              )
            ) : null}
          </>
        ) : null}
      </Card>
    ) : null

  /*
   * "From: My location" over a route that starts where the boat WAS when it
   * was planned — the completed passage after arriving, say — reads as a new
   * route from here. Say where it is really from.
   */
  const fromLabel = origin
    ? origin.label
    : plan &&
        routeOk &&
        !steering &&
        fix &&
        haversineNM(fix.lat, fix.lon, plan.points[0].lat, plan.points[0].lon) * NM_TO_METERS > 300
      ? 'Where you were when planned'
      : 'My location'

  const arrivalSetting = (
    <div className="mt-3 rounded-lg border border-white/10 px-3 py-2">
      <span className="mb-1.5 block text-xs font-semibold text-slate-300">
        Waypoint reached within
      </span>
      <Segmented
        label="Arrival distance"
        // The value a route actually uses: the Search tab's 50 ft shows (and
        // steers) as 100 here.
        value={String(routeArrivalFt(arrivalFt))}
        onChange={(v) => setArrivalFt(Number(v) as ArrivalFt)}
        options={ROUTE_ARRIVAL_FT_CHOICES.map((ft) => ({
          id: String(ft),
          label: `${ft} ft`,
        }))}
      />
      <p className="mt-1.5 text-[11px] text-slate-400">
        {arrivalSettingNote(arrivalFt, ROUTE_ARRIVAL_FT_CHOICES)}
      </p>
    </div>
  )

  return (
    <div className="space-y-3">
      {steering ? (
        <div ref={navTopRef}>
          <NavCard />
        </div>
      ) : null}

      {!steering && (
        <>
          <h2 className="text-lg font-semibold text-slate-50">Chart plotter</h2>
          {/* Folded away once there is a destination, so the route summary
              and Start fit on the first screen. */}
          {!dest ? (
            <p className="text-sm text-slate-300">
              Pick where you are going. The route is planned from where you are,
              round the shoals and hazards for your boat — then press Start.
            </p>
          ) : null}
        </>
      )}

      {/* ---------------------------------------------------- where to */}
      {/* The two ends of the course, A and B, each one big button that sets
          or changes it — and Clear beside them, not under the legs and the
          speed table where it used to take a long scroll to reach. */}
      {!steering && (
        <Card className="p-3">
          {!dest ? (
            <Button
              variant="primary"
              className="mb-2 min-h-12 w-full text-base"
              onClick={() => openPlan()}
            >
              <Route className="size-5" aria-hidden />
              Plan a course
            </Button>
          ) : (
            <div className="mb-2 flex items-center justify-between gap-2">
              <span className="text-xs font-semibold tracking-wide text-slate-300 uppercase">
                Course
              </span>
              <button
                onClick={clearNav}
                className="flex items-center gap-1 rounded-lg border border-white/15 px-3 text-xs font-semibold text-slate-200 hover:bg-white/5 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-sky-400"
              >
                <X className="size-4" aria-hidden />
                Clear route
              </button>
            </div>
          )}

          <div className="grid gap-1.5">
            <CourseEndRow
              end="start"
              value={dest ? fromLabel : null}
              detail={origin ? formatPlace(origin, format) : null}
              onClick={() => openPlan('start')}
              actionLabel={dest ? 'Change the starting point' : 'Set the starting point'}
            />
            <CourseEndRow
              end="dest"
              value={dest ? dest.label : null}
              detail={dest ? formatPlace(dest, format) : null}
              onClick={() => openPlan('dest')}
              actionLabel={dest ? 'Change the destination' : 'Set the destination'}
            />
          </div>

          {origin ? (
            <p className="mt-2 rounded-lg border border-amber-400/30 bg-amber-500/5 px-2.5 py-1.5 text-xs text-amber-200">
              Planned from A, not from where you are — for planning ahead.
              Steering still follows your live position.
            </p>
          ) : null}
          {!dest ? (
            <p className="mt-2 text-xs text-slate-400">
              Or press and hold any map and choose <strong>Navigate here</strong>.
            </p>
          ) : null}
          {incident?.lkp_lat != null && incident?.lkp_lng != null ? (
            <button
              onClick={() =>
                createRoute(
                  { lat: incident.lkp_lat as number, lon: incident.lkp_lng as number, label: `LKP — ${incident.incident_name}` },
                  null,
                )
              }
              className="mt-2 rounded-lg border border-white/10 px-3 text-xs font-semibold text-slate-200 hover:bg-white/5"
            >
              Go to the LKP
            </button>
          ) : null}
        </Card>
      )}

      {/* The summary and the one button that matters, straight under where
          the crew set the destination — not below the map, where "Navigate
          here" left them 270 px under the bottom of the screen. */}
      {!steering && previewCta ? (
        // Clears the sticky header when scrolled to.
        <div ref={ctaRef} className="scroll-mt-28">
          {previewCta}
        </div>
      ) : null}

      {/* Nothing is planned without a boat, so until there is one it comes
          first. Once there is, it is one line the crew rarely changes, and it
          goes under the chart rather than between the course and the map. */}
      {!steering && !boat && boatCard}

      {/* ----------------------------------------------------------- chart */}
      <Card className="p-3">
        {/* While a point is being picked: what to do and Confirm, above the
            chart, so the map and the button are on one screen. */}
        <PlanCoursePickBar />

        {/* Layer and legend controls step aside while a point is being
            picked, so the chart sits straight under Confirm. */}
        {!planPicking && (
          <>
          <Segmented
            label="Base layer"
            value={base}
            onChange={setBase}
            options={[
              { id: 'chart' as MapBase, label: 'Chart' },
              { id: 'satellite' as MapBase, label: 'Satellite' },
              {
                id: 'hybrid' as MapBase,
                label: 'Hybrid',
                hint: 'The chart blended over the satellite imagery, half and half',
              },
            ]}
            className="mb-2"
          />
          <div className="mb-2 flex items-center justify-between gap-2">
            <RouteLegend />
            <div className="flex items-center gap-1.5">
              <button
                onClick={() => setSeamarks((v) => !v)}
                aria-pressed={seamarks}
                className={
                  'rounded-lg border px-2 py-1.5 text-xs font-semibold ' +
                  (seamarks
                    ? 'border-sky-400/60 bg-sky-500/15 text-sky-300'
                    : 'border-white/10 text-slate-300 hover:bg-white/5')
                }
              >
                Buoys
              </button>
              <span className="tnum text-xs text-slate-400">
                {chartStatus === 'loading'
                  ? 'depths…'
                  : chartStatus === 'ready'
                    ? chartCoverage
                    : chartStatus === 'error'
                      ? 'chart failed'
                      : ''}
              </span>
            </div>
          </div>
          </>
        )}

        <SatelliteMap
          trail={trail}
          fix={fix}
          base={base}
          seamarks={seamarks}
          navRoute={navRoute}
          routeOptions={mapOptions}
          onSelectRoute={status === 'preview' ? selectRoute : undefined}
          routeUnverified={routeOk && mustConfirm}
          units={units}
          incident={commandPicture}
          markers={[
            ...(planPicking && plan_.pending
              ? [{ id: 'pick', name: plan_.step === 'start' ? 'START?' : 'TO?', lat: plan_.pending.lat, lon: plan_.pending.lon }]
              : []),
            ...(origin
              ? [{ id: 'start', name: 'START', lat: origin.lat, lon: origin.lon }]
              : []),
            ...(dest && !routeOk
              ? [{ id: 'dest', name: dest.label, lat: dest.lat, lon: dest.lon }]
              : []),
          ]}
          onPick={planPicking ? (p) => planDispatch({ type: 'tap', lat: p.lat, lon: p.lon }) : undefined}
          pickHint={
            planPicking
              ? plan_.step === 'start'
                ? 'Tap the chart where you are starting from'
                : 'Tap the chart where you want to go'
              : undefined
          }
          height={steering ? 380 : 320}
          // No line to fit when no route was found: frame the boat (or the
          // start) and the destination that failed, so the crew can see the
          // point they picked.
          frame={failureFrame({ status, dest, origin, fix, lastPlannedAt })}
        />
      </Card>

      {!steering && boat && boatCard}

      {/* ----------------------------------------------------------- route */}
      <Card>
        <div className="flex items-start justify-between gap-2">
          <Label>Route</Label>
          {plan && routeOk ? (
            <span className="tnum mb-1.5 text-xs text-slate-400">
              {plan.legs.length} leg{plan.legs.length === 1 ? '' : 's'}
              {mustConfirm ? ' · not fully safe' : ''}
            </span>
          ) : null}
        </div>

        {plan && routeOk && summary ? (
          <>
            {steering && mustConfirm ? (
              <p className="mb-2 rounded-lg border border-red-400/50 bg-red-500/10 px-3 py-2 text-xs text-red-100">
                <strong className="font-semibold">Not a fully safe route.</strong>{' '}
                {redReason ?? 'No route keeps your depth and stand-off the whole way.'}
              </p>
            ) : null}
            <p className="rounded-lg border border-amber-400/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-100">
              <strong className="font-semibold">Not for navigation.</strong>{' '}
              Charted depths are at mean lower low water and were not surveyed
              for your passage. Check this against the chart and your own eyes
              before you run it.
            </p>

            {amberWarnings.map((w) => (
              <p
                key={w}
                className="mt-1.5 rounded-lg border border-amber-400/30 bg-amber-500/5 px-3 py-2 text-xs text-amber-100"
              >
                {w}
              </p>
            ))}

            <div className="mt-2 space-y-1">
              {rows.map((leg) => {
                const behind = steering && targetIdx != null && leg.n < targetIdx
                const current = steering && targetIdx != null && leg.n === targetIdx
                const src = plan.legs[leg.n - 1]
                return (
                  <div
                    key={leg.n}
                    className={
                      'flex items-center justify-between gap-2 rounded-lg border px-3 py-2 text-sm ' +
                      (leg.flagged
                        ? 'border-red-400/50 bg-red-500/10'
                        : leg.dotted
                          ? 'border-dashed border-amber-400/60'
                          : current
                            ? 'border-sky-400/50 bg-sky-500/10'
                            : 'border-white/10') +
                      (behind ? ' opacity-50' : '')
                    }
                  >
                    <span className="tnum min-w-0 shrink text-slate-100">
                      <span className="whitespace-nowrap">
                        {leg.n}. {bearingText(leg.courseDeg, bearingPref, declination)}
                      </span>
                      {plan.points[leg.n] ? (
                        <span className="block text-[11px] font-normal [overflow-wrap:anywhere] text-slate-400">
                          {leg.n === plan.legs.length ? 'Dest' : `WP ${leg.n}`}{' '}
                          {formatPlace(plan.points[leg.n], format)}
                        </span>
                      ) : null}
                    </span>
                    <span className="tnum text-right text-xs text-slate-300">
                      {fmt.length(leg.lengthNM)}
                      {src?.minChartedDepthM != null
                        ? ` · ${fmt.depth(src.minChartedDepthM + (tideReaches(leg.n) ? tideOffsetM : 0))} least`
                        : ' · not charted'}
                      {src?.minChartedDepthM != null && tideOffsetM !== 0 && !tideReaches(leg.n) ? (
                        <span className="text-amber-200"> · tide not added, too far from the station</span>
                      ) : null}
                      {/* Null means nothing is marked in this area at all,
                          which is not the same as being outside the channel. */}
                      {src?.channelFraction != null && src.channelFraction < 0.5 ? (
                        <span className="text-amber-200"> · outside channel</span>
                      ) : null}
                      {leg.note ? (
                        <span
                          className={
                            'block font-semibold ' +
                            (leg.flagged ? 'text-red-200' : 'text-amber-200')
                          }
                        >
                          {leg.note}
                        </span>
                      ) : null}
                    </span>
                  </div>
                )
              })}
            </div>

            {!steering && paces.length > 0 ? (
              <div className="mt-2 overflow-hidden rounded-xl border border-white/10">
                <div className="grid grid-cols-3 gap-px bg-white/10 text-[11px] font-semibold tracking-wide text-slate-300 uppercase">
                  <div className="bg-navy-900/60 px-3 py-1.5">Speed</div>
                  <div className="bg-navy-900/60 px-3 py-1.5">Time to run</div>
                  <div className="bg-navy-900/60 px-3 py-1.5">Arrive</div>
                </div>
                {paces.map((p) => (
                  <div key={p.id} className="grid grid-cols-3 gap-px bg-white/10">
                    <div className="bg-navy-900/60 px-3 py-2">
                      <div className="tnum text-sm font-semibold text-slate-50">{p.kn} kn</div>
                      <div className="text-[11px] text-slate-400">{p.label}</div>
                    </div>
                    <div className="bg-navy-900/60 px-3 py-2">
                      <div className="tnum text-sm font-semibold text-slate-50">
                        {Number.isFinite(p.hours) ? formatDuration(p.hours) : '—'}
                      </div>
                      {p.fuel !== null ? (
                        <div className="text-[11px] text-slate-400">{p.fuel.toFixed(0)} gal</div>
                      ) : null}
                    </div>
                    <div className="bg-navy-900/60 px-3 py-2">
                      <div className="tnum text-sm font-semibold text-slate-50">
                        {formatEtaClock(p.hours) || '—'}
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            ) : null}

            {destTide?.state === 'far' && (
              <p className="mt-2 text-xs text-slate-400">
                No tide station within {fmt.length(TIDE_STATION_MAX_NM)} of the destination. The nearest,{' '}
                {destTide.station.name}, is {fmt.length(destTide.station.distanceNM)} away, too far to give the
                tide there.
              </p>
            )}
            {(destTide?.state === 'missing' || destTide?.state === 'unknown') && (
              <p className="mt-2 text-xs text-slate-400">
                {tides.destLoading
                  ? 'Loading the tide at the destination…'
                  : destTide.state === 'missing'
                    ? `The tide table for ${destTide.station.name} is not on this phone. ${tides.destError ?? 'It loads when there is a signal.'}`
                    : `No tide at the destination yet. ${tides.destError ?? 'It loads when there is a signal.'}`}
              </p>
            )}

            {tideFt != null && (
              <div className="mt-2 flex items-center justify-between gap-2 rounded-lg border border-white/10 px-3 py-2">
                <span className="text-xs text-slate-300">
                  Add the tide to these depths
                  <span className="tnum block text-[11px] text-slate-400">
                    {formatTideHeight(tideFt)} over chart datum now at {destStation}
                  </span>
                </span>
                <button
                  type="button"
                  role="switch"
                  aria-checked={withTide}
                  aria-label="Add the tide to the charted depths"
                  onClick={() => setWithTide((v) => !v)}
                  className={
                    'shrink-0 rounded-lg border px-3 text-xs font-semibold ' +
                    (withTide
                      ? 'border-emerald-400/50 bg-emerald-500/20 text-emerald-200'
                      : 'border-white/15 text-slate-200 hover:bg-white/5')
                  }
                >
                  {withTide ? 'Tide added' : 'Chart datum'}
                </button>
              </div>
            )}

            {tide.next && (
              <p className="mt-2 text-xs text-slate-400">
                Tide at {destStation}: {tide.trend} · next{' '}
                {tide.next.type === 'H' ? 'high' : 'low'} {formatTideClock(tide.next.at)} at{' '}
                {formatTideHeight(tide.next.heightFt)}.{' '}
                {withTide ? (
                  <span className="text-amber-200">
                    Depths above are <strong>predicted for now</strong>, not
                    charted — the route itself was planned at chart datum and
                    has not changed. Wind can take the tide away.
                  </span>
                ) : (
                  <>
                    Depths above are at chart datum, so there is normally more
                    water than this — never less by design, but wind can take it
                    away.
                  </>
                )}
              </p>
            )}

          </>
        ) : null}

        {arrivalSetting}
      </Card>

      {steering && boatCard}

      {/* Save and share, at the very bottom, whenever there is a route. */}
      {plan && routeOk && dest ? (
        <RouteActions
          plan={plan}
          dest={dest}
          origin={origin}
          boatName={boat?.name?.trim() || null}
          safeDepthM={useNavigation.getState().plannedFor?.safeDepthM ?? null}
          clearanceM={useNavigation.getState().plannedFor?.clearanceM ?? null}
          routeIdx={routeIdx}
          onSaveWaypoints={() => void saveRoute()}
          onOpenSaved={() => setShowSaved(true)}
        />
      ) : null}

      <PlanCourseSheet
        waypoints={waypoints}
        hasFix={!!fix}
        onCreate={(to, from) => createRoute(to, from)}
        onOpenSaved={savedCount > 0 ? () => {
          planDispatch({ type: 'cancel' })
          setShowSaved(true)
        } : undefined}
      />
      {showSaved ? (
        <SavedRoutesSheet
          onDismiss={() => setShowSaved(false)}
          onOpen={(r) => {
            setShowSaved(false)
            void openSavedRoute(r).then((ok) => {
              if (ok) window.scrollTo?.({ top: 0 })
            })
          }}
        />
      ) : null}
    </div>
  )

}

const ACTION_LABEL: Record<FailureAction, string> = {
  retry: 'Retry',
  'edit-boat': 'Edit boat',
  'add-boat': 'Add your boat',
  'pick-dest': 'Pick another point',
  'change-start': 'Change start',
}

/** What the lines on the map mean — three words each, beside the map. */
function RouteLegend() {
  return (
    <span className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-[11px] text-slate-400">
      <span className="flex items-center gap-1">
        <svg width="18" height="6" aria-hidden>
          <line x1="1" y1="3" x2="17" y2="3" stroke="#38bdf8" strokeWidth="3" strokeLinecap="round" />
        </svg>
        route
      </span>
      <span className="flex items-center gap-1">
        <svg width="18" height="6" aria-hidden>
          <line
            x1="2"
            y1="3"
            x2="17"
            y2="3"
            stroke="#fcd34d"
            strokeWidth="3"
            strokeDasharray="0.1 5"
            strokeLinecap="round"
          />
        </svg>
        check by eye
      </span>
      <span className="flex items-center gap-1">
        <svg width="18" height="6" aria-hidden>
          <line x1="1" y1="3" x2="17" y2="3" stroke="#f87171" strokeWidth="3" strokeLinecap="round" />
        </svg>
        not safe
      </span>
    </span>
  )
}

/** A small pill in an end row. Same shape as the app's segmented options. */

/** A position on one line, in whichever format the crew reads. */
/* -------------------------------------------------------------------------
 * The boat
 * ---------------------------------------------------------------------- */

const HEIGHT_KEY = 'navmate.heightConfirmed'
const confirmedHeights = (): string[] => {
  try {
    const kept: unknown = JSON.parse(localStorage.getItem(HEIGHT_KEY) ?? '[]')
    return Array.isArray(kept) ? kept.map(String) : []
  } catch {
    return []
  }
}

/** Asked once per boat on this phone, for the height an older version filled in by itself. */
function OldHeightQuestion({ boat, onChange }: { boat: Vessel; onChange: () => void }) {
  const [asked, setAsked] = useState(() => confirmedHeights().includes(boat.id))
  if (asked || !isOldHeight(boat.air_draft_m)) return null
  const yes = () => {
    try {
      localStorage.setItem(HEIGHT_KEY, JSON.stringify([...confirmedHeights(), boat.id]))
    } catch {
      /* no storage: it is asked again next time */
    }
    setAsked(true)
  }
  return (
    <div className="mt-2 rounded-lg border border-amber-400/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-100">
      <p>
        Is 9.8 ft (3.0 m) the real height of this boat above the water? An older version of NavMate filled that in by
        itself. Routes are checked against bridges and cables with it.
      </p>
      <div className="mt-2 grid grid-cols-2 gap-2">
        <Button onClick={yes}>Yes, it is</Button>
        <Button onClick={onChange}>No, change it</Button>
      </div>
    </div>
  )
}

function VesselForm({
  vessel,
  teamId,
  onDone,
}: {
  vessel: Vessel | null
  teamId: string | null
  onDone: () => void
}) {
  const { addVessel, updateVessel, removeVessel, serverHasShallowMargin } = useVessels()
  const fmt = useFormat()
  const [form, setForm] = useState({
    name: vessel?.name ?? '',
    callsign: vessel?.callsign ?? '',
    draftFt: vessel ? (vessel.draft_m * 3.280839895).toFixed(1) : '',
    airDraftFt: vessel && vessel.air_draft_m > 0 ? (vessel.air_draft_m * 3.280839895).toFixed(1) : '',
    marginFt: vessel ? (vessel.under_keel_margin_m * 3.280839895).toFixed(1) : '',
    cruise: vessel ? String(vessel.cruise_speed_kn) : '',
    max: vessel ? String(vessel.max_speed_kn) : '',
    burn: vessel && vessel.fuel_burn_gph > 0 ? String(vessel.fuel_burn_gph) : '',
    clearanceFt: vessel ? (vessel.clearance_m * 3.280839895).toFixed(0) : '',
    shallowFt:
      vessel && vessel.shallow_margin_m != null ? (vessel.shallow_margin_m * 3.280839895).toFixed(0) : '',
  })
  const [saving, setSaving] = useState(false)

  const set = (k: keyof typeof form) => (e: { target: { value: string } }) =>
    setForm((f) => ({ ...f, [k]: e.target.value }))

  /** Feet in the form, metres in the record — one unit of truth. */
  const ft = (raw: string, fallbackM: number): number => {
    const n = readNumber(raw)
    return n !== null && Number.isFinite(n) && n >= 0 ? n * 0.3048 : fallbackM
  }

  async function save() {
    // Not put right with a usual figure: the boat's numbers keep it off the bottom.
    const unread = Object.entries(form).find(([k, t]) => k !== 'name' && k !== 'callsign' && Number.isNaN(readNumber(t)))
    if (unread) {
      toast(`"${unread[1]}" is not a number. Type it like 3.5`, 'error')
      return
    }
    const draft_m = ft(form.draftFt, VESSEL_DEFAULTS.draft_m)
    if (!(draft_m > 0)) {
      toast('A draft is needed before anything can be plotted', 'error')
      return
    }
    const next: NewVessel = {
      name: form.name.trim() || 'Boat',
      callsign: form.callsign.trim(),
      draft_m,
      air_draft_m: ft(form.airDraftFt, 0),
      beam_m: vessel?.beam_m ?? VESSEL_DEFAULTS.beam_m,
      length_m: vessel?.length_m ?? VESSEL_DEFAULTS.length_m,
      cruise_speed_kn:
        readVesselField(form.cruise, 'cruise_speed_kn') ??
        VESSEL_DEFAULTS.cruise_speed_kn,
      max_speed_kn:
        readVesselField(form.max, 'max_speed_kn') ?? VESSEL_DEFAULTS.max_speed_kn,
      fuel_burn_gph: readVesselField(form.burn, 'fuel_burn_gph') ?? 0,
      under_keel_margin_m: ft(form.marginFt, VESSEL_DEFAULTS.under_keel_margin_m),
      clearance_m: ft(form.clearanceFt, VESSEL_DEFAULTS.clearance_m),
      shallow_margin_m: Math.min(
        VESSEL_LIMITS.shallow_margin_m.max,
        ft(form.shallowFt, vessel ? shallowMarginOf(vessel) : DEFAULT_SHALLOW_MARGIN_M),
      ),
      team_id: teamId,
    }

    setSaving(true)
    try {
      const id = vessel ? vessel.id : (await addVessel(next))?.id
      if (vessel) await updateVessel(vessel.id, next)
      const no = useVessels.getState().failed.find((f) => (f.op.kind === 'create' ? f.op.vessel.id : f.op.id) === id)
      if (!id) toast('The boat could not be saved', 'error')
      else if (no) toast(no.reason, 'error')
      else toast(vessel ? 'Boat updated' : 'Boat added', 'success')
      onDone()
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="mt-3 space-y-2 border-t border-white/10 pt-3">
      <div className="grid grid-cols-2 gap-2">
        <Field
          label="Boat name"
          placeholder="Fire boat 2"
          value={form.name}
          onChange={set('name')}
        />
        <Field
          label="Callsign"
          placeholder="FB2"
          value={form.callsign}
          onChange={set('callsign')}
        />
      </div>
      <div className="grid grid-cols-2 gap-2">
        <Field
          label="Draft (ft)"
          inputMode="decimal"
          placeholder={(VESSEL_DEFAULTS.draft_m * 3.280839895).toFixed(1)}
          value={form.draftFt}
          onChange={set('draftFt')}
        />
        <Field
          label="Under-keel margin (ft)"
          inputMode="decimal"
          placeholder={(
            VESSEL_DEFAULTS.under_keel_margin_m * 3.280839895
          ).toFixed(1)}
          value={form.marginFt}
          onChange={set('marginFt')}
        />
      </div>
      <div className="grid grid-cols-2 gap-2">
        <Field
          label="Cruise speed (kn)"
          inputMode="decimal"
          placeholder="20"
          value={form.cruise}
          onChange={set('cruise')}
        />
        <Field
          label="Top speed (kn)"
          inputMode="decimal"
          placeholder="35"
          value={form.max}
          onChange={set('max')}
        />
      </div>
      <div className="grid grid-cols-2 gap-2">
        <Field
          label="Height above water (ft)"
          hint="To the tallest point: mast, antenna or light bar. Routes keep out from under bridges and cables with less than 2 ft to spare. Leave blank if you do not know it."
          inputMode="decimal"
          placeholder="Not set"
          value={form.airDraftFt}
          onChange={set('airDraftFt')}
        />
        <Field
          label="Stand-off from hazards (ft)"
          inputMode="decimal"
          placeholder="100"
          value={form.clearanceFt}
          onChange={set('clearanceFt')}
        />
      </div>
      <Field
        label="Keep this far from shallows (ft)"
        hint={
          'Routes keep at least this far from water too shallow for the boat, and to the middle of a marked channel. Legs where no route can are flagged.' +
          (serverHasShallowMargin ? '' : ' Saved on this phone only: set it on the crew’s other phones too.')
        }
        inputMode="decimal"
        placeholder={(DEFAULT_SHALLOW_MARGIN_M * 3.280839895).toFixed(0)}
        value={form.shallowFt}
        onChange={set('shallowFt')}
      />
      <Field
        label="Fuel burn at cruise (gal/h) — optional"
        inputMode="decimal"
        placeholder="Leave blank if you do not track it"
        value={form.burn}
        onChange={set('burn')}
      />
      <p className="text-xs text-slate-400">
        Draft plus the under-keel margin is the depth the plotter will not go
        below: {fmt.depthBoth(ft(form.draftFt, VESSEL_DEFAULTS.draft_m) + ft(form.marginFt, VESSEL_DEFAULTS.under_keel_margin_m))}.
        The stand-off is how far it keeps you off every charted hazard.
      </p>
      <div className="grid grid-cols-2 gap-2">
        <Button variant="primary" disabled={saving} onClick={() => void save()}>
          {vessel ? 'Save boat' : 'Add boat'}
        </Button>
        {vessel ? (
          <Button
            variant="danger"
            onClick={() => {
              void removeVessel(vessel.id)
              onDone()
            }}
          >
            Remove
          </Button>
        ) : null}
      </div>
    </div>
  )
}

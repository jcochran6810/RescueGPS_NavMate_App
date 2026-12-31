import { useEffect, useMemo } from 'react'
import { PatternSteerCard } from '@/components/PatternSteer'
import { SatelliteMap } from '@/components/SatelliteMap'
import { NextStep, SearchSteps } from '@/components/SearchSteps'
import { SurvivalCard } from '@/components/SurvivalCard'
import type { PathMarker } from '@/components/TrackPath'
import { Button, Card, EmptyState, Input, Label, Stat } from '@/components/ui'
import { useFormat } from '@/hooks/useFormat'
import { useIncidentOverlay } from '@/hooks/useIncidentOverlay'
import { useIncidentUnits } from '@/hooks/useIncidentUnits'
import { useNow } from '@/hooks/useNow'
import { useOnline } from '@/hooks/useOnline'
import { useSearchDatum } from '@/hooks/useSearchDatum'
import { formatDuration, haversineNM } from '@/lib/geo'
import {
  areaOfDatum,
  BOAT_SEARCH_HOURS,
  layPattern,
  outerRadiusNM,
  sectorLegForTime,
  spacingForTime,
  WHOLE_AREA_SHARE,
  type LaidPattern,
  type PatternRequest,
  type SearchArea,
} from '@/lib/patternPlan'
import { FIRST_SEARCH_FACTOR, searchObjectType, type DatumResult, type SearchObjectType, type WindReading } from '@/lib/sar'
import {
  CLEAR_VISIBILITY_NM,
  coverageFactor,
  patternTimeHours,
  PATTERN_NAMES,
  podForCoverage,
  recommendPattern,
  SEA_CLASSES,
  sectorCoverage,
  suggestedSectorRadiusNM,
  suggestedSpacing,
  sweepWidthNM,
  windFactor,
  windNarrowsIt,
  type LatLon,
  type PatternCode,
  type SpacingRule,
} from '@/lib/search'
import type { SearchLkp } from '@/lib/searchDatum'
import { sayFixLoaded } from '@/lib/sayFix'
import { isDaylight } from '@/lib/sun'
import { useIncidents } from '@/store/useIncidents'
import { useSarRecords } from '@/store/useSarRecords'
import { isFor, NO_CHOICES, useSearchPlan, type OwnCentre, type PatternChoices } from '@/store/useSearchPlan'
import { goTo } from '@/store/useSection'
import { useTeams } from '@/store/useTeams'
import { toast } from '@/store/useToast'
import { useTracker } from '@/store/useTracker'
import { readNumber } from '@/lib/typedNumber'
import { useVessels } from '@/store/useVessels'
import { useWaypoints } from '@/store/useWaypoints'

/**
 * Search tools: turn the datum into a pattern a crew can actually steer.
 *
 * The doctrine here is RescueGPS's ontology (IAMSAR Vol II Ch 5): pattern
 * selection by datum quality and drift, track spacing from the visual sweep
 * width for the object and conditions, POD = 1 − e^(−W/S). What deliberately
 * stays behind on the command side is everything heavier: Monte Carlo
 * drift, effort allocation, probability maps. One phone plans and runs one
 * unit's pattern.
 *
 * The form below is a plan: it follows the datum. Pressing Steer lays the
 * pattern down (store/useSearchPlan) and it stays there, on every screen,
 * until the crew lays it again or stops.
 */

/** What the pattern goes around. */
interface Middle extends LatLon {
  label: string
  /** The size of the area is worked out, not typed. */
  sized: SearchArea | null
}

const typedNumber = (s: string): number | null => {
  const n = readNumber(s)
  return n !== null && n > 0 ? n : null
}

const clock = (ms: number) => new Date(ms).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })

/**
 * The middle of the search: the datum, or the side of it being searched; the
 * LKP while its drift is not known; the position the crew chose when there is
 * no LKP. Never the boat as it moves.
 */
function middleOf(
  lkp: SearchLkp | null,
  datum: DatumResult | null,
  own: OwnCentre | null,
  side: 'left' | 'right',
): Middle | null {
  if (lkp && datum) {
    if (datum.driftUnknown) return { lat: lkp.lat, lon: lkp.lon, label: 'the last known position', sized: null }
    const sized = areaOfDatum(datum, side)
    return { ...sized.centre, label: datum.twoAreas ? `the ${side} datum` : 'the datum', sized }
  }
  return own ? { lat: own.lat, lon: own.lon, label: `your position at ${clock(own.atMs)}`, sized: null } : null
}

export function SearchTab() {
  const activeTeamId = useTeams((s) => s.activeTeamId)
  // Everyone else on this search, drawn on the map below.
  const units = useIncidentUnits()
  const commandPicture = useIncidentOverlay()
  const fix = useTracker((s) => s.fix)
  const trail = useTracker((s) => s.trail)
  const now = useNow(30_000)
  const load = useSarRecords((s) => s.load)

  useEffect(() => {
    void load()
    void useIncidents.getState().load()
  }, [load])

  const { incident, lkp, datum, conditions } = useSearchDatum(now)
  const searchId = incident?.id ?? null
  const mine = useSearchPlan((s) => isFor(s.searchId, searchId))
  const stored = useSearchPlan((s) => s.pattern)
  const storedOwn = useSearchPlan((s) => s.ownCentre)
  const storedRun = useSearchPlan((s) => s.run)
  const choices = mine ? stored : NO_CHOICES
  const own = mine ? storedOwn : null
  const run = mine ? storedRun : null

  const objectType = searchObjectType(lkp?.objectKey ?? 'person_in_water')
  const vessel = useVessels((s) => s.active(activeTeamId))
  const boatKts = vessel && vessel.cruise_speed_kn > 0 ? vessel.cruise_speed_kn : null

  const middle = useMemo(() => middleOf(lkp, datum, own, choices.side), [lkp, datum, own, choices.side])
  const daylight = useMemo(() => !middle || isDaylight(now, middle.lat, middle.lon), [middle, now])
  const night = choices.night ?? !daylight
  const sweepNM = sweepWidthNM(objectType.visibility, {
    night,
    sea: choices.sea,
    windKts: conditions.wind?.kts,
    visibilityNM: choices.visibilityNM,
    seenAs: objectType.seenAs,
  })
  // How sure the position is. With no drift to size the area from, the crew said
  // how far out to search, and that is so many errors.
  const typedRadius = typedNumber(choices.radius)
  const errorNM =
    middle?.sized && datum ? datum.totalErrorNM : typedRadius === null ? null : typedRadius / FIRST_SEARCH_FACTOR
  const lanes = suggestedSpacing({
    sweepNM,
    person: objectType.seenAs === 'person_in_water' && !objectType.noPublishedRow,
    errorNM,
  })
  const driftDeg = datum && !datum.driftUnknown && datum.driftKts > 0 ? Math.round(datum.driftBearingDeg) % 360 : 0

  /** The pattern the crew's choices give around a middle. */
  const request = useMemo(() => {
    return (at: Middle, code?: PatternCode): PatternRequest | null => {
      const radius = typedNumber(choices.radius)
      if (!at.sized && radius === null) return null
      const area: SearchArea = at.sized ?? { centre: at, radiusNM: radius!, spreadNM: 0, spreadAxisDeg: 0 }
      const orient = readNumber(choices.orient) ?? Number.NaN
      return {
        code: code ?? choices.code ?? recommendPattern({ radiusNM: outerRadiusNM(area), driftKts: datum?.driftKts ?? 0 }).code,
        area,
        spacingNM: typedNumber(choices.spacing) ?? lanes.spacingNM,
        orientDeg: Number.isFinite(orient) ? ((orient % 360) + 360) % 360 : driftDeg,
        sectorRadiusNM: typedNumber(choices.sectorRadius) ?? suggestedSectorRadiusNM(outerRadiusNM(area), sweepNM),
        legLengthNM: typedNumber(choices.legLength),
      }
    }
  }, [choices, datum, driftDeg, sweepNM, lanes.spacingNM])

  const asked = useMemo(() => (middle ? request(middle) : null), [middle, request])
  const laid = useMemo(() => (asked ? layPattern(asked) : null), [asked])

  const speedKts = typedNumber(choices.speed) ?? boatKts ?? 6
  const covers = (l: LaidPattern, spacingNM: number): string => {
    if (l.plan.code === 'VS') {
      const pod = Math.round(podForCoverage(sectorCoverage(sweepNM, l.sectorRadiusNM)) * 100)
      return (
        `On average one pass has about a ${pod} % chance of finding them (POD ${pod} %): higher near the middle, ` +
        'which its legs cross again and again, and lower at the edge, where they leave gaps.' +
        (l.acrossNM < l.neededNM - 0.01 ? ` It reaches ${l.acrossNM.toFixed(1)} of ${l.neededNM.toFixed(1)} NM across.` : '')
      )
    }
    const pod = Math.round(podForCoverage(coverageFactor(sweepNM, spacingNM)) * 100)
    const share = l.share >= WHOLE_AREA_SHARE ? 'the whole area' : `${Math.round(l.share * 100)} % of the area`
    return `Covers ${share}. In the water it covers, one pass has a ${pod} % chance of finding them (POD ${pod} %).`
  }

  const start = (l: LaidPattern, spacingNM: number, at: Middle) => {
    useSearchPlan.getState().start(searchId, {
      plan: l.plan,
      centre: { lat: at.lat, lon: at.lon },
      centreLabel: at.label,
      covers: covers(l, spacingNM),
    })
    if (!useTracker.getState().watching) useTracker.getState().start()
    window.scrollTo?.({ top: 0 })
  }

  // The middle of the search now, for the pattern being steered. With one on
  // each side, it is the side the pattern was laid on.
  const runMiddle = useMemo(() => {
    if (!run) return null
    const sides = (['left', 'right'] as const).map((s) => middleOf(lkp, datum, own, s))
    const away = (m: Middle | null) => (m ? haversineNM(m.lat, m.lon, run.centre.lat, run.centre.lon) : Infinity)
    return away(sides[1]) < away(sides[0]) ? sides[1] : sides[0]
  }, [run, lkp, datum, own])
  const again = run && runMiddle ? request(runMiddle, run.plan.code) : null

  const form = middle && (
    <PatternForm
      searchId={searchId}
      incidentNumber={incident?.incident_number ?? null}
      teamId={activeTeamId}
      choices={choices}
      middle={middle}
      driftMissing={datum?.driftUnknown === true}
      twoAreas={datum?.twoAreas === true && !datum.driftUnknown}
      fromOwn={lkp === null}
      driftKts={datum?.driftKts ?? 0}
      night={night}
      sweepNM={sweepNM}
      wind={conditions.wind}
      lanes={lanes}
      objectType={objectType}
      boatKts={boatKts}
      speedKts={speedKts}
      driftDeg={driftDeg}
      asked={asked}
      laid={laid}
      covers={asked && laid ? covers(laid, asked.spacingNM) : null}
      steering={run !== null}
      onSteer={() => asked && laid && start(laid, asked.spacingNM, middle)}
    />
  )

  const markers: PathMarker[] = []
  if (lkp && datum && !datum.driftUnknown) {
    markers.push({ id: 'datum', name: 'DATUM', lat: datum.datum.lat, lon: datum.datum.lon })
    // Closer together than 100 yd the three names only cover each other.
    if (datum.divergenceNM >= 0.05) {
      markers.push({ id: 'datum-left', name: 'LEFT', lat: datum.datumLeft.lat, lon: datum.datumLeft.lon })
      markers.push({ id: 'datum-right', name: 'RIGHT', lat: datum.datumRight.lat, lon: datum.datumRight.lon })
    }
  } else if (middle) {
    markers.push({ id: 'middle', name: lkp ? 'LKP' : 'MIDDLE', lat: middle.lat, lon: middle.lon })
  }

  return (
    <div className="space-y-3">
      {/* The incident, command's orders and messages live on the Incident
          step now, one tap away in the steps above, not repeated over the
          pattern a crew is trying to steer. */}
      <SearchSteps current="search" />

      <div>
        <h2 className="text-lg font-semibold text-slate-50">Search pattern</h2>
        {!run && (
          <p className="text-sm text-slate-300">
            Pick a pattern, check what it covers, then steer it leg by leg.
          </p>
        )}
      </div>

      {run && (
        <PatternSteerCard
          centreNow={runMiddle}
          onReplan={again && runMiddle ? () => start(layPattern(again), again.spacingNM, runMiddle) : null}
        />
      )}

      {!middle ? <NoMiddle searchId={searchId} /> : !run && form}

      <Card>
        <Label>Map</Label>
        <SatelliteMap
          trail={trail}
          fix={fix}
          route={(run?.plan ?? laid?.plan)?.points ?? []}
          markers={markers}
          units={units}
          incident={commandPicture}
          height={300}
        />
        <p className="mt-1.5 text-xs text-slate-400">
          Dashed: the {run ? 'pattern you are steering' : 'plan'}. Solid: where you have been.
        </p>
      </Card>

      {run && form && (
        <details>
          <summary className="min-h-11 cursor-pointer rounded-xl border border-white/10 px-3 py-3 text-sm font-semibold text-slate-200">
            Plan another pattern
          </summary>
          <div className="mt-2">{form}</div>
        </details>
      )}

      <SurvivalCard />

      <NextStep current="search" />
    </div>
  )
}

/** Take the phone's position once, as the fixed middle of the search. */
async function takeOwnCentre(searchId: string | null) {
  const f = await useTracker.getState().once()
  if (!f) {
    toast(useTracker.getState().error ?? 'No GPS position', 'error')
    return
  }
  useSearchPlan.getState().setOwnCentre(searchId, {
    lat: f.lat,
    lon: f.lon,
    atMs: f.timestamp,
    accuracyM: f.accuracy ?? null,
  })
  sayFixLoaded(f)
}

/** No LKP yet: set one, or search around where the boat is now. */
function NoMiddle({ searchId }: { searchId: string | null }) {
  return (
    <Card>
      <Label>Pattern</Label>
      <EmptyState>
        A pattern goes around the last known position. If you have none, it can
        go around where you are now.
      </EmptyState>
      <Button variant="primary" className="mt-2 w-full" onClick={() => goTo('datum')}>
        Set the last known position
      </Button>
      <Button className="mt-2 w-full" onClick={() => void takeOwnCentre(searchId)}>
        Use my position
      </Button>
    </Card>
  )
}

/** One of a row of choices. */
function Choice({ on, onClick, children }: { on: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <button
      type="button"
      aria-pressed={on}
      onClick={onClick}
      className={
        'min-h-11 rounded-lg border px-2 py-1.5 text-left text-xs font-semibold ' +
        (on ? 'border-sky-400/60 bg-sky-500/15 text-sky-300' : 'border-white/10 text-slate-300 hover:bg-white/5')
      }
    >
      {children}
    </button>
  )
}

function Field(props: {
  label: string
  aria: string
  value: string
  placeholder: string
  onChange: (v: string) => void
}) {
  return (
    <div>
      <span className="mb-1 block text-xs text-slate-300">{props.label}</span>
      <Input
        value={props.value}
        onChange={(e) => props.onChange(e.target.value)}
        placeholder={props.placeholder}
        inputMode="decimal"
        aria-label={props.aria}
      />
    </div>
  )
}

/** How far a lookout can see: fog, rain and haze narrow the strip. */
const SEEING = [
  { nm: CLEAR_VISIBILITY_NM, label: 'Clear, 10 NM or more' },
  { nm: 5, label: '5 NM' },
  { nm: 3, label: '3 NM' },
  { nm: 1, label: '1 NM' },
  { nm: 0.5, label: 'Half a mile' },
  { nm: 0.25, label: 'Quarter mile' },
]

/** Where the sweep width comes from, and what it is worth. */
function sweepNote(o: {
  visibilityNM: number | null
  t: SearchObjectType
  night: boolean
  wind: WindReading | null
  sea: PatternChoices['sea']
}): string {
  const { visibilityNM, t, wind } = o
  return [
    wind && windNarrowsIt(o.sea, wind.kts)
      ? `The wind, ${Math.round(wind.kts)} kn read at ${clock(wind.atMs)}, has taken ${windFactor(wind.kts) === 0.5 ? 'half' : 'three quarters'} of it off.`
      : '',
    visibilityNM === null ? 'How far you can see is not entered, so this is for clear weather.' : '',
    'From the U.S. Coast Guard tables for a small boat (COMDTINST 16130.2I, February 2026, Tables H-19 and H-10).',
    t.noPublishedRow
      ? `The table has no ${t.label.toLowerCase()}: ${t.seenAs === 'person_in_water' ? 'a person in the water' : 'its smallest boat'} is used.`
      : '',
    visibilityNM !== null && visibilityNM < 1
      ? 'Nothing is published under 1 NM, so the 1 NM figure is taken down in proportion, our own estimate.'
      : '',
    o.night
      ? 'At night a lookout without goggles sees at most a tenth of the daylight width (same book, H.4.2.3). Somebody with a light is seen much further off.'
      : '',
  ]
    .filter(Boolean)
    .join(' ')
}

const YARDS_IN_NM = 1852 / 0.9144

/** Which of the book's rules the suggested lanes follow. */
function spacingNote(rule: SpacingRule, spacingNM: number, sweepNM: number): string {
  if (rule === 'closest_lanes') {
    return `Suggested: ${spacingNM} NM, the closest a boat can steer. A lookout covers only ${Math.round(sweepNM * YARDS_IN_NM)} yards here, so there are gaps between the lanes and one pass can miss them.`
  }
  if (rule === 'first_search_person') {
    return (
      `Suggested: ${spacingNM} NM, the Coast Guard's first-search rule for a person in the water, when command has given no plan` +
      (spacingNM > 0.1 ? ', wider here because the position is less sure' : '') +
      `. Its general rule, one sweep width apart, gives ${Math.round(sweepNM * 100) / 100} NM: quicker, but one pass is less sure to find them.`
    )
  }
  return `Suggested: ${spacingNM} NM, the Coast Guard's general rule: lanes one sweep width apart.`
}

/** What the direction box means for each pattern. */
const DIRECTION: Record<PatternCode, string> = {
  SS: 'First leg (°T)',
  VS: 'First leg (°T)',
  PS: 'Legs run (°T)',
  CL: 'Work toward (°T)',
}

function PatternForm(props: {
  searchId: string | null
  incidentNumber: string | null
  teamId: string | null
  choices: PatternChoices
  middle: Middle
  driftMissing: boolean
  twoAreas: boolean
  fromOwn: boolean
  driftKts: number
  night: boolean
  sweepNM: number
  wind: WindReading | null
  /** The spacing to suggest, and the rule it follows. */
  lanes: { spacingNM: number; rule: SpacingRule }
  objectType: SearchObjectType
  boatKts: number | null
  speedKts: number
  driftDeg: number
  asked: PatternRequest | null
  laid: LaidPattern | null
  covers: string | null
  steering: boolean
  onSteer: () => void
}) {
  const { choices, middle, asked, laid, night, sweepNM, speedKts } = props
  const fmt = useFormat()
  const online = useOnline()
  const createWaypoint = useWaypoints((s) => s.create)
  const set = (patch: Partial<PatternChoices>) => useSearchPlan.getState().setPattern(props.searchId, patch)

  // Suggested only where the size of the area is worked out from a drift.
  const suggested = middle.sized
    ? recommendPattern({ radiusNM: outerRadiusNM(middle.sized), driftKts: props.driftKts })
    : null
  const code = asked?.code ?? choices.code ?? suggested?.code ?? 'SS'
  const hours = laid ? patternTimeHours(laid.plan.totalNM, speedKts, laid.plan.legs.length - 1) : Number.NaN
  const haveHours = typedNumber(choices.hours) ?? BOAT_SEARCH_HOURS
  const tooLong = hours > haveHours
  const short = laid !== null && laid.cutShort
  const fit = useMemo(
    () => (asked && asked.code !== 'VS' && (tooLong || short) ? spacingForTime(asked, haveHours, speedKts, sweepNM) : null),
    [asked, tooLong, short, haveHours, speedKts, sweepNM],
  )

  const shorterNM = asked && asked.code === 'VS' && tooLong ? sectorLegForTime(asked.area, haveHours, speedKts) : null

  const save = async (l: LaidPattern) => {
    let saved = 0
    for (let i = 0; i < l.plan.points.length; i++) {
      const p = l.plan.points[i]
      const made = await createWaypoint({
        name: `${l.plan.code}-${i}`,
        lat: p.lat,
        lon: p.lon,
        note:
          i === 0
            ? `${PATTERN_NAMES[l.plan.code]} start` + (props.incidentNumber ? ` · ${props.incidentNumber}` : '')
            : `${PATTERN_NAMES[l.plan.code]} turn ${i}`,
        team_id: props.teamId,
      })
      if (made) saved++
    }
    toast(
      saved > 0
        ? `${saved} turn points saved as waypoints${online ? '' : '. No signal: they go out later'}`
        : 'Could not save the waypoints',
      saved > 0 ? 'success' : 'error',
    )
  }

  return (
    <Card>
      <Label>Pattern</Label>
      <p className="tnum text-xs text-slate-300">
        {!middle.sized ? `Around ${middle.label}:` : props.twoAreas ? `${choices.side === 'left' ? 'Left' : 'Right'} datum` : 'Datum'}{' '}
        {fmt.position(middle)}
      </p>
      {props.fromOwn && (
        <>
          <p className="mt-1 text-xs text-amber-300">
            There is no last known position, so this goes around you. It stays
            here when the boat moves.
          </p>
          <div className="mt-2 grid grid-cols-2 gap-2">
            <Button onClick={() => void takeOwnCentre(props.searchId)}>Move it here</Button>
            <Button onClick={() => goTo('datum')}>Set the last known position</Button>
          </div>
        </>
      )}
      {props.driftMissing && (
        <div role="alert" className="mt-2 rounded-xl border border-amber-400/50 bg-amber-500/15 px-3 py-2 text-sm text-amber-100">
          <p>
            <strong>Drift not included: record wind and current.</strong> The
            person may be well away from this position.
          </p>
          <Button className="mt-2 w-full" onClick={() => goTo('datum')}>
            Record wind and current
          </Button>
        </div>
      )}
      {props.twoAreas && (
        <div className="mt-2">
          <p className="mb-1 text-xs text-amber-200">
            Wind can carry the person to either side, too far apart for one
            search. Which side are you searching?
          </p>
          <div className="grid grid-cols-2 gap-1.5">
            {(['left', 'right'] as const).map((s) => (
              <Choice key={s} on={choices.side === s} onClick={() => set({ side: s })}>
                {s === 'left' ? 'Left datum' : 'Right datum'}
              </Choice>
            ))}
          </div>
        </div>
      )}
      {!middle.sized && (
        <div className="mt-2">
          <Field
            label="How far out to search (NM)"
            aria="How far out to search in nautical miles"
            value={choices.radius}
            placeholder="Needed"
            onChange={(radius) => set({ radius })}
          />
          <div className="mt-1.5 grid grid-cols-4 gap-1.5">
            {['0.5', '1', '2', '3'].map((nm) => (
              <Choice key={nm} on={choices.radius === nm} onClick={() => set({ radius: nm })}>
                {nm} NM
              </Choice>
            ))}
          </div>
        </div>
      )}

      <div className="mt-2 grid grid-cols-2 gap-1.5">
        {(Object.keys(PATTERN_NAMES) as PatternCode[]).map((c) => (
          <Choice key={c} on={c === code} onClick={() => set({ code: c === suggested?.code ? null : c })}>
            {PATTERN_NAMES[c]}
            {c === suggested?.code && <span className="ml-1 font-normal text-slate-400">· suggested</span>}
          </Choice>
        ))}
      </div>
      {suggested && <p className="mt-1.5 text-xs text-slate-400">{suggested.why}</p>}

      <div className="mt-2 grid grid-cols-4 gap-1.5">
        {SEA_CLASSES.map((s) => (
          <Choice key={s.id} on={choices.sea === s.id} onClick={() => set({ sea: s.id })}>
            {s.label}
          </Choice>
        ))}
        <Choice on={night} onClick={() => set({ night: choices.night === null ? !night : null })}>
          {night ? 'Night' : 'Day'}
        </Choice>
      </div>

      <p id="seeing" className="mt-2 text-xs text-slate-300">How far you can see</p>
      <div role="group" aria-labelledby="seeing" className="mt-1 grid grid-cols-3 gap-1.5">
        {SEEING.map((v) => (
          <Choice
            key={v.nm}
            on={choices.visibilityNM === v.nm}
            onClick={() => set({ visibilityNM: choices.visibilityNM === v.nm ? null : v.nm })}
          >
            {v.label}
          </Choice>
        ))}
      </div>

      <div className="mt-2 grid grid-cols-2 gap-2">
        {code !== 'VS' ? (
          <Field
            label="Track spacing (NM)"
            aria="Track spacing in nautical miles"
            value={choices.spacing}
            placeholder={String(props.lanes.spacingNM)}
            onChange={(spacing) => set({ spacing })}
          />
        ) : (
          <Field
            label="Leg length (NM)"
            aria="Sector radius in nautical miles"
            value={choices.sectorRadius}
            placeholder={laid ? String(laid.sectorRadiusNM) : ''}
            onChange={(sectorRadius) => set({ sectorRadius })}
          />
        )}
        <Field
          label={DIRECTION[code]}
          aria={
            code === 'CL' ? 'Direction the pattern works toward, degrees true'
            : code === 'PS' ? 'Direction the legs run, degrees true'
            : 'First leg direction, degrees true'
          }
          value={choices.orient}
          placeholder={String(props.driftDeg)}
          onChange={(orient) => set({ orient })}
        />
        {(code === 'PS' || code === 'CL') && (
          <Field
            label="Leg length (NM)"
            aria="Leg length in nautical miles"
            value={choices.legLength}
            placeholder={laid ? String(laid.legLengthNM) : ''}
            onChange={(legLength) => set({ legLength })}
          />
        )}
        <Field
          label={props.boatKts === null ? 'Search speed (kn), assumed' : 'Search speed (kn)'}
          aria="Search speed in knots"
          value={choices.speed}
          placeholder={String(props.boatKts ?? 6)}
          onChange={(speed) => set({ speed })}
        />
        <Field
          label="Time you have (hours)"
          aria="Time you have in hours"
          value={choices.hours}
          placeholder={String(BOAT_SEARCH_HOURS)}
          onChange={(hours) => set({ hours })}
        />
      </div>

      <p className="tnum mt-1.5 text-xs text-slate-400">
        {code !== 'VS'
          ? spacingNote(props.lanes.rule, props.lanes.spacingNM, sweepNM)
          : 'Suggested legs reach the edge of the area, or twice the sweep width (2 NM at the most) where that is further. ' +
            "Twice the width is the Coast Guard's rule for a boat's first sector search; the IMO's usual 2 to 5 NM is for larger searches."}
      </p>

      {!laid || !asked ? (
        <p className="mt-3 text-sm text-amber-200">Say how far out to search, above, to lay the pattern.</p>
      ) : (
        <>
          <div className="mt-3 grid grid-cols-3 gap-2">
            <Stat label="Legs" value={String(laid.plan.legs.length)} />
            <Stat label="Track" value={fmt.length(laid.plan.totalNM)} />
            <Stat label="Time" value={formatDuration(hours)} hint={`at ${speedKts} kn`} />
          </div>
          <p className="tnum mt-2 text-xs text-slate-300">{props.covers}</p>
          <p className="tnum mt-1 text-xs text-slate-400">
            Sweep width, the strip a lookout covers:{' '}
            {sweepNM < 0.1
              ? `${Math.round(sweepNM * YARDS_IN_NM)} yards (${Number(sweepNM.toPrecision(2))} NM)`
              : fmt.length(sweepNM)}{' '}
            for{' '}
            {props.objectType.label.toLowerCase()} {night ? 'in the dark' : 'in daylight'}, {choices.sea} sea
            {choices.visibilityNM != null && choices.visibilityNM < CLEAR_VISIBILITY_NM
              ? `, seeing ${choices.visibilityNM} NM`
              : ''}
            .{' '}
            {sweepNote({
              visibilityNM: choices.visibilityNM ?? null,
              t: props.objectType,
              night,
              wind: props.wind,
              sea: choices.sea,
            })}
          </p>

          {(short || tooLong) && (
            <div role="alert" className="mt-2 rounded-xl border border-amber-400/50 bg-amber-500/15 px-3 py-2 text-sm text-amber-100">
              {short && (
                <p className="tnum font-semibold">
                  Covers {fmt.length(laid.acrossNM)} of {fmt.length(laid.neededNM)} across. The rest is not searched.
                </p>
              )}
              {tooLong && (
                <p className="tnum font-semibold">
                  This takes {formatDuration(hours)}.{' '}
                  {typedNumber(choices.hours) === null
                    ? `A boat usually searches for about ${BOAT_SEARCH_HOURS} hours. Say above how long you have.`
                    : `You have ${formatDuration(haveHours)}.`}
                </p>
              )}
              {fit ? (
                <>
                  <p className="tnum mt-1 text-xs">
                    Lanes {fit.spacingNM} NM apart cover the whole area in {formatDuration(fit.hours)}. The
                    chance of finding them on one pass is then {Math.round(fit.pod * 100)} %.
                  </p>
                  <Button className="mt-2 w-full" onClick={() => set({ spacing: String(fit.spacingNM) })}>
                    Use {fit.spacingNM} NM
                  </Button>
                </>
              ) : shorterNM !== null ? (
                <Button className="mt-2 w-full" onClick={() => set({ sectorRadius: String(shorterNM) })}>
                  Use {shorterNM} NM legs, which fit
                </Button>
              ) : (
                <p className="mt-1 text-xs">
                  {code === 'VS'
                    ? 'Pick another pattern, or ask for more boats.'
                    : 'One boat cannot cover this area in that time. Ask for more boats, or search the middle first.'}
                </p>
              )}
            </div>
          )}

          <div className="mt-3 grid grid-cols-2 gap-2">
            <Button onClick={() => void save(laid)}>Save turn points</Button>
            <Button variant="primary" onClick={props.onSteer}>
              {props.steering ? 'Steer this one instead' : 'Steer the pattern'}
            </Button>
          </div>
        </>
      )}
    </Card>
  )
}

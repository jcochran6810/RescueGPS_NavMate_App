import { useEffect, useState } from 'react'
import { useFormat } from '@/hooks/useFormat'
import { useTracker } from '@/store/useTracker'
import { useTeams } from '@/store/useTeams'
import { useSarRecords } from '@/store/useSarRecords'
import { useIncidents } from '@/store/useIncidents'
import { useWaypoints } from '@/store/useWaypoints'
import { useOnline } from '@/hooks/useOnline'
import { useNow } from '@/hooks/useNow'
import { useGoTo } from '@/store/useGoTo'
import type { TabId } from '@/lib/sections'
import { NextStep, SearchSteps } from '@/components/SearchSteps'
import { toast } from '@/store/useToast'
import { lkpNoteForCommand } from '@/lib/incident'
import { useSearchDatum, useSearchPicture, type SearchPicture } from '@/hooks/useSearchDatum'
import { useSearchPlan } from '@/store/useSearchPlan'
import {
  currentLkp,
  incidentTimeAfter,
  lkpName,
  MARKER_NOTE,
  readConditions,
  wentInMs,
  type Conditions,
  type LkpChoice,
  type SearchLkp,
} from '@/lib/searchDatum'
import { toDD, toDMS } from '@/lib/coords'
import { CLUE_LABEL } from '@/lib/otherCrews'
import { DriftRunCard } from '@/components/DriftRunCard'
import { CommandConditionsCard } from '@/components/CommandConditionsCard'
import { OtherCrews } from '@/components/OtherCrews'
import { CoordInput } from '@/components/CoordInput'
import { confirmFar, fixErrorNM } from '@/lib/positionCheck'
import { describeFix, sayFixLoaded } from '@/lib/sayFix'
import { TEMP_SUFFIX, tempToCelsius } from '@/lib/units'
import { useUnits } from '@/store/useUnits'
import { SatelliteMap } from '@/components/SatelliteMap'
import { formatBearing, formatDuration, haversineNM } from '@/lib/geo'
import { saveFile } from '@/lib/saveFile'
import {
  SEARCH_OBJECT_TYPES,
  searchObjectType,
  observedDrift,
  datumReport,
  LKP_ERROR_NM,
  DRIFT_SAMPLE_SECONDS,
  lastMarkerPoint,
  describeDriftLeg,
  observationPosition,
  type DatumStep,
  type LkpSource,
} from '@/lib/sar'
import { Button, Card, EmptyState, Input, Label, Stat } from '@/components/ui'
import { NotAccepted } from '@/components/NotAccepted'
import { useMayChange } from '@/hooks/useMayChange'
import { currentMarkers, markerDrift, ownMarkerRow, pickedUp, type MarkerReading } from '@/lib/markers'
import { IncidentCard } from '@/components/IncidentCard'
import { OwnUnitCard } from '@/components/OwnUnitCard'
import { AssignmentsCard } from '@/components/AssignmentsCard'
import { RiverSegmentsCard } from '@/components/RiverSegmentsCard'
import { SearchReportsCard } from '@/components/SearchReportForm'
import { CatchPointsCard } from '@/components/CatchPointsCard'
import { MessagesCard } from '@/components/MessagesCard'
import { HazardsCard } from '@/components/HazardsCard'
import { VictimCard } from '@/components/VictimCard'
import { clockOf, isoOrNull, toLocalInput } from '@/lib/localTime'
import { WaypointPhoto } from '@/components/WaypointPhoto'
import type {
  CluePayload,
  DriftMarkerPayload,
  DriftSample,
  EnvironmentPayload,
  Fix,
  LkpPayload,
  SarKind,
  SarRecord,
} from '@/lib/types'

/**
 * The datum section: what a single unit collects while searching for a
 * victim, and the worksheet that turns it into a place to search.
 *
 * Everything here writes through the offline queue — the LKP taken out of
 * coverage is precisely the one that must not be lost — and everything is
 * shaped to feed RescueGPS's drift engine when the unit is back in coverage.
 */
const CLUES: SarKind[] = ['clue']
const NOT_CLUES: SarKind[] = ['lkp', 'environment', 'drift_marker']

const TITLES: Record<'incident' | 'datum' | 'clues', { title: string; blurb: string }> = {
  incident: {
    title: 'Incident',
    blurb:
      'The search this crew is on: open or join one, who is being looked for, and what command has sent.',
  },
  datum: {
    title: 'Search datum',
    blurb:
      'Log the LKP and the conditions; the worksheet keeps the datum current. Everything works offline and syncs later.',
  },
  clues: {
    title: 'Clue log',
    blurb: 'What was found, where and when, with a photograph. It reaches command as evidence.',
  },
}

/**
 * The search's own screens — Incident, Datum, Clues — which were one page of
 * twelve cards. They share this component because they share the records,
 * the scope rule and the save handlers; `section` picks which cards show.
 */
export function DatumTab({
  section = 'datum',
  onNavigate,
}: {
  section?: 'incident' | 'datum' | 'clues'
  onNavigate?: (tab: TabId) => void
}) {
  const once = useTracker((s) => s.once)
  const activeTeamId = useTeams((s) => s.activeTeamId)
  const {
    load,
    createRecord,
    updateRecord,
    removeRecord,
    pendingCount,
  } = useSarRecords()
  const online = useOnline()
  // The search, its records, the LKP in use and the latest conditions: the
  // same ones the Pattern screen and the survival strip read.
  const picture = useSearchPicture()
  const { incident, joined, records, conditions } = picture

  useEffect(() => {
    void load()
    void useIncidents.getState().load()
  }, [load])

  const markerRows = records.filter((r) => r.kind === 'drift_marker')
  const markers = currentMarkers(markerRows)
  const mayChange = useMayChange()
  /** Saved in this crew's own row about the marker (lib/markers). */
  async function saveMarker(marker: SarRecord, payload: DriftMarkerPayload) {
    const own = ownMarkerRow(markerRows, marker, mayChange)
    if (own) {
      const { of } = own.payload as DriftMarkerPayload
      await updateRecord(own.id, { payload: { ...payload, of } })
      return
    }
    await createRecord({
      kind: 'drift_marker',
      lat: marker.lat,
      lon: marker.lon,
      recorded_at: marker.recorded_at,
      payload: { ...payload, of: payload.of ?? marker.id },
      note: marker.note,
      team_id: marker.team_id,
      incident_id: marker.incident_id,
    })
  }
  const clues = records.filter((r) => r.kind === 'clue')
  const queued = pendingCount()

  return (
    <div className="space-y-3">
      <SearchSteps current={section} />

      <div>
        <h2 className="text-lg font-semibold text-slate-50">{TITLES[section].title}</h2>
        <p className="text-sm text-slate-300">{TITLES[section].blurb}</p>
        {queued > 0 && (
          <p className="mt-1 text-xs text-sky-300">
            {queued} record{queued === 1 ? '' : 's'} waiting to sync
            {online ? '' : ', offline'}.
          </p>
        )}
      </div>

      <NotAccepted kind="clues & records" />

      {section === 'incident' && (
        <>
          <IncidentCard />

          {/* What command has sent this crew: segments, orders, hazards. Each

              renders nothing off an incident. */}

          <AssignmentsCard />

          <OwnUnitCard />

          <RiverSegmentsCard />

          <SearchReportsCard />

          <CatchPointsCard />

          <MessagesCard />

          <HazardsCard />

          {/* Who is being looked for. Under the incident because that is what it

              belongs to — it writes the command system's `victims` table, keyed

              on this incident, so nobody retypes it at the other end. */}

          {incident && <VictimCard incidentId={incident.id} />}
        </>
      )}

      {section === 'datum' && (
        <>
          <LkpCard
            picture={picture}
            onSave={async (input) => {
              const ours = !joined
              const created = await createRecord({
                ...input,
                note: ours ? input.note : lkpNoteForCommand(input.note, input.payload),
                team_id: activeTeamId,
                incident_id: incident?.id ?? null,
              })
              // The incident carries the LKP in RescueGPS's own columns, so the
              // handoff row is always current.
              //
              // Only on an incident this crew may change: on a search they joined
              // the row is command's, the write would be refused as "0 rows" and
              // the phone would show an LKP command never got. Their LKP still
              // reaches command — as the record just saved, which command reads
              // and copies into its LKP history.
              // A new LKP: a choice made between the old ones no longer stands.
              if (created && (ours || useSearchPlan.getState().lkpChoice.use === 'incident')) {
                useSearchPlan.getState().setLkpChoice(incident?.id ?? null, { use: undefined })
              }
              if (created && incident && ours) {
                await useIncidents.getState().updateIncident(incident.id, {
                  lkp_lat: input.lat,
                  lkp_lng: input.lon,
                  lkp_time: input.recorded_at,
                  lkp_source:
                    input.payload.source === 'gps'
                      ? 'field_gps'
                      : input.payload.source,
                  ...(input.payload.last_seen_alive
                    ? { time_last_alive: input.payload.last_seen_alive }
                    : {}),
                  // Means "went into the water" on their side too.
                  incident_time: incidentTimeAfter(incident.incident_time, {
                    recorded_at: input.recorded_at,
                    time_in_water: input.payload.time_in_water,
                  }),
                })
              }
              toast(
                created
                  ? online
                    ? 'LKP recorded'
                    : 'LKP recorded offline. It is sent when there is signal'
                  : 'Could not record the LKP',
                created ? 'success' : 'error',
              )
            }}
            takeFix={once}
          />

          <ConditionsCard
            conditions={conditions}
            records={records}
            onLeaveWindOut={async (record, leaveOut) => {
              await updateRecord(record.id, {
                payload: { ...(record.payload as EnvironmentPayload), current_includes_wind: leaveOut },
              })
            }}
            onSave={async (payload, note) => {
              // Where it was taken — see `observationPosition`.
              const at = observationPosition({ fix: useTracker.getState().fix, nowMs: Date.now() })
              const created = await createRecord({
                kind: 'environment',
                lat: at?.lat ?? null,
                lon: at?.lon ?? null,
                recorded_at: new Date().toISOString(),
                payload,
                note,
                team_id: activeTeamId,
                incident_id: incident?.id ?? null,
              })
              toast(
                created ? 'Conditions recorded' : 'Could not record conditions',
                created ? 'success' : 'error',
              )
              return created !== null
            }}
          />

          <DriftMarkerCard
            markers={markers}
            onDeploy={async (markerType) => {
              const fix = await once()
              if (!fix) {
                toast(useTracker.getState().error ?? 'No GPS fix', 'error')
                return
              }
              const time = new Date(fix.timestamp).toISOString()
              const quality = describeFix(fix)
              const payload: DriftMarkerPayload = {
                marker_type: markerType,
                deploy: { lat: fix.lat, lon: fix.lon, time, accuracy_m: fix.accuracy },
              }
              const created = await createRecord({
                kind: 'drift_marker',
                lat: fix.lat,
                lon: fix.lon,
                recorded_at: time,
                payload,
                note: '',
                team_id: activeTeamId,
                incident_id: incident?.id ?? null,
              })
              toast(
                created
                  ? 'Marker deployed, position logged' + (quality.ok ? '' : `. ${quality.text}`)
                  : 'Could not log the marker',
                created ? (quality.ok ? 'success' : 'info') : 'error',
              )
            }}
            onRetrieve={async (marker) => {
              const fix = await once()
              if (!fix) {
                toast(useTracker.getState().error ?? 'No GPS fix', 'error')
                return
              }
              const p = marker.payload as DriftMarkerPayload
              const picked = pickedUp(p, fix)
              if (!picked) {
                toast('Retrieve time is not after the deploy time', 'error')
                return
              }
              // Where and when it came out is always kept. A drift nobody can
              // believe is not: it would be offered as the current.
              await saveMarker(marker, picked)
              const { reading, why } = markerDrift(picked)
              if (why === null && reading) {
                toast(
                  `Set ${Math.round(reading.setDeg)}°, drift ${reading.driftKts.toFixed(2)} kn observed`,
                  'success',
                )
              } else {
                toast(`Pick-up recorded, with no drift from it. ${why}`, 'info')
              }
            }}
            onRecord={async (marker) => {
              const fix = await once()
              if (!fix) {
                toast(useTracker.getState().error ?? 'No GPS fix', 'error')
                return
              }
              const p = marker.payload as DriftMarkerPayload
              const from = lastMarkerPoint(p)
              const obs = observedDrift(from, {
                lat: fix.lat,
                lon: fix.lon,
                time: fix.timestamp,
              })
              if (!obs) {
                toast('This reading is not after the one before it', 'error')
                return
              }
              // Refused rather than recorded, either way: a reading here reaches
              // the datum through "Use as current", so a number invented from
              // noise or from a jumped fix becomes a search area in the wrong
              // place.
              const verdict = describeDriftLeg(
                obs.distanceNM,
                obs.driftKts,
                fix.accuracy,
              )
              if (!verdict.ok) {
                toast(verdict.why, 'error')
                return
              }
              const sample: DriftSample = {
                lat: fix.lat,
                lon: fix.lon,
                time: new Date(fix.timestamp).toISOString(),
                set_deg: obs.setDeg,
                drift_kts: obs.driftKts,
                distance_nm: obs.distanceNM,
                hours: obs.hours,
              }
              await saveMarker(marker, { ...p, samples: [...(p.samples ?? []), sample] })
              toast(
                `Drift ${obs.driftKts.toFixed(2)} kn toward ${Math.round(obs.setDeg)}° recorded`,
                'success',
              )
            }}
            onUseAsCurrent={async (p, reading) => {
              const payload: EnvironmentPayload = {
                current_toward_deg: reading.setDeg,
                current_kts: reading.driftKts,
                current_from_marker: true,
              }
              // Measured at the marker, so that is where the reading belongs.
              const at = observationPosition({
                fix: useTracker.getState().fix,
                nowMs: Date.now(),
                marker: reading.at ? { deploy: p.deploy, samples: [reading.at] } : p,
              })
              const created = await createRecord({
                kind: 'environment',
                lat: at?.lat ?? null,
                lon: at?.lon ?? null,
                recorded_at: new Date().toISOString(),
                payload,
                note: MARKER_NOTE,
                team_id: activeTeamId,
                incident_id: incident?.id ?? null,
              })
              toast(
                created
                  ? 'Observed set and drift now feed the worksheet'
                  : 'Could not record it',
                created ? 'success' : 'error',
              )
            }}
          />

          <WorksheetCard
            markers={markers}
            clues={clues}
            onNavigate={onNavigate}
          />

          <DriftRunCard incidentId={incident?.id ?? null} />

          <CommandConditionsCard incidentId={incident?.id ?? null} />

          <OtherCrews kinds={NOT_CLUES} />
        </>
      )}

      {section === 'clues' && (
        <>
          <ClueCard
            clues={clues}
            onLog={async (clueType, note, photo) => {
              const fix = await once()
              const time = fix ? new Date(fix.timestamp).toISOString() : new Date().toISOString()
              // The clue → evidence contract (N11): type, description and an
              // optional photograph, in these keys. The text also stays in
              // `note`, where everything else in NavMate keeps it.
              const payload: CluePayload = {
                clue_type: clueType,
                ...(note ? { description: note } : {}),
                ...(fix ? { accuracy_m: fix.accuracy } : {}),
              }
              const quality = fix ? describeFix(fix) : null
              const created = await createRecord({
                kind: 'clue',
                lat: fix?.lat ?? null,
                lon: fix?.lon ?? null,
                recorded_at: time,
                payload,
                note,
                team_id: activeTeamId,
                incident_id: incident?.id ?? null,
              })
              let photoNote = ''
              if (created && photo) {
                const path = await useSarRecords.getState().attachPhoto(created.id, photo)
                photoNote =
                  path === 'queued'
                    ? '. Photo kept on this phone, it sends when there is signal'
                    : path
                      ? ' and photo'
                      : '. The photo could not be kept'
              }
              toast(
                created
                  ? (fix
                      ? 'Clue logged with position' + (quality?.ok ? '' : ` (${quality?.note})`)
                      : 'Clue logged with no position: there is no GPS fix') + photoNote
                  : 'Could not log the clue',
                created ? 'success' : 'error',
              )
            }}
            onRemove={async (id) => {
              await removeRecord(id)
              toast('Clue removed')
            }}
          />
          <OtherCrews kinds={CLUES} />
        </>
      )}

      <NextStep current={section} />
    </div>
  )
}

/* -------------------------------------------------------------------------
 * LKP
 * ---------------------------------------------------------------------- */

const SOURCES: { id: LkpSource; label: string }[] = [
  { id: 'gps', label: 'GPS fix' },
  { id: 'witness', label: 'Witness' },
  { id: 'estimated', label: 'Estimated' },
]

/** "Command LKP, last seen 14:05". */
const describeLkp = (l: SearchLkp) =>
  `${lkpName(l)}, ${l.timeMs === null ? 'time not known' : `last seen ${clockOf(l.timeMs)}`}`

function LkpCard({
  picture,
  onSave,
  takeFix,
}: {
  picture: SearchPicture
  onSave: (input: {
    kind: 'lkp'
    lat: number
    lon: number
    recorded_at: string
    payload: LkpPayload
    note: string
  }) => Promise<void>
  takeFix: () => Promise<Fix | null>
}) {
  const [editing, setEditing] = useState(false)
  const [pos, setPos] = useState({ lat: NaN, lon: NaN })
  /** True while the map is open for a tap. */
  const [picking, setPicking] = useState(false)
  const liveFix = useTracker((st) => st.fix)
  const [time, setTime] = useState(() => toLocalInput(new Date()))
  /**
   * When they went in: the survival clock. Blank means "same as the LKP". Null
   * until the crew types here, and then the box shows what is known already: a
   * new position must not lose the time command or the wizard gave.
   */
  const [inWater, setInWater] = useState<string | null>(null)
  /** Last confirmed alive. Recorded and handed on; never moves the maths. */
  const [lastAlive, setLastAlive] = useState<string | null>(null)
  const [source, setSource] = useState<LkpSource>('witness')
  const [objectType, setObjectType] = useState('person_in_water')
  const [errorNM, setErrorNM] = useState(String(LKP_ERROR_NM.witness))
  const [note, setNote] = useState('')

  const { lkp, other, incidentMoved } = picture
  const searchId = picture.incident?.id ?? null
  const setChoice = (patch: LkpChoice) => useSearchPlan.getState().setLkpChoice(searchId, patch)
  /** The crew's own record, when that is the one in use. */
  const record = lkp?.owner === 'crew' ? currentLkp(picture.records) : null
  const payload = record?.payload as LkpPayload | undefined
  const showForm = editing || !lkp
  const fmt = useFormat()
  const entered = wentInMs(lkp, picture.incident?.incident_time)
  /** The time in the water already known, where it is not the LKP's own. */
  const knownWater = entered !== null && entered !== lkp?.timeMs ? new Date(entered) : null
  const aliveIso = payload?.last_seen_alive ?? picture.incident?.time_last_alive
  const knownAlive = aliveIso ? new Date(aliveIso) : null

  async function save() {
    const pLat = pos.lat
    const pLon = pos.lon
    if (!Number.isFinite(pLat) || !Number.isFinite(pLon)) {
      toast('Enter a valid last known position', 'error')
      return
    }
    if (!confirmFar(pos, useTracker.getState().fix)) return
    const at = new Date(time)
    if (Number.isNaN(at.getTime())) {
      toast('Enter the time the victim was last seen', 'error')
      return
    }
    const err = parseFloat(errorNM)
    await onSave({
      kind: 'lkp',
      lat: pLat,
      lon: pLon,
      recorded_at: at.toISOString(),
      payload: {
        source,
        object_type: objectType,
        position_error_nm:
          Number.isFinite(err) && err >= 0 ? err : LKP_ERROR_NM[source],
        time_in_water: inWater === null ? (knownWater?.toISOString() ?? null) : isoOrNull(inWater),
        last_seen_alive: lastAlive === null ? (knownAlive?.toISOString() ?? null) : isoOrNull(lastAlive),
      },
      note: note.trim(),
    })
    setEditing(false)
    setInWater(null)
    setLastAlive(null)
    setNote('')
  }

  return (
    <Card>
      <div className="flex items-start justify-between gap-2">
        <Label>Last known position (LKP)</Label>
        {lkp && !showForm && (
          <button
            onClick={() => {
              setPos({ lat: lkp.lat, lon: lkp.lon })
              if (lkp.timeMs !== null) setTime(toLocalInput(new Date(lkp.timeMs)))
              setInWater(null)
              setLastAlive(null)
              setSource(lkp.source)
              setObjectType(lkp.objectKey)
              setErrorNM(String(lkp.errorNM))
              setEditing(true)
            }}
            className="mb-1.5 rounded-lg border border-white/10 px-2 py-1 text-xs text-slate-300 hover:bg-white/5"
          >
            Update LKP
          </button>
        )}
      </div>

      {!showForm && lkp ? (
        <div className="space-y-1 text-sm">
          <div className="font-semibold text-slate-100">{lkpName(lkp)}</div>
          <div className="tnum text-slate-100">
            {toDD(lkp.lat)}, {toDD(lkp.lon)}
          </div>
          <div className="tnum text-xs text-slate-400">
            {toDMS(lkp.lat, 'lat')} {toDMS(lkp.lon, 'lon')}
          </div>
          <div className="text-slate-300">
            {lkp.timeMs === null ? 'No time was given with this position' : `Last seen ${clockOf(lkp.timeMs)}`}
          </div>
          {knownWater && (
            <div className="text-slate-300">In the water since {clockOf(knownWater.getTime())}</div>
          )}
          {knownAlive && (
            <div className="text-slate-300">Last seen alive {clockOf(knownAlive.getTime())}</div>
          )}
          {lkp.owner === 'crew' ? (
            <div className="text-xs text-slate-400">
              {SOURCES.find((s) => s.id === lkp.source)?.label} · ±
              {lkp.errorNM} NM · {searchObjectType(lkp.objectKey).label}
            </div>
          ) : (
            <IncidentLkpDetails lkp={lkp} onChange={setChoice} />
          )}
          {lkp.note && <p className="text-xs text-slate-300">{lkp.note}</p>}

          {other && (
            <div
              role={incidentMoved ? 'alert' : undefined}
              className={
                'mt-2 rounded-xl border px-3 py-2 text-xs ' +
                (incidentMoved
                  ? 'border-amber-400/50 bg-amber-500/15 text-amber-100'
                  : 'border-white/10 bg-white/5 text-slate-300')
              }
            >
              {incidentMoved && <p className="font-semibold">{lkpName(other)} has moved.</p>}
              <p>
                {describeLkp(other)}, is {fmt.length(haversineNM(lkp.lat, lkp.lon, other.lat, other.lon))} away.
                It is not used.
              </p>
              <Button
                className="mt-2 w-full"
                onClick={() =>
                  setChoice(
                    other.owner === 'crew'
                      ? { use: 'crew', incidentKey: lkp.key }
                      : { use: 'incident', incidentKey: other.key },
                  )
                }
              >
                {incidentMoved ? 'Use the new LKP' : `Use ${other.owner === 'crew' ? 'your LKP' : other.owner === 'command' ? "command's LKP" : "the incident's LKP"}`}
              </Button>
            </div>
          )}
        </div>
      ) : (
        <>
          <CoordInput
            label="LKP"
            value={pos}
            onChange={setPos}
            fixLabel="Use my position (on scene at the LKP)"
            onUseFix={async () => {
              const fix = await takeFix()
              if (!fix) {
                toast(useTracker.getState().error ?? 'No fix', 'error')
                return
              }
              setPos({ lat: fix.lat, lon: fix.lon })
              const err = fixErrorNM(fix.accuracy)
              // A fix that does not say how good it is counts as an estimate.
              setSource(err === null ? 'estimated' : 'gps')
              setErrorNM(String(err ?? LKP_ERROR_NM.estimated))
              sayFixLoaded(fix)
              setPicking(false)
            }}
            pickLabel="Choose on map"
            picking={picking}
            onPickOnMap={() => setPicking((v) => !v)}
          />

          {picking && (
            <div className="mt-2">
              <SatelliteMap
                base="hybrid"
                trail={[]}
                fix={liveFix}
                height={260}
                markers={
                  Number.isFinite(pos.lat) && Number.isFinite(pos.lon)
                    ? [{ id: 'lkp', name: 'LKP', lat: pos.lat, lon: pos.lon }]
                    : []
                }
                pickHint="Tap where the victim was last seen"
                onPick={(p) => {
                  setPos({ lat: p.lat, lon: p.lon })
                  // A point off a map is not a GPS fix and must not claim a
                  // GPS fix's error. `position_error_nm` feeds the search
                  // radius directly, so calling a finger on a chart ±0.1 NM
                  // would shrink the area actually searched around a position
                  // nobody measured. Estimated is what this is.
                  setSource('estimated')
                  setErrorNM(String(LKP_ERROR_NM.estimated))
                }}
              />
              <p className="mt-1 text-xs text-slate-400">
                A tap is recorded as an <strong>estimated</strong> position (±
                {LKP_ERROR_NM.estimated} NM). Change the source below if you
                know better than the map.
              </p>
            </div>
          )}

          <div className="mt-2">
            <span className="mb-1 block text-xs text-slate-300">
              When was the victim last seen here?
            </span>
            <Input
              type="datetime-local"
              value={time}
              onChange={(e) => setTime(e.target.value)}
              aria-label="Time last seen"
            />
          </div>

          {/* Two more clocks, because one time cannot answer both questions a
              search asks. The LKP time says when the object was *there*, which
              is what drift runs from. These say when it went in — which is
              what the survival clock runs from — and when it was last known
              alive. They are usually all the same moment, and the times they
              are not are the times it matters. */}
          <div className="mt-2 grid grid-cols-1 gap-2 sm:grid-cols-2">
            <div>
              <span className="mb-1 block text-xs text-slate-300">
                Time in water
              </span>
              <Input
                type="datetime-local"
                value={inWater ?? (knownWater ? toLocalInput(knownWater) : '')}
                onChange={(e) => setInWater(e.target.value)}
                aria-label="Time the victim entered the water"
              />
              <p className="mt-1 text-[11px] text-slate-400">
                Starts the survival clock. Leave blank if it is the same as the
                time above.
              </p>
            </div>
            <div>
              <span className="mb-1 block text-xs text-slate-300">
                Last seen alive
              </span>
              <Input
                type="datetime-local"
                value={lastAlive ?? (knownAlive ? toLocalInput(knownAlive) : '')}
                onChange={(e) => setLastAlive(e.target.value)}
                aria-label="Time the victim was last seen alive"
              />
              <p className="mt-1 text-[11px] text-slate-400">
                Recorded and handed to command. It does not shorten the
                survival estimate.
              </p>
            </div>
          </div>

          <div className="mt-2 flex gap-1">
            {SOURCES.map((s) => (
              <button
                key={s.id}
                onClick={() => {
                  setSource(s.id)
                  setErrorNM(String(LKP_ERROR_NM[s.id]))
                }}
                className={
                  'flex-1 rounded-lg border px-2 py-1.5 text-xs font-semibold ' +
                  (source === s.id
                    ? 'border-sky-400/60 bg-sky-500/15 text-sky-300'
                    : 'border-white/10 text-slate-300 hover:bg-white/5')
                }
              >
                {s.label}
              </button>
            ))}
          </div>

          <div className="mt-2 grid grid-cols-2 gap-2">
            <div>
              <span className="mb-1 block text-xs text-slate-300">
                Search object
              </span>
              <select
                value={objectType}
                onChange={(e) => setObjectType(e.target.value)}
                className="min-h-11 w-full rounded-xl border border-white/10 bg-navy-950/60 px-3 text-slate-100 focus:border-sky-400/60 focus:outline-none"
                aria-label="Search object type"
              >
                {SEARCH_OBJECT_TYPES.map((t) => (
                  <option key={t.key} value={t.key}>
                    {t.label}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <span className="mb-1 block text-xs text-slate-300">
                Position error (NM)
              </span>
              <Input
                value={errorNM}
                onChange={(e) => setErrorNM(e.target.value)}
                inputMode="decimal"
                aria-label="LKP position error in nautical miles"
              />
            </div>
          </div>

          <textarea
            value={note}
            onChange={(e) => setNote(e.target.value)}
            placeholder="Who saw them, what they were wearing, what they were doing"
            rows={2}
            aria-label="LKP notes"
            className="mt-2 w-full rounded-xl border border-white/10 bg-navy-950/60 px-3 py-2 text-slate-100 placeholder:text-slate-400 focus:border-sky-400/60 focus:outline-none"
          />

          <div className="mt-3 grid grid-cols-2 gap-2">
            {lkp ? (
              <Button variant="ghost" onClick={() => setEditing(false)}>
                Cancel
              </Button>
            ) : (
              <span />
            )}
            <Button variant="primary" onClick={() => void save()}>
              Record LKP
            </Button>
          </div>
          {lkp && (
            <p className="mt-1.5 text-xs text-slate-400">
              Recording again keeps the old LKP as history. The one you record
              last is the one used.
            </p>
          )}
        </>
      )}
    </Card>
  )
}

/**
 * What an incident's LKP does not say. The app needs both, so its defaults
 * stand in, are shown as assumed, and are the crew's to correct.
 */
function IncidentLkpDetails({
  lkp,
  onChange,
}: {
  lkp: SearchLkp
  onChange: (patch: LkpChoice) => void
}) {
  const [error, setError] = useState(String(lkp.errorNM))
  const assumed = lkp.objectAssumed || lkp.errorAssumed
  return (
    <div className="mt-1">
      {assumed && (
        <p className="text-xs text-amber-300">
          The incident does not say {[lkp.objectAssumed && 'what to look for', lkp.errorAssumed && 'how good this position is'].filter(Boolean).join(' or ')}.
          Assumed here. Change it if you know.
        </p>
      )}
      <div className="mt-1 grid grid-cols-2 gap-2">
        <div>
          <span className="mb-1 block text-xs text-slate-300">
            Search object{lkp.objectAssumed ? ' (assumed)' : ''}
          </span>
          <select
            value={lkp.objectKey}
            onChange={(e) => onChange({ objectKey: e.target.value })}
            className="min-h-11 w-full rounded-xl border border-white/10 bg-navy-950/60 px-3 text-slate-100 focus:border-sky-400/60 focus:outline-none"
            aria-label="Search object type"
          >
            {SEARCH_OBJECT_TYPES.map((t) => (
              <option key={t.key} value={t.key}>
                {t.label}
              </option>
            ))}
          </select>
        </div>
        <div>
          <span className="mb-1 block text-xs text-slate-300">
            Position error (NM){lkp.errorAssumed ? ' (assumed)' : ''}
          </span>
          <Input
            value={error}
            onChange={(e) => {
              setError(e.target.value)
              const nm = Number(e.target.value.replace(',', '.'))
              if (e.target.value.trim() !== '' && Number.isFinite(nm) && nm >= 0) onChange({ errorNM: nm })
            }}
            inputMode="decimal"
            aria-label="LKP position error in nautical miles"
          />
        </div>
      </div>
    </div>
  )
}

/* -------------------------------------------------------------------------
 * Conditions
 * ---------------------------------------------------------------------- */

/** "14:05 (2 h 10 min ago)". */
function readAt(atMs: number, nowMs: number): string {
  return `${new Date(atMs).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })} (${formatDuration(Math.max(0, nowMs - atMs) / 3_600_000)} ago)`
}

const windWords = (w: { kts: number; fromDeg: number }) =>
  w.kts === 0 ? 'none' : `${w.kts} kn from ${formatBearing(w.fromDeg)}`
const currentWords = (c: { kts: number; towardDeg: number }) =>
  c.kts === 0 ? 'none' : `${Number(c.kts.toFixed(2))} kn toward ${formatBearing(c.towardDeg)}`

function ConditionsCard({
  conditions,
  records,
  onSave,
  onLeaveWindOut,
}: {
  conditions: Conditions
  records: SarRecord[]
  onSave: (payload: EnvironmentPayload, note: string) => Promise<boolean>
  onLeaveWindOut: (record: SarRecord, leaveOut: boolean) => Promise<void>
}) {
  const tempUnit = useUnits((s) => s.temp)
  const fmt = useFormat()
  const nowMs = useNow(30_000).getTime()
  const mayChange = useMayChange()
  // The boxes start empty: what is saved is what was read now. The last
  // readings are shown below them, each with its own time.
  const [windFrom, setWindFrom] = useState('')
  const [windKts, setWindKts] = useState('')
  const [currentToward, setCurrentToward] = useState('')
  const [currentKts, setCurrentKts] = useState('')
  const [waterTemp, setWaterTemp] = useState('')
  const { wind, current } = conditions
  const currentRecord = current ? (records.find((r) => r.id === current.recordId) ?? null) : null

  async function save() {
    // Typed in whatever the crew reads in, stored in Celsius: the column is a
    // contract with the command system's drift engine and never changes
    // meaning with a setting.
    const read = readConditions({ windFrom, windKts, currentToward, currentKts, waterTemp }, (t) =>
      tempToCelsius(t, tempUnit),
    )
    if ('problem' in read) {
      toast(read.problem, 'error')
      return
    }
    if (!(await onSave(read.payload, ''))) return
    for (const clear of [setWindFrom, setWindKts, setCurrentToward, setCurrentKts, setWaterTemp]) clear('')
  }

  return (
    <Card>
      <Label>On-scene conditions</Label>
      <p className="mb-2 text-xs text-slate-400">
        Wind is where it blows <em>from</em>; current is where it flows{' '}
        <em>toward</em>, as on RescueGPS. A retrieved drift
        marker beats any estimate; log one below.
      </p>

      <div className="grid grid-cols-2 gap-2">
        <div>
          <span className="mb-1 block text-xs text-slate-300">
            Wind from (°T)
          </span>
          <Input
            value={windFrom}
            onChange={(e) => setWindFrom(e.target.value)}
            placeholder="e.g. 180"
            inputMode="numeric"
            aria-label="Wind direction from, degrees true"
          />
        </div>
        <div>
          <span className="mb-1 block text-xs text-slate-300">Wind (kn)</span>
          <Input
            value={windKts}
            onChange={(e) => setWindKts(e.target.value)}
            placeholder="e.g. 12"
            inputMode="decimal"
            aria-label="Wind speed, knots"
          />
        </div>
        <div>
          <span className="mb-1 block text-xs text-slate-300">
            Current toward (°T)
          </span>
          <Input
            value={currentToward}
            onChange={(e) => setCurrentToward(e.target.value)}
            placeholder="e.g. 045"
            inputMode="numeric"
            aria-label="Current direction toward, degrees true"
          />
        </div>
        <div>
          <span className="mb-1 block text-xs text-slate-300">Current (kn)</span>
          <Input
            value={currentKts}
            onChange={(e) => setCurrentKts(e.target.value)}
            placeholder="e.g. 1.5"
            inputMode="decimal"
            aria-label="Current speed, knots"
          />
        </div>
      </div>
      <div className="mt-2">
        <span className="mb-1 block text-xs text-slate-300">
          Water temp ({TEMP_SUFFIX[tempUnit]}, for the survival clock)
        </span>
        <Input
          value={waterTemp}
          onChange={(e) => setWaterTemp(e.target.value)}
          placeholder="optional"
          inputMode="decimal"
          aria-label="Water temperature"
        />
      </div>

      <Button variant="primary" className="mt-3 w-full" onClick={() => void save()}>
        Record conditions
      </Button>

      {(wind || current || conditions.waterTemp) && (
        <div className="tnum mt-2 space-y-0.5 text-xs text-slate-300">
          <p className="text-slate-400">In use now, until you record a newer one:</p>
          {wind && (
            <p>
              Wind {windWords(wind)}, read {readAt(wind.atMs, nowMs)}
              {current?.includesWind ? ', left out of the drift' : ''}
            </p>
          )}
          {current && (
            <p>
              Current {currentWords(current)}
              {current.fromMarker ? ', off a drift marker' : ''}, read {readAt(current.atMs, nowMs)}
            </p>
          )}
          {conditions.waterTemp && (
            <p>
              Water {fmt.temp(conditions.waterTemp.c)}, read {readAt(conditions.waterTemp.atMs, nowMs)}
            </p>
          )}
        </div>
      )}
      {wind && wind.kts > 0 && current?.fromMarker && currentRecord && (
        <div className="mt-2 rounded-xl border border-amber-400/40 bg-amber-500/10 px-3 py-2 text-xs text-amber-100">
          <p>
            {current.includesWind
              ? 'The wind is left out while this current is in use.'
              : 'Wind also pushes a drift marker, so this current may already have it in. The wind above is still added on top.'}
          </p>
          {mayChange(currentRecord) ? (
            <Button
              className="mt-2 w-full"
              onClick={() => void onLeaveWindOut(currentRecord, !current.includesWind)}
            >
              {current.includesWind ? 'Add the wind again' : 'Leave the wind out'}
            </Button>
          ) : (
            <p className="mt-1">Only the crew that took this reading can change that.</p>
          )}
        </div>
      )}
    </Card>
  )
}

/* -------------------------------------------------------------------------
 * Drift markers
 * ---------------------------------------------------------------------- */

const MARKER_TYPES: DriftMarkerPayload['marker_type'][] = [
  'orange',
  'smoke',
  'dye',
  'debris',
  'custom',
]

/**
 * Time until the next drift reading is due off a marker still in the water.
 *
 * Its own component so the one-second tick re-renders a line of text rather
 * than the whole Datum tab — this screen carries the worksheet, the map and
 * every record of the search.
 *
 * It never records anything by itself. The boat has to be back at the marker
 * for a reading to mean anything, and a fix taken automatically from wherever
 * the boat happens to be would measure the boat's drift, not the marker's.
 * So it counts, says when it is due, and waits.
 */
function MarkerCountdown({ since }: { since: number }) {
  const now = useNow(1000)
  const elapsed = Math.floor((now.getTime() - since) / 1000)
  const left = DRIFT_SAMPLE_SECONDS - elapsed
  const due = left <= 0
  const mm = Math.floor(Math.abs(left) / 60)
  const ss = String(Math.abs(left) % 60).padStart(2, '0')

  return (
    <div
      className={
        'tnum mt-1.5 flex items-center gap-2 rounded-lg px-2 py-1 text-xs ' +
        (due
          ? 'bg-amber-500/15 font-semibold text-amber-200'
          : 'bg-white/5 text-slate-300')
      }
      // Announced once it matters rather than counted aloud every second.
      aria-live={due ? 'polite' : 'off'}
    >
      {due ? (
        <>Reading due, {mm}:{ss} overdue</>
      ) : (
        <>Next reading in {mm}:{ss}</>
      )}
    </div>
  )
}

function DriftMarkerCard({
  markers,
  onDeploy,
  onRetrieve,
  onRecord,
  onUseAsCurrent,
}: {
  markers: SarRecord[]
  onDeploy: (markerType: DriftMarkerPayload['marker_type']) => Promise<void>
  onRetrieve: (marker: SarRecord) => Promise<void>
  onRecord: (marker: SarRecord) => Promise<void>
  onUseAsCurrent: (payload: DriftMarkerPayload, reading: MarkerReading) => Promise<void>
}) {
  const [markerType, setMarkerType] =
    useState<DriftMarkerPayload['marker_type']>('orange')
  const [busy, setBusy] = useState(false)

  return (
    <Card>
      <Label>Drift marker</Label>
      <p className="mb-2 text-xs text-slate-400">
        Throw something that floats like the victim, log it, come back to it.
        The measured set and drift is the truest current you will get.
      </p>

      <div className="flex gap-2">
        <select
          value={markerType}
          onChange={(e) =>
            setMarkerType(e.target.value as DriftMarkerPayload['marker_type'])
          }
          className="min-h-11 flex-1 rounded-xl border border-white/10 bg-navy-950/60 px-3 text-slate-100 focus:border-sky-400/60 focus:outline-none"
          aria-label="Marker type"
        >
          {MARKER_TYPES.map((t) => (
            <option key={t} value={t}>
              {t === 'orange' ? 'Orange marker' : t[0].toUpperCase() + t.slice(1)}
            </option>
          ))}
        </select>
        <Button
          variant="primary"
          disabled={busy}
          onClick={async () => {
            setBusy(true)
            try {
              await onDeploy(markerType)
            } finally {
              setBusy(false)
            }
          }}
        >
          Deploy here
        </Button>
      </div>

      {markers.length > 0 && (
        <ul className="mt-3 space-y-2">
          {markers.map((m) => {
            const p = m.payload as DriftMarkerPayload
            const retrieved = p.retrieve != null
            return (
              <li
                key={m.id}
                className="rounded-xl border border-white/10 px-3 py-2 text-sm"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-slate-100 capitalize">
                    {p.marker_type} marker
                  </span>
                  <span className="text-xs text-slate-400">
                    {new Date(p.deploy.time).toLocaleTimeString([], {
                      hour: '2-digit',
                      minute: '2-digit',
                    })}
                  </span>
                </div>
                {retrieved ? (
                  <PickedUp p={p} onUse={(r) => void onUseAsCurrent(p, r)} />
                ) : (
                  <>
                    <div className="mt-1 tnum text-xs text-slate-400">
                      In the water at {toDD(p.deploy.lat, 4)},{' '}
                      {toDD(p.deploy.lon, 4)}
                    </div>

                    {p.samples?.length ? (
                      <div className="tnum mt-1 text-xs text-slate-300">
                        Last reading: set{' '}
                        {formatBearing(p.samples[p.samples.length - 1].set_deg)}{' '}
                        · drift{' '}
                        {p.samples[p.samples.length - 1].drift_kts.toFixed(2)} kn
                        <span className="text-slate-400">
                          {' '}
                          ({p.samples.length} reading
                          {p.samples.length === 1 ? '' : 's'})
                        </span>
                      </div>
                    ) : null}

                    <MarkerCountdown since={lastMarkerPoint(p).time} />

                    <div className="mt-2 grid grid-cols-2 gap-2">
                      <button
                        onClick={() => void onRecord(m)}
                        className="min-h-9 rounded-lg border border-sky-400/40 px-2 py-1 text-xs font-semibold text-sky-300 hover:bg-sky-500/10"
                      >
                        Record drift here
                      </button>
                      <button
                        onClick={() => void onRetrieve(m)}
                        className="min-h-9 rounded-lg border border-white/10 px-2 py-1 text-xs text-slate-300 hover:bg-white/5"
                      >
                        Retrieve here
                      </button>
                    </div>
                  </>
                )}
              </li>
            )
          })}
        </ul>
      )}
    </Card>
  )
}

/** What a marker already out of the water says, and why when it says nothing. */
function PickedUp({ p, onUse }: { p: DriftMarkerPayload; onUse: (r: MarkerReading) => void }) {
  const { reading, why } = markerDrift(p)
  return (
    <div className="mt-1 space-y-1">
      {why !== null && <p className="text-xs text-amber-200">Picked up, with no drift from it. {why}</p>}
      {reading && (
        <div className="flex items-center justify-between gap-2">
          <span className="tnum text-xs text-slate-300">
            {reading.over === 'last' ? 'Last reading in the water: set' : 'Set'} {formatBearing(reading.setDeg)} · drift{' '}
            {reading.driftKts.toFixed(2)} kn over {formatDuration(reading.hours)}
          </span>
          <button
            onClick={() => onUse(reading)}
            className="min-h-11 shrink-0 rounded-lg border border-sky-400/40 px-3 py-1 text-xs text-sky-300 hover:bg-sky-500/10"
          >
            Use as current
          </button>
        </div>
      )}
    </div>
  )
}

/* -------------------------------------------------------------------------
 * The worksheet
 * ---------------------------------------------------------------------- */

function WorksheetCard({
  markers,
  clues,
  onNavigate,
}: {
  markers: SarRecord[]
  clues: SarRecord[]
  onNavigate?: (tab: TabId) => void
}) {
  const fmt = useFormat()
  const now = useNow(30_000)
  const create = useWaypoints((s) => s.create)
  const activeTeamId = useTeams((s) => s.activeTeamId)
  const goTo = useGoTo((s) => s.goTo)
  const headedToDatum = useGoTo((s) => s.headedToDatum)
  const [email, setEmail] = useState('')

  const { incident, lkp, datum: result, conditions } = useSearchDatum(now)

  function buildReport(): string | null {
    if (!lkp || !result) return null
    // The wind in force: left out when the current in use already has it in.
    const wind = conditions.current?.includesWind ? null : conditions.wind
    return datumReport({
      lkp: {
        lat: lkp.lat,
        lon: lkp.lon,
        time: lkp.timeMs,
        source: lkp.source,
        errorNM: lkp.errorNM,
        note: lkp.note,
        owner: lkp.owner,
        assumed: [
          ...(lkp.objectAssumed ? ['search_object'] : []),
          ...(lkp.errorAssumed ? ['position_error_nm'] : []),
        ],
      },
      objectTypeKey: lkp.objectKey,
      windFromDeg: wind?.fromDeg ?? null,
      windKts: wind?.kts ?? null,
      currentTowardDeg: conditions.current?.towardDeg ?? null,
      currentKts: conditions.current?.kts ?? null,
      waterTempC: conditions.waterTemp?.c ?? null,
      result,
      observations: markers
        .map((m) => m.payload as DriftMarkerPayload)
        .filter((p) => markerDrift(p).reading?.over === 'whole')
        .map((p) => ({
          setDeg: p.set_deg!,
          driftKts: p.drift_kts!,
          distanceNM: p.distance_nm!,
          hours: p.hours!,
          deployTime: new Date(p.deploy.time).getTime(),
        })),
      clues: clues.map((c) => ({
        type: (c.payload as CluePayload).clue_type,
        lat: c.lat,
        lon: c.lon,
        time: new Date(c.recorded_at).getTime(),
        note: c.note,
      })),
    })
  }

  if (!lkp || !result) {
    return (
      <Card>
        <Label>Datum worksheet</Label>
        <EmptyState>
          Record the last known position (LKP) above. The worksheet then works
          out the datum, where the person most probably is now, and how far
          round it to search.
        </EmptyState>
      </Card>
    )
  }

  const stats = !result.driftUnknown
  const missing = result.windUnknown ? 'wind' : result.currentUnknown ? 'current' : null
  // Two datums too far apart for one search are two places, and the middle
  // between them is neither, so nobody is sent there.
  const apart = stats && result.twoAreas
  const places = apart
    ? ([
        { side: 'left', title: 'Left side: search around here', label: 'Left datum', wp: 'DATUM LEFT', at: result.datumLeft },
        { side: 'right', title: 'Right side: search around here', label: 'Right datum', wp: 'DATUM RIGHT', at: result.datumRight },
      ] as const)
    : ([
        {
          side: null,
          title: result.driftUnknown ? 'Last known position' : 'Datum: search around here',
          label: 'Datum',
          wp: result.driftUnknown ? 'LKP' : 'DATUM',
          at: result.datum,
        },
      ] as const)

  return (
    <Card>
      <Label>Datum worksheet</Label>
      <p className="mb-2 text-xs text-slate-400">
        {describeLkp(lkp)}
        {stats && result.driftKts > 0
          ? `, carried ${formatDuration(result.hoursAdrift)} at ${result.driftKts.toFixed(2)} kn toward ${formatBearing(result.driftBearingDeg)}`
          : ''}
        {stats && result.leewayKts > 0 ? ` (wind push, called leeway ${result.leewayKts.toFixed(2)} kn)` : ''}.
        {' '}A first estimate. RescueGPS runs the full drift model from the same data.
      </p>

      {result.driftUnknown && (
        <div role="alert" className="mb-2 rounded-xl border border-amber-400/50 bg-amber-500/15 px-3 py-2 text-sm text-amber-100">
          {lkp.timeMs === null ? (
            <p>
              <strong>Drift not included.</strong> Nobody gave the time for this
              position. Record an LKP with its time above.
            </p>
          ) : (
            <p>
              <strong>Drift not included: record wind and current.</strong>{' '}
              The person was here {formatDuration(result.hoursAdrift)} ago and
              neither is recorded, so they may be well away by now.
            </p>
          )}
        </div>
      )}
      {stats && missing && (
        <p className="mb-2 text-xs text-amber-300">
          No {missing} is recorded, so the drift leaves the {missing} out.
        </p>
      )}

      {apart && (
        <p className="tnum mb-2 rounded-xl border border-amber-400/50 bg-amber-500/15 px-3 py-2 text-sm text-amber-100">
          <strong>Two places to search.</strong> Wind can carry the person to
          either side, and the two are {fmt.length(result.divergenceNM)} apart:
          too far for one search.
        </p>
      )}

      <div className="space-y-2 rounded-xl border border-sky-400/30 bg-sky-500/5 px-3 py-2.5">
        {places.map((p) => (
          <div key={p.wp}>
            <div className="text-[11px] font-semibold tracking-wide text-sky-300 uppercase">{p.title}</div>
            <div className="tnum mt-0.5 text-lg font-semibold text-slate-50">
              {toDD(p.at.lat)}, {toDD(p.at.lon)}
            </div>
            <div className="tnum text-xs text-slate-300">
              {toDMS(p.at.lat, 'lat')} {toDMS(p.at.lon, 'lon')}
            </div>
            <Button
              variant="primary"
              className="mt-2 w-full"
              onClick={() => {
                // The pattern is then planned for the side the crew went to.
                if (p.side) useSearchPlan.getState().setPattern(incident?.id ?? null, { side: p.side })
                goTo({ lat: p.at.lat, lon: p.at.lon, label: p.label })
                onNavigate?.('chart')
              }}
            >
              Take me there
            </Button>
          </div>
        ))}

        {/* The two moves that follow a datum, in the order they happen: get
            there, then start sweeping. The pattern button appears only once
            the crew has asked to be taken there, because planning a sweep
            around a datum you are still a mile from is planning the wrong
            sweep — the pattern is steered from where you arrive. */}
        {headedToDatum ? (
          <Button className="w-full" onClick={() => onNavigate?.('search')}>
            Begin search pattern
          </Button>
        ) : (
          <p className="text-[11px] text-slate-400">
            Search pattern appears once you are on your way.
          </p>
        )}
      </div>

      {stats && (
        <div className="mt-2 grid grid-cols-3 gap-2">
          <Stat label="Drifted" value={fmt.length(result.driftDistanceNM)} />
          <Stat
            label="Search radius"
            value={fmt.length(result.searchRadiusNM)}
            hint={result.twoAreas ? 'around each side' : result.divergenceNM > 0 ? 'reaches both sides' : '1.1 × total error'}
          />
          <Stat
            label="Error"
            value={fmt.length(result.totalErrorNM)}
            hint="position and drift, 30 % of the way"
          />
        </div>
      )}

      {stats && !apart && result.divergenceNM > 0 && (
        <p className="tnum mt-2 text-xs text-slate-400">
          Wind can carry the person to either side. Left {toDD(result.datumLeft.lat, 4)},{' '}
          {toDD(result.datumLeft.lon, 4)}. Right {toDD(result.datumRight.lat, 4)}, {toDD(result.datumRight.lon, 4)}.
        </p>
      )}

      {stats && result.hoursAdrift > 0 && <DriftSteps steps={result.steps} />}

      <div className="mt-3 grid grid-cols-2 gap-2">
        <Button
          onClick={async () => {
            const stamp = new Date().toLocaleTimeString([], {
              hour: '2-digit',
              minute: '2-digit',
            })
            let saved = true
            for (const p of places) {
              const made = await create({
                name: `${p.wp} ${stamp}`,
                lat: p.at.lat,
                lon: p.at.lon,
                note:
                  (result.driftUnknown
                    ? `Last known position, drift not included, ${new Date().toLocaleString()}. `
                    : `Search datum computed ${new Date().toLocaleString()}. ` +
                      `Radius ${result.searchRadiusNM.toFixed(2)} NM. `) +
                  `LKP ${toDD(lkp.lat)}, ${toDD(lkp.lon)}, ${lkp.timeMs === null ? 'time not known' : `at ${new Date(lkp.timeMs).toLocaleString()}`}.`,
                team_id: activeTeamId,
              })
              saved = saved && made !== null
            }
            toast(
              saved
                ? apart
                  ? 'Both sides saved as waypoints. ETA, Compass and Track can use them now'
                  : 'Saved as a waypoint. ETA, Compass and Track can use it now'
                : 'Could not save the waypoint',
              saved ? 'success' : 'error',
            )
          }}
        >
          Save as waypoint
        </Button>
        <Button
          variant="ghost"
          onClick={() => {
            const report = buildReport()
            if (!report) return
            const stamp = new Date().toISOString().slice(0, 16).replace(':', '')
            void saveFile(`navmate-datum-${stamp}.json`, report, 'application/json', 'Datum report exported')
          }}
        >
          Export report
        </Button>
      </div>

      <div className="mt-2 flex gap-2">
        <Input
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          placeholder="Email the report to…"
          inputMode="email"
          type="email"
          aria-label="Recipient email for the datum report"
        />
        <Button
          variant="ghost"
          onClick={() => {
            const report = buildReport()
            if (!report) return
            window.location.href =
              `mailto:${encodeURIComponent(email.trim())}` +
              `?subject=${encodeURIComponent('NavMate datum report')}` +
              `&body=${encodeURIComponent(report)}`
          }}
        >
          Email
        </Button>
      </div>
      <p className="mt-1.5 text-xs text-slate-400">
        The report carries the LKP, conditions, observations and clues in
        RescueGPS's own field names, ready for its drift engine.
      </p>
    </Card>
  )
}

/** Which reading was used for which part of the time adrift. */
function DriftSteps({ steps }: { steps: DatumStep[] }) {
  const at = (t: number) => new Date(t).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
  return (
    <details className="mt-2 text-xs text-slate-300">
      <summary className="min-h-11 cursor-pointer py-3 font-semibold text-slate-200">
        Readings used ({steps.length} {steps.length === 1 ? 'part' : 'parts'})
      </summary>
      <ul className="tnum space-y-1">
        {steps.map((s) => (
          <li key={s.fromMs}>
            <span className="font-semibold text-slate-100">
              {at(s.fromMs)} to {at(s.toMs)}
            </span>
            : wind{' '}
            {s.wind === null
              ? 'not recorded'
              : s.current?.includesWind
                ? 'left out'
                : `${windWords(s.wind)} (read ${at(s.wind.atMs)}${s.windTakenLater ? ', used from the start' : ''})`}
            , current{' '}
            {s.current === null
              ? 'not recorded'
              : `${currentWords(s.current)} (read ${at(s.current.atMs)}${s.currentTakenLater ? ', used from the start' : ''})`}
          </li>
        ))}
      </ul>
      {steps.some((s) => s.windTakenLater || s.currentTakenLater) && (
        <p className="mt-1 text-slate-400">
          Nobody read the wind or current at the start, so the first reading
          also stands for the time before it.
        </p>
      )}
    </details>
  )
}

/* -------------------------------------------------------------------------
 * Clues
 * ---------------------------------------------------------------------- */

const CLUE_TYPES = Object.entries(CLUE_LABEL) as [CluePayload['clue_type'], string][]

function ClueCard({
  clues,
  onLog,
  onRemove,
}: {
  clues: SarRecord[]
  onLog: (
    type: CluePayload['clue_type'],
    note: string,
    photo: File | null,
  ) => Promise<void>
  onRemove: (id: string) => Promise<void>
}) {
  const mayChange = useMayChange()
  const [clueType, setClueType] = useState<CluePayload['clue_type']>('debris')
  const [note, setNote] = useState('')
  const [photo, setPhoto] = useState<File | null>(null)
  const [photoKey, setPhotoKey] = useState(0)
  const [busy, setBusy] = useState(false)

  return (
    <Card>
      <Label>Clue log</Label>
      <p className="mb-2 text-xs text-slate-400">
        Anything found gets a position and a time. RescueGPS works back from
        each one to where it came from, and
        files each one as evidence, photograph included.
      </p>

      <div className="flex gap-2">
        <select
          value={clueType}
          onChange={(e) =>
            setClueType(e.target.value as CluePayload['clue_type'])
          }
          className="min-h-11 w-32 shrink-0 rounded-xl border border-white/10 bg-navy-950/60 px-3 text-slate-100 focus:border-sky-400/60 focus:outline-none"
          aria-label="Clue type"
        >
          {CLUE_TYPES.map(([id, label]) => (
            <option key={id} value={id}>
              {label}
            </option>
          ))}
        </select>
        <Input
          value={note}
          onChange={(e) => setNote(e.target.value)}
          placeholder="What did you find?"
          aria-label="Clue description"
        />
      </div>
      <label className="mt-2 flex min-h-11 items-center gap-2 rounded-xl border border-white/10 px-3 text-xs text-slate-300">
        <span className="shrink-0 font-semibold text-slate-200">Photo</span>
        <input
          key={photoKey}
          type="file"
          accept="image/*"
          capture="environment"
          onChange={(e) => setPhoto(e.target.files?.[0] ?? null)}
          className="min-w-0 text-xs text-slate-300 file:mr-2 file:rounded-lg file:border-0 file:bg-white/10 file:px-2 file:py-1 file:text-slate-100"
          aria-label="Clue photo (optional)"
        />
      </label>
      <Button
        variant="primary"
        className="mt-2 w-full"
        disabled={busy}
        onClick={async () => {
          setBusy(true)
          try {
            await onLog(clueType, note.trim(), photo)
            setNote('')
            setPhoto(null)
            setPhotoKey((k) => k + 1)
          } finally {
            setBusy(false)
          }
        }}
      >
        Log clue at my position
      </Button>

      {clues.length > 0 && (
        <ul className="mt-3 space-y-2">
          {clues.map((c) => {
            const p = c.payload as CluePayload
            return (
              <li
                key={c.id}
                className="rounded-xl border border-white/10 px-3 py-2 text-sm"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-slate-100">
                    {CLUE_LABEL[p.clue_type] ?? p.clue_type}
                  </span>
                  <div className="flex items-center gap-2">
                    <span className="text-xs text-slate-400">
                      {new Date(c.recorded_at).toLocaleTimeString([], {
                        hour: '2-digit',
                        minute: '2-digit',
                      })}
                    </span>
                    {mayChange(c) && (
                      <button
                        onClick={() => {
                          if (!confirm('Remove this clue?')) return
                          void onRemove(c.id)
                        }}
                        aria-label="Remove this clue"
                        className="min-h-11 min-w-11 rounded-lg border border-red-500/30 text-red-300 hover:bg-red-500/10"
                      >
                        ×
                      </button>
                    )}
                  </div>
                </div>
                {c.lat != null && c.lon != null && (
                  <div className="tnum text-xs text-slate-400">
                    {toDD(c.lat)}, {toDD(c.lon)}
                  </div>
                )}
                {c.note && <p className="text-xs text-slate-300">{c.note}</p>}
                {p.photo_path && (
                  <div className="mt-1.5">
                    <WaypointPhoto path={p.photo_path} />
                  </div>
                )}
              </li>
            )
          })}
        </ul>
      )}
    </Card>
  )
}

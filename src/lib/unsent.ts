/**
 * What this phone holds that command does not have: what still waits to go,
 * and what the server refused. One list for every screen that says something
 * about it, so none of them can call the work "sent" while part of it is not.
 */
import { onPhotosChange, photosWaiting } from '@/lib/photoStash'
import { KIND_LABEL } from '@/lib/otherCrews'
import { wasNoAnswer } from '@/lib/retry'
import { personName } from '@/lib/victim'
import { useAnswers } from '@/store/useAnswers'
import { useAssignments } from '@/store/useAssignments'
import { useAuth } from '@/store/useAuth'
import { useCatchPoints } from '@/store/useCatchPoints'
import { useHazards } from '@/store/useHazards'
import { useIncidents } from '@/store/useIncidents'
import { useIncidentShare } from '@/store/useIncidentShare'
import { useJoinRequests } from '@/store/useJoinRequests'
import { useMessages } from '@/store/useMessages'
import { UNIT_STATUS_LABEL, UNIT_TYPE_LABEL, useOwnUnit, type UnitPatch } from '@/store/useOwnUnit'
import { useSarRecords } from '@/store/useSarRecords'
import { isMyMark, useSearchAreas } from '@/store/useSearchAreas'
import { useSearchReports } from '@/store/useSearchReports'
import { useSos } from '@/store/useSos'
import { useVessels } from '@/store/useVessels'
import { peopleOf, useVictims } from '@/store/useVictims'
import { useWaypoints } from '@/store/useWaypoints'
import { ASSIGNMENT_STATUS_LABEL, CATCH_POINT_LABEL, RIVER_SEGMENT_STATUS_LABEL, hazardTypeLabel } from '@/lib/command'
import { RESULT_LABEL } from '@/lib/searchReport'

export interface Refusal {
  what: string
  reason: string
}
export type Which = (reason: string) => boolean

interface Kind {
  store: { subscribe: (l: () => void) => () => void }
  waiting: (me: string | null) => number
  refused?: () => Refusal[]
  retry?: (which?: Which) => Promise<void>
  discard?: () => void
}

const quoted = (s: string) => `"${s.length > 40 ? `${s.slice(0, 40)}...` : s}"`
const incidentName = (id: string) =>
  useIncidents.getState().visible().find((i) => i.id === id)?.incident_number ?? 'a search'
const unitChange = ({ status, resource_type, endurance_hrs }: UnitPatch) =>
  `Your unit: ${status ? UNIT_STATUS_LABEL[status] : resource_type ? UNIT_TYPE_LABEL[resource_type] : `${endurance_hrs ?? 'no'} hours`}`
const RECUT = 'Command has cut this water into new segments since. Tell command by radio what you searched, and mark the new segment.'

/** In the order they are sent: an incident before what belongs to it. */
const KINDS: Record<string, Kind> = {
  SOS: {
    store: useSos,
    waiting: (me) => {
      const { outbox, entries } = useSos.getState()
      return outbox.filter((o) => entries.some((e) => e.id === o.sosId && e.userId === me)).length
    },
  },
  incidents: {
    store: useIncidents,
    waiting: () => useIncidents.getState().pending.length,
    refused: () =>
      useIncidents.getState().failed.map(({ op, reason }) => ({
        what: op.kind === 'create' ? `Incident ${op.incident.incident_number ?? ''}`.trim() : `Change to ${incidentName(op.id)}`,
        reason,
      })),
    retry: (which) => useIncidents.getState().retryFailed(which),
    discard: () => useIncidents.getState().discardFailed(),
  },
  people: {
    store: useVictims,
    waiting: () => useVictims.getState().pending.length,
    refused: () => {
      const state = useVictims.getState()
      return state.failed.map(({ op, reason }) => {
        const incidentId = op.kind === 'create' ? op.row.incident_id : op.incident_id
        const people = peopleOf(state, incidentId)
        const i = people.findIndex((p) => p.id === (op.kind === 'create' ? op.row.id : op.id))
        return { what: `${i < 0 ? 'A person' : personName(people[i], i)}, on ${incidentName(incidentId)}`, reason }
      })
    },
    retry: (which) => useVictims.getState().retryFailed(which),
    discard: () => useVictims.getState().discardFailed(),
  },
  answers: {
    store: useAnswers,
    waiting: () => useAnswers.getState().pending.length,
    refused: () => useAnswers.getState().failed.map(({ op, reason }) => ({ what: `Answer: ${quoted(op.row.description)}`, reason })),
    retry: (which) => useAnswers.getState().retryFailed(which),
    discard: () => useAnswers.getState().discardFailed(),
  },
  waypoints: {
    store: useWaypoints,
    waiting: () => useWaypoints.getState().pending.length,
    refused: () => {
      const { failed, visible } = useWaypoints.getState()
      return failed.map(({ op, reason }) => {
        const name = op.kind === 'create' ? op.waypoint.name : visible().find((w) => w.id === op.id)?.name
        return {
          what: `${{ create: 'Waypoint', update: 'Change to', delete: 'Removal of' }[op.kind]} ${quoted(name ?? 'a waypoint')}`,
          reason,
        }
      })
    },
    retry: (which) => useWaypoints.getState().retryFailed(which),
    discard: () => useWaypoints.getState().discardFailed(),
  },
  'clues & records': {
    store: useSarRecords,
    waiting: () => useSarRecords.getState().pending.length,
    refused: () => {
      const { failed, visible } = useSarRecords.getState()
      return failed.map(({ op, reason }) => {
        const r = op.kind === 'create' ? op.record : visible().find((x) => x.id === op.id)
        const name = r ? KIND_LABEL[r.kind] : 'Record'
        return { what: op.kind === 'create' ? name : `${name}: ${op.kind === 'delete' ? 'removal' : 'change'}`, reason }
      })
    },
    retry: (which) => useSarRecords.getState().retryFailed(which),
    discard: () => useSarRecords.getState().discardFailed(),
  },
  photos: { store: { subscribe: onPhotosChange }, waiting: photosWaiting },
  'assignment updates': {
    store: useAssignments,
    waiting: () => useAssignments.getState().pending.length,
    refused: () => {
      const { failed, byIncident } = useAssignments.getState()
      return failed.map(({ op, reason }) => {
        const title = byIncident[op.incident_id]?.find((a) => a.id === op.id)?.title
        return { what: `Task${title ? ` ${quoted(title)}` : ''}: ${ASSIGNMENT_STATUS_LABEL[op.status]}`, reason }
      })
    },
    retry: (which) => useAssignments.getState().retryFailed(which),
    discard: () => useAssignments.getState().discardFailed(),
  },
  messages: {
    store: useMessages,
    waiting: () => useMessages.getState().outbox.length + useMessages.getState().receipts.length,
    refused: () => {
      const { failed, failedReceipts } = useMessages.getState()
      return [
        ...failed.map((f) => ({ what: `Message ${quoted(f.message.body)}`, reason: f.reason })),
        ...failedReceipts.map((f) => ({ what: 'That you read a message', reason: f.reason })),
      ]
    },
    retry: (which) => useMessages.getState().retryFailed(which),
    discard: () => useMessages.getState().discardFailed(),
  },
  hazards: {
    store: useHazards,
    waiting: () => useHazards.getState().outbox.length,
    refused: () =>
      useHazards.getState().failed.map((f) => ({ what: `Hazard: ${hazardTypeLabel(f.hazard.hazard_type)}`, reason: f.reason })),
    retry: (which) => useHazards.getState().retryFailed(which),
    discard: () => useHazards.getState().discardFailed(),
  },
  'catch points': {
    store: useCatchPoints,
    waiting: () => useCatchPoints.getState().outbox.length,
    refused: () =>
      useCatchPoints.getState().failed.map((f) => ({ what: `Catch point: ${CATCH_POINT_LABEL[f.point.kind]}`, reason: f.reason })),
    retry: (which) => useCatchPoints.getState().retryFailed(which),
    discard: () => useCatchPoints.getState().discardFailed(),
  },
  'search reports': {
    store: useSearchReports,
    waiting: () => useSearchReports.getState().pending.length,
    refused: () =>
      useSearchReports.getState().failed.map(({ op, reason }) => ({ what: `${RESULT_LABEL[op.result]}: ${quoted(op.title)}`, reason })),
    retry: (which) => useSearchReports.getState().retryFailed(which),
    discard: () => useSearchReports.getState().discardFailed(),
  },
  'segment marks': {
    store: useSearchAreas,
    waiting: () => useSearchAreas.getState().pendingMarks.filter(isMyMark).length,
    refused: () => {
      const { failedMarks, byIncident } = useSearchAreas.getState()
      return failedMarks.filter((f) => isMyMark(f.mark)).map(({ mark, reason }) => {
        const areas = byIncident[mark.incidentId]
        const now = areas?.find((a) => a.id === mark.areaId)
        const name = now?.name ?? mark.name
        const { status, searched_at } = mark.patch as { status: string; searched_at?: string }
        const at = searched_at ? `, ${new Date(searched_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false })}` : ''
        return {
          what: `Segment${name ? ` ${quoted(name)}` : ''}: ${RIVER_SEGMENT_STATUS_LABEL[status] ?? status}${at}`,
          reason: areas && (!now || now.deleted_at) ? RECUT : reason,
        }
      })
    },
    retry: (which) => useSearchAreas.getState().retryFailed(which),
    discard: () => useSearchAreas.getState().discardFailed(),
  },
  boats: {
    store: useVessels,
    waiting: () => useVessels.getState().pending.length,
    refused: () => {
      const { failed, visible } = useVessels.getState()
      return failed.map(({ op, reason }) => {
        const name = op.kind === 'create' ? op.vessel.name : visible().find((v) => v.id === op.id)?.name
        return { what: `${{ create: 'Boat', update: 'Change to', delete: 'Removal of' }[op.kind]} ${quoted(name ?? 'a boat')}`, reason }
      })
    },
    retry: (which) => useVessels.getState().retryFailed(which),
    discard: () => useVessels.getState().discardFailed(),
  },
  'unit updates': {
    store: useOwnUnit,
    waiting: () => useOwnUnit.getState().pending.length,
    refused: () => useOwnUnit.getState().failed.map(({ op, reason }) => ({ what: unitChange(op.patch), reason })),
    retry: (which) => useOwnUnit.getState().retryFailed(which),
    discard: () => useOwnUnit.getState().discardFailed(),
  },
  'join passwords': {
    store: useJoinRequests,
    waiting: (me) => Object.values(useJoinRequests.getState().passwords).filter((p) => p.userId === me).length,
  },
  'track points': {
    store: useIncidentShare,
    waiting: (me) => {
      const { queue, refused } = useIncidentShare.getState()
      return queue.filter((q) => (q.user_id ?? me) === me && !(`${q.incident_id}` in refused)).length
    },
    refused: () => {
      const { queue, refused } = useIncidentShare.getState()
      return Object.entries(refused).map(([id, reason]) => ({
        what: `Track on ${incidentName(id)} (${queue.filter((q) => q.incident_id === id).length} positions)`,
        reason,
      }))
    },
    retry: (which) => useIncidentShare.getState().retryFailed(which),
    discard: () => useIncidentShare.getState().discardFailed(),
  },
  'searches left': {
    store: useIncidents,
    waiting: (me) => useIncidents.getState().leaving.filter((l) => l.userId === me).length,
  },
}

export interface Unsent {
  /** Still to go, by kind. Only kinds with something in them. */
  waiting: Record<string, number>
  /** Said no to by the server, by kind. */
  refused: { kind: string; items: Refusal[] }[]
}

export function unsent(): Unsent {
  const me = useAuth.getState().user?.id ?? null
  const kinds = Object.entries(KINDS)
  return {
    waiting: Object.fromEntries(kinds.map(([k, q]) => [k, q.waiting(me)] as const).filter(([, n]) => n > 0)),
    refused: kinds.map(([kind, q]) => ({ kind, items: q.refused?.() ?? [] })).filter((g) => g.items.length > 0),
  }
}

export const sum = (counts: Record<string, number>) => Object.values(counts).reduce((a, b) => a + b, 0)
export const refusedCount = (u: Unsent) => u.refused.reduce((n, g) => n + g.items.length, 0)

const ONE: Record<string, string> = { people: 'person', 'clues & records': 'clue or record', 'searches left': 'search left' }

/** "3 waypoints, 1 photo": the kinds and how many. */
export const inWords = (counts: Record<string, number>) =>
  Object.entries(counts)
    .map(([kind, n]) => `${n} ${n === 1 ? (ONE[kind] ?? kind.replace(/s$/, '')) : kind}`)
    .join(', ')

/** Send refused work again: the incidents first, what belongs to them after. */
export async function retryRefused(kind?: string, which?: Which): Promise<void> {
  const chosen = kind ? [KINDS[kind]] : Object.values(KINDS)
  await Promise.all(chosen.map((q) => q.retry?.(which)))
}

/**
 * Older versions took a lost signal for a refusal and set the work aside for
 * good. Called when the app starts sending, so it goes out by itself.
 */
export const retryLostSignal = () => retryRefused(undefined, wasNoAnswer)

export const discardRefused = (kind: string) => KINDS[kind].discard?.()

/** Told whenever something in one of the lists changes. */
export function onUnsentChange(listener: () => void): () => void {
  const stops = [...Object.values(KINDS).map((q) => q.store.subscribe(listener)), useAuth.subscribe(listener)]
  return () => stops.forEach((stop) => stop())
}

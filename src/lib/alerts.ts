/**
 * What is news to this crew, worked out from what has arrived.
 *
 * Pure. The rows come in live on every screen (hooks/useIncidentFeeds); this
 * decides which of them the crew has to be told about, in plain words, once.
 * `known` is what this phone has already told, kept through a restart.
 *
 * An SOS, a Stand Down and an emergency message are not here: they take the
 * whole screen (components/AlarmOverlay) and cannot be muted. What comes after
 * an SOS is: the position when it arrives later, and that it was a false alarm.
 */
import {
  activeHazards,
  hazardTypeLabel,
  isFinished,
  isIncoming,
  isForAnyCrew,
  isMine,
  isStandDown,
  parsePolygon,
  type FieldAssignment,
  type FieldMessage,
  type IncidentHazard,
} from '@/lib/command'
import { incidentStatusLabel } from '@/lib/incident'
import { haversineNM } from '@/lib/geo'
import { readOrders } from '@/lib/taskOrders'
import type { TabId } from '@/lib/sections'
import type { CluePayload, Incident, SarRecord } from '@/lib/types'
import { eventPosition, positionWords, sosKeyOf, SOS_CANCEL_MESSAGE, type SosEvent } from '@/lib/sos'

export interface Alert {
  id: string
  at: string
  title: string
  body: string
  urgent: boolean
  /** Where it is answered. */
  section: TabId
}

export type Known = Record<string, string>

export interface AlertInput {
  userId: string | null
  unitId: string | null
  incidents: Incident[]
  /** The search that is open. */
  incidentId?: string | null
  /** Of the search that is open. */
  tasks: FieldAssignment[]
  messages: FieldMessage[]
  events: SosEvent[]
  records: SarRecord[]
  hazards: IncidentHazard[]
  icId: string | null
  nameOf: (userId: string) => string | null
  /** Tasks this phone took itself. */
  took?: string[]
  /** Has this person answered this SOS (it no longer covers the screen)? */
  sosAnswered: (key: string) => boolean
  /** A position in the crew's coordinate format. */
  position?: (p: { lat: number; lon: number }) => string
  nowMs: number
}

/** A message nobody read yesterday, or a clue from this morning, is in the lists, not news. */
const MESSAGE_NEWS_MS = 24 * 3_600_000
const FIND_NEWS_MS = 6 * 3_600_000

interface TaskSnap {
  mine: boolean
  /** For any crew to take. Absent when it is not. */
  open?: true
  status: string
  title: string
  notes: string
  priority: string
  spacing: number | null
  speed: number | null
  pattern: string | null
  /** The area and the track, as one short mark. */
  shape: string
}

export function collectAlerts(input: AlertInput, known: Known): { alerts: Alert[]; learned: Known } {
  const learned: Known = {}
  const alerts: Alert[] = []
  const age = (iso: string) => input.nowMs - Date.parse(iso)
  const isNew = (key: string) => known[key] === undefined && learned[key] === undefined

  for (const i of input.incidents) {
    const key = `search:${i.id}`
    const was = known[key]
    const now = JSON.stringify([i.status, i.current_ic_id ?? null])
    if (was === now) continue
    learned[key] = now
    if (was === undefined) continue
    const [status, ic] = JSON.parse(was) as [string, string | null]
    const name = i.incident_number
    if (status !== i.status && known[`own-close:${i.id}`] === undefined) {
      const over = i.status === 'closed' || i.status === 'cancelled'
      alerts.push({
        id: `${key}:${i.status}:${i.updated_at}`,
        at: i.updated_at,
        title: over ? `The search is over: ${incidentStatusLabel(i)}` : `The search is now ${incidentStatusLabel(i).toLowerCase()}`,
        body: over ? `${name}. Ask command before you leave the area.` : name,
        urgent: true,
        section: 'incident',
      })
    }
    if (ic && i.current_ic_id && ic !== i.current_ic_id && i.current_ic_id === input.userId) {
      alerts.push({
        id: `${key}:ic:${i.updated_at}`,
        at: i.updated_at,
        title: 'You are now in charge of this search',
        body: name,
        urgent: true,
        section: 'incident',
      })
    }
  }

  const open = input.incidents.find((i) => i.id === input.incidentId)
  if (open && open.lkp_lat != null && open.lkp_lng != null) {
    const key = `lkp:${open.id}`
    const at = { lat: Number(open.lkp_lat), lon: Number(open.lkp_lng) }
    const now = JSON.stringify([at.lat, at.lon])
    const was = known[key]
    if (was !== now) {
      learned[key] = now
      const [lat, lon] = was === undefined ? [at.lat, at.lon] : (JSON.parse(was) as [number, number])
      const movedNM = haversineNM(lat, lon, at.lat, at.lon)
      // Recording an LKP moves the incident's too: that is not news to the crew that did it.
      const own = input.records.some(
        (r) => r.kind === 'lkp' && r.user_id === input.userId && r.lat != null && r.lon != null &&
          haversineNM(r.lat, r.lon, at.lat, at.lon) < 0.02,
      )
      if (movedNM >= 0.02 && !own) {
        alerts.push({
          id: `${key}:${now}`,
          at: open.updated_at,
          title: 'The last known position has moved',
          body: `${movedNM.toFixed(1)} NM from where it was. Check the datum and your search pattern.`,
          urgent: true,
          section: 'datum',
        })
      }
    }
  }

  for (const m of input.messages) {
    // The same key as the report of it: a false alarm is told once.
    const key = m.client_id?.startsWith(SOS_CANCEL_MESSAGE) ? m.client_id : `message:${m.id}`
    if (m.priority === 'emergency' || isStandDown(m) || m.read_at) continue
    if (!isIncoming(m, input.userId, input.unitId) || !isNew(key) || age(m.created_at) > MESSAGE_NEWS_MS) continue
    learned[key] = '1'
    const who = m.sender_id === input.icId ? 'command' : (m.sender_id && input.nameOf(m.sender_id)) || 'the search'
    alerts.push({
      id: key,
      at: m.created_at,
      title: `${m.priority === 'urgent' ? 'Urgent message' : 'Message'} from ${who}`,
      body: m.body,
      urgent: m.priority === 'urgent',
      section: 'incident',
    })
  }

  for (const a of input.tasks) {
    const key = `task:${a.id}`
    const now = taskSnap(a, isMine(a, input.userId, input.unitId))
    const text = JSON.stringify(now)
    const was = known[key]
    if (was === text) continue
    learned[key] = text
    const told = taskNews(was ? (JSON.parse(was) as TaskSnap) : null, now)
    if (!told || (now.mine && !was?.includes('"mine":true') && input.took?.includes(a.id))) continue
    alerts.push({
      id: `${key}:${a.updated_at}:${told.title}`,
      at: a.updated_at,
      title: told.title,
      body: told.body,
      // The banner leads with what is urgent: this crew's own orders, never one anybody may take.
      urgent: now.mine || (was?.includes('"mine":true') ?? false),
      section: 'incident',
    })
  }

  for (const e of input.events) {
    if (e.user_id === input.userId) continue
    const from = input.nameOf(e.user_id) ?? 'another crew'
    const taken = e.extras?.cancels_sos
    if (typeof taken === 'string') {
      const key = `${SOS_CANCEL_MESSAGE}${taken}`
      if (!isNew(key)) continue
      learned[key] = '1'
      // Only a crew that has had the SOS needs to know that it is off.
      if (known[`sos:${taken}:${e.user_id}`] === undefined) continue
      alerts.push({
        id: key,
        at: e.recorded_at,
        title: `False alarm from ${from}: the SOS is off`,
        body: e.description?.trim() ?? '',
        urgent: true,
        section: 'incident',
      })
      continue
    }
    if (e.event_type === 'sos') {
      const sos = sosKeyOf(e)
      const had = `sos:${sos}:${e.user_id}`
      if (isNew(had)) learned[had] = '1'
      const key = `event:${e.id}`
      const position = eventPosition(e)
      if (!e.extras?.follows_sos || !position || !isNew(key)) continue
      learned[key] = '1'
      // While the alarm is still up it shows the position itself.
      if (known[had] === undefined || !input.sosAnswered(sos)) continue
      alerts.push({
        id: key,
        at: e.recorded_at,
        title: `SOS from ${from}: there is a position now`,
        body: `${positionWords(position, e.recorded_at, { position: input.position })}. It is on the chart.`,
        urgent: true,
        section: 'chart',
      })
      continue
    }
    if (e.event_type !== 'subject_found' && e.event_type !== 'clue_found') continue
    const key = `event:${e.id}`
    if (!isNew(key) || age(e.recorded_at) > FIND_NEWS_MS) continue
    learned[key] = '1'
    const found = e.event_type === 'subject_found'
    alerts.push({
      id: key,
      at: e.recorded_at,
      title: `${found ? 'Found' : 'New clue'}, reported by ${from}`,
      body: e.description?.trim() || (found ? 'No details came with it.' : ''),
      urgent: found,
      section: found ? 'incident' : 'clues',
    })
  }

  for (const r of input.records) {
    if (r.kind !== 'clue' || r.deleted_at || r.user_id === input.userId) continue
    const key = `clue:${r.id}`
    if (!isNew(key) || age(r.recorded_at) > FIND_NEWS_MS) continue
    learned[key] = '1'
    const p = r.payload as CluePayload
    alerts.push({
      id: key,
      at: r.recorded_at,
      title: `New clue from ${input.nameOf(r.user_id) ?? 'another crew'}`,
      body: p.description?.trim() || r.note.trim() || p.clue_type,
      urgent: false,
      section: 'clues',
    })
  }

  for (const h of activeHazards(input.hazards, input.nowMs)) {
    const key = `hazard:${h.id}`
    if (h.reported_by === input.userId || !isNew(key) || age(h.created_at) > FIND_NEWS_MS) continue
    learned[key] = '1'
    const from = h.reported_by === null ? null : h.reported_by === input.icId ? 'command' : (input.nameOf(h.reported_by) ?? 'another crew')
    alerts.push({
      id: key,
      at: h.created_at,
      title: `Hazard: ${h.label?.trim() || hazardTypeLabel(h.hazard_type)}`,
      body: [`Severity ${h.severity}${from ? `, reported by ${from}` : ''}. It is on the chart.`, h.description?.trim()].filter(Boolean).join(' '),
      urgent: h.severity === 'high' || h.severity === 'critical',
      section: 'chart',
    })
  }

  return { alerts, learned }
}

function taskSnap(a: FieldAssignment, mine: boolean): TaskSnap {
  const orders = readOrders(a.instructions)
  const line = orders.track ?? (orders.unreadable ? 'unreadable' : null)
  return {
    mine,
    ...(!mine && isForAnyCrew(a) ? { open: true as const } : {}),
    status: a.status,
    title: a.title?.trim() || 'Assignment',
    notes: orders.notes,
    priority: a.priority,
    spacing: a.track_spacing_m,
    speed: a.target_speed_kts,
    pattern: a.pattern_type,
    shape: mark(JSON.stringify([line, parsePolygon(a.segment_geom)])),
  }
}

/** FNV-1a: tells two outlines apart without keeping them. */
function mark(text: string): string {
  let h = 0x811c9dc5
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193)
  return (h >>> 0).toString(36)
}

const over = (status: string) => status !== 'cancelled' && isFinished(status as FieldAssignment['status'])

function taskNews(was: TaskSnap | null, now: TaskSnap): { title: string; body: string } | null {
  const fresh = { title: 'New task from command', body: now.title }
  if (now.open && !was?.mine) {
    return was?.open ? null : { title: 'A task for any crew', body: `${now.title}. Take it if you can do it.` }
  }
  if (!was?.mine) return now.mine && now.status === 'assigned' ? fresh : null
  if (!now.mine) {
    return { title: now.open ? 'Your task is now for any crew' : 'Task given to another unit', body: `${was.title}. It is no longer yours.` }
  }
  if (now.status === 'cancelled') {
    return was.status === 'cancelled' ? null : {
          title: 'Command has taken a task back',
          body: `${now.title}. ${was.status === 'assigned' ? 'Do not start it.' : 'Stop, and ask command what to do next.'}`,
        }
  }
  if (now.status === 'assigned' && (over(was.status) || was.status === 'cancelled')) return fresh
  if (over(now.status)) return null
  const what: string[] = []
  if (was.shape !== now.shape) what.push('the search area or track')
  if (was.pattern !== now.pattern) what.push('the pattern')
  if (was.spacing !== now.spacing) what.push('the spacing')
  if (was.speed !== now.speed) what.push('the speed')
  if (was.priority !== now.priority) what.push(`the priority, now ${now.priority}`)
  if (was.notes !== now.notes) what.push('the instructions')
  if (was.title !== now.title) what.push('the name')
  if (what.length === 0) return null
  return { title: 'Command has changed your task', body: `${now.title}: ${what.join(', ')}.` }
}

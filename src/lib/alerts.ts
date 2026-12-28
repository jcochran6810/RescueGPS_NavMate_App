/**
 * What is news to this crew, worked out from what has arrived.
 *
 * Pure. The rows come in live on every screen (hooks/useIncidentFeeds); this
 * decides which of them the crew has to be told about, in plain words, once.
 * `known` is what this phone has already told, kept through a restart.
 *
 * An SOS, a Stand Down and an emergency message are not here: they take the
 * whole screen (components/AlarmOverlay) and cannot be muted.
 */
import {
  isFinished,
  isIncoming,
  isMine,
  isStandDown,
  parsePolygon,
  type FieldAssignment,
  type FieldMessage,
} from '@/lib/command'
import { incidentStatusLabel } from '@/lib/incident'
import { readOrders } from '@/lib/taskOrders'
import type { TabId } from '@/lib/sections'
import type { CluePayload, Incident, SarRecord } from '@/lib/types'
import type { SosEvent } from '@/lib/sos'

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
  /** Of the search that is open. */
  tasks: FieldAssignment[]
  messages: FieldMessage[]
  events: SosEvent[]
  records: SarRecord[]
  icId: string | null
  nameOf: (userId: string) => string | null
  nowMs: number
}

/** A message nobody read yesterday, or a clue from this morning, is in the lists, not news. */
const MESSAGE_NEWS_MS = 24 * 3_600_000
const FIND_NEWS_MS = 6 * 3_600_000

interface TaskSnap {
  mine: boolean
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

  for (const m of input.messages) {
    const key = `message:${m.id}`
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
    if (!told) continue
    alerts.push({
      id: `${key}:${a.updated_at}:${told.title}`,
      at: a.updated_at,
      title: told.title,
      body: told.body,
      urgent: true,
      section: 'incident',
    })
  }

  for (const e of input.events) {
    if (e.event_type !== 'subject_found' && e.event_type !== 'clue_found') continue
    const key = `event:${e.id}`
    if (e.user_id === input.userId || !isNew(key) || age(e.recorded_at) > FIND_NEWS_MS) continue
    learned[key] = '1'
    const found = e.event_type === 'subject_found'
    alerts.push({
      id: key,
      at: e.recorded_at,
      title: `${found ? 'Found' : 'New clue'}, reported by ${input.nameOf(e.user_id) ?? 'another crew'}`,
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

  return { alerts, learned }
}

function taskSnap(a: FieldAssignment, mine: boolean): TaskSnap {
  const orders = readOrders(a.instructions)
  const line = orders.track ?? (orders.unreadable ? 'unreadable' : null)
  return {
    mine,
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
  if (!was?.mine) return now.mine && now.status === 'assigned' ? fresh : null
  if (!now.mine) return { title: 'Task given to another unit', body: `${was.title}. It is no longer yours.` }
  if (now.status === 'cancelled') {
    return was.status === 'cancelled' ? null : { title: 'Command has taken a task back', body: `${now.title}. Do not start it.` }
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

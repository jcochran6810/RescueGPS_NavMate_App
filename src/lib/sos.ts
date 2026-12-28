/**
 * SOS: what is sent, and what the screen may say about it.
 *
 * An SOS is a `field_events` row, in the shape RescueGPS's own field page
 * writes (event_type 'sos', severity 'critical'), which is what sounds the
 * alarm on every command screen. With it goes an emergency message to whoever
 * is running the search: today the database lets only some accounts read
 * `field_events`, and the person in charge may not be one of them. Its
 * client_id is `sos:<event id>`, so the two can be recognised as one alarm.
 *
 * Nothing here ever says "sent" before the database has accepted the row, and
 * nothing says a person has seen it before one has.
 */

import { openEmergencies, type FieldMessage } from '@/lib/command'

export interface SosPosition {
  lat: number
  lon: number
  /** Metres. Null: the phone did not say. */
  accuracyM: number | null
  /** When the phone had this position. */
  at: string
}

export interface SosEntry {
  /** The event's own id, and its client_id. */
  id: string
  userId: string
  incidentId: string | null
  /** The number the crew knows the search by. */
  incidentLabel: string | null
  /** The search was already over when it was sent. */
  ended?: boolean
  unitId: string | null
  /** Who is running the search, when that is not this person. */
  icId: string | null
  at: string
  position: SosPosition | null
  /** Waiting for a better position until then, ms since the epoch. */
  holdUntil: number
  sentAt: string | null
  /** Sent, but not tied to the search: the search itself is not on the server yet. */
  detached: boolean
  /** The database would not take the message to whoever runs the search. */
  messageRefused?: boolean
  /** A second row with the position went out after a first one without. */
  positionFollowed: boolean
  /** Somebody at command confirmed it. */
  confirmed: { by: string | null; at: string } | null
  cancelledAt: string | null
  /** The crew put the banner away. */
  hidden: boolean
}

/** One row waiting to be written. */
export interface SosOut {
  sosId: string
  what: 'sos' | 'position' | 'message' | 'cancel' | 'cancel-message'
  table: 'field_events' | 'field_messages'
  row: Record<string, unknown> & { client_id: string }
  tries: number
}

/** Older than this, a position is said to be old. */
export const POSITION_OLD_MS = 120_000

const clock = (iso: string) =>
  new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })

export function isOldPosition(p: SosPosition, at: string): boolean {
  return Date.parse(at) - Date.parse(p.at) > POSITION_OLD_MS
}

/**
 * "29.30500, -94.81167 (within 8 m)", with its time when it is old. On a
 * screen, pass the crew's own ways of writing it (`useFormat`); what is sent is
 * in decimal degrees and metres.
 */
export function positionWords(
  p: SosPosition | null,
  at: string,
  as: { accuracy?: (metres: number) => string; position?: (p: SosPosition) => string } = {},
): string {
  if (!p) return 'No position: this phone has no GPS fix. Ask on the radio.'
  const good = p.accuracyM != null && p.accuracyM > 0 ? (as.accuracy?.(p.accuracyM) ?? `within ${Math.round(p.accuracyM)} m`) : 'accuracy not known'
  const old = isOldPosition(p, at) ? `, from ${clock(p.at)}` : ''
  return `${as.position?.(p) ?? `${p.lat.toFixed(5)}, ${p.lon.toFixed(5)}`} (${good}${old})`
}

function eventRow(e: SosEntry, over: Record<string, unknown>, extras: Record<string, unknown>) {
  const p = e.position
  return {
    user_id: e.userId,
    asset_id: e.unitId,
    incident_id: e.incidentId,
    lat: p ? Number(p.lat.toFixed(7)) : null,
    lng: p ? Number(p.lon.toFixed(7)) : null,
    ...over,
    extras: {
      source: 'navmate',
      accuracy_m: p?.accuracyM ?? null,
      position_at: p?.at ?? null,
      ...extras,
    },
  }
}

/** The rows of one SOS, the alarm itself first. */
export function sosRows(e: SosEntry): SosOut[] {
  const out: SosOut[] = [
    {
      sosId: e.id,
      what: 'sos',
      table: 'field_events',
      tries: 0,
      row: {
        id: e.id,
        client_id: e.id,
        ...eventRow(
          e,
          {
            event_type: 'sos',
            severity: 'critical',
            description:
              'SOS: this crew needs help now.' +
              (!e.position
                ? ` ${positionWords(null, e.at)}`
                : isOldPosition(e.position, e.at)
                  ? ` The position is an old one, from ${clock(e.position.at)}.`
                  : ''),
            recorded_at: e.at,
          },
          {},
        ),
      },
    },
  ]
  if (e.incidentId && e.icId) {
    out.push({
      sosId: e.id,
      what: 'message',
      table: 'field_messages',
      tries: 0,
      row: messageRow(e, `sos:${e.id}`, 'emergency', `SOS: this crew needs help now. ${positionWords(e.position, e.at)}`, e.at),
    })
  }
  return out
}

/** A second alarm with the position, once the phone has one. */
export function sosPositionRow(e: SosEntry, id: string, at: string): SosOut {
  return {
    sosId: e.id,
    what: 'position',
    table: 'field_events',
    tries: 0,
    row: {
      id,
      client_id: id,
      ...eventRow(
        e,
        {
          event_type: 'sos',
          severity: 'critical',
          description: `SOS from ${clock(e.at)}: this is where the crew is now.`,
          recorded_at: at,
        },
        { follows_sos: e.id },
      ),
    },
  }
}

/** A false alarm is taken back with a second report. The first one is never deleted. */
export function sosCancelRows(e: SosEntry, id: string, at: string): SosOut[] {
  const words = `False alarm: the SOS from ${clock(e.at)} is cancelled by the crew that sent it.`
  const out: SosOut[] = [
    {
      sosId: e.id,
      what: 'cancel',
      table: 'field_events',
      tries: 0,
      row: {
        id,
        client_id: id,
        ...eventRow(
          e,
          { event_type: 'status_update', severity: 'warning', description: words, recorded_at: at },
          { cancels_sos: e.id },
        ),
      },
    },
  ]
  if (e.incidentId && e.icId) {
    out.push({
      sosId: e.id,
      what: 'cancel-message',
      table: 'field_messages',
      tries: 0,
      row: messageRow(e, `sos-cancel:${e.id}`, 'urgent', words, at),
    })
  }
  return out
}

function messageRow(e: SosEntry, clientId: string, priority: 'emergency' | 'urgent', body: string, at: string) {
  return {
    client_id: clientId,
    incident_id: e.incidentId,
    sender_id: e.userId,
    recipient_id: e.icId,
    recipient_asset_id: null,
    body,
    priority,
    created_at: at,
  }
}

export interface SosStatus {
  tone: 'alert' | 'wait' | 'good'
  title: string
  detail: string
}

/** The server ended the sign-in: it takes nothing from this phone until there is a new one. */
const SIGN_IN_FIRST = 'You are signed out, so this phone cannot send it. It goes out when you sign in, at the top of the page.'

/** What the crew is told, in one line and one sentence. */
export function sosStatus(e: SosEntry, outbox: SosOut[], signedOut = false): SosStatus {
  if (e.cancelledAt) {
    return outbox.some((o) => o.sosId === e.id && o.what === 'cancel')
      ? { tone: 'alert', title: 'False alarm not sent yet', detail: `Tell command on the radio. ${signedOut ? SIGN_IN_FIRST : 'This phone keeps trying.'}` }
      : { tone: 'good', title: 'SOS cancelled', detail: 'Command has the message that it was a false alarm. Tell them on the radio as well.' }
  }
  if (!e.sentAt) {
    return {
      tone: 'alert',
      title: 'Not sent yet: call on channel 16 or 911',
      detail: signedOut ? SIGN_IN_FIRST : 'This phone keeps trying to send your SOS. Keep the app open.',
    }
  }
  if (e.confirmed) {
    return {
      tone: 'good',
      title: e.confirmed.by ? 'Command has confirmed your SOS' : 'Command has seen your SOS',
      detail: `${[e.confirmed.by, clock(e.confirmed.at)].filter(Boolean).join(', ')}. Stay on the radio.`,
    }
  }
  // No search, a search only this phone knows, one that is over, or one this
  // person is running alone: the database has it, but there is nobody it is
  // sure to reach. The same when the message to the person in charge has not
  // got through: they may not be able to read the alarm itself.
  const why =
    !e.incidentId || e.detached ? 'It is not tied to a search'
      : e.ended ? 'This search is over'
        : !e.icId ? 'Nobody else is running this search'
          : e.messageRefused ? 'The message to the person in charge was refused'
            : outbox.some((o) => o.sosId === e.id && o.what === 'message')
              ? 'The message to the person in charge has not got through yet'
              : null
  if (why) {
    return {
      tone: 'alert',
      title: `Sent ${clock(e.sentAt)}, but it may be that nobody sees it`,
      detail: `${why}. Call on channel 16 or 911.`,
    }
  }
  return {
    tone: 'wait',
    title: `Sent, command has it (${clock(e.sentAt)})`,
    detail: 'Nobody has confirmed it yet. Keep calling on channel 16.',
  }
}

/* ---------------------------------------------------- other crews' SOS */

/** The columns of a `field_events` row this app reads. */
export interface SosEvent {
  id: string
  client_id: string | null
  user_id: string
  asset_id: string | null
  incident_id: string | null
  event_type: string
  description: string | null
  lat: number | string | null
  lng: number | string | null
  extras: Record<string, unknown> | null
  recorded_at: string
}

export interface CrewSos {
  /** One alarm: a later row with the position belongs to the first. */
  key: string
  userId: string
  at: string
  words: string
  position: SosPosition | null
}

/** An SOS from longer ago than this does not take over the screen of a crew that has just joined. */
export const CREW_SOS_MS = 24 * 3600_000

/** Which SOS a report belongs to: a later position names the first one. */
export const sosKeyOf = (e: SosEvent) => {
  const first = e.extras?.follows_sos
  return typeof first === 'string' ? first : (e.client_id ?? e.id)
}

export function eventPosition(e: SosEvent): SosPosition | null {
  if (e.lat == null || e.lng == null) return null
  const lat = Number(e.lat)
  const lon = Number(e.lng)
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null
  const acc = e.extras?.accuracy_m
  const at = e.extras?.position_at
  return {
    lat,
    lon,
    accuracyM: typeof acc === 'number' && Number.isFinite(acc) ? acc : null,
    at: typeof at === 'string' ? at : e.recorded_at,
  }
}

/** A phone can be shared: what one person has put away still stands for the next. */
export const seenKey = (userId: string | null, key: string) => `${userId ?? ''}:${key}`

/** The message that goes with an SOS, and the one that takes it back, name the SOS in their client_id. */
const SOS_MESSAGE = 'sos:'
export const SOS_CANCEL_MESSAGE = 'sos-cancel:'

export const isSosMessage = (m: Pick<FieldMessage, 'client_id'>) => m.client_id?.startsWith(SOS_MESSAGE) ?? false

/** `<who sent it>:<which SOS>` of every SOS taken back. Only the one who sent it can take it back. */
function takenBack(events: SosEvent[], messages: FieldMessage[]): Set<string> {
  const out = new Set<string>()
  for (const e of events) {
    if (typeof e.extras?.cancels_sos === 'string') out.add(`${e.user_id}:${e.extras.cancels_sos}`)
  }
  for (const m of messages) {
    if (m.client_id?.startsWith(SOS_CANCEL_MESSAGE)) out.add(`${m.sender_id}:${m.client_id.slice(SOS_CANCEL_MESSAGE.length)}`)
  }
  return out
}

/** The SOS this person has answered: here, or by reading the message that went with it. */
export function answeredSos(
  seen: Record<string, string>,
  messages: FieldMessage[],
  userId: string | null,
): (key: string) => boolean {
  const read = new Set(
    messages.filter((m) => m.read_at && isSosMessage(m)).map((m) => m.client_id!.slice(SOS_MESSAGE.length)),
  )
  return (key) => read.has(key) || seen[seenKey(userId, key)] !== undefined
}

/** Other crews' SOS of the last day that were not taken back, oldest first. */
export function crewSos(
  events: SosEvent[],
  messages: FieldMessage[],
  userId: string | null,
  nowMs: number,
): CrewSos[] {
  const back = takenBack(events, messages)
  const byKey = new Map<string, CrewSos>()
  const inOrder = [...events]
    .filter((e) => e.event_type === 'sos' && e.user_id !== userId)
    .sort((a, b) => Date.parse(a.recorded_at) - Date.parse(b.recorded_at))
  for (const e of inOrder) {
    let key = sosKeyOf(e)
    // A position for somebody else's SOS is an SOS of its own.
    if (byKey.has(key) && byKey.get(key)?.userId !== e.user_id) key = e.client_id ?? e.id
    if (back.has(`${e.user_id}:${key}`) || nowMs - Date.parse(e.recorded_at) > CREW_SOS_MS) continue
    const known = byKey.get(key)
    if (!known) {
      byKey.set(key, { key, userId: e.user_id, at: e.recorded_at, words: e.description ?? '', position: eventPosition(e) })
    } else {
      known.position = eventPosition(e) ?? known.position
    }
  }
  return [...byKey.values()]
}

export interface Alarms {
  /** Other crews' SOS. */
  sos: CrewSos[]
  /** Stand Downs and emergency messages, oldest first. */
  orders: FieldMessage[]
  /** Messages of an SOS this person has already answered: read, without another alarm. */
  answered: FieldMessage[]
}

/**
 * What takes over the screen. An SOS comes as a report and as a message, in
 * either order and sometimes only one of them: it is one alarm, answered once.
 */
export function openAlarms(input: {
  events: SosEvent[]
  messages: FieldMessage[]
  seen: Record<string, string>
  userId: string | null
  unitId: string | null
  nowMs: number
}): Alarms {
  const { events, messages, seen, userId, nowMs } = input
  const isAnswered = answeredSos(seen, messages, userId)
  const back = takenBack(events, messages)
  const sos = crewSos(events, messages, userId, nowMs).filter((s) => !isAnswered(s.key))
  const orders: FieldMessage[] = []
  const answered: FieldMessage[] = []
  for (const m of openEmergencies(messages, userId, input.unitId)) {
    const key = isSosMessage(m) ? m.client_id!.slice(SOS_MESSAGE.length) : null
    if (key && isAnswered(key)) answered.push(m)
    else if (key && (back.has(`${m.sender_id}:${key}`) || sos.some((s) => s.key === key))) continue
    // As for an SOS: a crew that joins on the third day is not taken through
    // every emergency since the first. They stay unread in the list.
    else if (nowMs - Date.parse(m.created_at) <= CREW_SOS_MS) orders.push(m)
  }
  return { sos, orders, answered }
}

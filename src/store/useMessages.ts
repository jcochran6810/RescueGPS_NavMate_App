import { setAsideFor, takeUnsent, prependFrom, mapOf } from '@/lib/accountStash'
import { create } from 'zustand'
import { persist, createJSONStorage } from 'zustand/middleware'
import { phoneStorage } from '@/lib/phoneStorage'
import { supabase, errorMessage } from '@/lib/supabase'
import { currentUserId, signedInId } from '@/lib/currentUser'
import { newId } from '@/lib/newId'
import { briefly } from '@/lib/opQueue'
import { isRefusal, refusalReason } from '@/lib/retry'
import { isTableMissing } from '@/lib/dbMissing'
import {
  isIncoming,
  messageAudience,
  messageRecipient,
  replyFields,
  type FieldMessage,
  type MessagePriority,
  type MessageTarget,
} from '@/lib/command'
import { isUnsentIncident, useIncidents } from '@/store/useIncidents'

/**
 * Messages between command and the field (`field_messages`, contract N6).
 *
 * Three queues ride here, each for its own reason:
 *
 * - **Outgoing messages** carry a `client_id` made on the phone and are sent
 *   as an insert that does nothing on a repeated `client_id`, so a message
 *   whose answer was lost in a dead zone is never delivered twice.
 * - **Receipts** — `delivered_at` when a message reaches this phone,
 *   `read_at` when the crew opens it. Queued too: a crew reading an order
 *   with no signal has still read it, and command wants to know when. The
 *   write is conditional on the column being empty, so the first time wins
 *   and a replay never moves it. A message to one person has them on the
 *   message itself. A message to everybody has one row per reader instead
 *   (`field_message_reads`): the database lets nobody write on the message,
 *   and says so by reporting success with nothing changed.
 * - **Seen**: what this person has had and read on this phone, whatever the
 *   server says. An emergency covers the whole screen until it is
 *   acknowledged, so an acknowledgement must hold even where the server
 *   cannot store it.
 * - The **inbox** itself is cached per incident, so the last orders are still
 *   on screen after the signal goes.
 */

interface Receipt {
  id: string
  field: 'delivered_at' | 'read_at'
  at: string
  /** Who the message was to: decides where the receipt is written. */
  to?: 'me' | 'unit' | 'all'
  attempts?: number
}

/** When this person first had, and first read, one message on this phone. */
export interface Seen {
  delivered_at?: string
  read_at?: string
}

/** Far more than a search sends; the oldest go first. */
const SEEN_KEPT = 1000

interface Outgoing {
  message: FieldMessage
  attempts?: number
}

interface FailedSend {
  message: FieldMessage
  reason: string
}

/** A receipt the server refused: command does not know this was received or read. */
interface FailedReceipt {
  receipt: Receipt
  reason: string
}

const MAX_ATTEMPTS = 3

interface MessageState {
  byIncident: Record<string, FieldMessage[]>
  outbox: Outgoing[]
  receipts: Receipt[]
  failed: FailedSend[]
  failedReceipts: FailedReceipt[]
  seen: Record<string, Seen>
  /**
   * `field_message_reads` is not in this database yet: an acknowledgement
   * stays on the phone. Asked again each time the app starts.
   */
  noReadsTable: boolean
  syncing: boolean
  ownerId: string | null

  load: (incidentId: string) => Promise<void>
  flush: () => Promise<void>
  subscribe: (incidentId: string) => () => void
  /**
   * Send a message. A reply goes back to its sender in the same thread;
   * anything else to the incident commander (the default) or to everyone on
   * the search — see `messageRecipient`.
   */
  send: (
    incidentId: string,
    body: string,
    priority?: MessagePriority,
    replyTo?: FieldMessage | null,
    to?: MessageTarget,
  ) => Promise<boolean>
  /** Mark messages addressed to this crew as delivered (on receipt). */
  markDelivered: (incidentId: string, userId: string | null, unitId: string | null) => void
  markRead: (m: FieldMessage) => void
  retryFailed: (which?: (reason: string) => boolean) => Promise<void>
  discardFailed: () => void
  clearLocal: () => void
}

const online = () => typeof navigator === 'undefined' || navigator.onLine

/** Receipts noted as this person's own, first time kept, oldest dropped. */
function withSeen(seen: Record<string, Seen>, receipts: Receipt[]): Record<string, Seen> {
  const next = { ...seen }
  for (const r of receipts) next[r.id] = { [r.field]: r.at, ...next[r.id] }
  const ids = Object.keys(next)
  for (const id of ids.slice(0, Math.max(0, ids.length - SEEN_KEPT))) delete next[id]
  return next
}

/** Write one receipt where it belongs. Null when it is in (or has nowhere to go). */
async function sendReceipt(r: Receipt, userId: string): Promise<{ error: unknown; status?: number } | null> {
  if (r.to !== 'all') {
    // 0 rows here means somebody in the unit read it first, or the database
    // refused: neither is worth asking again, and `seen` holds either way.
    const { error, status } = await supabase
      .from('field_messages')
      .update({ [r.field]: r.at })
      .eq('id', r.id)
      .is(r.field, null)
    if (error) return { error, status }
  }
  if ((r.to === 'all' || r.to === 'unit') && !useMessages.getState().noReadsTable) {
    const { error, status } = await supabase
      .from('field_message_reads')
      .upsert({ message_id: r.id, user_id: userId, [r.field]: r.at }, { onConflict: 'message_id,user_id' })
    if (isTableMissing(error)) useMessages.setState({ noReadsTable: true })
    else if (error) return { error, status }
  }
  return null
}

/** What this person has read on another phone, or before this one was set up. */
async function loadOwnReads(incidentId: string, userId: string): Promise<void> {
  const { noReadsTable, ownerId } = useMessages.getState()
  if (noReadsTable || ownerId !== userId) return
  const { data, error } = await supabase
    .from('field_message_reads')
    .select('message_id, delivered_at, read_at')
    .eq('incident_id', incidentId)
    .eq('user_id', userId)
    .limit(SEEN_KEPT)
  if (error) {
    if (isTableMissing(error)) useMessages.setState({ noReadsTable: true })
    else console.warn('read receipts load failed', errorMessage(error))
    return
  }
  const seen = { ...useMessages.getState().seen }
  for (const r of (data ?? []) as { message_id: string; delivered_at: string | null; read_at: string | null }[]) {
    seen[r.message_id] = {
      ...(r.delivered_at ? { delivered_at: r.delivered_at } : {}),
      ...(r.read_at ? { read_at: r.read_at } : {}),
      ...seen[r.message_id],
    }
  }
  useMessages.setState({ seen })
}

/** A message this phone made that the server has not given an id yet. */
export const LOCAL_PREFIX = 'local:'

/** The server row for a message the outbox already has, matched on client_id. */
function mergeMessage(list: FieldMessage[], row: FieldMessage): FieldMessage[] {
  const i = list.findIndex(
    (m) => m.id === row.id || (row.client_id != null && m.client_id === row.client_id),
  )
  if (i < 0) return [row, ...list]
  const next = [...list]
  // Receipts only ever go from empty to set; never let a stale copy unset one.
  next[i] = {
    ...row,
    delivered_at: row.delivered_at ?? list[i].delivered_at,
    read_at: row.read_at ?? list[i].read_at,
  }
  return next
}

/**
 * What the screen shows for one incident: the cached inbox, anything still
 * waiting to go, and what this person has already had and read, over the top.
 */
export function visibleMessages(
  cached: FieldMessage[],
  outbox: Outgoing[],
  receipts: Receipt[],
  incidentId: string,
  seen: Record<string, Seen> = {},
): FieldMessage[] {
  let list = cached
  for (const o of outbox) {
    if (o.message.incident_id !== incidentId) continue
    if (!list.some((m) => m.client_id === o.message.client_id)) {
      list = [o.message, ...list]
    }
  }
  const known = new Map<string, Seen>(Object.entries(seen))
  for (const r of receipts) {
    known.set(r.id, { ...known.get(r.id), [r.field]: known.get(r.id)?.[r.field] ?? r.at })
  }
  return list.map((m) => {
    const mine = known.get(m.id)
    // On a message to a unit, read_at says that somebody on the unit read it.
    // An emergency is for each of them to answer, so there only mine counts.
    const theirs = m.priority === 'emergency' && !!m.recipient_asset_id && !m.recipient_id
    const read_at = (theirs ? null : m.read_at) ?? mine?.read_at ?? null
    const delivered_at = m.delivered_at ?? mine?.delivered_at ?? null
    return read_at === m.read_at && delivered_at === m.delivered_at ? m : { ...m, read_at, delivered_at }
  })
}

export const useMessages = create<MessageState>()(
  persist(
    (set, get) => ({
      byIncident: {},
      outbox: [],
      receipts: [],
      failed: [],
      failedReceipts: [],
      seen: {},
      noReadsTable: false,
      syncing: false,
      ownerId: null,

      load: async (incidentId) => {
        const uid = await currentUserId()
        if (uid && get().ownerId && get().ownerId !== uid) {
          // Another account: its unsent work is set aside under it, not lost.
          if (!setAsideFor('messages', get().ownerId, { outbox: get().outbox, receipts: get().receipts, failed: get().failed, failedReceipts: get().failedReceipts, seen: get().seen })) return
          get().clearLocal()
        }
        if (uid) {
          const back = takeUnsent('messages', uid)
          if (back) set({ ownerId: uid, outbox: prependFrom(back, 'outbox', get().outbox), receipts: prependFrom(back, 'receipts', get().receipts), failed: prependFrom(back, 'failed', get().failed), failedReceipts: prependFrom(back, 'failedReceipts', get().failedReceipts), seen: { ...mapOf<Seen>(back, 'seen'), ...get().seen } })
        }
        if (uid) set({ ownerId: uid })
        if (!online()) return
        await get().flush()
        if (!(await signedInId())) return
        // RLS returns only what this crew may read: to them, to their unit,
        // or to the whole incident — plus what they sent.
        const { data, error } = await supabase
          .from('field_messages')
          .select('*')
          .eq('incident_id', incidentId)
          .order('created_at', { ascending: false })
          .limit(200)
        if (error) {
          console.warn('messages load failed', errorMessage(error))
          return
        }
        let list = get().byIncident[incidentId] ?? []
        for (const row of (data ?? []) as FieldMessage[]) list = mergeMessage(list, row)
        set({ byIncident: { ...get().byIncident, [incidentId]: list } })
        if (uid) await loadOwnReads(incidentId, uid)
      },

      flush: () => {
        if (!online()) return Promise.resolve()
        // One pass at a time. Something added while one is running goes in
        // the next one straight after it, not 20 seconds later.
        if (running) {
          again = true
          return running
        }
        running = (async () => {
          do {
            again = false
            await sendQueue()
          } while (again)
        })().finally(() => {
          running = null
        })
        return running
      },

      subscribe: (incidentId) => {
        const channel = supabase
          .channel(`navmate-messages-${incidentId}`)
          .on(
            'postgres_changes',
            {
              event: '*',
              schema: 'public',
              table: 'field_messages',
              filter: `incident_id=eq.${incidentId}`,
            },
            (payload) => {
              if (payload.eventType === 'DELETE') return
              const row = payload.new as FieldMessage
              if (!row?.id) return
              const list = mergeMessage(get().byIncident[incidentId] ?? [], row)
              set({
                byIncident: { ...get().byIncident, [incidentId]: list },
                // The server copy of a message this phone sent: done with it.
                outbox: row.client_id
                  ? get().outbox.filter((o) => o.message.client_id !== row.client_id)
                  : get().outbox,
              })
            },
          )
          .subscribe((status) => {
            if (status === 'SUBSCRIBED') void get().load(incidentId)
          })
        return () => void supabase.removeChannel(channel)
      },

      send: async (incidentId, body, priority = 'normal', replyTo = null, to = 'command') => {
        const text = body.trim()
        if (!text) return false
        const uid = await currentUserId()
        if (!uid) return false
        const ic =
          useIncidents.getState().visible().find((i) => i.id === incidentId)?.current_ic_id ?? null
        const clientId = newId()
        const thread = replyTo && !replyTo.id.startsWith(LOCAL_PREFIX)
          ? replyFields(replyTo)
          : { in_reply_to: null, thread_id: null }
        const message: FieldMessage = {
          id: `${LOCAL_PREFIX}${clientId}`,
          client_id: clientId,
          incident_id: incidentId,
          sender_id: uid,
          // A reply goes to whoever sent the original; a new message to the
          // incident commander or to everyone (`messageRecipient`).
          recipient_id: messageRecipient({ replyTo, to, icId: ic, userId: uid }),
          recipient_asset_id: null,
          body: text,
          priority,
          thread_id: thread.thread_id,
          in_reply_to: thread.in_reply_to,
          delivered_at: null,
          read_at: null,
          created_at: new Date().toISOString(),
        }
        set({ ownerId: uid, outbox: [...get().outbox, { message }] })
        await briefly(get().flush())
        return true
      },

      markDelivered: (incidentId, userId, unitId) => {
        const list = visibleMessages(
          get().byIncident[incidentId] ?? [],
          [],
          get().receipts,
          incidentId,
          get().seen,
        )
        const at = new Date().toISOString()
        const fresh: Receipt[] = list
          .filter(
            (m) =>
              !m.delivered_at &&
              !m.id.startsWith(LOCAL_PREFIX) &&
              isIncoming(m, userId, unitId),
          )
          .map((m) => ({
            id: m.id, field: 'delivered_at', at, to: messageAudience(m, userId, unitId) ?? 'me',
          }))
        if (fresh.length === 0) return
        set({ receipts: [...get().receipts, ...fresh], seen: withSeen(get().seen, fresh) })
        void get().flush()
      },

      markRead: (m) => {
        if (m.read_at || m.id.startsWith(LOCAL_PREFIX)) return
        if (get().receipts.some((r) => r.id === m.id && r.field === 'read_at')) return
        const at = new Date().toISOString()
        const to = m.recipient_id ? 'me' : m.recipient_asset_id ? 'unit' : 'all'
        const add: Receipt[] = [{ id: m.id, field: 'read_at', at, to }]
        // Read implies delivered; never leave a message read but undelivered.
        if (!m.delivered_at) add.unshift({ id: m.id, field: 'delivered_at', at, to })
        set({ receipts: [...get().receipts, ...add], seen: withSeen(get().seen, add) })
        void get().flush()
      },

      retryFailed: async (which = () => true) => {
        const { failed, failedReceipts, outbox, receipts } = get()
        const send = failed.filter((f) => which(f.reason))
        const tell = failedReceipts.filter((f) => which(f.reason))
        if (send.length + tell.length === 0) return
        set({
          failed: failed.filter((f) => !send.includes(f)),
          failedReceipts: failedReceipts.filter((f) => !tell.includes(f)),
          // In front: they are older than what waits there.
          outbox: [...send.map(({ message }) => ({ message })), ...outbox],
          receipts: [...tell.map((f) => ({ ...f.receipt, attempts: 0 })), ...receipts],
        })
        await get().flush()
      },

      discardFailed: () => set({ failed: [], failedReceipts: [] }),

      clearLocal: () =>
        set({ byIncident: {}, outbox: [], receipts: [], failed: [], failedReceipts: [], seen: {}, ownerId: null }),
    }),
    {
      name: 'navmate.messages.v1',
      storage: createJSONStorage(() => phoneStorage),
      partialize: (s) => ({
        byIncident: s.byIncident,
        outbox: s.outbox,
        receipts: s.receipts,
        failed: s.failed,
        failedReceipts: s.failedReceipts,
        seen: s.seen,
        ownerId: s.ownerId,
      }),
    },
  ),
)

let running: Promise<void> | null = null
let again = false

/** One pass over the outbox, then the receipts. */
async function sendQueue(): Promise<void> {
  const { getState: get, setState: set } = useMessages
  if (get().outbox.length === 0 && get().receipts.length === 0) return
  try {
    set({ syncing: true })
    const uid = await signedInId()
    const owner = get().ownerId
    if (!uid || (owner !== null && owner !== uid)) return

    // Outgoing, in order.
    const out = get().outbox
    const attempted = new Map<string | null, number>()
    const failedNow: FailedSend[] = []
    const sent: FieldMessage[] = []
    for (let i = 0; i < out.length; i++) {
      const { message, attempts } = out[i]
      if (isUnsentIncident(message.incident_id)) continue
      const {
        client_id, incident_id, sender_id, recipient_id, recipient_asset_id,
        body, priority, thread_id, in_reply_to, created_at,
      } = message
      const { error, status } = await supabase
        .from('field_messages')
        .upsert(
          {
            client_id, incident_id, sender_id, recipient_id,
            recipient_asset_id, body, priority, thread_id, in_reply_to,
            created_at,
          },
          { onConflict: 'client_id', ignoreDuplicates: true },
        )
      if (!error) {
        sent.push(message)
        continue
      }
      if (isRefusal(error, status)) {
        const n = (attempts ?? 0) + 1
        if (n >= MAX_ATTEMPTS) {
          failedNow.push({ message, reason: refusalReason(error) })
          continue
        }
        attempted.set(client_id, n)
      }
      break
    }
    // Sent messages leave the outbox, so they land in the cache — still
    // under their local id until the server's copy replaces them.
    const byIncident = { ...get().byIncident }
    for (const m of sent) {
      const list = byIncident[m.incident_id] ?? []
      // The server's copy may already be here, over Realtime; it wins.
      if (!list.some((x) => x.client_id === m.client_id)) {
        byIncident[m.incident_id] = [m, ...list]
      }
    }
    // By id, never by position: the live copy of a sent message takes it
    // out of the outbox while this pass is still running, and counting
    // places would then drop one written in the meantime.
    const done = new Set([...sent, ...failedNow.map((f) => f.message)].map((m) => m.client_id))
    set({
      byIncident,
      outbox: get()
        .outbox.filter((o) => !done.has(o.message.client_id))
        .map((o) =>
          attempted.has(o.message.client_id)
            ? { ...o, attempts: attempted.get(o.message.client_id) }
            : o,
        ),
      failed: [...get().failed, ...failedNow],
    })

    // Receipts. Independent of each other, so one refused does not
    // hold up the rest.
    for (const r of get().receipts) {
      const answer = await sendReceipt(r, uid)
      // By the receipt itself, never by position: more are added meanwhile.
      const change = (next: Receipt[]) =>
        set({ receipts: get().receipts.flatMap((x) => (x === r ? next : [x])) })
      if (!answer) {
        change([])
        continue
      }
      if (!isRefusal(answer.error, answer.status)) return
      const n = (r.attempts ?? 0) + 1
      if (n < MAX_ATTEMPTS) change([{ ...r, attempts: n }])
      else {
        change([])
        set({ failedReceipts: [...get().failedReceipts, { receipt: r, reason: refusalReason(answer.error) }] })
      }
    }
  } finally {
    set({ syncing: false })
  }
}

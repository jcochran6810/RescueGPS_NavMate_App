/**
 * Sending a queue of writes: waypoints, field records, incidents and boats
 * keep the same kind of queue, and this is the one place that empties it.
 *
 *   - The queue is read again before every write and an accepted one is taken
 *     out by itself, never by counting places. Counting lost whatever was
 *     recorded or put back in front while a slow write was on its way.
 *   - No answer (no signal, a server that is down): everything stays queued.
 *   - A refusal is tried MAX_ATTEMPTS times and then set aside in `failed`,
 *     with the reason, where the crew sees it (components/NotAccepted).
 *   - Writes to one row keep their order: what follows a row the server never
 *     got is set aside, or waits, with it.
 */
import { believed, isRefusal, refusalReason, Refused } from '@/lib/retry'

export const MAX_ATTEMPTS = 3

export interface QueueOp {
  /** Only these three matter to the order of writes to one row. */
  kind?: 'create' | 'update' | 'delete'
  patch?: object
  /** Times the server has said no to this one. */
  attempts?: number
}

export interface FailedOp<Op> {
  op: Op
  reason: string
  failedAt: string
}

export interface QueueState<Op> {
  pending: Op[]
  failed: FailedOp<Op>[]
  syncing: boolean
  ownerId: string | null
}

/** What a sent write came back with (supabase-js gives all of it). */
export interface SentAnswer<Op = unknown> {
  error: unknown
  status?: number
  /** Work of more than one write, of which a part is in: what is left to send. */
  left?: Op
  /** The row as the server has it now, when the write asked for it back. */
  row?: Record<string, unknown>
}

/**
 * Nothing is wrong with what was sent, but it cannot go yet (the crew is not
 * on that search). It is kept for as long as that takes, never set aside, and
 * the rest of the queue goes on.
 */
export class NotYet extends Error {
  override name = 'NotYet'
}

const online = () => typeof navigator === 'undefined' || navigator.onLine

interface Drain<Op extends QueueOp> {
  /** The queue's own name. */
  name: string
  get: () => QueueState<Op>
  set: (next: Partial<QueueState<Op>>) => void
  /** Who the server takes this phone for (lib/currentUser). */
  signedInId: () => Promise<string | null>
  /** The id of the row a write is about. */
  row: (op: Op) => string
  /** True while something this write needs is itself not on the server yet. */
  waits?: (op: Op) => boolean
  send: (op: Op) => PromiseLike<SentAnswer<Op>>
  /** The server has it: keep it on screen. Called before it leaves the queue. */
  landed: (op: Op, answer: SentAnswer<Op>) => void
}

/** Queues that were asked for again while they were being sent. */
const askedAgain = new Set<string>()

/** Send what can be sent, in order. True when something landed. */
export async function drain<Op extends QueueOp>(q: Drain<Op>): Promise<boolean> {
  if (q.get().pending.length === 0 || !online()) return false
  if (q.get().syncing) {
    // Something recorded while a slow write is on its way goes straight after it.
    askedAgain.add(q.name)
    return false
  }
  /** What this pass is about. */
  const now = new Set(q.get().pending)
  let landed = false
  try {
    q.set({ syncing: true })
    // Never under another account: refused at best, credited to the wrong
    // crew member at worst. The queue waits for its owner to sign in.
    const owner = q.get().ownerId
    const uid = await q.signedInId()
    if (!uid || (owner !== null && owner !== uid)) return false

    /** Rows with a write that waits: whatever follows it on that row waits too. */
    const held = new Set<string>()
    const next = () => {
      for (const op of q.get().pending) {
        const row = q.row(op)
        if (held.has(row) || !(now.has(op) || askedAgain.has(q.name))) continue
        const lost = op.kind !== 'create' && q.get().failed.some((f) => f.op.kind === 'create' && q.row(f.op) === row)
        if (!lost && !q.waits?.(op)) return op
        held.add(row)
      }
      return null
    }

    for (let op = next(); op; op = next()) {
      const sending = op
      let answer: SentAnswer<Op>
      try {
        answer = await believed(() => q.send(sending), async () => (await q.signedInId()) === uid)
      } catch (error) {
        answer = { error }
      }
      const { pending, failed } = q.get()
      // The account changed hands, or the crew threw it away, in the meantime.
      if (q.get().ownerId !== owner || !pending.includes(sending)) return landed

      if (!answer.error) {
        landed = true
        q.landed(sending, answer)
        q.set({
          pending: q.get().pending.filter((x) => x !== sending),
          failed: withoutOutdated(q.get().failed, sending, q.row),
        })
        continue
      }
      const left = answer.left ?? sending
      const keep = (as: Op) => q.set({ pending: pending.map((x) => (x === sending ? as : x)) })
      if (answer.error instanceof NotYet) {
        keep(left)
        held.add(q.row(sending))
        continue
      }
      if (!isRefusal(answer.error, answer.status)) {
        console.warn(`${q.name}: no answer from the server, keeping it queued`)
        if (left !== sending) keep(left)
        break
      }
      const attempts = answer.error instanceof Refused ? MAX_ATTEMPTS : (sending.attempts ?? 0) + 1
      if (attempts < MAX_ATTEMPTS) {
        keep({ ...left, attempts })
        break
      }
      const reason = refusalReason(answer.error)
      const failedAt = new Date().toISOString()
      const row = q.row(sending)
      const aside = pending.filter((x) => x === sending || (sending.kind === 'create' && q.row(x) === row))
      q.set({
        pending: pending.filter((x) => !aside.includes(x)),
        failed: [...failed, ...aside.map((x) => ({ op: x === sending ? left : x, reason, failedAt }))],
      })
    }
  } finally {
    askedAgain.delete(q.name)
    q.set({ syncing: false })
  }
  return landed
}

/** A later change to the same field has landed: the refused earlier one must not come back over it. */
function withoutOutdated<Op extends QueueOp>(failed: FailedOp<Op>[], done: Op, row: (op: Op) => string): FailedOp<Op>[] {
  const patch = done.patch
  if (!patch || !failed.some((f) => f.op.patch && row(f.op) === row(done))) return failed
  return failed.flatMap((f) => {
    if (!f.op.patch || row(f.op) !== row(done)) return [f]
    const left = Object.fromEntries(Object.entries(f.op.patch).filter(([k]) => !(k in patch)))
    return Object.keys(left).length > 0 ? [{ ...f, op: { ...f.op, patch: left } }] : []
  })
}

/** The refused writes back in the queue, in front: they are older than what waits there. */
export function putBack<Op extends QueueOp>(
  state: Pick<QueueState<Op>, 'pending' | 'failed'>,
  which: (reason: string) => boolean = () => true,
): Pick<QueueState<Op>, 'pending' | 'failed'> | null {
  const back = state.failed.filter((f) => which(f.reason))
  if (back.length === 0) return null
  return {
    failed: state.failed.filter((f) => !back.includes(f)),
    pending: [...back.map((f) => ({ ...f.op, attempts: 0 })), ...state.pending],
  }
}

/** The refused writes thrown away, with what waits for a row that now never comes. */
export function thrownAway<Op extends QueueOp>(
  state: Pick<QueueState<Op>, 'pending' | 'failed'>,
  row: (op: Op) => string,
): Pick<QueueState<Op>, 'pending' | 'failed'> {
  const never = new Set(state.failed.filter((f) => f.op.kind === 'create').map((f) => row(f.op)))
  return { failed: [], pending: state.pending.filter((op) => !never.has(row(op))) }
}

/** The wait for the server after something was saved here: saving must not look stuck on a weak signal. */
export async function briefly(work: Promise<unknown>, ms = 2_500): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined
  await Promise.race([work, new Promise((r) => (timer = setTimeout(r, ms)))])
  clearTimeout(timer)
}

import { setAsideFor, takeUnsent, prependFrom } from '@/lib/accountStash'
import { create } from 'zustand'
import { persist, createJSONStorage } from 'zustand/middleware'
import { phoneStorage } from '@/lib/phoneStorage'
import { supabase, errorMessage, PHOTO_BUCKET } from '@/lib/supabase'
import { briefly, drain, putBack, thrownAway, type FailedOp as QueuedFailure } from '@/lib/opQueue'
import { currentUserId, signedInId } from '@/lib/currentUser'
import { newId } from '@/lib/newId'
import { changedNothing, isIncidentGone } from '@/lib/retry'
import { isUnsentIncident, sendToSearch } from '@/store/useIncidents'
import type { LkpPayload, NewSarRecord, SarRecord } from '@/lib/types'
import { stashPhotos } from '@/lib/photoStash'

/**
 * SAR datum records, offline-first.
 *
 * Same discipline as the waypoint store, for the same reason: the unit
 * collecting an LKP or retrieving a drift marker is very often out of
 * coverage, and capture must always succeed locally with sync waiting its
 * turn. The queue carries the same three safeguards the waypoint queue
 * earned the hard way — ops appended mid-flush survive, a permanently
 * refused op is set aside after bounded retries instead of wedging the
 * queue, and a queue is never replayed under a different account.
 */

type PendingOp = (
  | { kind: 'create'; record: SarRecord }
  | { kind: 'update'; id: string; patch: Partial<SarRecord> }
  /** A soft delete (N10); `deletedAt` is the moment the crew tapped. */
  | { kind: 'delete'; id: string; deletedAt?: string }
) & { attempts?: number }

type FailedOp = QueuedFailure<PendingOp>

interface SarState {
  cache: SarRecord[]
  pending: PendingOp[]
  failed: FailedOp[]
  loading: boolean
  syncing: boolean
  ownerId: string | null
  /** Records whose search command removed. They stay off the next one (lib/adopt). */
  leftBehind: string[]

  /** Cache merged with the queue — what the UI renders. Newest first. */
  visible: () => SarRecord[]
  pendingCount: () => number

  load: () => Promise<void>
  flush: () => Promise<void>
  createRecord: (input: NewSarRecord) => Promise<SarRecord | null>
  updateRecord: (id: string, patch: Partial<SarRecord>) => Promise<void>
  removeRecord: (id: string) => Promise<void>
  /**
   * Upload a photograph for a record and put its path in the payload as
   * `photo_path` (the clue → evidence contract). Returns the path when it
   * went up now, 'queued' when it was kept on the phone (no signal, or the
   * upload failed) to go automatically later, or null when it can't be taken.
   */
  attachPhoto: (id: string, file: File) => Promise<string | 'queued' | null>
  /** Upload now (needs a connection); the path, or null. */
  uploadRecordPhoto: (id: string, file: File) => Promise<string | null>
  /** `which` picks by reason; without it, all of them. */
  retryFailed: (which?: (reason: string) => boolean) => Promise<void>
  discardFailed: () => void
  /** A row another device wrote or changed (live feed); removed when deleted. */
  applyRemote: (row: SarRecord, removed?: boolean) => void
  clearLocal: () => void
}

const online = () => typeof navigator === 'undefined' || navigator.onLine

/**
 * Memoised exactly like the waypoint merge — `visible()` is a selector.
 * Failed ops stay layered in: a refused record is still the crew's local
 * data, and an LKP vanishing because sync failed would read as data loss.
 */
let memo: {
  cache: SarRecord[]
  failed: FailedOp[]
  pending: PendingOp[]
  result: SarRecord[]
} | null = null

function applyOps(cache: SarRecord[], ops: PendingOp[]): SarRecord[] {
  const byId = new Map(cache.filter((r) => !r.deleted_at).map((r) => [r.id, r]))
  for (const op of ops) {
    if (op.kind === 'create') byId.set(op.record.id, op.record)
    else if (op.kind === 'delete') byId.delete(op.id)
    else {
      const existing = byId.get(op.id)
      if (existing) byId.set(op.id, { ...existing, ...op.patch })
    }
  }
  return [...byId.values()].sort((a, b) =>
    b.recorded_at.localeCompare(a.recorded_at),
  )
}

function merge(
  cache: SarRecord[],
  failed: FailedOp[],
  pending: PendingOp[],
): SarRecord[] {
  if (
    memo &&
    memo.cache === cache &&
    memo.failed === failed &&
    memo.pending === pending
  ) {
    return memo.result
  }
  const result = applyOps(cache, [...failed.map((f) => f.op), ...pending])
  memo = { cache, failed, pending, result }
  return result
}

let flushSeq = 0

/** The row columns sent to the server (never updated_at — a trigger owns it). */
function toRow(r: SarRecord) {
  const { id, client_id, user_id, team_id, incident_id, kind, lat, lon, recorded_at, payload, note } = r
  return { id, client_id, user_id, team_id, incident_id, kind, lat, lon, recorded_at, payload, note }
}

const rowOf = (op: PendingOp) => (op.kind === 'create' ? op.record.id : op.id)

const NOT_YOURS = 'Another crew recorded this, so only they or a team admin can change it. Your change is on this phone only.'

async function send(op: PendingOp) {
  if (op.kind === 'create') {
    const save = (record: SarRecord) => supabase.from('sar_records').upsert(toRow(record), { onConflict: 'id' })
    const answer = await sendToSearch(op.record.incident_id, () => save(op.record))
    // Command removed the incident meanwhile. What the database does with the
    // records it already has: kept, without the incident.
    return isIncidentGone(answer.error) ? save({ ...op.record, incident_id: null }) : answer
  }
  // Soft delete (N10). RescueGPS mirrors the record into its own tables and
  // soft-deletes its copy off this column; a hard delete would leave that copy
  // behind for good.
  const patch = op.kind === 'update' ? op.patch : { deleted_at: op.deletedAt ?? new Date().toISOString() }
  const answer = await supabase.from('sar_records').update(patch).eq('id', op.id).select('id')
  return { error: changedNothing(answer, NOT_YOURS) ?? answer.error, status: answer.status }
}

export const useSarRecords = create<SarState>()(
  persist(
    (set, get) => ({
      cache: [],
      pending: [],
      failed: [],
      loading: false,
      syncing: false,
      ownerId: null,
      leftBehind: [],

      visible: () => merge(get().cache, get().failed, get().pending),
      pendingCount: () => get().pending.length,

      load: async () => {
        const uid = await currentUserId()
        if (uid) {
          if (get().ownerId && get().ownerId !== uid) {
            // Another account: its unsent work is set aside under it, not lost.
            if (!setAsideFor('sar', get().ownerId, { pending: get().pending, failed: get().failed })) return
            get().clearLocal()
          }
          if (uid) {
            const back = takeUnsent('sar', uid)
            if (back) set({ ownerId: uid, pending: prependFrom(back, 'pending', get().pending), failed: prependFrom(back, 'failed', get().failed) })
          }
          set({ ownerId: uid })
        }

        if (!online() || get().loading) return
        set({ loading: true })
        try {
          await get().flush()
          if (!(await signedInId())) return
          for (let attempt = 0; attempt < 2; attempt++) {
            const seqBefore = flushSeq
            const { data, error } = await supabase
              .from('sar_records')
              .select('*')
              .is('deleted_at', null)
              .order('recorded_at', { ascending: false })
            if (error) throw error
            const rows = (data ?? []) as SarRecord[]
            // On a search a moment ago and on none now: command removed it.
            const before = new Set([...get().leftBehind, ...get().cache.filter((r) => r.incident_id).map((r) => r.id)])
            set({ cache: rows, leftBehind: rows.filter((r) => !r.incident_id && before.has(r.id)).map((r) => r.id) })
            if (flushSeq === seqBefore) break
          }
        } catch (e) {
          console.warn('sar records load failed', errorMessage(e))
        } finally {
          set({ loading: false })
        }
      },

      flush: async () => {
        const progressed = await drain<PendingOp>({
          name: 'records',
          get,
          set,
          signedInId,
          row: rowOf,
          waits: (op) => {
            const id = op.kind === 'create' ? op.record.incident_id : op.kind === 'update' ? op.patch.incident_id : null
            return isUnsentIncident(id)
          },
          send,
          landed: (op) => set({ cache: applyOps(get().cache, [op]) }),
        })
        if (progressed) flushSeq++
      },

      createRecord: async (input) => {
        const uid = await currentUserId()
        if (!uid) return null

        const id = newId()
        const now = new Date().toISOString()
        const record: SarRecord = {
          id,
          client_id: id,
          user_id: uid,
          team_id: input.team_id ?? null,
          incident_id: input.incident_id ?? null,
          kind: input.kind,
          lat: input.lat,
          lon: input.lon,
          recorded_at: input.recorded_at,
          // The LKP entered last is the one in use, so it says when that was.
          payload: input.kind === 'lkp' ? { ...(input.payload as LkpPayload), entered_at: now } : input.payload,
          note: input.note ?? '',
          created_at: now,
          updated_at: now,
        }

        set({
          ownerId: uid,
          pending: [...get().pending, { kind: 'create', record }],
        })
        await briefly(get().flush())
        return record
      },

      updateRecord: async (id, patch) => {
        set({
          pending: [...get().pending, { kind: 'update', id, patch }],
        })
        await briefly(get().flush())
      },

      removeRecord: async (id) => {
        set({
          pending: [
            ...get().pending,
            { kind: 'delete', id, deletedAt: new Date().toISOString() },
          ],
        })
        await briefly(get().flush())
      },

      attachPhoto: async (id, file) => {
        const uid = await currentUserId()
        if (!uid) return null
        if (!get().visible().some((r) => r.id === id)) return null
        const path = online() ? await get().uploadRecordPhoto(id, file) : null
        if (path) return path
        // No signal or a failed upload: keep it on the phone, it goes on the
        // next sync pass (lib/syncAll).
        await stashPhotos('sar', id, uid, [file])
        return 'queued'
      },

      uploadRecordPhoto: async (id, file) => {
        if (!online()) return null
        const uid = await signedInId()
        if (!uid) return null
        const record = get().visible().find((r) => r.id === id)
        if (!record) return null
        // The waypoint photo bucket and its own-folder rule:
        // `<user>/<record id>/<file>`, the same layout a waypoint photo uses.
        const ext = (file.name.split('.').pop() || 'jpg').toLowerCase().slice(0, 5)
        const path = `${uid}/${id}/${newId()}.${ext}`
        const { error } = await supabase.storage
          .from(PHOTO_BUCKET)
          .upload(path, file, { contentType: file.type || 'image/jpeg' })
        if (error) {
          console.warn('record photo upload failed', errorMessage(error))
          return null
        }
        // As it is now: its position may have been put right during the upload.
        const now = get().visible().find((r) => r.id === id) ?? record
        await get().updateRecord(id, {
          payload: { ...now.payload, photo_path: path } as SarRecord['payload'],
        })
        return path
      },

      retryFailed: async (which) => {
        const next = putBack<PendingOp>(get(), which)
        if (!next) return
        set(next)
        await get().flush()
      },

      discardFailed: () => set(thrownAway<PendingOp>(get(), rowOf)),

      applyRemote: (row, removed = false) => {
        if (!row?.id) return
        const rest = get().cache.filter((x) => x.id !== row.id)
        set({ cache: removed || row.deleted_at ? rest : [row, ...rest] })
      },

      clearLocal: () =>
        set({ cache: [], pending: [], failed: [], ownerId: null, leftBehind: [] }),
    }),
    {
      name: 'navmate.sar.v1',
      storage: createJSONStorage(() => phoneStorage),
      partialize: (s) => ({
        cache: s.cache,
        pending: s.pending,
        failed: s.failed,
        ownerId: s.ownerId,
        leftBehind: s.leftBehind,
      }),
    },
  ),
)

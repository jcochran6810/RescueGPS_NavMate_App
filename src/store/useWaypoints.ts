import { setAsideFor, takeUnsent, prependFrom } from '@/lib/accountStash'
import { stashPhotos, listStashed, removeStashed, asFile } from '@/lib/photoStash'
import { create } from 'zustand'
import { persist, createJSONStorage } from 'zustand/middleware'
import { phoneStorage } from '@/lib/phoneStorage'
import { supabase, errorMessage, PHOTO_BUCKET } from '@/lib/supabase'
import { briefly, drain, putBack, thrownAway, type FailedOp as QueuedFailure } from '@/lib/opQueue'
import { currentUserId, signedInId } from '@/lib/currentUser'
import { newId } from '@/lib/newId'
import { changedNothing, isIncidentGone } from '@/lib/retry'
import type { NewWaypoint, Waypoint } from '@/lib/types'
import { isUnsentIncident, sendToSearch, useIncidents } from '@/store/useIncidents'
import { useTeams } from '@/store/useTeams'

/**
 * Waypoints are the one thing a crew cannot afford to lose signal over, so the
 * store keeps a local cache of the last server state plus a queue of writes
 * made while offline. The queue is flushed on reconnect and on every load.
 */
export type PendingOp = (
  | { kind: 'create'; waypoint: Waypoint }
  | {
      kind: 'update'
      id: string
      patch: Partial<Waypoint>
    }
  | {
      kind: 'delete'
      id: string
      /**
       * When the crew deleted it. A delete is a soft delete (N10): the row
       * stays for the command system and gets this as `deleted_at`, stamped
       * at the tap rather than at sync so a queued delete keeps its real time.
       */
      deletedAt?: string
      /** Legacy: ops queued by builds that hard-deleted carry this. Ignored —
       *  a soft-deleted waypoint keeps its photographs. */
      photoPaths?: string[]
    }
) & {
  /** Times the server has definitively refused this op. */
  attempts?: number
}

/** An op the server has refused enough times that retrying it is pointless.
 *  Kept visible rather than silently dropped — the crew decides. */
export type FailedOp = QueuedFailure<PendingOp>

interface WaypointState {
  cache: Waypoint[]
  pending: PendingOp[]
  /** Ops the server refused repeatedly. They no longer block the queue. */
  failed: FailedOp[]
  loading: boolean
  syncing: boolean
  lastSyncedAt: string | null
  /** Account the cache and queue belong to, so another sign-in on the same
   *  device cannot inherit them. */
  ownerId: string | null
  /** Waypoint id -> number of photos held in memory awaiting a connection. */
  stagedPhotoCount: Record<string, number>

  /** Cache merged with anything still queued — what the UI should render. */
  visible: () => Waypoint[]
  pendingCount: () => number

  load: () => Promise<void>
  flush: () => Promise<void>
  create: (input: NewWaypoint, photos?: File[]) => Promise<Waypoint | null>
  update: (id: string, patch: Partial<Waypoint>) => Promise<void>
  remove: (id: string) => Promise<void>
  /** Tag an existing waypoint to an incident (or clear it with null). */
  attachToIncident: (id: string, incidentId: string | null) => Promise<void>
  importMany: (inputs: NewWaypoint[], teamId: string | null) => Promise<number>
  /** Attach photos to a waypoint that already exists: now, or when there is signal. */
  addPhotos: (id: string, files: File[]) => Promise<number>
  /** Upload now; which files went up and which did not (nothing is kept). */
  addPhotosDetailed: (id: string, files: File[]) => Promise<{ sent: number; notSent: File[] }>
  /** Keep photos on the phone for a waypoint until they can be uploaded.
   *  Written to IndexedDB, so they survive the app being closed. */
  stagePhotos: (id: string, files: File[]) => Promise<void>
  stagedFor: (id: string) => File[]
  /** Upload everything staged. Called on reconnect. Returns photos uploaded. */
  drainStagedPhotos: () => Promise<number>
  /** Put the failed ops back at the head of the queue for another try. */
  /** `which` picks by reason; without it, all of them. */
  retryFailed: (which?: (reason: string) => boolean) => Promise<void>
  discardFailed: () => void
  /** A row another device wrote or changed (live feed); removed when deleted. */
  applyRemote: (row: Waypoint, removed?: boolean) => void
  clearLocal: () => void
  photoUrl: (path: string) => Promise<string | null>
}

const online = () => typeof navigator === 'undefined' || navigator.onLine

/**
 * Last result of `merge`, keyed on the exact inputs that produced it.
 *
 * `visible()` is read as a Zustand selector, and React compares the value it
 * returns with Object.is between renders to detect a changed store. A fresh
 * array every call reads as "changed" forever: React re-renders, the selector
 * builds another new array, and the screen never paints. Returning the same
 * array until the cache or the queue actually changes is what makes the
 * derived list safe to select.
 */
let memo: {
  cache: Waypoint[]
  failed: FailedOp[]
  pending: PendingOp[]
  result: Waypoint[]
} | null = null

/**
 * Apply the queued ops on top of the cached server state.
 *
 * Failed ops are layered in too, ahead of the live queue: an op the server
 * refused is still the crew's local data, and a waypoint disappearing from
 * the screen because sync failed would read as data loss. It stays visible
 * until the crew explicitly discards it from the Data tab.
 */
function merge(
  cache: Waypoint[],
  failed: FailedOp[],
  pending: PendingOp[],
): Waypoint[] {
  if (
    memo &&
    memo.cache === cache &&
    memo.failed === failed &&
    memo.pending === pending
  ) {
    return memo.result
  }
  const result = mergeUncached(cache, [...failed.map((f) => f.op), ...pending])
  memo = { cache, failed, pending, result }
  return result
}

function mergeUncached(cache: Waypoint[], pending: PendingOp[]): Waypoint[] {
  // A soft-deleted row is gone as far as the crew is concerned, however it
  // got into the cache.
  const byId = new Map(cache.filter((w) => !w.deleted_at).map((w) => [w.id, w]))
  for (const op of pending) {
    if (op.kind === 'create') byId.set(op.waypoint.id, op.waypoint)
    else if (op.kind === 'delete') byId.delete(op.id)
    else {
      const existing = byId.get(op.id)
      if (existing) byId.set(op.id, { ...existing, ...op.patch })
    }
  }
  return [...byId.values()].sort((a, b) =>
    b.created_at.localeCompare(a.created_at),
  )
}

/**
 * The search a new waypoint belongs to: the incident the crew is on right
 * now, in the scope the rest of the app decides it with. Read at creation,
 * so a waypoint stamped offline carries it in its queued op.
 */
function currentIncidentId(): string | null {
  const teamId = useTeams.getState().activeTeamId
  return useIncidents.getState().activeIncident(teamId)?.id ?? null
}

/** Bumped whenever a flush lands at least one op, so a concurrent `load` can
 *  tell its server snapshot may already be stale. */
let flushSeq = 0

/** Photos for waypoints taken without signal (or whose upload failed). Each
 *  is also written to the phone's IndexedDB (lib/photoStash), so it survives
 *  the app being closed; the in-memory list is rebuilt from there on start. */
interface Staged {
  file: File
  stashId: string | null
  /** Who took it: only uploaded under that sign-in. */
  ownerId: string | null
  createdAt: string
}
const stagedFiles = new Map<string, Staged[]>()

/** Waypoints known to be deleted: their photos have nothing left to go to. */
const deleted = new Set<string>()
/** How long a photo waits for a waypoint that is not in the list (the same as a clue's, lib/photoStash). */
const PHOTO_WAITS_MS = 7 * 86_400_000

function stagedCounts(): Record<string, number> {
  const out: Record<string, number> = {}
  for (const [id, files] of stagedFiles) out[id] = files.length
  return out
}

let restored: Promise<void> | null = null
/** Bring back photos kept on the phone from an earlier run of the app. */
function restoreStaged(): Promise<void> {
  if (restored) return restored
  restored = listStashed('waypoint')
    .then((rows) => {
      for (const r of rows) {
        const list = stagedFiles.get(r.targetId) ?? []
        if (!list.some((x) => x.stashId === r.id)) list.push({ file: asFile(r), stashId: r.id, ownerId: r.ownerId, createdAt: r.createdAt })
        stagedFiles.set(r.targetId, list)
      }
      useWaypoints.setState({ stagedPhotoCount: stagedCounts() })
    })
    .catch(() => {})
  return restored
}

const rowOf = (op: PendingOp) => (op.kind === 'create' ? op.waypoint.id : op.id)

const NOT_YOURS = 'This waypoint is not yours to change, or it was deleted. It is changed on this phone only.'

async function send(op: PendingOp) {
  if (op.kind === 'create') {
    const { id, user_id, team_id, name, lat, lon, note, photos, created_at } = op.waypoint
    const save = (incident_id: string | null) =>
      supabase
        .from('waypoints')
        .upsert({ id, user_id, team_id, incident_id, name, lat, lon, note, photos, created_at }, { onConflict: 'id' })
    const answer = await sendToSearch(op.waypoint.incident_id, () => save(op.waypoint.incident_id ?? null))
    // Command removed the incident meanwhile. What the database does with the
    // waypoints it already has: kept, without the incident.
    return isIncidentGone(answer.error) ? save(null) : answer
  }
  // Soft delete (N10): the command system reads waypoints by incident, and a
  // row it has shown an IC must not simply vanish from under them. Photos stay
  // with the row for the same reason.
  const patch = op.kind === 'update' ? op.patch : { deleted_at: op.deletedAt ?? new Date().toISOString() }
  const answer = await supabase.from('waypoints').update(patch).eq('id', op.id).select('id')
  return { error: changedNothing(answer, NOT_YOURS) ?? answer.error, status: answer.status }
}

export const useWaypoints = create<WaypointState>()(
  persist(
    (set, get) => ({
      cache: [],
      pending: [],
      failed: [],
      loading: false,
      syncing: false,
      lastSyncedAt: null,
      ownerId: null,
      stagedPhotoCount: {},

      visible: () => merge(get().cache, get().failed, get().pending),
      pendingCount: () => get().pending.length,

      load: async () => {
        const uid = await currentUserId()
        if (uid) {
          if (get().ownerId && get().ownerId !== uid) {
            // Another account: its unsent work is set aside under it, not lost.
            if (!setAsideFor('waypoints', get().ownerId, { pending: get().pending, failed: get().failed })) return
            get().clearLocal()
          }
          if (uid) {
            const back = takeUnsent('waypoints', uid)
            if (back) set({ ownerId: uid, pending: prependFrom(back, 'pending', get().pending), failed: prependFrom(back, 'failed', get().failed) })
          }
          set({ ownerId: uid })
        }

        if (!online()) return
        if (get().loading) return
        set({ loading: true })
        try {
          await get().flush()
          if (!(await signedInId())) return
          // If a flush lands while the select is in flight, the snapshot can
          // predate ops that are no longer in the queue — a waypoint would
          // blink out of the list until the next load. Detect that and fetch
          // once more.
          for (let attempt = 0; attempt < 2; attempt++) {
            const seqBefore = flushSeq
            const { data, error } = await supabase
              .from('waypoints')
              .select('*')
              .is('deleted_at', null)
              .order('created_at', { ascending: false })
            if (error) throw error
            set({
              cache: (data ?? []) as Waypoint[],
              lastSyncedAt: new Date().toISOString(),
            })
            if (flushSeq === seqBefore) break
          }
        } catch (e) {
          console.warn('waypoint load failed', errorMessage(e))
        } finally {
          set({ loading: false })
        }
      },

      flush: async () => {
        const progressed = await drain<PendingOp>({
          name: 'waypoints',
          get,
          set,
          signedInId,
          row: rowOf,
          waits: (op) => {
            const id = op.kind === 'create' ? op.waypoint.incident_id : op.kind === 'update' ? op.patch.incident_id : null
            return isUnsentIncident(id)
          },
          send,
          // In the cache before it leaves the queue: without that a waypoint
          // that had just been sent vanished from the screen until the next load.
          landed: (op) => {
            if (op.kind === 'delete') deleted.add(op.id)
            set({ cache: mergeUncached(get().cache, [op]) })
          },
        })
        if (progressed) flushSeq++
      },

      create: async (input, photos = []) => {
        const uid = await currentUserId()
        if (!uid) return null

        const id = newId()
        const now = new Date().toISOString()

        const waypoint: Waypoint = {
          id,
          user_id: uid,
          team_id: input.team_id ?? null,
          name: input.name.trim() || 'Waypoint',
          lat: input.lat,
          lon: input.lon,
          note: input.note ?? '',
          photos: [],
          incident_id:
            input.incident_id !== undefined ? input.incident_id : currentIncidentId(),
          created_at: now,
          updated_at: now,
        }

        set({
          ownerId: uid,
          pending: [...get().pending, { kind: 'create', waypoint }],
        })
        // The waypoint is saved before its photos start their way up: on a weak
        // signal that takes minutes, and it was lost if the app was closed.
        if (photos.length > 0) await get().stagePhotos(id, photos)
        await briefly(get().flush().then(() => (photos.length > 0 ? get().drainStagedPhotos() : 0)))
        return waypoint
      },

      update: async (id, patch) => {
        set({
          pending: [
            ...get().pending,
            {
              kind: 'update',
              id,
              patch: { ...patch, updated_at: new Date().toISOString() },
            },
          ],
        })
        await briefly(get().flush())
      },

      remove: async (id) => {
        set({
          pending: [
            ...get().pending,
            { kind: 'delete', id, deletedAt: new Date().toISOString() },
          ],
        })
        await briefly(get().flush())
      },

      attachToIncident: async (id, incidentId) => {
        await get().update(id, { incident_id: incidentId })
      },

      importMany: async (inputs, teamId) => {
        let n = 0
        for (const input of inputs) {
          const created = await get().create({ ...input, team_id: teamId })
          if (created) n += 1
        }
        return n
      },

      /**
       * Photos are uploaded to Storage before the row is patched, so a failed
       * upload leaves the waypoint exactly as it was rather than pointing at
       * an object that is not there.
       *
       * The upload goes under the *uploader's* folder even on a teammate's
       * waypoint — that is what the storage policy allows — and the read
       * policy still lets the rest of the team see it, because it matches on
       * the waypoint id in the second path segment.
       */
      addPhotos: async (id, files) => {
        // What does not go up now is kept on the phone and goes on a later pass.
        const { sent, notSent } =
          online() && (await signedInId())
            ? await get().addPhotosDetailed(id, files)
            : { sent: 0, notSent: files }
        if (notSent.length) await get().stagePhotos(id, notSent)
        return sent
      },

      addPhotosDetailed: async (id, files) => {
        if (files.length === 0) return { sent: 0, notSent: [] }
        if (!online()) throw new Error('Photos need a connection to upload')

        const uid = await signedInId()
        if (!uid) throw new Error('Sign in again to add photos')

        const before = get().visible().find((w) => w.id === id)
        if (!before) throw new Error('That waypoint is no longer there')

        const room = Math.max(0, 8 - before.photos.length)
        if (room === 0) throw new Error('That waypoint already has 8 photos')

        const { paths, failed } = await uploadPhotos(uid, id, files.slice(0, room))
        if (paths.length > 0) {
          // Re-read after the upload: a teammate may have attached photos to the
          // same waypoint while ours were in flight, and patching from the
          // pre-upload array would erase theirs from the row.
          const current =
            get().visible().find((w) => w.id === id)?.photos ?? before.photos
          await get().update(id, { photos: [...current, ...paths] })
        }
        return { sent: paths.length, notSent: failed }
      },

      stagePhotos: async (id, files) => {
        if (files.length === 0) return
        await restoreStaged()
        const uid = await currentUserId()
        const current = stagedFiles.get(id) ?? []
        const room = Math.max(0, 8 - current.length)
        const kept = await stashPhotos('waypoint', id, uid, files.slice(0, room))
        stagedFiles.set(id, [
          ...current,
          ...kept.map((k) => ({ file: asFile(k), stashId: k.id, ownerId: uid, createdAt: k.createdAt })),
        ])
        set({ stagedPhotoCount: stagedCounts() })
      },

      stagedFor: (id) => (stagedFiles.get(id) ?? []).map((x) => x.file),

      drainStagedPhotos: async () => {
        await restoreStaged()
        if (!online() || stagedFiles.size === 0) return 0
        const uid = await signedInId()
        if (!uid) return 0
        let uploaded = 0
        for (const [id, all] of [...stagedFiles]) {
          // Another crew member's photos wait for them to sign in again.
          const items = all.filter((x) => !x.ownerId || x.ownerId === uid)
          const others = all.filter((x) => x.ownerId && x.ownerId !== uid)
          if (items.length === 0) continue
          // Not in the list: deleted, or only not read yet (the phone changed
          // hands, or the read failed). Only a known deletion lets them go at
          // once; otherwise they wait a week for it.
          if (!get().visible().some((w) => w.id === id)) {
            const gone = items.filter((x) => deleted.has(id) || Date.now() - Date.parse(x.createdAt) > PHOTO_WAITS_MS)
            if (gone.length === 0) continue
            const left = all.filter((x) => !gone.includes(x))
            if (left.length) stagedFiles.set(id, left)
            else stagedFiles.delete(id)
            await removeStashed(gone.map((x) => x.stashId).filter((v): v is string => !!v))
            continue
          }
          try {
            const { sent, notSent } = await get().addPhotosDetailed(id, items.map((x) => x.file))
            uploaded += sent
            const left = items.filter((x) => notSent.includes(x.file))
            const done = items.filter((x) => !notSent.includes(x.file))
            await removeStashed(done.map((x) => x.stashId).filter((v): v is string => !!v))
            if (left.length + others.length) stagedFiles.set(id, [...left, ...others])
            else stagedFiles.delete(id)
          } catch (e) {
            // Still offline or the upload failed — keep them staged.
            console.warn('staged photo upload failed', errorMessage(e))
          }
        }
        set({ stagedPhotoCount: stagedCounts() })
        return uploaded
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
        const isGone = removed || !!row.deleted_at
        if (isGone) deleted.add(row.id)
        set({ cache: isGone ? rest : [row, ...rest] })
      },

      clearLocal: () => {
        // Photos kept on the phone are not cleared: each carries who took it.
        set({
          cache: [],
          pending: [],
          failed: [],
          lastSyncedAt: null,
          ownerId: null,
          stagedPhotoCount: stagedCounts(),
        })
      },

      photoUrl: async (path) => {
        const { data, error } = await supabase.storage
          .from(PHOTO_BUCKET)
          .createSignedUrl(path, 60 * 60)
        return error ? null : data.signedUrl
      },
    }),
    {
      name: 'navmate.waypoints.v2',
      storage: createJSONStorage(() => phoneStorage),
      partialize: (s) => ({
        cache: s.cache,
        pending: s.pending,
        failed: s.failed,
        lastSyncedAt: s.lastSyncedAt,
        ownerId: s.ownerId,
      }),
    },
  ),
)

async function uploadPhotos(
  userId: string,
  waypointId: string,
  files: File[],
): Promise<{ paths: string[]; failed: File[] }> {
  const paths: string[] = []
  const failed: File[] = []
  for (const file of files.slice(0, 8)) {
    const ext = (file.name.split('.').pop() || 'jpg').toLowerCase().slice(0, 5)
    const path = `${userId}/${waypointId}/${newId()}.${ext}`
    const { error } = await supabase.storage
      .from(PHOTO_BUCKET)
      .upload(path, file, { contentType: file.type || 'image/jpeg' })
    if (!error) paths.push(path)
    else {
      console.warn('photo upload failed, keeping it to retry', errorMessage(error))
      failed.push(file)
    }
  }
  return { paths, failed }
}

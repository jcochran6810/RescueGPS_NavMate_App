import { clueAt, type Place } from '@/lib/clues'
import { describeFix } from '@/lib/sayFix'
import type { CluePayload, Fix } from '@/lib/types'
import { useSarRecords } from '@/store/useSarRecords'
import { toast } from '@/store/useToast'
import { useTracker } from '@/store/useTracker'

/** A cold receiver can take half a minute. The clue is not kept waiting for it. */
const WAIT_MS = 3_000

export const placeOfFix = (fix: Fix): Place => ({ lat: fix.lat, lon: fix.lon, source: 'gps', accuracy_m: fix.accuracy ?? null })

const badly = (fix: Fix) => {
  const q = describeFix(fix)
  return q.ok ? '' : ` (${q.note})`
}

/**
 * Log a clue. `place` null: where the boat is now. It is saved at once, also
 * with no GPS; a position that comes a little later is put on it. `placed` is
 * false when it still has none, and the crew is asked for it.
 */
export async function logClue(input: {
  type: CluePayload['clue_type']
  note: string
  photo: File | null
  place: Place | null
  teamId: string | null
  incidentId: string | null
}): Promise<{ id: string | null; placed: boolean }> {
  const { createRecord, attachPhoto } = useSarRecords.getState()
  const looking = input.place ? null : useTracker.getState().once()
  const soon = looking && (await Promise.race([looking, new Promise<null>((r) => setTimeout(() => r(null), WAIT_MS))]))
  const place = input.place ?? (soon ? placeOfFix(soon) : null)

  const created = await createRecord({
    kind: 'clue',
    ...clueAt({ clue_type: input.type, note: input.note }, place),
    recorded_at: new Date(soon?.timestamp ?? Date.now()).toISOString(),
    note: input.note.trim(),
    team_id: input.teamId,
    incident_id: input.incidentId,
  })
  if (!created) {
    toast('Could not log the clue. Sign in again first.', 'error')
    return { id: null, placed: false }
  }
  let photo = ''
  if (input.photo) {
    const path = await attachPhoto(created.id, input.photo)
    photo =
      path === 'queued'
        ? '. Photo kept on this phone, it sends when there is signal'
        : path
          ? ' and photo'
          : '. The photo could not be kept'
  }
  if (place) {
    toast(`Clue logged with position${soon ? badly(soon) : ''}${photo}`, 'success')
    return { id: created.id, placed: true }
  }
  toast(`Clue saved, position not known yet${photo}. Looking for GPS`, 'warn')
  const late = await looking
  if (late) {
    // Unless the crew has put it somewhere, or removed it, in the meantime.
    const now = useSarRecords.getState().visible().find((r) => r.id === created.id)
    if (now && now.lat === null) {
      await placeClue(created.id, placeOfFix(late))
      toast(`GPS found: the clue has its position${badly(late)}`, 'success')
    }
    return { id: created.id, placed: true }
  }
  toast('Clue saved without a position: there is no GPS. Say where it was found', 'warn')
  return { id: created.id, placed: false }
}

/** Put a clue somewhere else, or somewhere at all. When it was found stays as it was. */
export async function placeClue(id: string, place: Place): Promise<void> {
  const { visible, updateRecord } = useSarRecords.getState()
  const r = visible().find((x) => x.id === id)
  if (!r) return
  const p = r.payload as CluePayload
  await updateRecord(id, clueAt({ clue_type: p.clue_type, note: r.note, photo_path: p.photo_path }, place))
}

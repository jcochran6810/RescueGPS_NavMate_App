/**
 * What a crew logged before its search was opened belongs to that search: the
 * last known position is very often recorded first. Each phone puts its own
 * crew's records on it, because only they (or a team admin) may change them.
 */
import { mayChange } from '@/lib/mayChange'
import type { Incident, SarRecord } from '@/lib/types'
import { useSarRecords } from '@/store/useSarRecords'

/** A previous search's records are older than this and stay out of it. */
const BEFORE_MS = 24 * 3_600_000

/** An LKP is recorded for when somebody was last seen, which may be days ago. */
const entered = (r: SarRecord) => new Date(r.kind === 'lkp' ? r.created_at : r.recorded_at).getTime()

export function untaggedFor(incident: Pick<Incident, 'team_id' | 'created_at'>, records: SarRecord[]): SarRecord[] {
  const from = new Date(incident.created_at).getTime() - BEFORE_MS
  // Not those of a search command removed: a test's position is nobody's.
  const { leftBehind } = useSarRecords.getState()
  return records.filter(
    (r) => r.incident_id === null && r.team_id === incident.team_id && entered(r) >= from && !leftBehind.includes(r.id),
  )
}

/** Put what this crew may change on the incident. How many went. */
export async function adoptOwn(incident: Pick<Incident, 'id' | 'team_id' | 'created_at'>): Promise<number> {
  const { visible, updateRecord } = useSarRecords.getState()
  const mine = untaggedFor(incident, visible()).filter(mayChange)
  for (const r of mine) await updateRecord(r.id, { incident_id: incident.id })
  return mine.length
}

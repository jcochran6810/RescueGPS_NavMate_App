/**
 * Two people take the same call and open two searches. What this phone has,
 * in the form the shared rule compares (similarSearch.js).
 */
import { canonicalIncidentType } from '@/lib/incident'
import type { Incident } from '@/lib/types'
import { saidForDatum } from './incidentRow'
import { similarSearch, type ComparedSearch } from './similarSearch.js'
import { placeOf, radiusOf, type StartDraft } from './start'

/** Command puts "EXERCISE: " in front of the name of one, so that every app shows it. */
const isExercise = (i: Pick<Incident, 'incident_name'>) => /^\s*exercise\b/i.test(i.incident_name ?? '')

export function asCompared(i: Incident): ComparedSearch {
  const placed = i.lkp_lat !== null && i.lkp_lng !== null
  return {
    id: i.id,
    clientId: i.client_id,
    type: canonicalIncidentType(i.incident_type),
    status: i.status,
    exercise: isExercise(i),
    lat: placed ? Number(i.lkp_lat) : null,
    lng: placed ? Number(i.lkp_lng) : null,
    radiusNm: saidForDatum(i).errorNM ?? null,
    openedAt: i.created_at,
    lastSeenAt: i.lkp_time,
  }
}

/** The one somebody is starting. It has its id already, and is a real one. */
export function draftAsCompared(d: StartDraft): ComparedSearch {
  const at = placeOf(d)
  return {
    id: d.incidentId,
    clientId: d.incidentId,
    type: String(d.answers.incidentType ?? '') || null,
    status: 'active',
    exercise: false,
    lat: at?.lat ?? null,
    lng: at?.lon ?? null,
    radiusNm: radiusOf(d) || null,
    openedAt: null,
    lastSeenAt: null,
  }
}

/** All that could be the same one, in the order they are said. */
export function everySimilar(mine: ComparedSearch, others: ComparedSearch[], nowMs: number, answered: { notTheSame: string[]; told: string[] }): string[] {
  const ids: string[] = []
  for (;;) {
    const next = similarSearch(mine, others, nowMs, { ...answered, notTheSame: [...answered.notTheSame, ...ids] })
    if (!next) return ids
    ids.push(next.id)
  }
}

/**
 * Two people take the same call and open two searches. What this phone has,
 * in the form the shared rule compares (similarSearch.js).
 */
import { haversineNM } from '@/lib/geo'
import { canonicalIncidentType } from '@/lib/incident'
import type { Incident } from '@/lib/types'
import { moreOf, saidForDatum } from './incidentRow'
import { areaStillHolds, wholeBox } from './rows'
import { similarSearch, type ComparedSearch, type SimilarFound } from './similarSearch.js'
import { placeOf, radiusOf, type StartDraft } from './start'

/** Command puts "EXERCISE: " in front of the name of one, so that every app shows it. */
const isExercise = (i: Pick<Incident, 'incident_name'>) => /^\s*exercise\b/i.test(i.incident_name ?? '')

/** How far from its position the thing can be: the circle, or from the middle of an area (an older search) to its corner. Null: nobody said, or it is about another position. */
function reachNm(i: Incident): number | null {
  const said = moreOf(i) ? i : { ...i, more: { details: i.around ?? {} } }
  const circle = saidForDatum(said).errorNM
  if (circle) return circle
  const { areaBounds } = (moreOf(said)?.details ?? {}) as { areaBounds?: unknown }
  const box = wholeBox(areaBounds)
  return box && areaStillHolds({ lkpLat: i.lkp_lat, lkpLng: i.lkp_lng, areaBounds }) ? haversineNM(box.south, box.west, box.north, box.east) / 2 : null
}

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
    radiusNm: reachNm(i),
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

export interface Answered {
  notTheSame: string[]
  told: string[]
}

/** The one to say. On a search that command stopped or that has ended nothing is said. */
export const similarTo = (mine: ComparedSearch, others: ComparedSearch[], nowMs: number, answered: Answered): SimilarFound | null =>
  mine.status === 'active' ? similarSearch(mine, others, nowMs, answered) : null

/** All that could be the same one, in the order they are said. */
export function everySimilar(mine: ComparedSearch, others: ComparedSearch[], nowMs: number, answered: Answered): string[] {
  const ids: string[] = []
  for (;;) {
    const next = similarTo(mine, others, nowMs, { ...answered, notTheSame: [...answered.notTheSame, ...ids] })
    if (!next) return ids
    ids.push(next.id)
  }
}

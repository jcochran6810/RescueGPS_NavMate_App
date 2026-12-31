import { useMemo } from 'react'
import { usePeople } from '@/hooks/usePeople'
import { useSearchPicture, type SearchPicture } from '@/hooks/useSearchDatum'
import {
  jacketColumns,
  jacketOf,
  survivalEstimate,
  timeLeftText,
  type JacketCode,
  type PfdStatus,
  type SurvivalEstimate,
} from '@/lib/survival'
import { commandConditions } from '@/lib/commandConditions'
import { wentInMs } from '@/lib/searchDatum'
import { inSuits, inTheWater, leastTime, type VictimRow } from '@/lib/victim'
import { isFor, useSearchPlan } from '@/store/useSearchPlan'
import { useCommandConditions } from '@/store/useCommandConditions'
import { useVictims } from '@/store/useVictims'

export interface SurvivalPicture {
  picture: SearchPicture
  /** Everybody on this search is out of the water. */
  ended: boolean
  /** This crew's own reading, or command's when they have none. */
  waterTemp: { atMs: number; c: number; fromCommand: boolean } | null
  /** When the person went in, or was last seen when nobody has said. */
  since: { ms: number; from: 'went_in' | 'last_seen' } | null
  /** Minutes in the water; null while `since` is not known or lies more than a minute ahead. */
  elapsedMin: number | null
  jacket: JacketCode
  /** An immersion suit is recorded, which this clock does not count: the time shown is short. */
  suit: boolean
  /** Whose time this is, when there are several people. */
  who: string | null
  estimate: SurvivalEstimate | null
  /** The time left in words. Null: something is missing. */
  left: string | null
  /** The person the life jacket answer belongs to; null when there is no single one. */
  person: VictimRow | null
  /** How many are still in the water, of those described. */
  count: number
}

const ms = (iso: string | null | undefined): number | null => {
  const t = iso ? Date.parse(iso) : Number.NaN
  return Number.isFinite(t) ? t : null
}

/**
 * The survival clock of this search, worked out in one place. The strip on
 * every screen and the card on the Pattern screen both read it, so they
 * cannot show two different answers.
 */
export function useSurvival(nowMs: number): SurvivalPicture {
  const picture = useSearchPicture()
  const { incident, lkp, conditions } = picture
  const searchId = incident?.id ?? null
  const people = usePeople(searchId)
  const typed = useSearchPlan((s) => (isFor(s.searchId, searchId) ? s.jacket : null))

  const hours = useCommandConditions((s) => (searchId ? s.byIncident[searchId] : undefined))

  return useMemo(() => {
    const least = leastTime(people)
    const inWater = inTheWater(people)
    const person = inWater.length === 1 ? inWater[0] : null

    let jacket: JacketCode = least?.jacket ?? 'unknown'
    if (people.length === 0 && typed !== null) jacket = jacketOf(jacketColumns(typed))
    // What the crew said it is looking for also answers it, for one person.
    else if (jacket === 'unknown' && inWater.length <= 1 && ['person_with_pfd', 'person_sitting'].includes(lkp?.objectKey ?? '')) jacket = 'worn'

    const wentIn = wentInMs(lkp, incident?.incident_time)
    const seen = lkp?.timeMs ?? ms(incident?.lkp_time)
    const since: SurvivalPicture['since'] =
      wentIn !== null ? { ms: wentIn, from: 'went_in' } : seen !== null ? { ms: seen, from: 'last_seen' } : null
    // `nowMs` ticks every half minute, so what was just recorded is newer than
    // it. Up to a minute ahead is now; further ahead is a wrong time.
    const elapsedMin = since && since.ms <= nowMs + 60_000 ? Math.max(0, nowMs - since.ms) / 60_000 : null

    const theirs = conditions.waterTemp ? null : (commandConditions(hours ?? [], nowMs)?.waterTemp ?? null)
    const found = conditions.waterTemp ?? theirs
    const waterTemp = found && { atMs: found.atMs, c: found.c, fromCommand: theirs !== null }
    const estimate =
      least !== null && waterTemp && elapsedMin !== null
        ? survivalEstimate({ waterTempC: waterTemp.c, elapsedMinutes: elapsedMin, jacket })
        : null
    return {
      picture,
      ended: least === null,
      waterTemp,
      since,
      elapsedMin,
      jacket,
      suit: inSuits(people),
      who: least?.who ?? null,
      estimate,
      left: estimate ? timeLeftText(estimate, elapsedMin!) : null,
      person,
      count: inWater.length,
    }
  }, [picture, incident, lkp, conditions, hours, people, typed, nowMs])
}

/**
 * Keep the crew's life jacket answer. With one person described on the
 * incident it goes on that person, where command and the other crews read
 * it; before that it is kept on this phone.
 */
export async function answerLifeJacket(s: SurvivalPicture, answer: PfdStatus): Promise<void> {
  if (!s.person) {
    useSearchPlan.getState().setJacket(s.picture.incident?.id ?? null, answer)
    return
  }
  await useVictims.getState().edit(s.person, {
    ...jacketColumns(answer, s.person),
    life_jacket_type: jacketColumns(answer, s.person).life_jacket_type || null,
  })
}

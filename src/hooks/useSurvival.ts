import { useMemo } from 'react'
import { usePeople } from '@/hooks/usePeople'
import { useSearchPicture, type SearchPicture } from '@/hooks/useSearchDatum'
import { isFoundThing, maySomebodyBeInTheWater, peopleNotListed } from '@/lib/incident'
import {
  dangerWithoutTime,
  isCold,
  faceDownOf,
  jacketColumns,
  jacketOf,
  timeLeftText,
  unconsciousNote,
  type JacketCode,
  type PfdStatus,
  type SurvivalEstimate,
} from '@/lib/survival'
import { commandConditions } from '@/lib/commandConditions'
import { wentInMs } from '@/lib/searchDatum'
import { inTheWater, leastTime, type VictimRow } from '@/lib/victim'
import { isFor, useSearchPlan } from '@/store/useSearchPlan'
import { useCommandConditions } from '@/store/useCommandConditions'
import { useVictims } from '@/store/useVictims'

export interface SurvivalPicture {
  picture: SearchPicture
  /** The search is about somebody in the water. If not, no time is counted, here or at command. */
  applies: boolean
  /** Everybody on the list is out of the water. */
  ended: boolean
  /** This crew's own reading, or command's when they have none. */
  waterTemp: { atMs: number; c: number; fromCommand: boolean } | null
  /** When the person went in, or was last seen when nobody has said. */
  since: { ms: number; from: 'went_in' | 'last_seen' } | null
  /** Minutes in the water; null while `since` is not known or lies more than a minute ahead. */
  elapsedMin: number | null
  jacket: JacketCode
  /** Whose time this is, when there are several people. */
  who: string | null
  estimate: SurvivalEstimate | null
  /** The time left in words, or the danger where no time can be worked out. Null: neither. */
  left: string | null
  /** What to do about somebody unconscious. */
  note: string | null
  /** The time of the others, when this one has none left. */
  others: string | null
  /** The person the life jacket answer belongs to; null when there is no single one. */
  person: VictimRow | null
  /** How many are still in the water, of those described. */
  count: number
}

/** What the crew says it is looking for, where that says a life jacket is worn. */
const IN_A_JACKET = ['person_with_pfd', 'person_sitting']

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
    const inWater = inTheWater(people)
    const person = inWater.length === 1 ? inWater[0] : null
    const object = lkp && !lkp.objectAssumed ? lkp.objectKey : ''

    const wentIn = wentInMs(lkp, incident?.incident_time)
    const seen = incident && isFoundThing(incident) ? null : (lkp?.timeMs ?? ms(incident?.lkp_time))
    const since: SurvivalPicture['since'] =
      wentIn !== null ? { ms: wentIn, from: 'went_in' } : seen !== null ? { ms: seen, from: 'last_seen' } : null
    // `nowMs` ticks every half minute, so what was just recorded is newer than
    // it. Up to a minute ahead is now; further ahead is a wrong time.
    const elapsedMin = since && since.ms <= nowMs + 60_000 ? Math.max(0, nowMs - since.ms) / 60_000 : null

    const command = commandConditions(hours ?? [], nowMs)
    const theirs = conditions.waterTemp ? null : (command?.waterTemp ?? null)
    const found = conditions.waterTemp ?? theirs
    const waterTemp = found && { atMs: found.atMs, c: found.c, fromCommand: theirs !== null }

    // Nobody on the list yet: what the crew answered on the card stands for them.
    const listed: VictimRow[] = people.length === 0 && typed !== null ? [{ ...NOBODY_YET, ...jacketColumns(typed) }] : people
    // What the crew said it is looking for also answers it, for one person.
    const worn = typed === null || people.length > 0 ? IN_A_JACKET.includes(object) && inWater.length <= 1 : false
    const asSaid = !worn
      ? listed
      : (listed.length > 0 ? listed : [NOBODY_YET]).map((p) => (jacketOf(p) === 'unknown' ? { ...p, ...jacketColumns('yes') } : p))
    // Reported and not on the list: the clock runs for them too, with nothing known about them.
    const notListed = people.length > 0 ? peopleNotListed(incident, people.length) : 0
    const applies = object.startsWith('person_') || (incident ? maySomebodyBeInTheWater(incident) : object === '')
    const least = leastTime(asSaid, {
      waterTempC: waterTemp?.c ?? null,
      elapsedMinutes: elapsedMin,
      waveHeightFt: command?.waves?.heightFt ?? null,
    }, notListed)
    const estimate = applies && least ? least.estimate : null
    const notKnown = since === null ? NO_ENTRY : elapsedMin === null ? NOT_YET : NO_TEMP
    return {
      picture,
      applies,
      ended: least === null,
      waterTemp,
      since,
      elapsedMin,
      jacket: least?.jacket ?? 'unknown',
      who: least?.who ?? null,
      estimate,
      left: !applies || !least ? null : estimate ? timeLeftText(estimate, elapsedMin!) : dangerWithoutTime(least.jacket, least.facts, notKnown, waterTemp ? isCold((waterTemp.c * 9) / 5 + 32) : false),
      note: applies && least ? unconsciousNote(faceDownOf(least.jacket, least.facts)) : null,
      others: least?.others ?? null,
      person,
      count: inWater.length,
    }
  }, [picture, incident, lkp, conditions, hours, people, typed, nowMs])
}

/** Somebody about whom nothing has been said. */
const NOBODY_YET: VictimRow = { id: '', incident_id: '', created_at: '' }
/** Command's words for what is missing. */
const NO_TEMP = 'Unknown: no water temperature'
const NO_ENTRY = 'Unknown: the time they went in is not entered'
const NOT_YET = 'Not started: the time they went in is later than this'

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

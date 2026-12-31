import { useMemo } from 'react'
import { usePeople } from '@/hooks/usePeople'
import { canUpdateIncident, recordsForSearch } from '@/lib/incident'
import {
  latestConditions,
  searchDatum,
  searchLkp,
  type Conditions,
  type LkpChoice,
  type SearchLkpAnswer,
} from '@/lib/searchDatum'
import type { DatumResult } from '@/lib/sar'
import type { Incident, SarRecord } from '@/lib/types'
import { driftsAs } from '@/lib/victim'
import { useAuth } from '@/store/useAuth'
import { useIncidents } from '@/store/useIncidents'
import { useSarRecords } from '@/store/useSarRecords'
import { useSearchAreas } from '@/store/useSearchAreas'
import { isFor, useSearchPlan } from '@/store/useSearchPlan'
import { useTeams } from '@/store/useTeams'

export interface SearchPicture extends SearchLkpAnswer {
  incident: Incident | null
  /** Command runs this search; this crew joined it. */
  joined: boolean
  /** This search's records only (`recordsForSearch`). */
  records: SarRecord[]
  conditions: Conditions
}

const NO_CHOICE: LkpChoice = {}

/**
 * The search this crew is on: its records, the LKP in use and the latest
 * conditions. Every screen that shows any of them reads it here.
 */
export function useSearchPicture(): SearchPicture {
  const activeTeamId = useTeams((s) => s.activeTeamId)
  const incident = useIncidents((s) => s.activeIncident(activeTeamId))
  const me = useAuth((s) => s.user?.id ?? null)
  const all = useSarRecords((s) => s.visible())
  const searchId = incident?.id ?? null
  const fromHistory = useSearchAreas((s) => (searchId ? (s.lkpByIncident[searchId] ?? null) : null))
  const choice = useSearchPlan((s) => (isFor(s.searchId, searchId) ? s.lkpChoice : NO_CHOICE))
  const person = driftsAs(usePeople(searchId))
  const joined = incident !== null && !canUpdateIncident(incident, me, activeTeamId)

  const records = useMemo(() => recordsForSearch(all, activeTeamId, searchId), [all, activeTeamId, searchId])
  return useMemo(
    () => ({
      incident,
      joined,
      records,
      conditions: latestConditions(records),
      ...searchLkp({ records, incident, commandLkp: fromHistory, joined, choice, person }),
    }),
    [incident, joined, records, fromHistory, choice, person],
  )
}

/** The same, with the datum worked out for `now`. */
export function useSearchDatum(now: Date): SearchPicture & { datum: DatumResult | null } {
  const picture = useSearchPicture()
  const atMs = now.getTime()
  return useMemo(
    () => ({ ...picture, datum: picture.lkp ? searchDatum(picture.lkp, picture.records, atMs) : null }),
    [picture, atMs],
  )
}

/**
 * Start: the draft becomes a search, at once and with or without signal.
 *
 * The incident, the person and the start's entry on the record go into the
 * queues they always wait in, in that order. The id was chosen with the
 * draft, so a second press finds the search the first one made.
 */
import { adoptLkp, adoptOwn, untaggedFor } from '@/lib/adopt'
import { newIncidentNumber } from '@/lib/incident'
import { currentLkp } from '@/lib/searchDatum'
import type { Incident } from '@/lib/types'
import { forgetPlace } from '@/lib/wizard/incidentRow'
import { startRows, type StartDraft } from '@/lib/wizard/start'
import { myself, useAnswers } from '@/store/useAnswers'
import { useIncidents } from '@/store/useIncidents'
import { useSarRecords } from '@/store/useSarRecords'
import { useTeams } from '@/store/useTeams'
import { useVictims } from '@/store/useVictims'

let busy: Promise<Incident | null> | null = null

/** The search, or null when nobody is signed in and nothing was kept. */
export function startSearch(draft: StartDraft): Promise<Incident | null> {
  busy ??= start(draft).finally(() => {
    busy = null
  })
  return busy
}

async function start(draft: StartDraft): Promise<Incident | null> {
  const incidents = useIncidents.getState()
  const there = incidents.visible().find((i) => i.id === draft.incidentId)
  if (there) return there

  const team_id = useTeams.getState().activeTeamId
  const number = newIncidentNumber(new Date(), draft.incidentId)
  const rows = startRows(draft, number, myself(), Date.now())
  const created = await incidents.openIncident({
    id: draft.incidentId,
    incident_number: number,
    incident_type: String(rows.incident.incident_type),
    incident_name: String(rows.incident.incident_name ?? ''),
    team_id,
    wizard_row: rows.incident,
    wait: false,
  })
  if (!created) return null
  if (rows.people.length > 0) await useVictims.getState().add(created.id, rows.people, true)
  await useAnswers.getState().say(created.id, rows.entry.description, rows.entry.details)
  void takeAlong(created)
  return created
}

/**
 * What was logged before the search existed (lib/adopt). Teammates' phones
 * put theirs on it themselves; the position counts at once.
 */
async function takeAlong(created: Incident): Promise<void> {
  const lkp = currentLkp(untaggedFor(created, useSarRecords.getState().visible()))
  await adoptOwn(created)
  const patch = lkp && (await adoptLkp(created, lkp))
  // Words or "not known" on the start screen say nothing about this position.
  if (patch) await useIncidents.getState().updateIncident(created.id, { ...patch, ...forgetPlace(created, { lat: patch.lkp_lat, lng: patch.lkp_lng }) })
}

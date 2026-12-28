import { useEffect, useMemo } from 'react'
import { useAlerts } from '@/store/useAlerts'
import { useAssignments } from '@/store/useAssignments'
import { useIncidents } from '@/store/useIncidents'
import { useIncidentShare, unitName } from '@/store/useIncidentShare'
import { useJoinRequests } from '@/store/useJoinRequests'
import { useSarRecords } from '@/store/useSarRecords'
import { useSection } from '@/store/useSection'
import { useSos } from '@/store/useSos'
import { useFormat } from '@/hooks/useFormat'
import { useFieldIdentity, useIncidentAssignments, useIncidentHazards, useIncidentMessages } from '@/hooks/useIncidentFeeds'
import { collectAlerts } from '@/lib/alerts'
import { isForAnyCrew, isIncoming, isMine } from '@/lib/command'
import { answeredSos, type SosEvent } from '@/lib/sos'

const NONE: SosEvent[] = []

/** Turns what arrives into news. Mounted once, in `App`, beside the feeds. */
export function useAlertFeed(): void {
  const { incidentId, userId, unitId } = useFieldIdentity()
  const tasks = useIncidentAssignments(incidentId)
  const messages = useIncidentMessages(incidentId)
  const hazards = useIncidentHazards(incidentId)
  const events = useSos((s) => (incidentId ? s.others[incidentId] : undefined)) ?? NONE
  const allRecords = useSarRecords((s) => s.visible())
  const incidents = useIncidents((s) => s.visible())
  const units = useIncidentShare((s) => s.units)
  const seen = useSos((s) => s.seen)
  const fmt = useFormat()

  useEffect(() => {
    if (!userId) return
    useAlerts.getState().forUser(userId)
    const { alerts, learned } = collectAlerts(
      {
        userId,
        unitId,
        incidents,
        incidentId,
        tasks,
        messages,
        hazards,
        events,
        records: allRecords.filter((r) => incidentId !== null && r.incident_id === incidentId),
        icId: incidents.find((i) => i.id === incidentId)?.current_ic_id ?? null,
        nameOf: (id) => {
          const u = units.find((x) => x.user_id === id)
          return u ? unitName(u) : null
        },
        took: useAssignments.getState().took,
        sosAnswered: answeredSos(seen, messages, userId),
        position: fmt.position,
        nowMs: Date.now(),
      },
      useAlerts.getState().known,
    )
    useAlerts.getState().tell(alerts, learned)
  }, [userId, unitId, incidentId, incidents, tasks, messages, hazards, events, allRecords, units, seen, fmt])

  // Answers to requests to join, and requests for the search this person runs
  // or opened. The database decides who may read them; the list is empty for others.
  const runs = incidents.some((i) => i.id === incidentId && (i.current_ic_id === userId || i.created_by === userId))
    ? incidentId
    : null
  useEffect(() => {
    if (!userId) return
    const off = useJoinRequests.getState().subscribe(userId, runs)
    // Read now and every minute as well: the live link may never come up, or go quiet without saying so.
    const read = () => {
      if (runs) void useJoinRequests.getState().loadIncoming(runs)
    }
    read()
    const timer = setInterval(read, 60_000)
    return () => {
      clearInterval(timer)
      off()
    }
  }, [userId, runs])

  // On the page where it is answered, the banner has done its work.
  const tab = useSection((s) => s.tab)
  const list = useAlerts((s) => s.list)
  useEffect(() => {
    const here = list.filter((a) => a.section === tab)
    if (here.length === 0) return
    const timer = setTimeout(() => {
      for (const a of here) useAlerts.getState().dismiss(a.id)
    }, 8_000)
    return () => clearTimeout(timer)
  }, [tab, list])
}

/** Messages not read and tasks not started: the number on the Search button. */
export function useOpenOrders(): number {
  const { incidentId, userId, unitId } = useFieldIdentity()
  const tasks = useIncidentAssignments(incidentId)
  const messages = useIncidentMessages(incidentId)
  return useMemo(
    () =>
      messages.filter((m) => !m.read_at && isIncoming(m, userId, unitId)).length +
      tasks.filter((a) => a.status === 'assigned' && (isMine(a, userId, unitId) || isForAnyCrew(a))).length,
    [messages, tasks, userId, unitId],
  )
}

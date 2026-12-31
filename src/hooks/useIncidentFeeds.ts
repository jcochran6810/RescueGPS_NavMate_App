import { readFromCommand, subscribeIncidentRecords } from '@/lib/liveRecords'
import { useEffect, useMemo } from 'react'
import { useAuth } from '@/store/useAuth'
import { useIncidents } from '@/store/useIncidents'
import { useTeams } from '@/store/useTeams'
import { ownUnitId, useIncidentShare } from '@/store/useIncidentShare'
import { useAssignments, withPendingStatus } from '@/store/useAssignments'
import { useOwnUnit } from '@/store/useOwnUnit'
import { useMessages, visibleMessages } from '@/store/useMessages'
import { useSos } from '@/store/useSos'
import { useHazards, visibleHazards } from '@/store/useHazards'
import { useSearchAreas, withPendingMarks } from '@/store/useSearchAreas'
import { useCatchPoints, visibleCatchPoints } from '@/store/useCatchPoints'
import { useVictims } from '@/store/useVictims'
import { useAnswers } from '@/store/useAnswers'
import type { CatchPoint, FieldAssignment, FieldMessage, IncidentHazard, SearchArea } from '@/lib/command'
import type { CommandLkp } from '@/store/useSearchAreas'

/**
 * How often the incident row and the LKP are re-read, and queued writes
 * retried — the fallback for a Realtime socket that has dropped or gone quiet.
 */
const LKP_REFRESH_MS = 60_000

/** Who this crew is on the current search: the three keys everything filters by. */
export function useFieldIdentity(): {
  incidentId: string | null
  userId: string | null
  unitId: string | null
} {
  const activeTeamId = useTeams((s) => s.activeTeamId)
  const incidentId = useIncidents((s) => s.activeIncident(activeTeamId)?.id ?? null)
  const userId = useAuth((s) => s.user?.id ?? null)
  const unitId = useIncidentShare((s) => ownUnitId(s, incidentId, userId))
  return { incidentId, userId, unitId }
}

const EMPTY: never[] = []

/** This incident's assignments, with queued status changes applied. */
export function useIncidentAssignments(incidentId: string | null): FieldAssignment[] {
  const cached = useAssignments((s) => (incidentId ? s.byIncident[incidentId] : undefined))
  const pending = useAssignments((s) => s.pending)
  return useMemo(
    () => withPendingStatus(cached ?? EMPTY, pending),
    [cached, pending],
  )
}

export function useIncidentMessages(incidentId: string | null): FieldMessage[] {
  const cached = useMessages((s) => (incidentId ? s.byIncident[incidentId] : undefined))
  const outbox = useMessages((s) => s.outbox)
  const receipts = useMessages((s) => s.receipts)
  const seen = useMessages((s) => s.seen)
  return useMemo(
    () => (incidentId ? visibleMessages(cached ?? EMPTY, outbox, receipts, incidentId, seen) : EMPTY),
    [cached, outbox, receipts, incidentId, seen],
  )
}

export function useIncidentHazards(incidentId: string | null): IncidentHazard[] {
  const cached = useHazards((s) => (incidentId ? s.byIncident[incidentId] : undefined))
  const outbox = useHazards((s) => s.outbox)
  return useMemo(
    () => (incidentId ? visibleHazards(cached ?? EMPTY, outbox, incidentId) : EMPTY),
    [cached, outbox, incidentId],
  )
}

/** Catch points on this search (NW5): crews' and command's, plus any still to send. */
export function useIncidentCatchPoints(incidentId: string | null): CatchPoint[] {
  const cached = useCatchPoints((s) => (incidentId ? s.byIncident[incidentId] : undefined))
  const outbox = useCatchPoints((s) => s.outbox)
  return useMemo(
    () => (incidentId ? visibleCatchPoints(cached ?? (EMPTY as CatchPoint[]), outbox, incidentId) : (EMPTY as CatchPoint[])),
    [cached, outbox, incidentId],
  )
}

export function useIncidentSearchPicture(incidentId: string | null): {
  areas: SearchArea[]
  lkp: CommandLkp | null
} {
  const areas = useSearchAreas((s) => (incidentId ? s.byIncident[incidentId] : undefined))
  const marks = useSearchAreas((s) => s.pendingMarks)
  const ownerId = useSearchAreas((s) => s.ownerId)
  const lkp = useSearchAreas((s) => (incidentId ? (s.lkpByIncident[incidentId] ?? null) : null))
  return { areas: useMemo(() => withPendingMarks(areas ?? EMPTY, marks, ownerId), [areas, marks, ownerId]), lkp }
}

/**
 * Everything command sends to the field, followed live for the incident this
 * crew is on: assignments, messages, hazards, search areas and the LKP.
 *
 * Mounted once, in `App`, beside the telemetry, for the same reason — a crew
 * on any screen is still on the search and still needs the order that has
 * just come in. Every subscription is filtered to the incident and torn down
 * the moment the incident changes, so a crew never hears a search they have
 * left.
 */
export function useIncidentFeeds(): void {
  const { incidentId, userId, unitId } = useFieldIdentity()

  useEffect(() => {
    if (!incidentId) return
    let gone = false
    const loadOrders = () => {
      void useSos.getState().loadOthers(incidentId)
      void useAssignments.getState().load(incidentId)
      void useMessages.getState().load(incidentId)
      const unit = ownUnitId(useIncidentShare.getState(), incidentId, useAuth.getState().user?.id ?? null)
      if (unit) void useOwnUnit.getState().load(incidentId, unit)
    }
    const loadAll = () => {
      loadOrders()
      void useHazards.getState().load(incidentId)
      void useSearchAreas.getState().load(incidentId)
      void useCatchPoints.getState().load(incidentId)
      // On every screen: the survival clock runs for these people.
      void useVictims.getState().load(incidentId)
      void useAnswers.getState().load(incidentId)
    }
    loadAll()
    // A teammate on the team's search is put on it first (everything command
    // sends is read by participation), then read again — the first reads
    // above may have run before they were on it, and come back empty.
    void useIncidents
      .getState()
      .ensureParticipant(incidentId)
      .then((on) => {
        if (!on || gone) return
        loadAll()
        readFromCommand(incidentId)
      })
    const off = [
      useAssignments.getState().subscribe(incidentId),
      useMessages.getState().subscribe(incidentId),
      useHazards.getState().subscribe(incidentId),
      useSearchAreas.getState().subscribe(incidentId),
      useCatchPoints.getState().subscribe(incidentId),
      useAnswers.getState().subscribe(incidentId),
      // Other crews' SOS on this search.
      useSos.getState().subscribeOthers(incidentId),
      // Closed, suspended, a new IC or a moved LKP, from command.
      useIncidents.getState().subscribeIncident(incidentId),
      // Teammates' waypoints and clues and the subject description, live.
      subscribeIncidentRecords(incidentId),
    ]
    const timer = setInterval(() => {
      void useIncidents.getState().ensureParticipant(incidentId)
      void useIncidents.getState().refresh(incidentId)
      void useSearchAreas.getState().loadLkp(incidentId)
      // Orders too: a live link can go quiet without saying so, and a Stand
      // Down or a changed task must not wait for the crew to reopen the app.
      loadOrders()
      // (Queued writes go through the app-wide sync loop, lib/syncAll.)
    }, LKP_REFRESH_MS)
    // A phone taken out of a pocket: the link was asleep with it.
    const onVisible = () => {
      if (document.visibilityState === 'visible') loadOrders()
    }
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      gone = true
      clearInterval(timer)
      document.removeEventListener('visibilitychange', onVisible)
      for (const f of off) f()
    }
  }, [incidentId])

  // This crew's own unit: command can send it home, or have it wrong.
  useEffect(() => {
    if (!incidentId || !unitId) return
    void useOwnUnit.getState().load(incidentId, unitId)
    return useOwnUnit.getState().subscribe(incidentId, unitId)
  }, [incidentId, unitId])

  // Delivered on receipt: every message that reaches this phone says so.
  const cached = useMessages((s) => (incidentId ? s.byIncident[incidentId] : undefined))
  useEffect(() => {
    if (incidentId && cached) {
      useMessages.getState().markDelivered(incidentId, userId, unitId)
    }
  }, [incidentId, cached, userId, unitId])
}

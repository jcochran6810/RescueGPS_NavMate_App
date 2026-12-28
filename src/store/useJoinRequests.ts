import { create } from 'zustand'
import { createJSONStorage, persist } from 'zustand/middleware'
import { phoneStorage } from '@/lib/phoneStorage'
import { signedInId } from '@/lib/currentUser'
import { supabase, errorMessage } from '@/lib/supabase'
import { useAlerts } from '@/store/useAlerts'
import { useAuth } from '@/store/useAuth'
import { isUnsentIncident, useIncidents, stayOn } from '@/store/useIncidents'
import { useTeams } from '@/store/useTeams'

/**
 * Getting onto a search that somebody else runs, and letting others onto ours.
 *
 * Asking: the request is one row in `join_requests`, and the person running
 * the search answers it on their own device, minutes later. The phone keeps
 * what it asked for and watches that row, so that a yes puts the crew on the
 * search and a no is read, whatever screen is open. It never asks again by
 * itself: `navmate_join_incident` would file a new request after a no.
 *
 * Answering: for the person in charge, the open requests of their search.
 *
 * Also here: the word that protects a search, when it was chosen out of
 * signal. It waits on this phone until the search is on the server, and is
 * removed from the phone the moment it is set.
 */
export interface Asked {
  incidentId: string
  number: string
  userId: string
  at: string
}

export interface JoinRequest {
  id: string
  incident_id: string
  requester_id: string
  created_at: string
  /** Null: the database gave no name. */
  name: string | null
}

interface WaitingPassword {
  userId: string
  word: string
}

interface JoinState {
  asked: Asked[]
  incoming: JoinRequest[]
  /** By incident. */
  passwords: Record<string, WaitingPassword>

  /** Remember a request that has just gone to the person in charge. */
  wait: (incidentId: string, number: string) => void
  /** Look for the answers to this account's requests. */
  check: () => Promise<void>
  /** Take a request back. False when command still sees it. */
  withdraw: (incidentId: string) => Promise<boolean>

  loadIncoming: (incidentId: string) => Promise<void>
  answer: (request: JoinRequest, yes: boolean) => Promise<boolean>

  /** 'waiting' when it goes later, by itself. */
  setPassword: (incidentId: string, word: string) => Promise<'set' | 'waiting' | 'not_allowed'>
  flushPasswords: () => Promise<void>

  /** Live: the answers to our requests, and requests for a search we run. */
  subscribe: (userId: string, runs: string | null) => () => void
}

const online = () => typeof navigator === 'undefined' || navigator.onLine
const me = () => useAuth.getState().user?.id ?? null

/** The news that somebody asks to join, by search and request. */
const askId = (r: { id: string; incident_id: string }) => `join-ask:${r.incident_id}:${r.id}`

let checking: Promise<void> | null = null

export const useJoinRequests = create<JoinState>()(
  persist(
    (set, get) => ({
      asked: [],
      incoming: [],
      passwords: {},

      wait: (incidentId, number) => {
        const userId = me()
        if (!userId) return
        set({
          asked: [
            ...get().asked.filter((a) => a.incidentId !== incidentId || a.userId !== userId),
            { incidentId, number, userId, at: new Date().toISOString() },
          ],
        })
      },

      check: () => {
        const userId = me()
        const mine = get().asked.filter((a) => a.userId === userId)
        if (!userId || mine.length === 0 || !online()) return Promise.resolve()
        checking ??= (async () => {
          const { data, error } = await supabase
            .from('join_requests')
            .select('id, incident_id, status, resolver_message, created_at')
            .eq('requester_id', userId)
            .in('incident_id', mine.map((a) => a.incidentId))
            .order('created_at', { ascending: false })
          if (error) {
            console.warn('reading join requests failed', errorMessage(error))
            return
          }
          for (const a of mine) {
            // The newest one: an older no does not answer a later request.
            const row = ((data ?? []) as { id: string; incident_id: string; status: string; resolver_message: string | null }[]).find(
              (r) => r.incident_id === a.incidentId,
            )
            if (!row || row.status === 'pending') continue
            // Said yes, but the search itself did not come through: next time.
            if (row.status === 'approved' && !(await joined(a, row.id))) continue
            set({ asked: get().asked.filter((x) => x.incidentId !== a.incidentId || x.userId !== userId) })
            if (row.status === 'declined' || row.status === 'expired') {
              tell(row.id, {
                title: row.status === 'declined' ? `${a.number}: command said no` : `${a.number}: nobody answered`,
                body:
                  row.status === 'declined'
                    ? row.resolver_message?.trim() || 'No reason was given. Ask on the radio.'
                    : 'Your request has run out. Ask again, or call on the radio.',
              })
            }
          }
        })().finally(() => {
          checking = null
        })
        return checking
      },

      withdraw: async (incidentId) => {
        const userId = me()
        let gone = false
        if (online() && userId) {
          const { data, error } = await supabase
            .from('join_requests')
            .update({ status: 'cancelled' })
            .eq('incident_id', incidentId)
            .eq('requester_id', userId)
            .eq('status', 'pending')
            .select('id')
          // Until RescueGPS's s76 update the database refuses this one.
          if (error) console.warn('taking the request back failed', errorMessage(error))
          gone = !error && (data ?? []).length > 0
        }
        set({ asked: get().asked.filter((a) => a.incidentId !== incidentId || a.userId !== userId) })
        return gone
      },

      loadIncoming: async (incidentId) => {
        if (!online() || !(await signedInId())) return
        const { data, error } = await supabase
          .from('join_requests')
          .select('id, incident_id, requester_id, created_at')
          .eq('incident_id', incidentId)
          .eq('status', 'pending')
          .order('created_at', { ascending: true })
        if (error) {
          console.warn('loading join requests failed', errorMessage(error))
          return
        }
        const rows = (data ?? []) as Omit<JoinRequest, 'name'>[]
        const known = new Map(get().incoming.map((r) => [r.id, r.name]))
        const names = new Map<string, string>()
        const without = rows.filter((r) => !known.get(r.id)).map((r) => r.requester_id)
        if (without.length > 0) {
          const people = await supabase.from('profiles').select('id, call_sign, full_name').in('id', without)
          for (const p of (people.data ?? []) as { id: string; call_sign: string | null; full_name: string | null }[]) {
            const name = p.call_sign?.trim() || p.full_name?.trim()
            if (name) names.set(p.id, name)
          }
        }
        const incoming = rows.map((r) => ({ ...r, name: known.get(r.id) ?? names.get(r.requester_id) ?? null }))
        set({ incoming })
        // Taken back, or answered on another screen: no longer news.
        const open = new Set(rows.map((r) => askId(r)))
        for (const a of useAlerts.getState().list) {
          if (a.id.startsWith(`join-ask:${incidentId}:`) && !open.has(a.id)) useAlerts.getState().dismiss(a.id)
        }
        const number = useIncidents.getState().visible().find((i) => i.id === incidentId)?.incident_number ?? 'your search'
        useAlerts.getState().tell(
          incoming.map((r) => ({
            id: askId(r),
            at: r.created_at,
            title: `${r.name ?? 'Another crew'} asks to join`,
            body: `${number}. Say yes or no.`,
            urgent: true,
            section: 'incident' as const,
          })),
        )
      },

      answer: async (request, yes) => {
        const { data, error } = await supabase
          .from('join_requests')
          .update({ status: yes ? 'approved' : 'declined', resolved_by: me() })
          .eq('id', request.id)
          .eq('status', 'pending')
          .select('id')
        if (error) console.warn('answering a join request failed', errorMessage(error))
        // 0 rows is a refusal too: answered on another screen, or no longer ours to answer.
        const ok = !error && (data ?? []).length > 0
        if (ok) set({ incoming: get().incoming.filter((r) => r.id !== request.id) })
        else await get().loadIncoming(request.incident_id)
        useAlerts.getState().dismiss(askId(request))
        return ok
      },

      setPassword: async (incidentId, word) => {
        const userId = me()
        if (!userId) return 'waiting'
        set({ passwords: { ...get().passwords, [incidentId]: { userId, word } } })
        return trySetting(incidentId)
      },

      flushPasswords: async () => {
        if (!online()) return
        const userId = me()
        for (const [id, p] of Object.entries(get().passwords)) {
          if (p.userId !== userId) continue
          const r = await trySetting(id)
          if (r === 'waiting') continue
          const number = useIncidents.getState().visible().find((i) => i.id === id)?.incident_number ?? 'your search'
          tell(`password:${id}:${r}`, {
            title: r === 'set' ? 'The join password is set' : 'The join password was refused',
            body: r === 'set' ? `${number}.` : `${number}. Only the person in charge can set it.`,
            urgent: false,
          })
        }
      },

      subscribe: (userId, runs) => {
        const channel = supabase
          .channel(`navmate-join-${userId}-${runs ?? 'none'}`)
          .on(
            'postgres_changes',
            { event: 'UPDATE', schema: 'public', table: 'join_requests', filter: `requester_id=eq.${userId}` },
            () => void get().check(),
          )
        if (runs) {
          channel.on(
            'postgres_changes',
            { event: '*', schema: 'public', table: 'join_requests', filter: `incident_id=eq.${runs}` },
            () => void get().loadIncoming(runs),
          )
        }
        channel.subscribe((status) => {
          if (status !== 'SUBSCRIBED') return
          void get().check()
          if (runs) void get().loadIncoming(runs)
        })
        return () => void supabase.removeChannel(channel)
      },
    }),
    {
      name: 'navmate.join.v1',
      storage: createJSONStorage(() => phoneStorage),
      partialize: (s) => ({ asked: s.asked, passwords: s.passwords }),
    },
  ),
)

function tell(id: string, a: { title: string; body: string; urgent?: boolean }): void {
  useAlerts.getState().tell([
    { id: `join:${id}`, at: new Date().toISOString(), section: 'incident', urgent: a.urgent ?? true, title: a.title, body: a.body },
  ])
}

/** Command said yes. False while the search could not be read yet. */
async function joined(a: Asked, requestId: string): Promise<boolean> {
  const now = useIncidents.getState().activeIncident(useTeams.getState().activeTeamId)
  if (now && now.id !== a.incidentId) {
    // On another search by now: not moved without asking.
    tell(requestId, {
      title: `Command said yes: ${a.number}`,
      body: `You are still on ${now.incident_number}. Leave it, then join ${a.number} from the list.`,
    })
    return true
  }
  stayOn(a.incidentId)
  useIncidents.setState({ currentIncidentId: a.incidentId })
  await useIncidents.getState().load()
  if (!useIncidents.getState().visible().some((i) => i.id === a.incidentId)) return false
  tell(requestId, { title: `You are on ${a.number}`, body: 'Command said yes. Your orders are under Incident.' })
  return true
}

async function trySetting(incidentId: string): Promise<'set' | 'waiting' | 'not_allowed'> {
  const { passwords } = useJoinRequests.getState()
  const waiting = passwords[incidentId]
  if (!waiting || !online()) return 'waiting'
  // The search has to be on the server first; until then it answers "not allowed".
  if (isUnsentIncident(incidentId) || !(await signedInId())) return 'waiting'
  const r = await useIncidents.getState().setIncidentPassword(incidentId, waiting.word)
  if (r !== 'set' && r !== 'not_allowed') return 'waiting'
  const rest = { ...useJoinRequests.getState().passwords }
  delete rest[incidentId]
  useJoinRequests.setState({ passwords: rest })
  return r
}

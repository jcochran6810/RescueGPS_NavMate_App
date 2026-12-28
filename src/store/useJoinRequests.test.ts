import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Incident } from '@/lib/types'

/**
 * Joining a search that needs a yes. The stand-in keeps `join_requests` the
 * way the database does: an update that is refused, or finds nothing, comes
 * back as success with no rows.
 */
type Row = Record<string, unknown>
let requests: Row[] = []
let refuseUpdate = false
let passwordAnswer = 'set'
const rpc = vi.hoisted(() => vi.fn())

vi.hoisted(() => {
  const map = new Map<string, string>()
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: {
      getItem: (k: string) => map.get(k) ?? null,
      setItem: (k: string, v: string) => void map.set(k, v),
      removeItem: (k: string) => void map.delete(k),
    },
  })
})

vi.mock('@/lib/supabase', () => {
  const table = (name: string) => {
    let patch: Row | null = null
    const tests: ((r: Row) => boolean)[] = []
    const q = {
      select: () => q,
      update: (p: Row) => ((patch = p), q),
      eq: (c: string, v: unknown) => (tests.push((r) => r[c] === v), q),
      in: (c: string, v: unknown[]) => (tests.push((r) => v.includes(r[c])), q),
      order: () => q,
      then: (done: (x: unknown) => void) => {
        if (name === 'profiles') return done({ data: [{ id: 'crew', call_sign: 'Rescue 2', full_name: 'n' }], error: null })
        const hit = requests.filter((r) => tests.every((t) => t(r)))
        if (patch && refuseUpdate) return done({ data: [], error: null })
        if (patch) for (const r of hit) Object.assign(r, patch)
        // Newest first, as asked for.
        done({ data: [...hit].sort((a, b) => String(b.created_at).localeCompare(String(a.created_at))), error: null })
      },
    }
    return q
  }
  return {
    errorMessage: (e: unknown) => String(e),
    supabase: { from: table, rpc, auth: { getSession: async () => ({ data: { session: { user: { id: 'me' } } } }) } },
  }
})

import { useJoinRequests } from './useJoinRequests'
import { useAlerts } from './useAlerts'
import { useAuth } from './useAuth'
import { useIncidents } from './useIncidents'
import { useTeams } from './useTeams'

const incident = (over: Partial<Incident> = {}) =>
  ({ id: 'inc', client_id: 'inc', incident_number: 'INC-7', status: 'active', team_id: null, created_by: 'ic', current_ic_id: 'ic', created_at: '2026-12-28T10:00:00Z', ...over }) as Incident

const store = () => useJoinRequests.getState()
const told = () => useAlerts.getState().list.map((a) => `${a.title} | ${a.body}`)
const ask = (over: Row = {}): Row => ({
  id: 'r1', incident_id: 'inc', requester_id: 'me', status: 'pending', resolver_message: null, created_at: '2026-12-28T12:00:00Z', ...over,
})

beforeEach(() => {
  vi.stubGlobal('navigator', { onLine: true })
  requests = []
  refuseUpdate = false
  passwordAnswer = 'set'
  rpc.mockReset()
  rpc.mockImplementation(async () => ({ data: passwordAnswer, error: null }))
  useAuth.setState({ user: { id: 'me' } } as never)
  useTeams.setState({ activeTeamId: null } as never)
  useAlerts.setState({ list: [], known: {}, muted: true })
  useJoinRequests.setState({ asked: [], incoming: [], passwords: {} })
  useIncidents.setState({
    cache: [], pending: [], failed: [], ownerId: 'me', currentIncidentId: null,
    load: async () => useIncidents.setState({ cache: [incident()] }),
  } as never)
})

describe('asking to join', () => {
  it('puts the crew on the search when command says yes, and says so', async () => {
    requests = [ask()]
    store().wait('inc', 'INC-7')
    await store().check()
    expect(store().asked).toHaveLength(1)
    expect(told()).toEqual([])

    requests[0].status = 'approved'
    await store().check()
    expect(useIncidents.getState().currentIncidentId).toBe('inc')
    expect(useIncidents.getState().activeIncident(null)?.id).toBe('inc')
    expect(store().asked).toEqual([])
    expect(told()).toEqual(['You are on INC-7 | Command said yes. Your orders are under Incident.'])
    // It never asks again by itself: that would file a new request.
    expect(rpc).not.toHaveBeenCalled()
  })

  it('keeps trying when the yes arrived but the search did not', async () => {
    const load = useIncidents.getState().load
    useIncidents.setState({ load: async () => {} } as never)
    requests = [ask({ status: 'approved' })]
    store().wait('inc', 'INC-7')
    await store().check()
    expect(told()).toEqual([])
    expect(store().asked).toHaveLength(1)
    useIncidents.setState({ load } as never)
    await store().check()
    expect(told()).toHaveLength(1)
    expect(store().asked).toEqual([])
  })

  it("shows command's reason for a no, and reads the newest request, not an old answer", async () => {
    requests = [ask({ id: 'old', status: 'declined', created_at: '2026-12-28T09:00:00Z' }), ask()]
    store().wait('inc', 'INC-7')
    await store().check()
    expect(told()).toEqual([])
    Object.assign(requests[1], { status: 'declined', resolver_message: 'Enough boats. Stand by at the ramp.' })
    await store().check()
    expect(told()).toEqual(['INC-7: command said no | Enough boats. Stand by at the ramp.'])
    expect(useIncidents.getState().currentIncidentId).toBeNull()
  })

  it('does not move a crew that is on another search by now', async () => {
    useIncidents.setState({ cache: [incident({ id: 'mine', client_id: 'mine', incident_number: 'INC-9', created_by: 'me' })], currentIncidentId: 'mine' })
    requests = [ask({ status: 'approved' })]
    store().wait('inc', 'INC-7')
    await store().check()
    expect(useIncidents.getState().currentIncidentId).toBe('mine')
    expect(told()[0]).toContain('You are still on INC-9')
  })

  it('takes a request back, and says when command still sees it', async () => {
    requests = [ask()]
    store().wait('inc', 'INC-7')
    expect(await store().withdraw('inc')).toBe(true)
    expect(requests[0].status).toBe('cancelled')
    expect(store().asked).toEqual([])

    requests = [ask()]
    refuseUpdate = true
    store().wait('inc', 'INC-7')
    expect(await store().withdraw('inc')).toBe(false)
    expect(store().asked).toEqual([])
  })
})

describe('answering, as the person in charge', () => {
  beforeEach(() => useIncidents.setState({ cache: [incident({ created_by: 'me', current_ic_id: 'me' })], currentIncidentId: 'inc' }))

  it('tells of a request by name, once, and saves the answer', async () => {
    requests = [ask({ requester_id: 'crew' })]
    await store().loadIncoming('inc')
    await store().loadIncoming('inc')
    expect(told()).toEqual(['Rescue 2 asks to join | INC-7. Say yes or no.'])
    expect(await store().answer(store().incoming[0], true)).toBe(true)
    expect(requests[0]).toMatchObject({ status: 'approved', resolved_by: 'me' })
    expect(store().incoming).toEqual([])
    expect(told()).toEqual([])
  })

  it('puts the news away when the crew takes the request back', async () => {
    requests = [ask({ requester_id: 'crew' }), ask({ id: 'r2', requester_id: 'crew2', created_at: '2026-12-28T12:01:00Z' })]
    await store().loadIncoming('inc')
    expect(told()).toHaveLength(2)
    requests[0].status = 'cancelled'
    // The phone was restarted meanwhile: the news is kept, the list is not.
    useJoinRequests.setState({ incoming: [] })
    await store().loadIncoming('inc')
    expect(told()).toEqual(['Another crew asks to join | INC-7. Say yes or no.'])
  })

  it('does not say saved when the database changed nothing', async () => {
    requests = [ask({ requester_id: 'crew' })]
    await store().loadIncoming('inc')
    refuseUpdate = true
    expect(await store().answer(store().incoming[0], false)).toBe(false)
    expect(store().incoming).toHaveLength(1)
  })
})

describe('the join password', () => {
  it('waits for signal and for the search, then is set and removed from the phone', async () => {
    vi.stubGlobal('navigator', { onLine: false })
    useIncidents.setState({ pending: [{ kind: 'create', incident: incident({ created_by: 'me' }) }] })
    expect(await store().setPassword('inc', 'word')).toBe('waiting')
    vi.stubGlobal('navigator', { onLine: true })
    // Back in signal, the search itself not sent yet: asked now it would be refused.
    await store().flushPasswords()
    expect(rpc).not.toHaveBeenCalled()
    useIncidents.setState({ pending: [], cache: [incident({ created_by: 'me' })] })
    await store().flushPasswords()
    expect(rpc).toHaveBeenCalledWith('navmate_set_incident_password', { p_incident_id: 'inc', p_password: 'word' })
    expect(store().passwords).toEqual({})
    expect(localStorage.getItem('navmate.join.v1')).not.toContain('word"')
    expect(told()).toEqual(['The join password is set | INC-7.'])
  })

  it('stops trying when it is refused, and says so', async () => {
    passwordAnswer = 'not_allowed'
    expect(await store().setPassword('inc', 'word')).toBe('not_allowed')
    expect(store().passwords).toEqual({})
  })
})

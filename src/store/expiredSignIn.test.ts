import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest'

/**
 * Out of signal with a sign-in that has run out (it lasts about an hour), and
 * a sign-in the server has ended. Both must leave the crew recording. Uses the
 * real Supabase client, whose "no session" answer was the fault: only the
 * network is made up.
 */
const net = vi.hoisted(() => {
  const mem = new Map<string, string>()
  const ls = {
    getItem: (k: string) => mem.get(k) ?? null,
    setItem: (k: string, v: string) => void mem.set(k, v),
    removeItem: (k: string) => void mem.delete(k),
    clear: () => mem.clear(),
    key: (i: number) => [...mem.keys()][i] ?? null,
    get length() {
      return mem.size
    },
  }
  ;(globalThis as { localStorage?: unknown }).localStorage = ls
  return { ls, answer: (() => Promise.reject(new TypeError('Failed to fetch'))) as (url: string, init?: RequestInit) => Promise<Response>, asked: [] as string[] }
})

// The client of the app as it runs now: a new one each time it is opened.
const app = vi.hoisted(() => ({ client: null as unknown as SupabaseClient }))
vi.mock('@/lib/supabase', () => ({
  PHOTO_BUCKET: 'waypoint-photos',
  errorMessage: (e: unknown) => String((e as { message?: string })?.message ?? e),
  supabase: {
    get auth() {
      return app.client.auth
    },
    from: (t: string) => app.client.from(t),
    rpc: (...a: Parameters<SupabaseClient['rpc']>) => app.client.rpc(...a),
  },
}))

import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import { SIGN_IN_KEY, SUPABASE_URL } from '@/lib/supabaseUrl'
import { currentUserId } from '@/lib/currentUser'
import { KEEP_OPEN_MS, PERSON_KEY } from '@/lib/person'
import { useAuth } from './useAuth'
import { useWaypoints } from './useWaypoints'
import { useSarRecords } from './useSarRecords'
import { useIncidents } from './useIncidents'
import { useVessels } from './useVessels'
import { useHazards } from './useHazards'
import { useCatchPoints } from './useCatchPoints'
import { useMessages } from './useMessages'
import { useSearchAreas } from './useSearchAreas'
import { useIncidentShare } from './useIncidentShare'

const A = '11111111-1111-4111-8111-111111111111'
const B = '22222222-2222-4222-8222-222222222222'

const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url')
function signIn(id: string, secondsLeft: number) {
  const exp = Math.floor(Date.now() / 1000) + secondsLeft
  return {
    access_token: `${b64({ alg: 'HS256', typ: 'JWT' })}.${b64({ sub: id, exp })}.sig`,
    token_type: 'bearer',
    expires_in: 3600,
    expires_at: exp,
    refresh_token: `r-${id}`,
    user: { id, aud: 'authenticated', user_metadata: {}, app_metadata: {}, created_at: '' },
  }
}
const store = (s: object) => net.ls.setItem(SIGN_IN_KEY, JSON.stringify(s))
const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })

const newClient = () => {
  app.client = createClient(SUPABASE_URL, 'key', {
    auth: { storageKey: SIGN_IN_KEY, storage: net.ls, persistSession: true, autoRefreshToken: true, detectSessionInUrl: false },
    global: {
      fetch: (url: RequestInfo | URL, init?: RequestInit) => {
        net.asked.push(String(url))
        return net.answer(String(url), init)
      },
    },
  })
}

let stop = () => {}
/** The app started again: nothing in memory, only what is stored. */
async function openApp(waitMs = 60_000) {
  stop()
  await app.client?.auth.dispose()
  newClient()
  useAuth.setState({ session: null, user: null, signedOut: false, profile: null, ready: false })
  stop = useAuth.getState().init()
  await vi.advanceTimersByTimeAsync(waitMs)
}

beforeEach(() => {
  vi.useFakeTimers({ now: new Date('2026-08-01T10:00:00Z') })
  vi.stubGlobal('navigator', { onLine: true })
  net.ls.clear()
  net.asked.length = 0
  net.answer = () => Promise.reject(new TypeError('Failed to fetch'))
  useWaypoints.getState().clearLocal()
  useSarRecords.getState().clearLocal()
  useIncidents.getState().clearLocal()
  useVessels.getState().clearLocal()
  useHazards.getState().clearLocal()
  useCatchPoints.getState().clearLocal()
  useMessages.getState().clearLocal()
  useSearchAreas.setState({ byIncident: {}, pendingMarks: [], ownerId: null })
  useIncidentShare.setState({ queue: [], lastPublishedAt: 0, sending: false })
  const stores = [useWaypoints, useSarRecords, useIncidents, useVessels, useHazards, useCatchPoints, useMessages]
  for (const s of stores as unknown as { setState: (n: object) => void }[]) s.setState({ syncing: false })
})

afterEach(async () => {
  stop()
  stop = () => {}
  await app.client.auth.dispose()
  vi.useRealTimers()
})

describe('out of signal, the sign-in run out', () => {
  it('the Supabase client itself answers "no session": why this exists', async () => {
    store(signIn(A, -60))
    newClient()
    const asked = app.client.auth.getSession()
    await vi.advanceTimersByTimeAsync(60_000)
    expect((await asked).data.session).toBeNull()
    expect(net.ls.getItem(SIGN_IN_KEY)).not.toBeNull()
  })

  it('the app opens at once, for the same person', async () => {
    store(signIn(A, -60))
    await openApp(0)
    expect(useAuth.getState()).toMatchObject({ ready: true, user: { id: A }, signedOut: false })
    await vi.advanceTimersByTimeAsync(60_000)
    expect(useAuth.getState()).toMatchObject({ ready: true, user: { id: A }, signedOut: false })
  })

  it('everything a crew records is kept, and saving answers within seconds', async () => {
    store(signIn(A, -60))
    await openApp()
    // Past the minute in which the client repeats its last failure.
    await vi.advanceTimersByTimeAsync(120_000)

    const work = Promise.all([
      useWaypoints.getState().create({ name: 'Hat', lat: 29, lon: -95, note: '' }),
      useSarRecords.getState().createRecord({
        kind: 'clue', lat: 29, lon: -95, recorded_at: new Date().toISOString(), payload: {} as never, note: '',
      }),
      useIncidents.getState().openIncident({ incident_type: 'person_overboard' as never, incident_name: 'x' }),
      useVessels.getState().addVessel({ name: 'Boat', callsign: '', draft_m: 1 } as never),
      useHazards.getState().report('inc', { hazard_type: 'debris' as never, severity: 'high' as never, lat: 1, lon: 2 }),
      useCatchPoints.getState().report('inc', { kind: 'strainer' as never, lat: 1, lon: 2 }),
      useMessages.getState().send('inc', 'We are in the water'),
      useSearchAreas.getState().markSegment({ id: 's1', incident_id: 'inc' } as never, 'searched' as never),
    ])
    await vi.advanceTimersByTimeAsync(3_000)
    const done = await Promise.race([work, Promise.resolve('still waiting')])
    expect(done).not.toBe('still waiting')
    for (const kept of done as unknown[]) expect(kept).toBeTruthy()

    expect(useWaypoints.getState().pending).toHaveLength(1)
    expect(useWaypoints.getState().ownerId).toBe(A)
    expect(useSarRecords.getState().pending).toHaveLength(1)
    expect(useIncidents.getState().pending).toHaveLength(1)
    expect(useVessels.getState().pending).toHaveLength(1)
    expect(useHazards.getState().outbox).toHaveLength(1)
    expect(useCatchPoints.getState().outbox).toHaveLength(1)
    expect(useMessages.getState().outbox).toHaveLength(1)
    expect(useSearchAreas.getState().pendingMarks[0]).toMatchObject({ ownerId: A })
    await vi.advanceTimersByTimeAsync(60_000)
  })

  it('the track keeps recording', async () => {
    store(signIn(A, -60))
    await openApp()
    await vi.advanceTimersByTimeAsync(120_000)
    const p = useIncidentShare.getState().publish(
      { lat: 29, lon: -95, accuracy: 5, timestamp: Date.now(), receivedAt: Date.now() } as never,
      'inc',
    )
    await vi.advanceTimersByTimeAsync(30_000)
    await p
    expect(useIncidentShare.getState().queue).toMatchObject([{ user_id: A }])
  })

  it('goes out under the renewed sign-in when the signal is back', async () => {
    store(signIn(A, -60))
    await openApp()
    await vi.advanceTimersByTimeAsync(120_000)
    const made = useWaypoints.getState().create({ name: 'Hat', lat: 29, lon: -95, note: '' })
    await vi.advanceTimersByTimeAsync(60_000)
    await made
    const rows: unknown[] = []
    net.answer = async (url, init) => {
      if (url.includes('/token')) return json(200, signIn(A, 3600))
      if (url.includes('/rest/v1/waypoints') && init?.method === 'POST') rows.push(JSON.parse(String(init.body)))
      return json(url.includes('/rest/') ? 201 : 200, [])
    }
    await vi.advanceTimersByTimeAsync(120_000)
    const sent = useWaypoints.getState().flush()
    await vi.advanceTimersByTimeAsync(1_000)
    await sent
    expect(rows).toMatchObject([{ user_id: A, name: 'Hat' }])
    expect(useWaypoints.getState().pending).toEqual([])
    expect(useAuth.getState().session?.user.id).toBe(A)
  })

  it('nothing is read as a stranger: the list on the phone stays', async () => {
    store(signIn(A, -60))
    await openApp()
    useWaypoints.setState({ ownerId: A, cache: [{ id: 'w', user_id: A, created_at: '2026-08-01' } as never] })
    // The signal is back for reading, the sign-in is not yet.
    net.answer = async (url) => (url.includes('/token') ? Promise.reject(new TypeError('Failed to fetch')) : json(200, []))
    const load = useWaypoints.getState().load()
    await vi.advanceTimersByTimeAsync(120_000)
    await load
    expect(useWaypoints.getState().cache).toHaveLength(1)
    expect(net.asked.filter((u) => u.includes('/rest/v1/waypoints'))).toEqual([])
  })
})

describe('the server ended the sign-in', () => {
  const refused = async (url: string) =>
    url.includes('/token')
      ? json(400, { code: 'refresh_token_not_found', error_code: 'refresh_token_not_found', msg: 'Invalid Refresh Token' })
      : json(200, [])

  it('keeps the app open for the same person, says so, and sends nothing', async () => {
    store(signIn(A, -60))
    net.answer = refused
    await openApp()
    expect(net.ls.getItem(SIGN_IN_KEY)).toBeNull()
    expect(useAuth.getState()).toMatchObject({ user: { id: A }, session: null, signedOut: true })
    net.asked.length = 0
    const made = useWaypoints.getState().create({ name: 'Hat', lat: 29, lon: -95, note: '' })
    await vi.advanceTimersByTimeAsync(60_000)
    expect(await made).toBeTruthy()
    expect(useWaypoints.getState().pending).toHaveLength(1)
    expect(net.asked.filter((u) => u.includes('/rest/'))).toEqual([])
  })

  it('also after the app was closed, but not for longer than one operational period', async () => {
    store(signIn(A, -60))
    net.answer = refused
    await openApp()
    await vi.advanceTimersByTimeAsync(KEEP_OPEN_MS / 2)
    await openApp(1_000)
    expect(useAuth.getState()).toMatchObject({ user: { id: A }, signedOut: true })
    await vi.advanceTimersByTimeAsync(KEEP_OPEN_MS / 2)
    await openApp(1_000)
    expect(useAuth.getState()).toMatchObject({ user: null, signedOut: false, ready: true })
  })

  it('another person who signs in does not get the first one\'s records', async () => {
    store(signIn(A, -60))
    net.answer = refused
    await openApp()
    const made = useWaypoints.getState().create({ name: 'Of A', lat: 29, lon: -95, note: '' })
    await vi.advanceTimersByTimeAsync(5_000)
    await made
    const sent: string[] = []
    net.answer = async (url, init) => {
      if (url.includes('/token')) return json(200, signIn(B, 3600))
      if (init?.method === 'POST' && url.includes('/waypoints')) sent.push(String(init.body))
      return json(200, [])
    }
    const inB = useAuth.getState().signIn('b@example.test', 'x')
    await vi.advanceTimersByTimeAsync(1_000)
    expect(await inB).toEqual({})
    expect(useAuth.getState()).toMatchObject({ user: { id: B }, signedOut: false })
    const load = useWaypoints.getState().load()
    await vi.advanceTimersByTimeAsync(1_000)
    await load
    expect(useWaypoints.getState().visible()).toEqual([])
    expect(sent).toEqual([])
  })

  it('another person who signs in is not on the first one\'s search, not even for a moment', async () => {
    store(signIn(A, 3600))
    net.answer = async () => json(200, [])
    await openApp()
    const search = { id: 'of-a', status: 'active', team_id: null, client_id: 'of-a', created_by: A }
    useIncidents.setState({ ownerId: A, currentIncidentId: 'of-a', cache: [search as never] })
    expect(useIncidents.getState().activeIncident(null)?.id).toBe('of-a')
    void useAuth.getState().signOut()
    net.answer = async (url) => json(200, url.includes('/token') ? signIn(B, 3600) : [])
    void useAuth.getState().signIn('b@example.test', 'x')
    await vi.advanceTimersByTimeAsync(1_000)
    expect(useAuth.getState().user?.id).toBe(B)
    // Before `load`: this is when the screens and the position sharing first run for B.
    expect(useIncidents.getState().activeIncident(null)).toBeNull()
    expect(useIncidents.getState().visible()).toEqual([])
  })
})

describe('the crew signs out', () => {
  it('with no signal: the sign-in is gone from the phone, also after a restart', async () => {
    store(signIn(A, -60))
    await openApp()
    await vi.advanceTimersByTimeAsync(120_000)
    void useAuth.getState().signOut()
    expect(useAuth.getState().user).toBeNull()
    await vi.advanceTimersByTimeAsync(4_000)
    expect(net.ls.getItem(SIGN_IN_KEY)).toBeNull()
    expect(net.ls.getItem(PERSON_KEY)).toBeNull()
    await vi.advanceTimersByTimeAsync(60_000)
    await openApp()
    expect(useAuth.getState()).toMatchObject({ user: null, ready: true, signedOut: false })
    expect(await currentUserId()).toBeNull()
  })

  it('with signal: the server is told, and no late answer opens the app again', async () => {
    store(signIn(A, 3600))
    net.answer = async () => json(200, [])
    await openApp()
    expect(useAuth.getState().session?.user.id).toBe(A)
    const out = useAuth.getState().signOut()
    await vi.advanceTimersByTimeAsync(10_000)
    await out
    expect(net.asked.some((u) => u.includes('/logout'))).toBe(true)
    expect(useAuth.getState()).toMatchObject({ user: null, session: null, signedOut: false })
    expect(net.ls.getItem(PERSON_KEY)).toBeNull()
    await openApp()
    expect(useAuth.getState().user).toBeNull()
  })

  it('ends the sign-in of this phone only: the same person stays signed in elsewhere', async () => {
    store(signIn(A, 3600))
    net.answer = async () => json(200, [])
    await openApp()
    const out = useAuth.getState().signOut()
    await vi.advanceTimersByTimeAsync(10_000)
    await out
    const told = net.asked.filter((u) => u.includes('/logout'))
    expect(told.length).toBeGreaterThan(0)
    for (const u of told) expect(new URL(u).searchParams.get('scope')).toBe('local')
  })

  it('on all devices, when asked for: the server ends every sign-in, then this phone is closed too', async () => {
    store(signIn(A, 3600))
    net.answer = async () => json(200, [])
    await openApp()
    const out = useAuth.getState().signOutEverywhere()
    await vi.advanceTimersByTimeAsync(10_000)
    expect(await out).toEqual({})
    const told = net.asked.filter((u) => u.includes('/logout')).map((u) => new URL(u).searchParams.get('scope'))
    expect(told[0]).toBe('global')
    expect(useAuth.getState().user).toBeNull()
    expect(net.ls.getItem(SIGN_IN_KEY)).toBeNull()
  })

  it('on all devices, with no signal: says that nothing was signed out, and this phone stays open', async () => {
    store(signIn(A, 3600))
    net.answer = async () => json(200, [])
    await openApp()
    net.answer = () => Promise.reject(new TypeError('Failed to fetch'))
    const out = useAuth.getState().signOutEverywhere()
    await vi.advanceTimersByTimeAsync(60_000)
    expect((await out).error).toMatch(/no device was signed out/i)
    expect(useAuth.getState().user?.id).toBe(A)
    expect(net.ls.getItem(SIGN_IN_KEY)).toContain(A)
  })

  it('on weak signal, with the app closed in the next second: nobody is let in after it', async () => {
    store(signIn(A, 3600))
    net.answer = () => new Promise(() => {})
    await openApp()
    void useAuth.getState().signOut()
    expect(net.ls.getItem(SIGN_IN_KEY)).toBeNull()
    expect(net.ls.getItem(PERSON_KEY)).toBeNull()
  })

  it('the next person can sign in while the server has not answered the sign-out', async () => {
    store(signIn(A, 3600))
    net.answer = async () => json(200, [])
    await openApp()
    net.answer = (url) => (url.includes('/logout') ? new Promise(() => {}) : Promise.resolve(json(200, url.includes('/token') ? signIn(B, 3600) : [])))
    void useAuth.getState().signOut()
    const inB = useAuth.getState().signIn('b@example.test', 'x')
    await vi.advanceTimersByTimeAsync(1_000)
    expect(await inB).toEqual({})
    await vi.advanceTimersByTimeAsync(30_000)
    expect(useAuth.getState()).toMatchObject({ user: { id: B }, signedOut: false })
    expect(net.ls.getItem(SIGN_IN_KEY)).toContain(B)
  })
})

describe('the app open in two tabs', () => {
  /** What the browser tells this tab when another one removes something. */
  const removedElsewhere = (key: string) => {
    const oldValue = net.ls.getItem(key)
    net.ls.removeItem(key)
    return () => win.dispatchEvent(Object.assign(new Event('storage'), { key, oldValue, newValue: null }))
  }
  let win: EventTarget
  beforeEach(() => {
    win = new EventTarget()
    vi.stubGlobal('window', win)
  })
  afterEach(() => {
    stop()
    stop = () => {}
    vi.unstubAllGlobals()
    ;(globalThis as { localStorage?: unknown }).localStorage = net.ls
  })

  it.each(['in order', 'the news of it comes first'])('"Sign out" in one closes the other, for good: %s', async (order) => {
    store(signIn(A, 3600))
    net.answer = async () => json(200, [])
    await openApp()
    expect(useAuth.getState().user?.id).toBe(A)
    // The other tab forgets who it was first, then the sign-in itself. The
    // client's own news can come in between: this tab still sees a sign-in,
    // and writes the note again.
    const note = removedElsewhere(PERSON_KEY)
    if (order === 'the news of it comes first') {
      win.dispatchEvent(Object.assign(new Event('storage'), { key: SIGN_IN_KEY, oldValue: 'x', newValue: null }))
      expect(net.ls.getItem(PERSON_KEY)).toContain(A)
    }
    note()
    removedElsewhere(SIGN_IN_KEY)()
    await vi.advanceTimersByTimeAsync(1_000)
    expect(useAuth.getState()).toMatchObject({ user: null, session: null, signedOut: false, ready: true })
    expect(net.ls.getItem(PERSON_KEY)).toBeNull()
    await openApp()
    expect(useAuth.getState()).toMatchObject({ user: null, signedOut: false })
  })

  it('old news about the last person does not close the app for the next one', async () => {
    store(signIn(A, 3600))
    net.answer = async () => json(200, [])
    await openApp()
    const note = removedElsewhere(PERSON_KEY)
    store(signIn(B, 3600))
    await openApp()
    note()
    expect(useAuth.getState().user?.id).toBe(B)
    expect(net.ls.getItem(PERSON_KEY)).toContain(B)
  })
})

describe('the app left open after the server ended the sign-in', () => {
  it('closes when it is taken up again after one operational period, not in the middle of use', async () => {
    const doc = Object.assign(new EventTarget(), { visibilityState: 'visible' })
    vi.stubGlobal('document', doc)
    try {
      store(signIn(A, -60))
      net.answer = async (url) =>
        url.includes('/token') ? json(400, { code: 'refresh_token_not_found', error_code: 'refresh_token_not_found', msg: 'x' }) : json(200, [])
      await openApp()
      await vi.advanceTimersByTimeAsync(KEEP_OPEN_MS / 2)
      doc.dispatchEvent(new Event('visibilitychange'))
      expect(useAuth.getState()).toMatchObject({ user: { id: A }, signedOut: true })
      await vi.advanceTimersByTimeAsync(KEEP_OPEN_MS / 2 + 1_000)
      expect(useAuth.getState().user?.id).toBe(A)
      doc.dispatchEvent(new Event('visibilitychange'))
      expect(useAuth.getState()).toMatchObject({ user: null, signedOut: false })
    } finally {
      stop()
      stop = () => {}
      vi.unstubAllGlobals()
    }
  })
})

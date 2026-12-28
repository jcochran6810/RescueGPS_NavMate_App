import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const phone = vi.hoisted(() => ({
  native: true,
  request: vi.fn(),
  shown: vi.fn(),
  addWatcher: vi.fn(),
  removeWatcher: vi.fn(),
}))
vi.mock('@capacitor/core', () => ({
  Capacitor: { isNativePlatform: () => phone.native, isPluginAvailable: () => true },
  CapacitorHttp: { request: phone.request },
  registerPlugin: (name: string) =>
    name === 'Notices' ? { ask: phone.shown } : { addWatcher: phone.addWatcher, removeWatcher: phone.removeWatcher },
}))

import { isNoAnswer } from '@/lib/retry'
import { useToast } from '@/store/useToast'
import { watchNativePosition } from './native'
import { goesFromAPocket } from './pocketFetch'
import { GIVE_UP_MS, supabase } from './supabase'

const page = vi.fn()
beforeEach(() => {
  phone.native = true
  page.mockReset().mockImplementation(async () => new Response('[]', { status: 200, headers: { 'content-type': 'application/json' } }))
  phone.request.mockReset().mockResolvedValue({ status: 201, headers: {}, data: '', url: '' })
  vi.stubGlobal('fetch', page)
})
afterEach(() => vi.unstubAllGlobals())

const send = () => supabase.from('asset_tracks').upsert([{ client_id: 'a:1', lat: 29.5 }], { onConflict: 'client_id', ignoreDuplicates: true })

describe('the track, with the phone in a pocket', () => {
  it('goes out through the app, not the page, with the same request', async () => {
    expect((await send()).error).toBeNull()
    expect(page).not.toHaveBeenCalled()
    const asked = phone.request.mock.calls[0][0]
    expect(asked).toMatchObject({ method: 'POST', connectTimeout: GIVE_UP_MS, readTimeout: GIVE_UP_MS })
    expect(asked.url).toMatch(/\/rest\/v1\/asset_tracks\?on_conflict=client_id/)
    expect(JSON.parse(asked.data)).toEqual([{ client_id: 'a:1', lat: 29.5 }])
    expect(asked.headers).toMatchObject({ 'content-type': 'application/json', authorization: expect.stringMatching(/^Bearer /), apikey: expect.any(String) })
    // Skipped on the server when it already landed, as before.
    expect(asked.headers.prefer).toContain('resolution=ignore-duplicates')
  })

  it('everything else, and the website, go as before', async () => {
    await supabase.from('waypoints').select('id')
    await supabase.from('asset_tracks_other').select('id')
    phone.native = false
    await send()
    expect(phone.request).not.toHaveBeenCalled()
    expect(page).toHaveBeenCalledTimes(3)
  })

  it('so does the hourly fresh sign-in it needs, and no other', () => {
    const auth = 'http://server.test/auth/v1/token?grant_type='
    expect([`${auth}refresh_token`, `${auth}password`, 'http://server.test/auth/v1/user'].map(goesFromAPocket)).toEqual([true, false, false])
  })

  it('a refusal arrives whole, and no signal is not taken for one', async () => {
    // Android hands JSON over as an object.
    phone.request.mockResolvedValue({ status: 403, headers: { 'Content-Type': 'application/json' }, data: { code: '42501', message: 'refused' }, url: '' })
    const no = await send()
    expect(no).toMatchObject({ status: 403, error: { code: '42501', message: 'refused' } })
    expect(isNoAnswer(no.error, no.status)).toBe(false)
    phone.request.mockRejectedValue(Object.assign(new Error('Unable to resolve host'), { code: 'UnknownHostException' }))
    const none = await send()
    expect(none.error?.message).toContain('Failed to fetch')
    expect(isNoAnswer(none.error, none.status)).toBe(true)
  })

  it('one that hangs is given up like any other', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      phone.request.mockReturnValue(new Promise(() => {}))
      let answer: Awaited<ReturnType<typeof send>> | null = null
      void send().then((a) => (answer = a))
      await vi.advanceTimersByTimeAsync(GIVE_UP_MS + 1_000)
      expect(answer).not.toBeNull()
      expect(isNoAnswer(answer!.error, answer!.status)).toBe(true)
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('the notice that tracking is on', () => {
  it('is asked for before the location, and tracking runs without it', async () => {
    const order: string[] = []
    phone.shown.mockImplementation(async () => (order.push('notices'), { shown: false }))
    phone.addWatcher.mockImplementation(async () => (order.push('location'), 'w1'))
    const stop = watchNativePosition(() => {}, () => {})
    await vi.waitFor(() => expect(order).toEqual(['notices', 'location']))
    expect(useToast.getState()).toMatchObject({ tone: 'warn', message: expect.stringContaining('Allow notifications') })
    await Promise.resolve()
    stop()
    expect(phone.removeWatcher).toHaveBeenCalledWith({ id: 'w1' })
  })

  it('an app without it, or stopped meanwhile, does the right thing', async () => {
    phone.shown.mockRejectedValue(new Error('no'))
    phone.addWatcher.mockReset().mockResolvedValue('w2')
    watchNativePosition(() => {}, () => {})
    await vi.waitFor(() => expect(phone.addWatcher).toHaveBeenCalledTimes(1))
    let yes = () => {}
    phone.shown.mockReturnValue(new Promise((r) => (yes = () => r({ shown: true }))))
    watchNativePosition(() => {}, () => {})()
    yes()
    await new Promise((r) => setTimeout(r, 5))
    expect(phone.addWatcher).toHaveBeenCalledTimes(1)
  })
})

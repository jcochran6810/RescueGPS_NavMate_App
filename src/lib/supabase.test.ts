import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { GIVE_UP_MS, PHOTO_BUCKET, supabase } from '@/lib/supabase'
import { isNoAnswer } from '@/lib/retry'

/** What the browser does with a request into a dying signal: nothing, until it is stopped. */
const hangs = (_: unknown, init?: RequestInit) =>
  new Promise<Response>((_yes, no) => {
    const stop = () => no(init!.signal!.reason)
    if (init?.signal?.aborted) stop()
    init?.signal?.addEventListener('abort', stop)
  })

beforeEach(() => {
  vi.useFakeTimers()
  vi.stubGlobal('fetch', vi.fn(hangs))
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

/** Sends it once, and says what has come back after so long. */
const watch = (work: PromiseLike<unknown>) => {
  let answer: unknown = 'still waiting'
  void work.then((a) => (answer = a))
  return async (ms: number) => {
    await vi.advanceTimersByTimeAsync(ms)
    return answer
  }
}

it('a request that hangs is given up after a minute, as no answer and not as a refusal', async () => {
  const after = watch(supabase.from('waypoints').upsert({ id: 'a' }))
  expect(await after(GIVE_UP_MS - 1_000)).toBe('still waiting')
  const { error, status } = (await after(2_000)) as { error: unknown; status: number }
  expect(error).toBeTruthy()
  expect(isNoAnswer(error, status)).toBe(true)
})

it('whoever stops a request sooner still can', async () => {
  const stop = new AbortController()
  const after = watch(supabase.from('waypoints').upsert({ id: 'a' }).abortSignal(stop.signal))
  expect(await after(1_000)).toBe('still waiting')
  stop.abort()
  expect(await after(10)).not.toBe('still waiting')
})

it('a photo takes as long as it takes', async () => {
  const after = watch(supabase.storage.from(PHOTO_BUCKET).upload('a/b.jpg', new Blob(['x'])))
  expect(await after(GIVE_UP_MS * 5)).toBe('still waiting')
})

it('a long list that is coming in slowly is not cut off', async () => {
  let rest = () => {}
  const body = new ReadableStream<Uint8Array>({
    start(c) {
      c.enqueue(new TextEncoder().encode('[{"id":"a"}'))
      rest = () => {
        c.enqueue(new TextEncoder().encode(',{"id":"b"}]'))
        c.close()
      }
    },
  })
  let signal: AbortSignal | null | undefined
  vi.stubGlobal('fetch', vi.fn(async (_: unknown, init?: RequestInit) => {
    signal = init?.signal
    return new Response(body, { status: 200, headers: { 'content-type': 'application/json' } })
  }))
  const after = watch(supabase.from('waypoints').select('*'))
  expect(await after(GIVE_UP_MS * 2)).toBe('still waiting')
  expect(signal?.aborted).toBe(false)
  rest()
  expect(await after(10)).toMatchObject({ data: [{ id: 'a' }, { id: 'b' }] })
})

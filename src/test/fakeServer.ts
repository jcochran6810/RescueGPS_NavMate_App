/**
 * For tests: the real Supabase client against a made-up server, signed in as
 * ME. What a store sees of a failure is then exactly what it sees on a phone:
 * supabase-js never throws it, it hands back a plain object.
 *
 *   vi.mock('@/lib/supabase', async () => (await import('@/test/fakeServer')).supabaseModule())
 */
import { createClient } from '@supabase/supabase-js'

export const ME = '11111111-1111-4111-8111-111111111111'

export interface Asked {
  method: string
  table: string
  query: string
  body: unknown
  /** What the client asked for beside the write itself (merge or skip duplicates). */
  prefer: string
}

export type Reply = { status: number; body?: unknown } | Error

export const server = {
  asked: [] as Asked[],
  /** What the server says. Without an answer here it accepts everything. */
  answer: (() => undefined) as (a: Asked) => Reply | undefined | Promise<Reply | undefined>,
  sent: (table: string, method = 'POST') =>
    server.asked.filter((a) => a.table === table && a.method === method).map((a) => a.body as never),
  reset: () => {
    server.asked.length = 0
    server.answer = () => undefined
  },
}

const memory = () => {
  const m = new Map<string, string>()
  return {
    getItem: (k: string) => m.get(k) ?? null,
    setItem: (k: string, v: string) => void m.set(k, String(v)),
    removeItem: (k: string) => void m.delete(k),
    clear: () => m.clear(),
    key: (i: number) => [...m.keys()][i] ?? null,
    get length() {
      return m.size
    },
  }
}

const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url')

export function supabaseModule() {
  const g = globalThis as { localStorage?: unknown }
  g.localStorage ??= memory()
  const exp = Math.floor(Date.now() / 1000) + 40 * 86_400
  const storage = memory()
  storage.setItem(
    'signed-in',
    JSON.stringify({
      access_token: `${b64({ alg: 'HS256', typ: 'JWT' })}.${b64({ sub: ME, exp })}.sig`,
      token_type: 'bearer',
      expires_in: 3600,
      expires_at: exp,
      refresh_token: 'r',
      user: { id: ME, aud: 'authenticated', user_metadata: {}, app_metadata: {}, created_at: '' },
    }),
  )
  const supabase = createClient('http://server.test', 'key', {
    auth: { storageKey: 'signed-in', storage, persistSession: true, autoRefreshToken: false, detectSessionInUrl: false },
    global: {
      fetch: async (url: RequestInfo | URL, init?: RequestInit) => {
        const u = new URL(String(url))
        const asked: Asked = {
          method: init?.method ?? 'GET',
          table: u.pathname.replace('/rest/v1/', ''),
          query: decodeURIComponent(u.search),
          body: typeof init?.body === 'string' ? JSON.parse(init.body) : null,
          prefer: new Headers(init?.headers).get('prefer') ?? '',
        }
        server.asked.push(asked)
        const reply = await server.answer(asked)
        if (reply instanceof Error) throw reply
        // Accepted: a changed row comes back when it is asked for.
        const accepted =
          asked.method === 'PATCH' ? { status: 200, body: [{ id: 'x' }] } : { status: asked.method === 'GET' ? 200 : 201, body: [] }
        const { status, body } = reply ?? accepted
        const text = typeof body === 'string' ? body : JSON.stringify(body ?? null)
        return new Response(text, { status, headers: { 'content-type': typeof body === 'string' ? 'text/html' : 'application/json' } })
      },
    },
  })
  return {
    PHOTO_BUCKET: 'waypoint-photos',
    errorMessage: (e: unknown) => String((e as { message?: string })?.message ?? e),
    supabase,
  }
}

/**
 * The two requests that have to get out with the phone in a pocket: where the
 * boat is, and the fresh sign-in that sending it needs once an hour.
 *
 * With the screen off for about five minutes Android slows down the network of
 * the page inside the app, so positions would pile up on the phone and reach
 * command all at once when it is opened again. What the app itself asks for is
 * not slowed down, so on Android these two go that way. Everything else stays
 * with the page: Capacitor's switch for all requests would also change charts,
 * photos and the rest.
 */
import { CapacitorHttp } from '@capacitor/core'
import { isNativeApp } from '@/lib/native'

export function goesFromAPocket(url: string): boolean {
  return isNativeApp() && (/\/rest\/v1\/asset_tracks(\?|$)/.test(url) || /\/auth\/v1\/token\?(.*&)?grant_type=refresh_token(&|$)/.test(url))
}

/** Like `fetch`, for a request with words in its body. `limitMs` ends it on the phone's side too. */
export async function pocketFetch(url: string, init: RequestInit | undefined, limitMs: number): Promise<Response> {
  const signal = init?.signal
  signal?.throwIfAborted()
  const stopped = new Promise<never>((_, no) => signal?.addEventListener('abort', () => no(signal.reason), { once: true }))
  const asked = CapacitorHttp.request({
    url,
    method: init?.method ?? 'GET',
    headers: Object.fromEntries(new Headers(init?.headers)),
    data: init?.body ?? undefined,
    connectTimeout: limitMs,
    readTimeout: limitMs,
  }).catch((e: unknown) => {
    console.warn('no answer', e instanceof Error ? e.message : String(e))
    // As the page's own fetch says it, which is how the rest of the app knows "no signal" from "refused".
    throw new TypeError('Failed to fetch')
  })
  const { status, headers, data } = await Promise.race([asked, stopped])
  // Android has read the JSON already.
  const text = typeof data === 'string' ? data : data == null ? '' : JSON.stringify(data)
  const kept = new Headers()
  for (const [name, value] of Object.entries(headers ?? {})) {
    if (/^(content-type|x-|sb-)/i.test(name)) kept.set(name, String(value))
  }
  return new Response([204, 205, 304].includes(status) || text === '' ? null : text, { status, headers: kept })
}

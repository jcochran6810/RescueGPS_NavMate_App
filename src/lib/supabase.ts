import { createClient } from '@supabase/supabase-js'
import { goesFromAPocket, pocketFetch } from '@/lib/pocketFetch'
import { SIGN_IN_KEY, SUPABASE_URL } from '@/lib/supabaseUrl'

// NavMate talks to exactly one Supabase project, and both of these values are
// publishable — row level security is the boundary, not secrecy. Baking them in
// means a fresh clone or a fresh Vercel project runs with no configuration at
// all, and removes the blank-screen failure of a missing env var. Set the env
// vars to point a build somewhere else (a fork, a staging project).
//
// This is the RescueGPS project, shared with the command system since
// September 2026. NavMate's original project (puzwcsrtqtbutypzozvu) was
// repurposed into an unrelated app and holds none of this schema — if you find
// that id anywhere, it is stale. The address itself is in lib/supabaseUrl.
const DEFAULT_KEY = 'sb_publishable_VE5ANueU1d6KLpxszp7HSA_5J36w5qT'

const key = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY || DEFAULT_KEY

/** Longest a request may take before it counts as no answer. */
export const GIVE_UP_MS = 60_000

/**
 * A request sent into a dying signal can hang for many minutes, and whatever
 * is queued behind it waits, also once the signal is good again. So it is
 * given up. Photos take as long as they take.
 */
const patientFetch: typeof fetch = (input, init) => {
  const url = String(input instanceof Request ? input.url : input)
  if (url.includes('/storage/v1/')) return fetch(input, init)
  const stop = new AbortController()
  const asked = init?.signal
  if (asked?.aborted) stop.abort(asked.reason)
  asked?.addEventListener('abort', () => stop.abort(asked.reason))
  const timer = setTimeout(() => stop.abort(new DOMException('No answer in time', 'TimeoutError')), GIVE_UP_MS)
  const sent = { ...init, signal: stop.signal }
  const answer = goesFromAPocket(url) ? pocketFetch(url, sent, GIVE_UP_MS) : fetch(input, sent)
  // A long list may take its time once it is coming in. For a write the clock
  // runs on: its answer is short, and once it is all here this does nothing.
  if ((init?.method ?? 'GET') === 'GET') answer.then(() => clearTimeout(timer), () => clearTimeout(timer))
  return answer
}

export const supabase = createClient(SUPABASE_URL, key, {
  global: { fetch: patientFetch },
  auth: {
    storageKey: SIGN_IN_KEY,
    persistSession: true,
    autoRefreshToken: true,
    detectSessionInUrl: true,
  },
})

export const PHOTO_BUCKET = 'waypoint-photos'

/** Turn a PostgREST/GoTrue error into something worth showing a user. */
export function errorMessage(error: unknown): string {
  if (!error) return 'Unknown error'
  if (typeof error === 'string') return error
  if (error instanceof Error) return error.message
  const maybe = error as { message?: string; error_description?: string }
  return maybe.message ?? maybe.error_description ?? 'Unknown error'
}

/**
 * Retrying the Supabase calls that are worth retrying, and saying something
 * useful about the ones that are not.
 *
 * The case this exists for: PostgREST answers before Postgres is ready — while
 * a paused project wakes, or across a database restart — and returns
 *
 *     PGRST002  Could not query the database for the schema cache. Retrying.
 *
 * That is the API telling us it is about to fix itself. Showing it to a crew
 * verbatim and stopping is the wrong response twice over: the words are
 * PostgREST's internals rather than anything actionable, and the operation
 * would have worked on the second attempt.
 *
 * What is deliberately *not* retried is a genuine loss of signal. The app
 * already queues writes for that, and spending seven seconds retrying before
 * admitting there is no network only delays the truth.
 */

/** Attempt delays in milliseconds. Four tries over about seven seconds. */
const BACKOFF_MS = [1000, 2000, 4000]

/**
 * PostgREST codes meaning "the API is up but the database is not reachable
 * yet". All three clear on their own.
 */
const TRANSIENT_CODES = new Set(['PGRST000', 'PGRST001', 'PGRST002'])

/** Gateway statuses that mean the request never reached the database. */
const TRANSIENT_STATUS = new Set([502, 503, 504])

interface Errorish {
  code?: unknown
  status?: unknown
  message?: unknown
  error_description?: unknown
  name?: unknown
}

function asErrorish(error: unknown): Errorish {
  return error && typeof error === 'object' ? (error as Errorish) : {}
}

function textOf(error: unknown): string {
  if (typeof error === 'string') return error
  const e = asErrorish(error)
  if (typeof e.message === 'string') return e.message
  if (typeof e.error_description === 'string') return e.error_description
  return ''
}

/** True when the database could not be reached and it is worth going again. */
export function isTransient(error: unknown): boolean {
  if (!error) return false
  const e = asErrorish(error)

  if (typeof e.code === 'string' && TRANSIENT_CODES.has(e.code)) return true
  if (typeof e.status === 'number' && TRANSIENT_STATUS.has(e.status)) return true

  // PostgREST does not always attach a code to the body the client surfaces,
  // so the sentence itself is the last resort.
  const text = textOf(error).toLowerCase()
  return text.includes('schema cache') && text.includes('retrying')
}

/** True when the request never left the device — no signal, not a server fault. */
export function isOffline(error: unknown): boolean {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return true
  const e = asErrorish(error)
  const text = textOf(error).toLowerCase()
  return (
    // supabase-js does not throw it: it hands back a plain object with the
    // name at the front of the message.
    (e.name === 'TypeError' || text.startsWith('typeerror: ')) &&
    (text.includes('failed to fetch') ||
      text.includes('networkerror') ||
      text.includes('load failed'))
  )
}

/**
 * The database could not do it just then: a lost connection (08), two writes
 * at once (40), no room or connections (53), a lock or a time limit, a
 * restart (57P), a broken disk (58), taking no writes. Nothing is wrong with
 * what was sent.
 */
const BUSY_CODES = /^(08|40|53|57P|58)|^(25006|55P03|57014)$/

/** The database and its API always give a code of their own with a refusal. */
const HAS_CODE = /^([0-9A-Z]{5}|PGRST\d+)$/

/**
 * No answer from the database, so nothing is known about what was sent: no
 * signal, a server that is down or busy, or a sign-in that has run out.
 * `status` is the HTTP status supabase-js gives beside the error.
 */
export function isNoAnswer(error: unknown, status?: number): boolean {
  if (!error) return false
  if (isOffline(error) || isTransient(error)) return true
  const code = String(asErrorish(error).code ?? '')
  if (BUSY_CODES.test(code) || /^PGRST30\d$/.test(code)) return true
  if (status === undefined) return false
  if ([0, 401, 408, 429].includes(status)) return true
  // From something in between: a gateway, a usage limit, a network that asks
  // to be paid first.
  return (status >= 500 || [402, 403, 407].includes(status)) && !HAS_CODE.test(code)
}

/** Said no by this app itself, e.g. the database changed nothing (`changedNothing`). */
export class Refused extends Error {
  override name = 'Refused'
}

/** The database made no change, and gave no error. */
class NothingChanged extends Refused {}

/**
 * The database reports a change it does not allow as success with no rows.
 * Ask for the changed row back (`.select('id')`) and give its answer here.
 */
export function changedNothing(
  answer: { error: unknown; data?: unknown },
  why: string,
): Refused | null {
  return !answer.error && Array.isArray(answer.data) && answer.data.length === 0 ? new NothingChanged(why) : null
}

/**
 * "Nothing changed" is also what the database tells a stranger, and that is
 * what a phone is whose sign-in ran out a moment ago. So it is believed only
 * the second time, from somebody signed in.
 */
export async function believed<A extends { error: unknown; status?: number }>(
  send: () => PromiseLike<A>,
  signedIn: () => Promise<boolean>,
): Promise<A | { error: unknown; status: number }> {
  const answer = await send()
  if (!(answer.error instanceof NothingChanged)) return answer
  return (await signedIn()) ? send() : { error: new Error('Signed out'), status: 401 }
}

/**
 * The server read what was sent and said no, so sending it again changes
 * nothing. Only an answer with a code from the database or its API, or a
 * plain "bad request" status, is that. Anything else (no signal, whatever a
 * browser calls it, a gateway page, a sign-in that ran out) is no answer, and
 * the work stays in its queue for as long as it takes.
 */
export function isRefusal(error: unknown, status?: number): boolean {
  if (!error) return false
  if (error instanceof Refused) return true
  if (isNoAnswer(error, status)) return false
  const code = String(asErrorish(error).code ?? '')
  if (HAS_CODE.test(code)) return true
  return status !== undefined && status >= 400 && status < 500
}

/** Refused because its incident is not on the server (command removed it). */
export function isIncidentGone(error: unknown): boolean {
  const e = asErrorish(error) as Errorish & { details?: unknown }
  return e.code === '23503' && /incident/.test(`${textOf(error)} ${String(e.details ?? '')}`)
}

/** Words an older build stored as a refusal although nobody had answered. */
export function wasNoAnswer(reason: string): boolean {
  return (
    /^(TypeError|AbortError|FetchError|NetworkError|TimeoutError|SyntaxError)\b/i.test(reason) ||
    /no connection to the server|failed to fetch|load failed|network ?error|network request failed|network connection|timed? ?out|jwt expired|still waking up|bad gateway|gateway time|service unavailable|too many requests/i.test(reason)
  )
}

/** Why the server said no, in words a crew can act on. */
export function refusalReason(error: unknown): string {
  const code = String(asErrorish(error).code ?? '')
  if (code === '42501') return 'You are not allowed to save this there.'
  if (code === '23503') return 'The incident it belongs to is not on the server.'
  if (code === '42P01' || code === 'PGRST205') {
    const table = /(?:table|relation)\s+['"](?:public\.)?(\w+)['"]/.exec(textOf(error))?.[1]
    return `The server cannot store this yet${table ? ` (${table})` : ''}.`
  }
  if (code === '42703' || code === 'PGRST204') return 'The server cannot store part of this yet.'
  if (/^(22|23502|23514)/.test(code)) {
    console.warn('refused', textOf(error))
    return 'The server does not take one of the values in it. Enter it again with other values.'
  }
  return describeError(error)
}

/**
 * A Supabase error as a sentence a crew can act on.
 *
 * Everything that is not one of the known shapes falls through unchanged —
 * inventing friendlier wording for an error nobody has seen yet would only
 * hide it.
 */
export function describeError(error: unknown): string {
  if (!error) return 'Unknown error'

  if (isOffline(error)) {
    return 'No connection to the server. Check your signal and try again.'
  }
  if (isTransient(error)) {
    return (
      'The database is still waking up. This normally clears within a minute — ' +
      'try again shortly.'
    )
  }

  const text = textOf(error)
  return text || 'Unknown error'
}

/** Shape every supabase-js call resolves to. */
export interface Answer<T> {
  data: T
  error: unknown
}

export interface RetryOptions {
  /** Swap in for tests, so a retry does not take seven real seconds. */
  sleep?: (ms: number) => Promise<void>
  /** Delays between attempts. One fewer entry than the number of attempts. */
  backoffMs?: number[]
  /** Called before each wait, for a "still trying" message. */
  onRetry?: (attempt: number, error: unknown) => void
}

const realSleep = (ms: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, ms))

/**
 * Run a Supabase call, repeating it while the failure is transient.
 *
 * Returns the last answer either way, so callers keep the `{ data, error }`
 * shape they already handle and nothing has to learn to catch.
 */
export async function retrying<T>(
  attempt: () => PromiseLike<Answer<T>>,
  options: RetryOptions = {},
): Promise<Answer<T>> {
  const { sleep = realSleep, backoffMs = BACKOFF_MS, onRetry } = options

  let answer = await attempt()
  for (let i = 0; i < backoffMs.length; i++) {
    if (!answer.error || !isTransient(answer.error)) return answer
    onRetry?.(i + 1, answer.error)
    await sleep(backoffMs[i])
    answer = await attempt()
  }
  return answer
}

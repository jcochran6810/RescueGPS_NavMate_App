/**
 * Whose phone this is right now, known without asking the server.
 *
 * A sign-in runs out after about an hour and is renewed over the network. Out
 * of signal it cannot be, and the Supabase client then answers "no session"
 * although the sign-in is still stored: the app closed itself in front of a
 * crew, and nothing more was recorded. So who is on this phone is read here:
 *
 *   - from the stored sign-in, also when it has run out, and
 *   - when the server itself ended the sign-in (signed out from another
 *     device, password changed), from a note that says only who it was, for
 *     KEEP_OPEN_MS. The crew keeps recording; nothing is sent or read until
 *     somebody signs in.
 *
 * `forgetPerson` is the crew's own "Sign out": nothing of it is left.
 */
import type { User } from '@supabase/supabase-js'
import { SIGN_IN_KEY } from '@/lib/supabaseUrl'

export const PERSON_KEY = 'navmate.person.v1'

/** One operational period: long enough to finish a search, short enough that a phone found later is closed. */
export const KEEP_OPEN_MS = 12 * 3_600_000

interface Note {
  id: string
  /** When the server ended the sign-in; absent while it is good. */
  endedAt?: string
}

function storage(): Storage | null {
  try {
    return typeof localStorage !== 'undefined' ? localStorage : null
  } catch {
    return null
  }
}

function parsed(raw: string | null | undefined): Record<string, unknown> | null {
  try {
    const v: unknown = JSON.parse(raw ?? 'null')
    return v && typeof v === 'object' ? (v as Record<string, unknown>) : null
  } catch {
    return null
  }
}

function read(key: string): Record<string, unknown> | null {
  try {
    return parsed(storage()?.getItem(key))
  } catch {
    return null
  }
}

/** Whose note this is. */
export function noteOf(raw: string | null | undefined): string | null {
  const id = parsed(raw)?.id
  return typeof id === 'string' ? id : null
}

function write(note: Note): void {
  try {
    storage()?.setItem(PERSON_KEY, JSON.stringify(note))
  } catch {
    /* full or blocked: the app then asks for a sign-in sooner, nothing is lost */
  }
}

/** The person whose sign-in is stored here, run out or not. */
export function storedUser(): User | null {
  const user = read(SIGN_IN_KEY)?.user as User | undefined
  return typeof user?.id === 'string' ? user : null
}

/** What the server knows the stored sign-in by. */
export function storedToken(): string | null {
  const token = read(SIGN_IN_KEY)?.access_token
  return typeof token === 'string' ? token : null
}

export function rememberPerson(id: string): void {
  write({ id })
}

/** The person whose sign-in the server ended, while they may keep recording. */
export function endedPerson(now = Date.now()): User | null {
  const note = read(PERSON_KEY) as Note | null
  if (typeof note?.id !== 'string') return null
  const since = Date.parse(note.endedAt ?? '')
  // No time yet, or one from before the phone's clock was put right.
  if (!Number.isFinite(since) || since > now) write({ id: note.id, endedAt: new Date(now).toISOString() })
  else if (now - since > KEEP_OPEN_MS) return null
  return { id: note.id, app_metadata: {}, user_metadata: {}, aud: '', created_at: '' }
}

/** Forget who this was. Only "Sign out" does this: other tabs take it for that. */
export function forgetPerson(): void {
  try {
    storage()?.removeItem(PERSON_KEY)
  } catch {
    /* nothing stored, nothing to forget */
  }
}

/** Remove the stored sign-in itself. The Supabase client would leave it when it has no signal. */
export function clearSignIn(): void {
  try {
    storage()?.removeItem(SIGN_IN_KEY)
    storage()?.removeItem(`${SIGN_IN_KEY}-user`)
  } catch {
    /* as above */
  }
}

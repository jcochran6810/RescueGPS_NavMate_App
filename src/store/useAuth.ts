import { create } from 'zustand'
import type { Session, User } from '@supabase/supabase-js'
import { appOrigin } from '@/lib/native'
import { supabase, errorMessage } from '@/lib/supabase'
import { clearSignIn, endedPerson, forgetPerson, noteOf, PERSON_KEY, rememberPerson, storedToken, storedUser } from '@/lib/person'
import { SIGN_IN_KEY } from '@/lib/supabaseUrl'
import type { Profile } from '@/lib/types'

interface AuthState {
  /** What the server accepts. Null while it has run out and there is no signal to renew it. */
  session: Session | null
  /**
   * Who is on this phone. Stays when `session` goes by itself: a crew is not
   * closed out in the middle of a search (lib/person). Only `signOut`, or
   * somebody else signing in, takes it away.
   */
  user: User | null
  /** The server ended this sign-in: recording goes on, sending waits for a new one. */
  signedOut: boolean
  profile: Profile | null
  /** False until the initial session lookup has settled. */
  ready: boolean
  busy: boolean
  /**
   * True after arriving through a password-reset email link. The session is
   * live, but the user still cannot sign in anywhere else — the whole point
   * of the link was to set a new password, so the app must actually offer
   * that step or the reset flow is a dead end.
   */
  recovering: boolean

  init: () => () => void
  signUp: (
    email: string,
    password: string,
    fullName: string,
    callsign: string,
  ) => Promise<{ error?: string; needsConfirmation?: boolean }>
  signIn: (email: string, password: string) => Promise<{ error?: string }>
  /** This phone only: the same person stays signed in at the command post and on other devices. */
  signOut: () => Promise<void>
  /** Every device this person is signed in on, for a phone that was lost. Needs a signal. */
  signOutEverywhere: () => Promise<{ error?: string }>
  sendReset: (email: string) => Promise<{ error?: string }>
  /** Set a new password for the signed-in (or recovering) user. */
  updatePassword: (password: string) => Promise<{ error?: string }>
  /** Leave recovery mode without changing the password. */
  dismissRecovery: () => void
  loadProfile: () => Promise<void>
  updateProfile: (patch: Partial<Pick<Profile, 'full_name' | 'call_sign'>>) =>
    Promise<{ error?: string }>
}

/** Longest the "Sign out" button waits for the client to finish. */
const SIGN_OUT_WAIT_MS = 3_000
/** Longest "Sign out on all devices" waits for the server's answer. */
const SIGN_OUT_ALL_WAIT_MS = 20_000

const NOBODY = { session: null, user: null, profile: null, signedOut: false, recovering: false }

/** The client's own part of a sign-out, still on its way. It removes whatever sign-in it finds, so a new one waits for it. */
let leaving: Promise<unknown> | null = null

const atMost = (work: Promise<unknown>, ms: number) =>
  Promise.race([work, new Promise((r) => setTimeout(r, ms))])

export const useAuth = create<AuthState>((set, get) => ({
  session: null,
  user: null,
  signedOut: false,
  profile: null,
  ready: false,
  busy: false,
  recovering: false,

  init: () => {
    const settle = (session: Session | null) => {
      // Being signed out by the crew: no late answer opens the app again.
      if (leaving) return
      if (session) {
        rememberPerson(session.user.id)
        set({ session, user: session.user, ready: true, signedOut: false })
        void get().loadProfile()
        return
      }
      const kept = storedUser()
      if (kept) {
        // Run out with no signal to renew it. It comes back by itself. (Or a
        // late answer about an earlier one, while a good one is in use.)
        rememberPerson(kept.id)
        const live = get().session
        const good = live?.user.id === kept.id && (live.expires_at ?? 0) * 1000 > Date.now()
        set({ session: good ? live : null, user: kept, ready: true, signedOut: false })
        return
      }
      const ended = endedPerson()
      if (ended) {
        const user = get().user?.id === ended.id ? get().user : ended
        set({ session: null, user, ready: true, signedOut: true, recovering: false })
        return
      }
      set({ ...NOBODY, ready: true })
    }

    // Whoever this phone belongs to sees the app at once. Without a signal the
    // client tries for 25 seconds before it answers.
    if (storedUser() || endedPerson()) settle(null)

    supabase.auth
      .getSession()
      .then(({ data }) => settle(data.session))
      .catch(() => settle(null))

    const { data: sub } = supabase.auth.onAuthStateChange((event, session) => {
      settle(session)
      if (event === 'PASSWORD_RECOVERY') set({ recovering: true })
    })

    const onStorage = (e: StorageEvent) => {
      if (e.newValue !== null) return
      if (e.key === SIGN_IN_KEY) settle(null)
      if (e.key !== PERSON_KEY) return
      // Only "Sign out" removes this note: it was pressed in another tab. A
      // sign-in that ended by itself keeps the app open; this must not. The
      // client's own news of it may have come first, and this tab then wrote
      // the note again.
      const gone = noteOf(e.oldValue)
      if (!gone || gone !== get().user?.id) return
      if (noteOf(localStorage.getItem(PERSON_KEY)) === gone) forgetPerson()
      set({ ...NOBODY, ready: true })
    }
    if (typeof window !== 'undefined') window.addEventListener('storage', onStorage)

    // An app left open is never started again, so how long it may stay open
    // without a sign-in is looked at when it is taken up again, never in the
    // middle of use.
    const onVisible = () => {
      if (document.visibilityState === 'visible' && get().signedOut) settle(null)
    }
    if (typeof document !== 'undefined') document.addEventListener('visibilitychange', onVisible)

    return () => {
      sub.subscription.unsubscribe()
      if (typeof window !== 'undefined') window.removeEventListener('storage', onStorage)
      if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', onVisible)
    }
  },

  signUp: async (email, password, fullName, callsign) => {
    set({ busy: true })
    try {
      const { data, error } = await supabase.auth.signUp({
        email: email.trim(),
        password,
        options: {
          data: { full_name: fullName.trim(), callsign: callsign.trim() },
          emailRedirectTo: appOrigin(),
        },
      })
      if (error) return { error: errorMessage(error) }
      // No session means the project requires email confirmation first.
      return { needsConfirmation: !data.session }
    } finally {
      set({ busy: false })
    }
  },

  signIn: async (email, password) => {
    set({ busy: true })
    try {
      if (leaving) await atMost(leaving, 10_000)
      leaving = null
      const { error } = await supabase.auth.signInWithPassword({
        email: email.trim(),
        password,
      })
      return error ? { error: errorMessage(error) } : {}
    } finally {
      set({ busy: false })
    }
  },

  signOut: async () => {
    // Everything leaves the phone first and at once. The app can be closed in
    // the next second, and what is still stored then lets the next person in
    // as this one. The note goes first: other tabs go by it.
    const token = storedToken()
    forgetPerson()
    clearSignIn()
    set(NOBODY)
    // The server is told with what was in hand. With no signal it is not, and
    // nobody waits for it: the next person may sign in. "local" is this
    // sign-in alone; left out, the server ends the person's every sign-in, on
    // the command screen and on the phone they are searching with.
    if (token) void supabase.auth.admin.signOut(token, 'local').catch(() => null)
    const ended = supabase.auth.signOut({ scope: 'local' }).catch(() => null)
    leaving = ended
    void ended.finally(() => {
      if (leaving === ended) leaving = null
    })
    await atMost(ended, SIGN_OUT_WAIT_MS)
    // A renewal that was on its way.
    if (!get().user) clearSignIn()
  },

  signOutEverywhere: async () => {
    set({ busy: true })
    try {
      const told = (async () => {
        // Renewed first if it has run out: the server refuses an old one.
        const { data } = await supabase.auth.getSession()
        const token = data.session?.access_token
        if (!token) return false
        const { error } = await supabase.auth.admin.signOut(token, 'global')
        return !error
      })().catch(() => false)
      // This phone stays open unless the server has said yes: closing it
      // without that would look as if the lost one had been closed too.
      if ((await atMost(told, SIGN_OUT_ALL_WAIT_MS)) !== true)
        return { error: 'Could not reach the server: no device was signed out. Try again with a signal.' }
      await get().signOut()
      return {}
    } finally {
      set({ busy: false })
    }
  },

  sendReset: async (email) => {
    set({ busy: true })
    try {
      const { error } = await supabase.auth.resetPasswordForEmail(email.trim(), {
        redirectTo: appOrigin(),
      })
      return error ? { error: errorMessage(error) } : {}
    } finally {
      set({ busy: false })
    }
  },

  updatePassword: async (password) => {
    set({ busy: true })
    try {
      const { error } = await supabase.auth.updateUser({ password })
      if (error) return { error: errorMessage(error) }
      set({ recovering: false })
      return {}
    } finally {
      set({ busy: false })
    }
  },

  dismissRecovery: () => set({ recovering: false }),

  loadProfile: async () => {
    const uid = get().user?.id ?? get().session?.user.id
    if (!uid) return
    const { data, error } = await supabase
      .from('profiles')
      .select('*')
      .eq('id', uid)
      .maybeSingle()
    if (error) {
      // Previously swallowed. A schema mismatch then showed up as a blank name
      // with nothing anywhere saying why, which is the worst way to find out.
      console.warn('profile load failed', errorMessage(error))
      return
    }
    if (!data) return
    const profile = data as Profile
    set({ profile })

    // The profile row is created by the database's own signup trigger, which
    // fills id/email/full_name from the signup metadata but knows nothing
    // about a callsign. Carry it across the first time we see the row.
    const wanted = (get().user?.user_metadata?.callsign ?? '') as string
    if (wanted.trim() && !profile.call_sign?.trim()) {
      void get().updateProfile({ call_sign: wanted.trim() })
    }
  },

  updateProfile: async (patch) => {
    const user = get().user
    const uid = user?.id
    if (!uid) return { error: 'Not signed in' }
    if (get().signedOut) return { error: 'Sign in again first.' }
    // Update first. An upsert looks right but is not: Postgres checks NOT NULL
    // on the row it would insert *before* it notices the row already exists,
    // and `profiles.email` (the command system's table) is NOT NULL with no
    // default — so every upsert without an email failed, even on an existing
    // profile ("null value in column email … violates not-null constraint").
    const updated = await supabase
      .from('profiles')
      .update(patch)
      .eq('id', uid)
      .select()
      .maybeSingle()
    if (updated.error) return { error: errorMessage(updated.error) }
    let data = updated.data
    if (!data) {
      // No profile row yet (NavMate does not own the signup trigger here):
      // create it, carrying the email the table requires.
      const inserted = await supabase
        .from('profiles')
        .insert({ id: uid, email: user?.email ?? '', ...patch })
        .select()
        .single()
      if (inserted.error) return { error: errorMessage(inserted.error) }
      data = inserted.data
    }
    set({ profile: data as Profile })
    return {}
  },
}))

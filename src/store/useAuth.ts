import { create } from 'zustand'
import type { Session, User } from '@supabase/supabase-js'
import { appOrigin } from '@/lib/native'
import { supabase, errorMessage } from '@/lib/supabase'
import { clearSignIn, endedPerson, forgetPerson, PERSON_KEY, rememberPerson, storedUser } from '@/lib/person'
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
  signOut: () => Promise<void>
  sendReset: (email: string) => Promise<{ error?: string }>
  /** Set a new password for the signed-in (or recovering) user. */
  updatePassword: (password: string) => Promise<{ error?: string }>
  /** Leave recovery mode without changing the password. */
  dismissRecovery: () => void
  loadProfile: () => Promise<void>
  updateProfile: (patch: Partial<Pick<Profile, 'full_name' | 'call_sign'>>) =>
    Promise<{ error?: string }>
}

/** Longest the "Sign out" button waits for the server before the sign-in is removed here. */
const SIGN_OUT_WAIT_MS = 3_000

/** The crew's own sign-out, still on its way. It removes whatever sign-in it finds, so a new one waits for it. */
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
      set({ session: null, user: null, profile: null, ready: true, signedOut: false, recovering: false })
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

    // Signed out in another tab, also with no signal.
    const onStorage = (e: StorageEvent) => {
      if ((e.key === PERSON_KEY || e.key === SIGN_IN_KEY) && e.newValue === null) settle(null)
    }
    if (typeof window !== 'undefined') window.addEventListener('storage', onStorage)

    return () => {
      sub.subscription.unsubscribe()
      if (typeof window !== 'undefined') window.removeEventListener('storage', onStorage)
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
    // Forgotten first, so that this is never taken for a sign-in that ended by
    // itself, which keeps the app open.
    const asked = supabase.auth.signOut().catch(() => null)
    leaving = asked
    forgetPerson()
    set({ session: null, user: null, profile: null, signedOut: false, recovering: false })
    await atMost(asked, SIGN_OUT_WAIT_MS)
    // With no signal the client gives up and leaves the sign-in stored: the
    // next person to open the app on this phone would be let in as this one.
    clearSignIn()
    void asked.finally(() => {
      if (leaving === asked) leaving = null
    })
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

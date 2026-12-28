/** The one Supabase project (see lib/supabase), on its own so it can be read without the client. */
export const SUPABASE_URL: string =
  import.meta.env.VITE_SUPABASE_URL || 'https://ekhvfypxuxskjglwwoqh.supabase.co'

/** Where the Supabase client keeps the sign-in on this phone (its own default name). */
export const SIGN_IN_KEY = `sb-${new URL(SUPABASE_URL).hostname.split('.')[0]}-auth-token`

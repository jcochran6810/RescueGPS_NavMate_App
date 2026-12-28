import { supabase } from '@/lib/supabase'
import { endedPerson, storedUser } from '@/lib/person'
import { useAuth } from '@/store/useAuth'

/**
 * Who is recording. Use this for everything that is kept on the phone: it
 * answers with no signal and with a sign-in that has run out, and at once.
 */
export async function currentUserId(): Promise<string | null> {
  const here = useAuth.getState().user?.id ?? storedUser()?.id ?? endedPerson()?.id
  return here ?? (await signedInId())
}

/**
 * Who the server takes this phone for right now, or null: nobody, or a
 * sign-in that cannot be renewed yet. Use this before sending or reading.
 * Without it a read is answered as a stranger's: with an empty list and no
 * error, which then looked like "everything was deleted".
 */
export async function signedInId(): Promise<string | null> {
  return (await supabase.auth.getSession()).data.session?.user?.id ?? null
}

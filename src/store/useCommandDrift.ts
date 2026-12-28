import { create } from 'zustand'
import { createJSONStorage, persist } from 'zustand/middleware'
import { DRIFT_AREAS_KEY } from '@/lib/driftAreas'
import { phoneStorage } from '@/lib/phoneStorage'
import { errorMessage, supabase } from '@/lib/supabase'
import { signedInId } from '@/lib/currentUser'

/** The newest drift run command has published for the search this crew is on, as it came. Read only. */
interface CommandDriftState {
  /** Null: asked, and command has published none. Not there: never asked. */
  byIncident: Record<string, unknown>
  load: (incidentId: string) => Promise<void>
}

const online = () => typeof navigator === 'undefined' || navigator.onLine

export const useCommandDrift = create<CommandDriftState>()(
  persist(
    (set) => ({
      byIncident: {},

      load: async (incidentId) => {
        if (!online() || !(await signedInId())) return
        const { data, error } = await supabase
          .from('incident_shared_state')
          .select('value')
          .eq('incident_id', incidentId)
          .eq('key', DRIFT_AREAS_KEY)
          .maybeSingle()
        if (error) {
          console.warn('drift areas failed', errorMessage(error))
          return
        }
        set({ byIncident: { [incidentId]: (data as { value?: unknown } | null)?.value ?? null } })
      },
    }),
    { name: 'navmate.commanddrift.v1', storage: createJSONStorage(() => phoneStorage) },
  ),
)

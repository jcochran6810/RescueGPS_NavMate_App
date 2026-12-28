import { create } from 'zustand'
import { createJSONStorage, persist } from 'zustand/middleware'
import { phoneStorage } from '@/lib/phoneStorage'
import { errorMessage, supabase } from '@/lib/supabase'
import { signedInId } from '@/lib/currentUser'
import { COMMAND_HOUR_COLUMNS, type CommandHour } from '@/lib/commandConditions'

/** What command records about the weather and the water on a search. Read only. */
interface CommandConditionsState {
  byIncident: Record<string, CommandHour[]>
  load: (incidentId: string) => Promise<void>
}

const online = () => typeof navigator === 'undefined' || navigator.onLine

export const useCommandConditions = create<CommandConditionsState>()(
  persist(
    (set) => ({
      byIncident: {},

      load: async (incidentId) => {
        if (!online() || !(await signedInId())) return
        const { data, error } = await supabase
          .from('environmental_data')
          .select(COMMAND_HOUR_COLUMNS)
          .eq('incident_id', incidentId)
          .eq('source_id', 'rescuegps_hourly')
          .is('deleted_at', null)
          .order('valid_time', { ascending: false })
          .limit(24)
        if (error) {
          console.warn('command conditions failed', errorMessage(error))
          return
        }
        // Only the search the crew is on: an old one's weather is of no use.
        set({ byIncident: { [incidentId]: (data ?? []) as unknown as CommandHour[] } })
      },
    }),
    { name: 'navmate.commandconditions.v1', storage: createJSONStorage(() => phoneStorage) },
  ),
)

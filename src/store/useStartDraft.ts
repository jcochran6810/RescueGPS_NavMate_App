import { create } from 'zustand'
import { createJSONStorage, persist } from 'zustand/middleware'
import { newId } from '@/lib/newId'
import { phoneStorage } from '@/lib/phoneStorage'
import { landAt } from '@/lib/wizard/landCheck'
import { emptyStart, hasStarted, placeOf, type StartDraft } from '@/lib/wizard/start'
import { useAuth } from '@/store/useAuth'

/**
 * The search somebody is starting, kept on the phone from the first press: a
 * closed screen, a closed app or a flat battery must not cost the answers.
 * Kept under who typed it, so the next person on the phone starts with none.
 */
interface StartDraftState {
  drafts: Record<string, StartDraft>
  /** The start screen is up. Never kept: the app opens on its own screens. */
  showing: boolean
  open: () => void
  close: () => void
  change: (next: (d: StartDraft) => StartDraft) => void
  clear: () => void
}

const NOBODY = 'nobody'
const whose = () => useAuth.getState().user?.id ?? NOBODY

/** What is being started, by whoever is signed in. */
export const draftOfStart = (s: Pick<StartDraftState, 'drafts'>, userId: string | null | undefined): StartDraft | null =>
  s.drafts[userId ?? NOBODY] ?? null

export const useStartDraft = create<StartDraftState>()(
  persist(
    (set, get) => ({
      drafts: {},
      showing: false,

      open: () => {
        const me = whose()
        if (!hasStarted(get().drafts[me])) set({ drafts: { ...get().drafts, [me]: emptyStart(newId(), newId()) } })
        set({ showing: true })
      },
      close: () => set({ showing: false }),

      change: (next) => {
        const me = whose()
        const before = get().drafts[me] ?? emptyStart(newId(), newId())
        const after = next(before)
        set({ drafts: { ...get().drafts, [me]: after } })
        const at = placeOf(after)
        const was = placeOf(before)
        if (at && (at.lat !== was?.lat || at.lon !== was?.lon)) void askChart(at)
      },

      clear: () => {
        const drafts = { ...get().drafts }
        delete drafts[whose()]
        set({ drafts })
      },
    }),
    {
      name: 'navmate.startsearch.v1',
      storage: createJSONStorage(() => phoneStorage),
      partialize: (s) => ({ drafts: s.drafts }),
    },
  ),
)

/** Ask the chart about the place, in the background. Its answer counts only while the place is still that one. */
async function askChart(at: { lat: number; lon: number }): Promise<void> {
  const land = await landAt(at)
  if (land === null) return
  const now = draftOfStart(useStartDraft.getState(), whose())
  const place = now && placeOf(now)
  if (place?.lat === at.lat && place.lon === at.lon) useStartDraft.getState().change((d) => ({ ...d, land }))
}

import { create } from 'zustand'
import { createJSONStorage, persist } from 'zustand/middleware'
import { phoneStorage } from '@/lib/phoneStorage'
import { chime } from '@/lib/alarm'
import type { Alert, Known } from '@/lib/alerts'

/**
 * News for the crew, on whatever screen is open: a banner above the bottom
 * bar, one sound and a buzz. What was told once is not told again, also not
 * after a restart. The mute is for these only; an SOS, a Stand Down and an
 * emergency message have their own alarm and no mute.
 */
interface AlertState {
  /** Not answered yet, newest first. */
  list: Alert[]
  known: Known
  muted: boolean
  /** Whose news this is: a phone can be shared. */
  ownerId: string | null

  /** Another person on this phone starts with a clean list. */
  forUser: (userId: string) => void
  tell: (alerts: Alert[], learned?: Known) => void
  dismiss: (id: string) => void
  clear: () => void
  setMuted: (muted: boolean) => void
}

const KNOWN_KEPT = 1500
const LIST_KEPT = 50

export const useAlerts = create<AlertState>()(
  persist(
    (set, get) => ({
      list: [],
      known: {},
      muted: false,
      ownerId: null,

      forUser: (userId) => {
        const { ownerId } = get()
        if (ownerId === userId) return
        set(ownerId ? { ownerId: userId, list: [], known: {} } : { ownerId: userId })
      },

      tell: (alerts, learned = {}) => {
        const { list, known } = get()
        const fresh = alerts.filter((a) => known[a.id] === undefined && !list.some((x) => x.id === a.id))
        if (fresh.length === 0 && Object.keys(learned).length === 0) return
        const all = { ...known, ...learned, ...Object.fromEntries(fresh.map((a) => [a.id, '1'])) }
        const keys = Object.keys(all)
        for (const k of keys.slice(0, Math.max(0, keys.length - KNOWN_KEPT))) delete all[k]
        set({
          known: all,
          list: fresh.length > 0 ? [...[...fresh].reverse(), ...list].slice(0, LIST_KEPT) : list,
        })
        if (fresh.length > 0 && !get().muted) chime(fresh.some((a) => a.urgent))
      },

      dismiss: (id) => set({ list: get().list.filter((a) => a.id !== id) }),
      clear: () => set({ list: [] }),
      setMuted: (muted) => set({ muted }),
    }),
    {
      name: 'navmate.alerts.v1',
      storage: createJSONStorage(() => phoneStorage),
      partialize: (s) => ({ list: s.list, known: s.known, muted: s.muted, ownerId: s.ownerId }),
    },
  ),
)

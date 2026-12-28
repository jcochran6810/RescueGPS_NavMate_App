import { create } from 'zustand'
import { createJSONStorage, persist } from 'zustand/middleware'
import { phoneStorage } from '@/lib/phoneStorage'
import type { LkpChoice } from '@/lib/searchDatum'
import type { LatLon, PatternCode, SeaClass, SearchPatternPlan } from '@/lib/search'
import { haversineNM } from '@/lib/geo'
import { shouldAdvance, type SteerFix } from '@/lib/steer'
import type { PfdStatus } from '@/lib/survival'

/**
 * The crew's own search plan: what it decided about the last known position,
 * the pattern it chose, and the pattern it is steering.
 *
 * Kept outside the screens that show it, and on the phone: a crew leaves the
 * Pattern screen to log a clue, look at the chart or answer command, and the
 * leg it was on is still the one it is steering. It belongs to one search.
 * When that search ends or another one opens, it is gone, so an old pattern
 * cannot come back on a new search.
 */

/** A fixed position the crew chose to search around, taken once. */
export interface OwnCentre extends LatLon {
  atMs: number
  accuracyM: number | null
}

/** What the crew typed or picked on the Pattern screen. '' is "use the suggestion". */
export interface PatternChoices {
  code: PatternCode | null
  sea: SeaClass
  /** How far the lookouts can see, NM. null: nobody has said. */
  visibilityNM: number | null
  /** null: by the sun. */
  night: boolean | null
  spacing: string
  orient: string
  sectorRadius: string
  legLength: string
  speed: string
  /** How far out to search, where the drift is not known. */
  radius: string
  /** How many hours the crew has for it. */
  hours: string
  /** Which side, when the two datums are too far apart for one area. */
  side: 'left' | 'right'
}

export const NO_CHOICES: PatternChoices = {
  code: null,
  sea: 'calm',
  visibilityNM: null,
  night: null,
  spacing: '',
  orient: '',
  sectorRadius: '',
  legLength: '',
  speed: '',
  radius: '',
  hours: '',
  side: 'left',
}

/** A pattern as it was when the crew pressed Steer. It does not move by itself. */
export interface PatternRun {
  plan: SearchPatternPlan
  /** The point being steered to: 0 is the start of the pattern. */
  target: number
  startedMs: number
  /** What it was laid around. */
  centre: LatLon
  centreLabel: string
  /** Where the centre was when the crew last said to keep the pattern where it is. */
  keptAt: LatLon | null
  /** What it covers, in the words the crew saw before starting. */
  covers: string
}

/**
 * How far the datum may drift from under a pattern before the crew is asked
 * about it, NM: a fifth of the way from its middle to its furthest corner,
 * and never less than a tenth of a mile. Less, and a crew in a strong current
 * would be asked every few minutes about a pattern that still fits.
 */
export function movedTooFarNM(run: PatternRun): number {
  const { lat, lon } = run.centre
  return Math.max(0.1, Math.max(...run.plan.points.map((p) => haversineNM(lat, lon, p.lat, p.lon))) / 5)
}

interface SearchPlanState {
  ownerId: string | null
  /** The incident this plan is for. Null: made before one was opened. */
  searchId: string | null
  lkpChoice: LkpChoice
  ownCentre: OwnCentre | null
  /** The life jacket answer while nobody is described on the search. Null: not asked. */
  jacket: PfdStatus | null
  pattern: PatternChoices
  run: PatternRun | null
  /** The last time this plan was made or changed. */
  changedMs: number | null

  /** The search this phone is on now. A plan made before it was opened goes with it. */
  bindSearch: (searchId: string | null) => void
  bindOwner: (uid: string) => void
  /** Each write names the search it is for, so it can never land on another one. */
  setLkpChoice: (searchId: string | null, patch: LkpChoice) => void
  setOwnCentre: (searchId: string | null, at: OwnCentre | null) => void
  setJacket: (searchId: string | null, answer: PfdStatus) => void
  setPattern: (searchId: string | null, patch: Partial<PatternChoices>) => void
  start: (searchId: string | null, run: Omit<PatternRun, 'target' | 'startedMs' | 'keptAt'>) => void
  setTarget: (i: number | null) => void
  keep: (centre: LatLon) => void
  onFix: (fix: SteerFix, arrivalFt: number) => void
  reset: () => void
}

const BLANK = {
  searchId: null,
  lkpChoice: {} as LkpChoice,
  ownCentre: null as OwnCentre | null,
  jacket: null as PfdStatus | null,
  pattern: NO_CHOICES,
  run: null as PatternRun | null,
  changedMs: null as number | null,
}

/** Is what is stored for the search on screen? A plan from before any incident is. */
export const isFor = (stored: string | null, searchId: string | null) => stored === searchId || stored === null

/** A plan made with no incident open is for that day's search, like its records (lib/adopt). */
const LOOSE_PLAN_MS = 24 * 3_600_000

export const useSearchPlan = create<SearchPlanState>()(
  persist(
    (set, get) => {
      const tooOld = () => {
        const { searchId, changedMs } = get()
        return searchId === null && Date.now() - (changedMs ?? 0) > LOOSE_PLAN_MS
      }
      /** The stored plan if it is for this search, else an empty one for it. */
      const base = (searchId: string | null) => {
        const { lkpChoice, ownCentre, jacket, pattern, run, changedMs, ...s } = get()
        return isFor(s.searchId, searchId) && !tooOld()
          ? { searchId, lkpChoice, ownCentre, jacket, pattern, run, changedMs }
          : { ...BLANK, searchId }
      }
      const write = (searchId: string | null, patch: Partial<SearchPlanState>) =>
        set({ ...base(searchId), ...patch, changedMs: Date.now() })
      return {
        ownerId: null,
        ...BLANK,

        bindSearch: (searchId) => {
          if (get().searchId !== searchId || tooOld()) set(base(searchId))
        },
        bindOwner: (uid) => {
          const owner = get().ownerId
          if (owner === uid) return
          set(owner ? { ...BLANK, ownerId: uid } : { ownerId: uid })
        },

        setLkpChoice: (searchId, patch) => {
          write(searchId, { lkpChoice: { ...base(searchId).lkpChoice, ...patch } })
        },
        setOwnCentre: (searchId, at) => write(searchId, { ownCentre: at }),
        setJacket: (searchId, answer) => write(searchId, { jacket: answer }),
        setPattern: (searchId, patch) => {
          write(searchId, { pattern: { ...base(searchId).pattern, ...patch } })
        },

        start: (searchId, run) =>
          write(searchId, { run: { ...run, target: 0, startedMs: Date.now(), keptAt: null } }),
        setTarget: (i) => {
          const run = get().run
          if (!run) return
          set({ run: i === null ? null : { ...run, target: Math.max(0, Math.min(i, run.plan.points.length - 1)) }, changedMs: Date.now() })
        },
        keep: (centre) => {
          const run = get().run
          if (run) set({ run: { ...run, keptAt: { lat: centre.lat, lon: centre.lon } }, changedMs: Date.now() })
        },
        onFix: (fix, arrivalFt) => {
          const run = get().run
          if (run && shouldAdvance(run.plan, run.target, fix, arrivalFt)) {
            set({ run: { ...run, target: run.target + 1 }, changedMs: Date.now() })
          }
        },
        reset: () => set({ ...BLANK, ownerId: null }),
      }
    },
    {
      name: 'navmate.searchplan.v1',
      storage: createJSONStorage(() => phoneStorage),
      partialize: (s) => ({
        ownerId: s.ownerId,
        searchId: s.searchId,
        lkpChoice: s.lkpChoice,
        ownCentre: s.ownCentre,
        jacket: s.jacket,
        pattern: s.pattern,
        run: s.run,
        changedMs: s.changedMs,
      }),
    },
  ),
)

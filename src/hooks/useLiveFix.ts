import { useClock } from '@/hooks/useNow'
import { fixAgeS, isStale } from '@/lib/navigate'
import type { Fix } from '@/lib/types'
import { useTracker } from '@/store/useTracker'

/**
 * The GPS position, and whether it still says where the boat is. A phone that
 * lost the sky keeps its last position, and a frozen bearing looks like a live
 * one: the same rule as the navigation card.
 */
export function useLiveFix(): { fix: Fix | null; lost: boolean; ageS: number | null } {
  const now = useClock()
  const fix = useTracker((s) => s.fix)
  return { fix, lost: fix !== null && isStale(fix, now), ageS: fixAgeS(fix, now) }
}

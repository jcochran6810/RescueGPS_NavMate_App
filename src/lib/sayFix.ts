import type { Fix } from '@/lib/types'
import { accuracyNote, fixQuality } from '@/lib/positionCheck'
import { roughFixText } from '@/lib/units'
import { toast } from '@/store/useToast'
import { useTracker } from '@/store/useTracker'
import { useUnits } from '@/store/useUnits'

/** How a fix compares with the crew's own accuracy limit, and the words for it. */
export function describeFix(fix: Pick<Fix, 'accuracy'>): { ok: boolean; text: string; note: string } {
  const limitM = useTracker.getState().gateM
  return {
    ok: fixQuality(fix.accuracy, limitM) === 'good',
    text: roughFixText(fix.accuracy, useUnits.getState().altitude),
    note: accuracyNote(fix.accuracy, limitM),
  }
}

/** Say that a fix was put in the boxes, and how good it is when it is not good. */
export function sayFixLoaded(fix: Pick<Fix, 'accuracy'>): void {
  const q = describeFix(fix)
  toast(q.ok ? 'Location loaded' : q.text, q.ok ? 'success' : 'info')
}

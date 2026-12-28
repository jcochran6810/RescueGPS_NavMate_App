import { incidentStatusLabel } from '@/lib/incident'
import type { Incident } from '@/lib/types'
import { Button, Card, Label } from '@/components/ui'

/** With nothing to choose it is said for the rest of the shift, not for ever. */
const NEWS_MS = 12 * 3_600_000

/** The crew's search is over while others are running: they say which is next, never the phone. */
export function SearchEnded({ over, others, onChoose }: { over: Incident; others: Incident[]; onChoose: (i: Incident) => void }) {
  const at = new Date(over.ended_at ?? over.updated_at)
  if (others.length === 0 && Date.now() - at.getTime() > NEWS_MS) return null
  const day = at.toDateString() === new Date().toDateString() ? '' : `${at.toLocaleDateString([], { day: 'numeric', month: 'short' })} `
  return (
    <Card>
      <div role="status">
        <Label>
          {over.incident_number} is over
        </Label>
        <p className="text-sm text-slate-200">
          {incidentStatusLabel(over)}, {day}
          {at.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false })}. You are not on a search now.
          What you record is kept, but goes to no search.
        </p>
      </div>
      {others.length > 0 && (
        <div className="mt-2 space-y-2">
          <p className="text-xs text-slate-300">Still running. If one of these is yours now, say so:</p>
          {others.map((i) => (
            <Button key={i.id} className="min-h-11 w-full" onClick={() => onChoose(i)}>
              Go on with {i.incident_number}
              {i.incident_name ? `, ${i.incident_name}` : ''}
            </Button>
          ))}
        </div>
      )}
    </Card>
  )
}

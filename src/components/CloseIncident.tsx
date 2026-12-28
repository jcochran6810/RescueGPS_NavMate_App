import { useState } from 'react'
import { useAlerts } from '@/store/useAlerts'
import { useIncidents } from '@/store/useIncidents'
import { toast } from '@/store/useToast'
import { CLOSE_OPTIONS, closePatch, closeQuestion, incidentStatusLabel, type CloseChoice } from '@/lib/incident'
import type { Incident } from '@/lib/types'
import { Button } from '@/components/ui'

/**
 * How the search ended, and closing it with that. It starts on no answer: the
 * list used to open on "Found alive", so two quick taps told command that.
 */
export function CloseIncident({ incident, onDone }: { incident: Incident; onDone: () => void }) {
  const [closeAs, setCloseAs] = useState<CloseChoice | ''>('')

  async function close() {
    if (closeAs === '' || !window.confirm(closeQuestion(incident.incident_number, closeAs))) return
    // Not news to the crew that did it.
    useAlerts.getState().tell([], { [`own-close:${incident.id}`]: '1' })
    await useIncidents.getState().closeIncident(incident.id, closeAs)
    onDone()
    // Says what was written ("Closed · Found alive", or "Cancelled") in the
    // words the command side will show.
    toast(
      `${incident.incident_number}: ${incidentStatusLabel({ status: 'active', outcome: null, ...closePatch(closeAs) })}`,
      'success',
    )
  }

  return (
    <div className="mt-3 space-y-2">
      <select
        value={closeAs}
        onChange={(e) => setCloseAs(e.target.value as CloseChoice | '')}
        className="min-h-11 w-full rounded-xl border border-white/10 bg-navy-950/60 px-3 text-slate-100 focus:border-sky-400/60 focus:outline-none"
        aria-label="Close incident as"
      >
        <option value="">How did it end?</option>
        {CLOSE_OPTIONS.map((s) => (
          <option key={s.value} value={s.value}>
            {s.label}
          </option>
        ))}
      </select>
      <div className="grid grid-cols-2 gap-2">
        <Button variant="ghost" onClick={onDone}>
          Keep searching
        </Button>
        <Button variant="primary" disabled={closeAs === ''} onClick={() => void close()}>
          Close
        </Button>
      </div>
    </div>
  )
}

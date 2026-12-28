import { useMemo, useState } from 'react'
import { useFieldIdentity, useIncidentSearchPicture } from '@/hooks/useIncidentFeeds'
import { useSearchAreas } from '@/store/useSearchAreas'
import { toast } from '@/store/useToast'
import {
  RIVER_SEGMENT_FIELD_STEPS,
  RIVER_SEGMENT_STATUS_LABEL,
  riverSegments,
  segmentWords,
  type RiverSegmentStatus,
} from '@/lib/command'
import { RESULT_LABEL } from '@/lib/searchReport'
import { SearchReportButtons } from '@/components/SearchReportForm'
import { NotAccepted } from '@/components/NotAccepted'
import { Button, Card, Label } from '@/components/ui'

/**
 * Command's numbered segments: river (RescueGPS Narrow Water Search NW4) and
 * shoreline, which come as the same kind of search area.
 *
 * Command cuts the river into fixed-length segments numbered from the LKP
 * (R1 downstream, R-1 upstream) with each one's probability. A crew marks a
 * segment Searching or Searched, or reports how it ended (nothing found, or
 * found); command applies "nothing found" with the segment's POD: the crew's
 * report is what was done, not the number. The segments are drawn on the maps with the other search areas.
 */
export function RiverSegmentsCard() {
  const { incidentId } = useFieldIdentity()
  const { areas } = useIncidentSearchPicture(incidentId)
  const markSegment = useSearchAreas((s) => s.markSegment)
  const [busy, setBusy] = useState<string | null>(null)
  const list = useMemo(() => riverSegments(areas), [areas])
  const refused = useSearchAreas((s) => s.failedMarks.length > 0)
  if (!incidentId || (list.length === 0 && !refused)) return null
  const words = segmentWords(list)

  const mark = async (id: string, status: RiverSegmentStatus) => {
    const area = list.find((a) => a.id === id)
    if (!area) return
    setBusy(id)
    const r = await markSegment(area, status)
    setBusy(null)
    toast(
      r.ok
        ? `${area.name ?? 'Segment'}: ${RIVER_SEGMENT_STATUS_LABEL[status]}${r.queued ? '. Kept on this phone, sends when there is signal' : ''}`
        : `Not sent. ${r.reason}`,
      r.ok ? 'success' : 'error',
    )
  }

  return (
    <Card>
      <Label>{words.title}</Label>
      {list.length > 0 && (
        <p className="mb-2 text-xs text-slate-400">
          From command. {words.names} The chance is command&apos;s, for the hour it made them.
        </p>
      )}
      <NotAccepted kind="segment marks" />
      <ul className="space-y-2">
        {list.map((a) => (
          <li key={a.id} className="rounded-xl border border-white/10 px-3 py-2 text-sm">
            <div className="flex items-start justify-between gap-2">
              <span className="font-semibold text-slate-100">{a.name}</span>
              <span className="shrink-0 rounded-full bg-white/10 px-2 py-0.5 text-[11px] font-semibold text-slate-300">
                {a.poc == null ? 'chance not known' : `${(a.poc * 100).toFixed(a.poc < 0.1 ? 1 : 0)}% chance`}
              </span>
            </div>
            <div className="text-xs text-slate-400">
              {a.status === 'negative' ? RESULT_LABEL.negative : (RIVER_SEGMENT_STATUS_LABEL[a.status ?? 'pending'] ?? a.status)}
              {a.status === 'negative' && a.pod != null ? ` · POD ${Math.round(a.pod * 100)}%` : ''}
            </div>
            <div className="mt-2 grid grid-cols-2 gap-2">
              {RIVER_SEGMENT_FIELD_STEPS.map((step) => (
                <Button
                  key={step.value}
                  variant={a.status === step.value ? 'primary' : 'default'}
                  className="min-h-11 px-2 text-xs"
                  title={step.hint}
                  disabled={busy === a.id || a.status === step.value}
                  onClick={() => void mark(a.id, step.value)}
                >
                  {step.label}
                </Button>
              ))}
            </div>
            <SearchReportButtons segment={a} />
          </li>
        ))}
      </ul>
    </Card>
  )
}

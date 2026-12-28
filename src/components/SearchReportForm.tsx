import { useEffect, useRef, useState } from 'react'
import type { FieldAssignment, SearchArea } from '@/lib/command'
import type { SearchResult } from '@/lib/searchReport'
import { NOTE_MAX, RESULT_LABEL } from '@/lib/searchReport'
import { isWaiting, useSearchReports } from '@/store/useSearchReports'
import { useTracker } from '@/store/useTracker'
import { useAuth } from '@/store/useAuth'
import { useFieldIdentity } from '@/hooks/useIncidentFeeds'
import { useOnline } from '@/hooks/useOnline'
import { toast } from '@/store/useToast'
import { Button, Card, Label } from '@/components/ui'

/** A fix older than this is not "where we are now". */
const FRESH_FIX_MS = 30_000

/**
 * The two buttons a crew ends a search with, and the short form behind them.
 *
 * Two taps when everything was searched: the result, then Send. How much was
 * done is on screen before it goes, because command multiplies by it. "Found"
 * takes the boat's position with it, and says so when there is none.
 */
export function SearchReportButtons({
  task = null,
  segment = null,
}: {
  task?: FieldAssignment | null
  segment?: SearchArea | null
}) {
  const [open, setOpen] = useState<SearchResult | null>(null)
  return (
    <>
      <div className="mt-2 grid grid-cols-[2fr_1fr] gap-2">
        <Button
          variant={open === 'negative' ? 'primary' : 'default'}
          className="px-2 text-xs"
          aria-expanded={open === 'negative'}
          onClick={() => setOpen(open === 'negative' ? null : 'negative')}
        >
          {RESULT_LABEL.negative}
        </Button>
        <Button
          variant={open === 'positive' ? 'primary' : 'default'}
          className="px-2 text-xs"
          aria-expanded={open === 'positive'}
          onClick={() => setOpen(open === 'positive' ? null : 'positive')}
        >
          {RESULT_LABEL.positive}
        </Button>
      </div>
      {open && (
        <SearchReportForm key={open} result={open} task={task} segment={segment} onDone={() => setOpen(null)} />
      )}
    </>
  )
}

const DONE_CHOICES = [100, 75, 50, 25]

function SearchReportForm({
  result,
  task,
  segment,
  onDone,
}: {
  result: SearchResult
  task: FieldAssignment | null
  segment: SearchArea | null
  onDone: () => void
}) {
  const { incidentId, unitId } = useFieldIdentity()
  const unitName = useAuth((s) => s.profile?.call_sign?.trim() || s.profile?.full_name?.trim() || null)
  const report = useSearchReports((s) => s.report)
  const [percent, setPercent] = useState(100)
  const [tired, setTired] = useState(false)
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState(false)
  const found = result === 'positive'
  const box = useRef<HTMLDivElement>(null)
  // Opened low on a phone, Send would be behind the bottom bar. Braces matter:
  // newer browsers return a promise here, and React would call it as a cleanup.
  useEffect(() => {
    void box.current?.scrollIntoView({ block: 'center' })
  }, [])

  async function send() {
    if (!incidentId) return
    setBusy(true)
    try {
      let position = null
      if (found) {
        const { fix, once } = useTracker.getState()
        const at = fix && Date.now() - fix.timestamp < FRESH_FIX_MS ? fix : await once()
        if (at) position = { lat: at.lat, lon: at.lon, at: new Date(at.timestamp).toISOString(), accuracyM: at.accuracy }
      }
      const r = await report({
        incidentId,
        unitId,
        unitName,
        task,
        segment,
        result,
        percentCompleted: found ? null : percent,
        crewTired: found ? false : tired,
        note,
        position,
      })
      if (!r) {
        toast('Not saved: sign in first', 'error')
        return
      }
      toast(
        (r.receivedAt
          ? 'Command has it'
          : r.held
            ? `Command does not have it. ${r.held} Kept on this phone`
            : 'Kept on this phone, sends when there is signal') +
          (found && !position ? '. No GPS position went with it: give it by radio' : ''),
        found && !position ? 'error' : 'success',
      )
      onDone()
    } finally {
      setBusy(false)
    }
  }

  return (
    <div ref={box} className="mt-2 space-y-3 rounded-xl border border-white/10 bg-navy-950/40 p-3">
      {found ? (
        <p className="text-xs text-slate-300">
          Command is told at once. Your position now goes with it.
        </p>
      ) : (
        <>
          <div>
            <Label>How much was searched</Label>
            <div className="grid grid-cols-4 gap-2" role="group" aria-label="How much was searched">
              {DONE_CHOICES.map((p) => (
                <Button
                  key={p}
                  variant={percent === p ? 'primary' : 'default'}
                  aria-pressed={percent === p}
                  className="px-1 text-xs"
                  onClick={() => setPercent(p)}
                >
                  {p === 100 ? 'All of it' : `${p}%`}
                </Button>
              ))}
            </div>
          </div>
          <label className="flex min-h-11 items-center gap-3 text-sm text-slate-200">
            <input
              type="checkbox"
              checked={tired}
              onChange={(e) => setTired(e.target.checked)}
              className="size-5 accent-sky-500"
            />
            The crew was very tired
          </label>
        </>
      )}
      <label className="block text-xs font-semibold text-slate-300">
        Note (optional)
        <textarea
          rows={2}
          value={note}
          maxLength={NOTE_MAX}
          onChange={(e) => setNote(e.target.value)}
          className="mt-1 w-full rounded-xl border border-white/10 bg-navy-950/60 px-3 py-2 text-sm font-normal text-slate-100 focus:border-sky-400/60 focus:ring-2 focus:ring-sky-400/20 focus:outline-none"
        />
      </label>
      <div className="flex gap-2">
        <Button variant="primary" className="flex-1" disabled={busy} onClick={() => void send()}>
          {busy ? 'Sending' : 'Send to command'}
        </Button>
        <Button variant="ghost" disabled={busy} onClick={onDone}>
          Cancel
        </Button>
      </div>
    </div>
  )
}

const clock = (iso: string) => new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })

/** This phone's search reports on this incident, and whether command has each. */
export function SearchReportsCard() {
  const { incidentId, userId } = useFieldIdentity()
  const all = useSearchReports((s) => s.reports)
  const dismiss = useSearchReports((s) => s.dismiss)
  const online = useOnline()
  const list = all.filter((r) => r.incidentId === incidentId && r.ownerId === userId)
  if (!incidentId || list.length === 0) return null
  return (
    <Card>
      <Label>Your search reports</Label>
      <ul className="space-y-2" aria-live="polite">
        {list.map((r) => (
          <li key={r.id} className="rounded-xl border border-white/10 px-3 py-2 text-sm">
            <div className="flex items-start justify-between gap-2">
              <span className="font-semibold text-slate-100">{RESULT_LABEL[r.result]}</span>
              <span className="tnum shrink-0 text-xs text-slate-400">{clock(r.at)}</span>
            </div>
            <div className="text-xs text-slate-400">
              {r.title}
              {r.percentCompleted !== null ? ` · ${r.percentCompleted}% searched` : ''}
            </div>
            {r.problem ? (
              <div className="mt-1 flex items-start justify-between gap-2 text-xs text-red-300">
                <span>Command does not have it. The server refused it: {r.problem} Tell command by radio.</span>
                <Button variant="ghost" className="shrink-0 px-3 text-xs" onClick={() => dismiss(r.id)}>
                  Dismiss
                </Button>
              </div>
            ) : r.receivedAt ? (
              <div className="mt-1 text-xs text-emerald-300">Command received it at {clock(r.receivedAt)}</div>
            ) : isWaiting(r) && r.held ? (
              <div className="mt-1 flex items-start justify-between gap-2 text-xs text-red-300">
                <span>Command does not have it. {r.held} Kept on this phone and tried again. Tell command by radio.</span>
                <Button variant="ghost" className="shrink-0 px-3 text-xs" onClick={() => dismiss(r.id)}>
                  Dismiss
                </Button>
              </div>
            ) : isWaiting(r) ? (
              <div className="mt-1 text-xs text-sky-300">
                {online ? 'Sending. Kept on this phone until command has it' : 'No signal. Kept on this phone and sent when there is'}
              </div>
            ) : null}
          </li>
        ))}
      </ul>
    </Card>
  )
}

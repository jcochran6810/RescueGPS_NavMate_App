import { useEffect, useRef, useState, type ReactNode } from 'react'
import type { FieldAssignment, SearchArea } from '@/lib/command'
import type { SearchResult } from '@/lib/searchReport'
import { NOTE_MAX, RESULT_LABEL } from '@/lib/searchReport'
import { useSearchReports } from '@/store/useSearchReports'
import { useTracker } from '@/store/useTracker'
import { useAuth } from '@/store/useAuth'
import { useFieldIdentity } from '@/hooks/useIncidentFeeds'
import { useOnline } from '@/hooks/useOnline'
import { toast } from '@/store/useToast'
import { NotAccepted } from '@/components/NotAccepted'
import { Button, Card, Label } from '@/components/ui'

/** A fix older than this is not "where we are now". */
const FRESH_FIX_MS = 30_000

/**
 * The two buttons a crew ends a search with, and the short form behind them.
 *
 * How much was searched has to be said before it goes: command multiplies by
 * it, so it is never filled in for the crew. A crew that will not say taps
 * Complete on the task instead, which claims nothing. "Found"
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

export function SearchReportForm({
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
  const [percent, setPercent] = useState<number | null>(null)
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
      const id = await report({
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
      if (!id) {
        toast('Not saved: sign in first', 'error')
        return
      }
      const { pending, failed, received } = useSearchReports.getState()
      const held = pending.find((r) => r.id === id)?.held
      const refused = failed.find((f) => f.op.id === id)?.reason
      const arrived = received.some((r) => r.id === id)
      const noPosition = found && !position
      toast(
        (arrived
          ? 'Command has it'
          : held || refused
            ? `Command does not have it. ${held ?? refused} Tell command by radio`
            : 'Kept on this phone, sends when there is signal') +
          (noPosition ? '. No GPS position went with it: give it by radio' : ''),
        noPosition || held || refused ? 'error' : 'success',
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
          Command is told at once. Your position now goes with it. Then tap Found beside the person under &quot;Who we are
          looking for&quot;: that stops their survival clock.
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
        <Button variant="primary" className="flex-1" disabled={busy || (!found && percent === null)} onClick={() => void send()}>
          {busy ? 'Sending' : !found && percent === null ? 'Choose how much first' : 'Send to command'}
        </Button>
        <Button variant="ghost" disabled={busy} onClick={onDone}>
          Cancel
        </Button>
      </div>
    </div>
  )
}

const clock = (iso: string) => new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })

const ROW = 'mt-1 text-xs '

/** This phone's search reports on this incident, and whether command has each. */
export function SearchReportsCard() {
  const { incidentId, userId } = useFieldIdentity()
  const { pending, failed, received, ownerId, dismiss } = useSearchReports()
  const online = useOnline()
  if (!incidentId || ownerId !== userId) return null
  const here = <T extends { incidentId: string }>(list: T[]) => list.filter((r) => r.incidentId === incidentId)
  const waiting = here(pending)
  const inCommand = here(received)
  if (waiting.length + inCommand.length + failed.length === 0) return null
  return (
    <Card>
      <Label>Your search reports</Label>
      <NotAccepted kind="search reports" />
      {failed.length > 0 && <p className="mb-2 text-sm text-red-200">Tell command by radio.</p>}
      <ul className="space-y-2" aria-live="polite">
        {[...waiting].reverse().map((r) => (
          <Report key={r.id} of={r}>
            {r.held ? (
              <div className={ROW + 'flex items-start justify-between gap-2 text-red-300'}>
                <span>Command does not have it. {r.held} Kept on this phone and tried again. Tell command by radio.</span>
                <Button
                  variant="ghost"
                  className="shrink-0 px-3 text-xs"
                  onClick={() => {
                    if (confirm('Delete this from the phone for good? Command will not get it.')) dismiss(r.id)
                  }}
                >
                  Delete
                </Button>
              </div>
            ) : (
              <div className={ROW + 'text-sky-300'}>
                {online ? 'Sending. Kept on this phone until command has it' : 'No signal. Kept on this phone and sent when there is'}
              </div>
            )}
          </Report>
        ))}
        {inCommand.map((r) => (
          <Report key={r.id} of={r}>
            <div className={ROW + 'text-emerald-300'}>Command received it at {clock(r.receivedAt)}</div>
            {r.logOnly && (
              <div className={ROW + 'text-amber-300'}>
                It is in command&apos;s log. Adding it to the search plan is not available yet: tell command by radio how much
                was searched.
              </div>
            )}
          </Report>
        ))}
      </ul>
    </Card>
  )
}

function Report({
  of: r,
  children,
}: {
  of: { result: SearchResult; at: string; title: string; percentCompleted: number | null }
  children: ReactNode
}) {
  return (
    <li className="rounded-xl border border-white/10 px-3 py-2 text-sm">
      <div className="flex items-start justify-between gap-2">
        <span className="font-semibold text-slate-100">{RESULT_LABEL[r.result]}</span>
        <span className="tnum shrink-0 text-xs text-slate-400">{clock(r.at)}</span>
      </div>
      <div className="text-xs text-slate-400">
        {r.title}
        {r.percentCompleted !== null ? ` · ${r.percentCompleted}% searched` : ''}
      </div>
      {children}
    </li>
  )
}

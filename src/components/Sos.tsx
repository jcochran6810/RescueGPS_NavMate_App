import { useCallback, useState } from 'react'
import { ChevronUp } from 'lucide-react'
import { Sheet } from '@/components/Sheet'
import { HoldButton } from '@/components/HoldButton'
import { Button } from '@/components/ui'
import { useAuth } from '@/store/useAuth'
import { useTracker } from '@/store/useTracker'
import { currentSos, sosSearch, useSos } from '@/store/useSos'
import { useClock } from '@/hooks/useNow'
import { useFormat } from '@/hooks/useFormat'
import { positionWords, sosStatus, type SosEntry, type SosStatus } from '@/lib/sos'

/** Long enough that a pocket cannot do it, short enough for cold hands. */
const HOLD_S = 2

const TONE: Record<SosStatus['tone'], string> = {
  alert: 'border-red-400 bg-red-700 text-white',
  wait: 'border-amber-300/60 bg-amber-600 text-navy-950',
  good: 'border-emerald-300/60 bg-emerald-700 text-white',
}

/** The SOS button in the top bar, on every screen. It opens the sheet; nothing is sent by a tap. */
export function SosButton() {
  const [open, setOpen] = useState(false)
  const close = useCallback(() => setOpen(false), [])
  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        aria-label="SOS: this crew needs help"
        className="grid h-11 min-w-12 place-items-center rounded-xl bg-red-600 px-2 text-sm font-bold tracking-wide text-white hover:bg-red-500 active:bg-red-700 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white"
      >
        SOS
      </button>
      {open && <SosSheet onDismiss={close} />}
    </>
  )
}

/** The state of this crew's SOS, above the bottom bar on every screen. */
export function SosBanner() {
  const [open, setOpen] = useState(false)
  const close = useCallback(() => setOpen(false), [])
  const entry = useMySos()
  const outbox = useSos((s) => s.outbox)
  const signedOut = useAuth((s) => s.signedOut)
  if (!entry) return null
  const status = sosStatus(entry, outbox, signedOut)
  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        role={status.tone === 'alert' ? 'alert' : 'status'}
        className={'flex w-full items-center gap-2 border-y px-4 pt-2 pb-4 text-left ' + TONE[status.tone]}
      >
        <span className="min-w-0 flex-1">
          <span className="block text-sm font-bold">{status.title}</span>
          <span className="block text-xs">{status.detail}</span>
        </span>
        <ChevronUp className="size-5 shrink-0" aria-hidden />
      </button>
      {open && <SosSheet onDismiss={close} />}
    </>
  )
}

function useMySos(): SosEntry | null {
  const userId = useAuth((s) => s.user?.id ?? null)
  const entries = useSos((s) => s.entries)
  return currentSos(entries, userId)
}

function SosSheet({ onDismiss }: { onDismiss: () => void }) {
  const entry = useMySos()
  const outbox = useSos((s) => s.outbox)
  const { raise, cancel, hide } = useSos.getState()
  const userId = useAuth((s) => s.user?.id ?? null)
  const signedOut = useAuth((s) => s.signedOut)
  const fix = useTracker((s) => s.fix)
  // Ticks every second, so what is read outside a hook below keeps up.
  const now = useClock()
  const fmt = useFormat()
  const search = sosSearch()
  const incident = search?.incident

  const status = entry ? sosStatus(entry, outbox, signedOut) : null
  const nowIso = new Date(now).toISOString()
  const here = fix
    ? positionWords(
        { lat: fix.lat, lon: fix.lon, accuracyM: fix.accuracy, at: new Date(fix.receivedAt ?? fix.timestamp).toISOString() },
        nowIso,
        fmt.accuracy,
      )
    : null
  const about = (
    <div className="mt-3 space-y-1 text-sm text-slate-200">
      {signedOut ? (
        <p className="font-semibold text-amber-200">
          You are signed out. An SOS from this phone reaches nobody until you sign in, at the top of the page.
        </p>
      ) : (
        <p>
          {!incident
            ? 'No search is open, so it may be that nobody sees it.'
            : search.ended
              ? `${incident.incident_number} is over, so it may be that nobody sees it.`
              : incident.current_ic_id && incident.current_ic_id !== userId
                ? `Goes to command on ${incident.incident_number}.`
                : `You are running ${incident.incident_number} yourself, so it may be that nobody else sees it.`}
        </p>
      )}
      <p>
        Your position goes with it:{' '}
        {here ?? 'none yet. The phone looks for one for 8 seconds, then the SOS goes without.'}
      </p>
    </div>
  )

  return (
    <Sheet label="SOS" onDismiss={onDismiss} onTop>
      <h2 className="text-xl font-bold text-white">SOS: this crew needs help</h2>
      <p className="mt-1 text-sm text-slate-200">
        Call on the radio first, channel 16, or 911. This button does not replace the radio.
      </p>
      <a
        href="tel:911"
        className="mt-3 flex min-h-12 items-center justify-center rounded-xl border border-white/20 bg-white/10 text-base font-semibold text-white"
      >
        Call 911
      </a>

      {entry && status ? (
        <>
          <div role="status" className={'mt-3 rounded-xl border px-3 py-3 ' + TONE[status.tone]}>
            <p className="font-bold">{status.title}</p>
            <p className="text-sm">{status.detail}</p>
          </div>
          <p className="mt-2 text-xs text-slate-300">Position with it: {positionWords(entry.position, entry.at, fmt.accuracy)}</p>
          <div className="mt-3 grid gap-2">
            <Button onClick={onDismiss}>Close</Button>
            {!entry.cancelledAt && (
              <Button
                variant="ghost"
                onClick={() => {
                  if (window.confirm('Tell command that this was a false alarm?')) void cancel(entry.id)
                }}
              >
                It was a false alarm
              </Button>
            )}
            {(entry.sentAt || entry.cancelledAt) && (
              <Button
                variant="ghost"
                onClick={() => {
                  hide(entry.id)
                  onDismiss()
                }}
              >
                Put this message away
              </Button>
            )}
          </div>
          {/* Help can be needed again: the last one never stands in the way of the next. */}
          {(entry.sentAt || entry.cancelledAt) && (
            <div className="mt-4 border-t border-white/10 pt-1">
              {about}
              <div className="mt-3">
                <HoldButton key={entry.id} seconds={HOLD_S} onHeld={() => void raise()}>
                  Hold {HOLD_S} seconds to send a new SOS
                </HoldButton>
              </div>
            </div>
          )}
        </>
      ) : (
        <>
          {about}
          <div className="mt-4">
            <HoldButton seconds={HOLD_S} onHeld={() => void raise()}>
              Hold {HOLD_S} seconds to send SOS
            </HoldButton>
          </div>
          <Button variant="ghost" className="mt-3 w-full" onClick={onDismiss}>
            Close
          </Button>
        </>
      )}
    </Sheet>
  )
}

import { useEffect, useMemo, useState } from 'react'
import { createPortal } from 'react-dom'
import { Button } from '@/components/ui'
import { useFieldIdentity, useIncidentMessages } from '@/hooks/useIncidentFeeds'
import { useClock } from '@/hooks/useNow'
import { useFormat } from '@/hooks/useFormat'
import { goTo } from '@/store/useSection'
import { useIncidents } from '@/store/useIncidents'
import { useIncidentShare, unitName } from '@/store/useIncidentShare'
import { useMessages } from '@/store/useMessages'
import { useSos } from '@/store/useSos'
import { navigateTo } from '@/store/navigateTo'
import { isStandDown, standDownText, type FieldMessage } from '@/lib/command'
import { isSosMessage, openAlarms, positionWords, type CrewSos, type SosEvent } from '@/lib/sos'
import { setAlarm, soundBlocked, unlockSound, vibrate } from '@/lib/alarm'

const NONE: SosEvent[] = []

function when(iso: string, nowMs: number): string {
  const min = Math.max(0, Math.round((nowMs - Date.parse(iso)) / 60_000))
  const clock = new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
  return `${clock} (${min < 1 ? 'just now' : min < 60 ? `${min} min ago` : `${Math.floor(min / 60)} h ${min % 60} min ago`})`
}

/**
 * The full-screen alarm: another crew's SOS, a Stand Down, and any emergency
 * message, over whatever screen is open.
 *
 * Every one stands with its own button until this person has pressed it, and
 * the siren runs as long as one is left. There is no mute. A pressed one does
 * not come back: that is kept on this phone, whatever the server says.
 */
export function AlarmOverlay() {
  const { incidentId, userId, unitId } = useFieldIdentity()
  const messages = useIncidentMessages(incidentId)
  const markRead = useMessages((s) => s.markRead)
  const events = useSos((s) => (incidentId ? s.others[incidentId] : undefined)) ?? NONE
  const seen = useSos((s) => s.seen)
  const markSeen = useSos((s) => s.markSeen)
  const units = useIncidentShare((s) => s.units)
  const icId = useIncidents((s) => s.visible().find((i) => i.id === incidentId)?.current_ic_id ?? null)
  const now = useClock()
  const fmt = useFormat()

  const { sos, orders, answered } = useMemo(
    () => openAlarms({ events, messages, seen, userId, unitId, nowMs: now }),
    [events, messages, seen, userId, unitId, now],
  )
  // The message of an SOS that was answered is read: that tells its sender so.
  useEffect(() => {
    for (const m of answered) markRead(m)
  }, [answered, markRead])

  const count = sos.length + orders.length
  const on = count > 0
  const [silent, setSilent] = useState(false)

  useEffect(() => {
    if (!on) return
    setAlarm(true)
    const tick = () => {
      vibrate([300, 150, 300])
      setSilent(soundBlocked())
    }
    tick()
    const timer = setInterval(tick, 1500)
    return () => {
      clearInterval(timer)
      vibrate(0)
      setAlarm(false)
    }
  }, [on])

  if (!on) return null

  const nameOf = (id: string | null) => {
    const u = units.find((x) => x.user_id === id)
    return u ? unitName(u) : 'another crew'
  }
  const seenSos = (s: CrewSos) => markSeen(userId, s.key)

  return createPortal(
    <div
      role="alertdialog"
      aria-modal="true"
      aria-label={count === 1 ? 'Alarm' : `${count} alarms`}
      className="fixed inset-0 z-[70] overflow-y-auto bg-red-950/95 px-5 py-8"
    >
      <div className="mx-auto grid min-h-full w-full max-w-md content-center gap-4 text-center">
        {silent && (
          <Button onClick={() => void unlockSound().then(() => setSilent(soundBlocked()))}>
            Tap to hear the alarm
          </Button>
        )}
        {count > 1 && (
          <p className="text-sm font-semibold text-red-100">{count} alarms. Answer each one.</p>
        )}

        {sos.map((s) => (
          <section key={s.key} className="rounded-2xl border-2 border-red-300 bg-red-800 px-4 py-5">
            <h2 className="text-2xl font-bold text-white">SOS from {nameOf(s.userId)}</h2>
            {s.words && <p className="mt-2 text-base text-white">{s.words}</p>}
            <p className="mt-2 text-sm text-red-50">
              {s.position ? positionWords(s.position, s.at, fmt.accuracy) : 'No position came with it. Ask on the radio.'}
            </p>
            <p className="text-sm text-red-50">Sent {when(s.at, now)}</p>
            <div className="mt-4 grid gap-2">
              {s.position && (
                <Button
                  className="min-h-12 bg-white text-base font-semibold text-red-900 hover:bg-red-50"
                  onClick={() => {
                    const p = s.position!
                    seenSos(s)
                    void navigateTo({ lat: p.lat, lon: p.lon, label: `SOS, ${nameOf(s.userId)}` }).then((ok) => {
                      if (ok) goTo('chart')
                    })
                  }}
                >
                  Take me there
                </Button>
              )}
              <Button variant="danger" className="min-h-12 border border-red-300 text-base" onClick={() => seenSos(s)}>
                I have seen it
              </Button>
            </div>
          </section>
        ))}

        {orders.map((m) => (
          <OrderCard
            key={m.id}
            m={m}
            from={m.sender_id === icId ? 'command' : nameOf(m.sender_id)}
            nowMs={now}
            onDone={() => markRead(m)}
          />
        ))}
      </div>
    </div>,
    document.body,
  )
}

function OrderCard({ m, from, nowMs, onDone }: { m: FieldMessage; from: string; nowMs: number; onDone: () => void }) {
  const standDown = isStandDown(m)
  // The report itself is not readable for everybody; the message with it always is.
  const sos = isSosMessage(m)
  return (
    <section className="rounded-2xl border-2 border-red-300 bg-red-800 px-4 py-5">
      <h2 className="text-2xl font-bold text-white">{standDown ? 'Stand down' : `${sos ? 'SOS' : 'Emergency message'} from ${from}`}</h2>
      <p className="mt-3 text-xl font-semibold whitespace-pre-wrap text-white">
        {standDown ? standDownText(m) : m.body}
      </p>
      <p className="mt-2 text-sm text-red-50">
        Sent {when(m.created_at, nowMs)}
        {standDown ? ` by ${from}` : ''}
      </p>
      <Button variant="danger" className="mt-4 min-h-12 w-full border border-red-300 text-base" onClick={onDone}>
        {standDown ? 'Understood, standing down' : sos ? 'I have seen it' : 'I have read it'}
      </Button>
    </section>
  )
}

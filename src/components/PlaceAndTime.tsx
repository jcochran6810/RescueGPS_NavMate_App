import { useEffect, useRef, useState } from 'react'
import { AnswerButton } from '@/components/FullScreen'
import { ChartPlace, TimeOfDay, TypedPlace } from '@/components/StartLayers'
import { describeFix } from '@/lib/sayFix'
import { formatAccuracy } from '@/lib/units'
import { MINUTES_AGO, type WhenWay } from '@/lib/wizard/start'
import { toast } from '@/store/useToast'
import { useTracker } from '@/store/useTracker'
import { useUnits } from '@/store/useUnits'

/**
 * The ways to answer "where" and "when": the same buttons on the start screen
 * and on every later answer, so a crew learns them once.
 */

export type PlaceWay = 'gps' | 'map' | 'typed'
export interface PlaceGiven {
  lat: number
  lon: number
  way: PlaceWay
  /** The phone's own error, metres, and what to say about it when it is not good. */
  accuracyM?: number | null
  accuracyNote?: string
  words?: string
}

export function WhereAnswers({
  title,
  pressed = null,
  start,
  words = '',
  openWith,
  onPlace,
  onWords,
  onNotKnown,
}: {
  title: string
  pressed?: string | null
  start: { lat: number; lon: number } | null
  words?: string
  /** Straight to the chart: somebody pressed "Move it". */
  openWith?: 'chart'
  onPlace: (p: PlaceGiven) => void
  /** Words that say no position. Left out: only a position is an answer here. */
  onWords?: (words: string) => void
  onNotKnown?: () => void
}) {
  const fix = useTracker((s) => s.fix)
  const altitude = useUnits((s) => s.altitude)
  const [layer, setLayer] = useState<'chart' | 'type' | null>(openWith ?? null)
  const [finding, setFinding] = useState(false)
  /** Is the GPS answer still the one that is wanted? Not once the crew chose another way. */
  const wanted = useRef(false)
  useEffect(() => () => {
    wanted.current = false
  }, [])
  const open = (l: 'chart' | 'type') => {
    wanted.current = false
    setFinding(false)
    setLayer(l)
  }
  // The position is being looked for from the moment the question is on the screen.
  useEffect(() => useTracker.getState().follow(), [])

  async function myPosition() {
    setFinding(true)
    wanted.current = true
    const got = await useTracker.getState().once()
    // The crew went on while the GPS was looking: the other answer stays.
    if (!wanted.current) {
      if (got) toast('The GPS position came later and was not used.', 'info')
      return
    }
    setFinding(false)
    if (!got) {
      toast('No GPS position yet. Tap the chart, type it, or try again in a moment.', 'error')
      return
    }
    const q = describeFix(got)
    if (!q.ok) toast(q.text, 'info')
    onPlace({ lat: got.lat, lon: got.lon, way: 'gps', accuracyM: got.accuracy, accuracyNote: q.note })
  }

  return (
    <>
      <div className="grid grid-cols-2 gap-1.5 [@media(max-height:760px)]:grid-cols-3">
        <AnswerButton className="col-span-full" pressed={pressed === 'gps'} disabled={finding} onClick={() => void myPosition()}>
          {finding ? 'Looking for GPS' : `Here, my GPS position${fix?.accuracy != null ? ` (${formatAccuracy(fix.accuracy, altitude)})` : ''}`}
        </AnswerButton>
        <AnswerButton pressed={pressed === 'map'} onClick={() => open('chart')}>Tap the chart</AnswerButton>
        <AnswerButton pressed={pressed === 'typed' || pressed === 'words'} onClick={() => open('type')}>Type or paste it</AnswerButton>
        {onNotKnown && (
          <AnswerButton dashed pressed={pressed === 'not_known'} className="col-span-2 [@media(max-height:760px)]:col-span-1" onClick={onNotKnown}>
            Not known yet
          </AnswerButton>
        )}
      </div>
      {layer === 'chart' && (
        <ChartPlace
          title={title}
          start={start}
          onUse={(p) => {
            setLayer(null)
            onPlace({ ...p, way: 'map' })
          }}
          onClose={() => setLayer(null)}
        />
      )}
      {layer === 'type' && (
        <TypedPlace
          title={title}
          start={start}
          words={words}
          needsPlace={!onWords}
          onUse={(p, said) => {
            setLayer(null)
            if (p) onPlace({ ...p, way: 'typed', words: said })
            else onWords?.(said)
          }}
          onClose={() => setLayer(null)}
        />
      )}
    </>
  )
}

const AGO: [keyof typeof MINUTES_AGO, string][] = [
  ['just_now', 'Just now'], ['minus_10', '10 min ago'], ['minus_30', '30 min ago'], ['minus_60', '1 h ago'],
]

export function WhenAnswers({
  title,
  pressed = null,
  start,
  about = false,
  openWith,
  onTime,
  onNotKnown,
}: {
  title: string
  pressed?: string | null
  start: number | null
  about?: boolean
  openWith?: 'time'
  /** 10, 30 and 60 minutes ago are somebody's guess, and kept as one. */
  onTime: (atMs: number, about: boolean, way: WhenWay) => void
  onNotKnown: () => void
}) {
  const [layer, setLayer] = useState<'time' | null>(openWith ?? null)
  return (
    <>
      <div className="grid grid-cols-3 gap-1.5">
        {AGO.map(([way, label]) => (
          <AnswerButton key={way} pressed={pressed === way} onClick={() => onTime(Date.now() - MINUTES_AGO[way] * 60_000, way !== 'just_now', way)}>
            {label}
          </AnswerButton>
        ))}
        <AnswerButton pressed={pressed === 'time'} onClick={() => setLayer('time')}>Set a time</AnswerButton>
        <AnswerButton dashed pressed={pressed === 'not_known'} onClick={onNotKnown}>Not known</AnswerButton>
      </div>
      {layer === 'time' && (
        <TimeOfDay
          title={title}
          start={start}
          about={about}
          onUse={(ms, isAbout) => {
            setLayer(null)
            onTime(ms, isAbout, 'time')
          }}
          onClose={() => setLayer(null)}
        />
      )}
    </>
  )
}

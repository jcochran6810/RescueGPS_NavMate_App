import { useEffect, useMemo, useRef, useState } from 'react'
import { BigButton, FullScreen } from '@/components/FullScreen'
import { CoordInput } from '@/components/CoordInput'
import { SatelliteMap } from '@/components/SatelliteMap'
import { Input, Segmented } from '@/components/ui'
import { SETTLE_MS } from '@/hooks/useSettled'
import { formatPlace } from '@/lib/placeText'
import { confirmFar } from '@/lib/positionCheck'
import { localDateString } from '@/lib/wizard/answers'
import { onlyOldWords, readPlace } from '@/lib/wizard/readPlace'
import { whenWords } from '@/lib/wizard/start'
import { useCoordFormat } from '@/store/useCoordFormat'
import { useIncidents } from '@/store/useIncidents'
import { useTracker } from '@/store/useTracker'
import { useWaypoints } from '@/store/useWaypoints'

/**
 * The three answers of a search that need more than one press: a place on the
 * chart, a place typed or pasted, and a clock time. One screen each, over the
 * one that asked; closing it changes nothing.
 */

type LatLon = { lat: number; lon: number }
/** Degrees shown to each side of a place already chosen: about a mile. */
const ROUND_IT = 0.015
/** Further out than this a finger covers miles of water. */
const TAP_FROM_ZOOM = 10

const round = (key: string, p: LatLon) => ({ key, points: [-1, 1].map((s) => ({ lat: p.lat + s * ROUND_IT, lon: p.lon + s * ROUND_IT })) })

/**
 * Where the chart opens: the place already chosen, else where this phone is
 * (null: the map follows it), else the last search or waypoint on it, else
 * wide open. Never on a town somebody else chose.
 */
function opensAt(start: LatLon | null, hasFix: boolean) {
  if (start) return round('start', start)
  if (hasFix) return null
  const newest = <T extends { created_at: string }>(list: T[], at: (x: T) => LatLon | null) =>
    [...list].sort((a, b) => b.created_at.localeCompare(a.created_at)).map(at).find((p) => p !== null) ?? null
  const last =
    newest(useIncidents.getState().visible(), (i) => (i.lkp_lat !== null && i.lkp_lng !== null ? { lat: i.lkp_lat, lon: i.lkp_lng } : null)) ??
    newest(useWaypoints.getState().visible(), (w) => ({ lat: w.lat, lon: w.lon }))
  return last ? round('last', last) : { key: 'wide', points: [{ lat: 35, lon: -118 }, { lat: 35, lon: -72 }] }
}

/** The height left for the map between the title and the button. */
function useRoom(less: number): number {
  const [h, setH] = useState(() => (typeof window === 'undefined' || !window.innerHeight ? 640 : window.innerHeight))
  useEffect(() => {
    const on = () => setH(window.innerHeight)
    window.addEventListener('resize', on)
    return () => window.removeEventListener('resize', on)
  }, [])
  return Math.max(220, h - less)
}

export function ChartPlace({ title, start, onUse, onClose }: { title: string; start: LatLon | null; onUse: (p: LatLon) => void; onClose: () => void }) {
  const fix = useTracker((s) => s.fix)
  const format = useCoordFormat((s) => s.format)
  const [at, setAt] = useState<LatLon | null>(start)
  const height = useRoom(300)
  // Looks at the place already chosen once, and is then moved by hand.
  const [frame] = useState(() => opensAt(start, fix !== null))
  // The second half of a double tap on "Tap the chart" lands on the chart.
  const opened = useRef(Date.now())
  return (
    <FullScreen
      over
      label={`${title} Tap the chart`}
      title={title}
      onClose={onClose}
      closeLabel="Back"
      footer={
        <BigButton disabled={!at} onClick={() => at && onUse(at)}>
          {at ? 'Use this place' : 'Tap the place on the chart'}
        </BigButton>
      }
    >
      <SatelliteMap
        base="hybrid"
        trail={[]}
        fix={fix}
        height={height}
        frame={frame}
        longPress="pick"
        markers={at ? [{ id: 'picked', name: 'Place', lat: at.lat, lon: at.lon }] : []}
        pickFromZoom={TAP_FROM_ZOOM}
        pickHint="Tap the place. From far out, a tap comes closer first."
        onPick={(p) => {
          if (Date.now() - opened.current > SETTLE_MS) setAt(p)
        }}
      />
      <p className="tnum text-center text-sm font-semibold text-slate-100">{at ? formatPlace(at, format) : 'No place yet'}</p>
    </FullScreen>
  )
}

const NOWHERE: LatLon = { lat: NaN, lon: NaN }

export function TypedPlace({
  title,
  start,
  words: startWords,
  onUse,
  onClose,
  needsPlace = false,
}: {
  title: string
  start: LatLon | null
  words: string
  /** No position: the words only. */
  onUse: (p: LatLon | null, words: string) => void
  onClose: () => void
  /** Words alone are no answer here. */
  needsPlace?: boolean
}) {
  const format = useCoordFormat((s) => s.format)
  const [text, setText] = useState(start ? '' : startWords)
  const [pos, setPos] = useState<LatLon>(start ?? NOWHERE)
  /** The words of the answer before, until they are taken out. Typed again they are new. */
  const [before, setBefore] = useState(start ? '' : startWords)
  /** Something is in the boxes that is not a position yet. */
  const [half, setHalf] = useState(false)
  const read = useMemo(() => readPlace(text), [text])
  const whole = Number.isFinite(pos.lat) && Number.isFinite(pos.lon)

  function type(next: string) {
    setText(next)
    if (!next.includes(before)) setBefore('')
    const r = readPlace(next)
    if (r.place) {
      setPos(r.place)
      setHalf(false)
    } else if (read.place) {
      // It came from this text, which does not say it any more.
      setPos(NOWHERE)
    }
  }

  const fromText = read.place !== null && read.place.lat === pos.lat && read.place.lon === pos.lon
  const said = fromText ? read.words : text
  const alone = whole && onlyOldWords(said, before)
  const wordsOnly = !whole && !half && read.words !== '' && !needsPlace
  const note = fromText
    ? `Read as ${formatPlace(pos, format)}. Check it against what you were given.`
    : whole || half
      ? null
      : (read.problem ??
        (read.words
          ? 'There is no position in this. It is kept as the area in words: no weather, drift or search area until there is a place.'
          : null))

  return (
    <FullScreen
      over
      label={`${title} Type or paste it`}
      title={title}
      onClose={onClose}
      closeLabel="Back"
      footer={
        <BigButton
          disabled={!whole && !wordsOnly}
          quiet={!whole}
          onClick={() => {
            if (!whole) onUse(null, text)
            else if (confirmFar(pos, useTracker.getState().fix)) onUse(pos, alone ? '' : said)
          }}
        >
          {whole ? 'Use this place' : half ? 'Finish the position' : wordsOnly ? 'Use these words only' : 'Type or paste a position'}
        </BigButton>
      }
    >
      <label className="block">
        <span className="mb-1 block text-xs font-semibold text-slate-300">Paste or type what you were told</span>
        <textarea
          value={text}
          rows={2}
          onChange={(e) => type(e.target.value)}
          placeholder="29 20.5 N 94 42.6 W, or: off the north jetty"
          className="w-full rounded-xl border border-white/20 bg-navy-900 px-3 py-2 text-slate-100 placeholder:text-slate-400 focus:border-sky-400/60 focus:outline-none"
        />
      </label>
      {note && (
        <p
          role="status"
          className={'rounded-xl px-3 py-2 text-xs ' + (fromText ? 'bg-emerald-500/10 text-emerald-100' : 'bg-amber-500/10 text-amber-100')}
        >
          {note}
        </p>
      )}
      {alone && (
        <p role="status" className="rounded-xl bg-amber-500/10 px-3 py-2 text-xs text-amber-100">
          The words "{before.trim()}" were said before this position and do not go with it. If they still fit, take them out and type them again.
        </p>
      )}
      <span className="text-xs font-semibold text-slate-300">Or fill in the boxes</span>
      <CoordInput
        label={title}
        value={pos}
        onChange={(p, typed) => {
          setPos(p)
          setHalf(typed && !(Number.isFinite(p.lat) && Number.isFinite(p.lon)))
        }}
      />
    </FullScreen>
  )
}

const pad = (n: number) => String(n).padStart(2, '0')

export function TimeOfDay({
  title,
  start,
  about: startAbout,
  onUse,
  onClose,
}: {
  title: string
  start: number | null
  about: boolean
  onUse: (atMs: number, about: boolean) => void
  onClose: () => void
}) {
  const [opened] = useState(() => Date.now())
  const today = localDateString(new Date(opened))
  const yesterday = localDateString(new Date(new Date(opened).setDate(new Date(opened).getDate() - 1)))
  const was = start === null ? null : new Date(start)
  const [date, setDate] = useState(was ? localDateString(was) : today)
  const [time, setTimeText] = useState(was ? `${pad(was.getHours())}:${pad(was.getMinutes())}` : '')
  const [about, setAbout] = useState(startAbout)
  const [other, setOther] = useState(date !== today && date !== yesterday)
  const at = time && date ? new Date(`${date}T${time}:00`).getTime() : NaN
  const ready = Number.isFinite(at)
  return (
    <FullScreen
      over
      label={`${title} Set a time`}
      title={title}
      onClose={onClose}
      closeLabel="Back"
      footer={
        <BigButton disabled={!ready} onClick={() => onUse(at, about)}>
          {ready ? 'Use this time' : 'Set the time first'}
        </BigButton>
      }
    >
      <Segmented
        label="Which day"
        value={other ? 'other' : date === yesterday ? 'yesterday' : 'today'}
        onChange={(d) => {
          setOther(d === 'other')
          if (d !== 'other') setDate(d === 'today' ? today : yesterday)
        }}
        options={[
          { id: 'today', label: 'Today' },
          { id: 'yesterday', label: 'Yesterday' },
          { id: 'other', label: 'Another day' },
        ]}
      />
      {other && <Input type="date" aria-label="Date" value={date} max={today} onChange={(e) => setDate(e.target.value)} />}
      <Input
        type="time"
        aria-label="Time"
        autoFocus
        value={time}
        onChange={(e) => setTimeText(e.target.value)}
        className="min-h-14 text-center text-2xl font-semibold"
      />
      <label className="flex min-h-12 items-center gap-3 rounded-xl border border-white/15 px-3 text-sm text-slate-100">
        <input type="checkbox" checked={about} onChange={(e) => setAbout(e.target.checked)} className="size-6" />
        About this time, nobody is sure
      </label>
      <p role="status" className="tnum text-center text-base font-semibold text-slate-100">
        {ready ? whenWords(at, about, opened) : ''}
      </p>
    </FullScreen>
  )
}

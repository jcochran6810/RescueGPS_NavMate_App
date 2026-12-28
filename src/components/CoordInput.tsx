import { useEffect, useRef, useState } from 'react'
import { toDD, toDDM, toDMS, toUSNG, type Axis } from '@/lib/coords'
import {
  explodeCoord,
  hasText,
  hemispheresAt,
  needsHemisphere,
  readBoxes,
  type Boxes,
} from '@/lib/coordBoxes'
import { oddPosition } from '@/lib/positionCheck'
import {
  COORD_FORMATS,
  useCoordFormat,
  type CoordFormat,
} from '@/store/useCoordFormat'
import { useTracker } from '@/store/useTracker'
import { Button, Input, Segmented } from '@/components/ui'

/**
 * One position, typed in whichever format the crew reads.
 *
 * The important thing about this component is what it does NOT do: it never
 * parses a coordinate itself. Each format lays out its own boxes, then joins
 * them into the one canonical string `parseCoord` already accepts — "29 18.03
 * N" for degrees and decimal minutes, "29 18 01.8 N" with seconds, a signed
 * decimal on its own for DD. So every rejection the strict parser makes still
 * fires: minutes at 60, a hemisphere from the wrong axis, a fractional degree
 * followed by minutes. Splitting the fields is a keyboard convenience, not a
 * second parser, and there is deliberately no second place for the rules to
 * drift to.
 *
 * DD is the one format with no hemisphere buttons. It takes a signed number,
 * the way the converter always has — offering both a minus sign and a W button
 * invites "-94.8 W", which means two contradictory things and which the parser
 * rightly refuses.
 *
 * The hemisphere buttons start on the side of the world this phone is on. When
 * it has never known where it is, neither is pressed and the position is not
 * complete until the crew presses one: a default would save a Gulf Coast
 * position in Asia without a word.
 *
 * Validity is shown per axis as you type. Everywhere else in this app a bad
 * coordinate was only discovered on save, as a toast, after the crew had
 * already moved on.
 */

const HEMIS: Record<Axis, { id: string; label: string }[]> = {
  lat: [
    { id: 'N', label: 'N' },
    { id: 'S', label: 'S' },
  ],
  lon: [
    { id: 'E', label: 'E' },
    { id: 'W', label: 'W' },
  ],
}

export function CoordInput({
  value,
  onChange,
  label,
  onUseFix,
  fixLabel = 'Use my location',
  onPickOnMap,
  pickLabel = 'Choose on map',
  picking = false,
}: {
  /** Decimal degrees. NaN on an axis means "not set". */
  value: { lat: number; lon: number }
  /** `typed` is true while there is anything in the boxes, complete or not. */
  onChange: (v: { lat: number; lon: number }, typed: boolean) => void
  /** What this position is, for screen readers: 'Destination', 'LKP', … */
  label: string
  /** Renders a one-tap fill from the current GPS fix when given. */
  onUseFix?: () => void | Promise<void>
  fixLabel?: string
  /** Renders a pick-on-map control when given. */
  onPickOnMap?: () => void
  pickLabel?: string
  /** True while the map is open and waiting for a tap. */
  picking?: boolean
}) {
  const format = useCoordFormat((s) => s.format)
  const setFormat = useCoordFormat((s) => s.setFormat)
  const fix = useTracker((s) => s.fix)
  const lastSide = useCoordFormat((s) => s.side)
  const near = hemispheresAt(fix) ?? lastSide

  const [boxes, setBoxes] = useState<{ lat: Boxes; lon: Boxes }>(() => ({
    lat: explodeCoord(value.lat, 'lat', format),
    lon: explodeCoord(value.lon, 'lon', format),
  }))
  /** Which axes have been typed in — an untouched empty box is not an error. */
  const [touched, setTouched] = useState({ lat: false, lon: false })
  /** A cold receiver can take half a minute, and the boxes keep the old position until then. */
  const [finding, setFinding] = useState(false)

  /**
   * What we last told the parent. Re-seeding the boxes from `value` on every
   * render would fight the cursor; re-seeding only when the value arrived from
   * somewhere else — a map tap, a GPS fix, a waypoint — does not.
   */
  const emitted = useRef(value)
  const shownFormat = useRef(format)

  useEffect(() => {
    const foreign =
      !same(value.lat, emitted.current.lat) || !same(value.lon, emitted.current.lon)
    if (!foreign && shownFormat.current === format) return
    emitted.current = value
    shownFormat.current = format
    setBoxes({
      lat: explodeCoord(value.lat, 'lat', format),
      lon: explodeCoord(value.lon, 'lon', format),
    })
    if (foreign) setTouched({ lat: false, lon: false })
  }, [value, format])

  /** The boxes as shown: an axis nobody has typed in starts on this phone's side. */
  const shown = (axis: Axis): Boxes =>
    boxes[axis].hemi || touched[axis] || !near ? boxes[axis] : { ...boxes[axis], hemi: near[axis] }

  function edit(axis: Axis, patch: Partial<Boxes>) {
    const next = { ...boxes, [axis]: { ...shown(axis), ...patch } }
    setBoxes(next)
    setTouched((t) => ({ ...t, [axis]: true }))
    const out = {
      lat: readBoxes(next.lat, 'lat', format),
      lon: readBoxes(next.lon, 'lon', format),
    }
    emitted.current = out
    onChange(out, hasText(next.lat, format) || hasText(next.lon, format))
  }

  const invalid = (axis: Axis): boolean =>
    touched[axis] &&
    hasText(boxes[axis], format) &&
    !Number.isFinite(axis === 'lat' ? value.lat : value.lon)

  const both = Number.isFinite(value.lat) && Number.isFinite(value.lon)
  const odd = both ? oddPosition(value, fix, lastSide, format) : null

  return (
    <div className="space-y-2">
      <Segmented
        label={`${label} coordinate format`}
        value={format}
        onChange={setFormat}
        options={COORD_FORMATS}
      />

      <AxisRow
        axis="lat"
        boxes={shown('lat')}
        format={format}
        label={label}
        invalid={invalid('lat')}
        onEdit={(patch) => edit('lat', patch)}
      />
      <AxisRow
        axis="lon"
        boxes={shown('lon')}
        format={format}
        label={label}
        invalid={invalid('lon')}
        onEdit={(patch) => edit('lon', patch)}
      />

      {/* The same position in the formats you are not typing in. A crew
          reading a number off a radio in one format and entering it in
          another has one place to check they meant the same spot. */}
      {both ? (
        <div className="tnum space-y-0.5 rounded-xl border border-white/10 bg-navy-950/40 px-3 py-2 text-xs text-slate-300">
          {format !== 'ddm' ? (
            <div>
              <span className="text-slate-400">DDM </span>
              {toDDM(value.lat, 'lat')}, {toDDM(value.lon, 'lon')}
            </div>
          ) : null}
          {format !== 'dms' ? (
            <div>
              <span className="text-slate-400">DMS </span>
              {toDMS(value.lat, 'lat')}, {toDMS(value.lon, 'lon')}
            </div>
          ) : null}
          {format !== 'dd' ? (
            <div>
              <span className="text-slate-400">DD </span>
              {toDD(value.lat)}, {toDD(value.lon)}
            </div>
          ) : null}
          {toUSNG(value.lat, value.lon) ? (
            <div>
              <span className="text-slate-400">USNG </span>
              {toUSNG(value.lat, value.lon)}
            </div>
          ) : null}
        </div>
      ) : null}

      {odd !== null ? (
        <p role="alert" className="rounded-xl bg-amber-500/10 px-3 py-2 text-xs text-amber-200">
          {odd}
        </p>
      ) : null}

      {onUseFix || onPickOnMap ? (
        // Side by side when both exist: they are two answers to one question —
        // where is it — and stacking them reads as two separate steps.
        <div className={onUseFix && onPickOnMap ? 'grid grid-cols-2 gap-2' : ''}>
          {onUseFix ? (
            <Button
              variant="ghost"
              className="w-full"
              disabled={finding}
              onClick={async () => {
                setFinding(true)
                try {
                  await onUseFix()
                } finally {
                  setFinding(false)
                }
              }}
            >
              {finding ? 'Looking for GPS…' : fixLabel}
            </Button>
          ) : null}
          {onPickOnMap ? (
            <Button
              variant={picking ? 'primary' : 'ghost'}
              className="w-full"
              aria-pressed={picking}
              onClick={onPickOnMap}
            >
              {picking ? 'Tap the map' : pickLabel}
            </Button>
          ) : null}
        </div>
      ) : null}
    </div>
  )
}

/**
 * One axis, laid out for the format in force.
 *
 * Module level, not nested inside `CoordInput`. A component declared inside
 * another is a new type on every render, so React unmounts and remounts it —
 * which for a text field means losing focus after every character typed.
 */
function AxisRow({
  axis,
  boxes: b,
  format,
  label,
  invalid,
  onEdit,
}: {
  axis: Axis
  boxes: Boxes
  format: CoordFormat
  label: string
  invalid: boolean
  onEdit: (patch: Partial<Boxes>) => void
}) {
  const name = axis === 'lat' ? 'Latitude' : 'Longitude'
  const ring = invalid ? 'border-red-400/60' : ''

  return (
    <div>
      <span className="mb-1 block text-xs text-slate-300">{name}</span>
      <div className="flex items-start gap-1.5">
        {format === 'dd' ? (
          <Input
            value={b.a}
            onChange={(e) => onEdit({ a: e.target.value })}
            placeholder={axis === 'lat' ? '29.300500' : '-94.820000'}
            inputMode="decimal"
            aria-label={`${label} ${name.toLowerCase()}, decimal degrees`}
            aria-invalid={invalid}
            className={'tnum ' + ring}
          />
        ) : (
          <>
            <Input
              value={b.a}
              onChange={(e) => onEdit({ a: e.target.value })}
              placeholder={axis === 'lat' ? '29' : '94'}
              inputMode="numeric"
              aria-label={`${label} ${name.toLowerCase()}, degrees`}
              aria-invalid={invalid}
              className={'tnum ' + ring}
            />
            <Input
              value={b.b}
              onChange={(e) => onEdit({ b: e.target.value })}
              placeholder={format === 'ddm' ? '18.030' : '18'}
              inputMode="decimal"
              aria-label={`${label} ${name.toLowerCase()}, minutes`}
              aria-invalid={invalid}
              className={'tnum ' + ring}
            />
            {format === 'dms' ? (
              <Input
                value={b.c}
                onChange={(e) => onEdit({ c: e.target.value })}
                placeholder="01.8"
                inputMode="decimal"
                aria-label={`${label} ${name.toLowerCase()}, seconds`}
                aria-invalid={invalid}
                className={'tnum ' + ring}
              />
            ) : null}
            <Segmented
              label={`${label} ${name.toLowerCase()} hemisphere`}
              value={b.hemi}
              onChange={(hemi) => onEdit({ hemi })}
              options={HEMIS[axis]}
              className="w-20 shrink-0"
            />
          </>
        )}
      </div>
      {invalid ? (
        <p className="mt-1 text-xs text-red-300">
          {needsHemisphere(b, format)
            ? `Press ${axis === 'lat' ? 'N or S' : 'E or W'} to finish the ${name.toLowerCase()}.`
            : `This is not a ${name.toLowerCase()}. Check the ${format === 'dd' ? 'number' : 'degrees and minutes'}.`}
        </p>
      ) : null}
    </div>
  )
}

/** NaN is a value here — "not set" — so it has to compare equal to itself. */
function same(a: number, b: number): boolean {
  if (Number.isNaN(a) && Number.isNaN(b)) return true
  return a === b
}

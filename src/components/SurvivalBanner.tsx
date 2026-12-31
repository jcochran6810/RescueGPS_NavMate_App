import { useNow } from '@/hooks/useNow'
import { useFormat } from '@/hooks/useFormat'
import { useSurvival } from '@/hooks/useSurvival'
import { formatSurvivalMinutes, pfdOf, toneOf, type SurvivalTone } from '@/lib/survival'

/** Command's colours. Red is for drowning before the cold, and for past the table. */
const COLOURS: Record<SurvivalTone, string> = {
  danger: 'border-red-400/40 bg-red-950/80 text-red-100',
  caution: 'border-amber-400/30 bg-amber-950/70 text-amber-100',
  good: 'border-emerald-400/30 bg-emerald-950/70 text-emerald-100',
}
/** A line of its own, and the same line on a phone held sideways: there the map needs the room. */
const MORE = 'block text-[11px] font-normal short:ml-1 short:inline short:whitespace-nowrap'
/** Held sideways, two lines in the height of one: all of it is read, and the map keeps six tenths of the screen. */
const TIGHT = ' short:grid short:min-h-[29px] short:content-center short:py-px short:text-[11px] short:leading-[13px]'
const JACKET = { yes: 'life jacket', no: 'no life jacket', unknown: 'life jacket not known' }

/**
 * The survival clock, on every screen.
 *
 * It used to live only on the search-pattern page, which is the one page a
 * crew is *not* looking at while they are searching: they are on the chart,
 * or the compass, or stamping a waypoint. The number that should change how
 * hard a search is being pressed was one tab away from wherever anyone was.
 *
 * **It asks for nothing.** Everything it needs is already recorded on this
 * search: the water temperature from the conditions card (command's while the
 * crew has none, and it says so), the time in the water from the LKP or the
 * incident, and what is known about the person from their description. When
 * the first two are missing there is no strip, rather than one full of
 * dashes, unless somebody has said that they have no life jacket or are
 * unconscious: that danger does not wait for a thermometer.
 *
 * **It says what command's strip says**, in the same words and colours
 * (survivalWords.render.test.ts). Without a life jacket, or when nobody
 * knows, it is red and gives no countdown.
 *
 * **Past the window it stays up.** The window running out is the moment to
 * press a search harder, not the moment to stop, and the wording says so: the
 * model is a table of averages, and people have survived far past it.
 */
export function SurvivalBanner() {
  const now = useNow(30_000)
  const fmt = useFormat()
  const { applies, estimate, left, waterTemp, elapsedMin, jacket, who, others } = useSurvival(now.getTime())
  if (!applies || !left) return null
  const past = estimate?.window === 'past'
  // Where drowning comes first the words are a sentence of their own, and long.
  const drowning = !estimate || estimate.noJacket !== null || estimate.window === 'airway'
  const sentence = past || drowning
  const risk = estimate && ['very high', 'extreme'].includes(estimate.drowning) && !/drown/.test(left)

  return (
    <div role="status" className={'border-t px-3 py-1.5 text-xs ' + COLOURS[estimate ? toneOf(estimate) : 'danger'] + (sentence ? TIGHT : '')}>
      <div className={'mx-auto w-full max-w-3xl ' + (drowning ? '' : 'flex items-center justify-between gap-2' + (past ? ' short:block' : ''))}>
        <span className="font-semibold">
          {sentence ? left : `Survival: ${left[0].toLowerCase()}${left.slice(1)}`}
          {who && <> <span className={MORE}>For {who}</span></>}
          {others && <> <span className={MORE}>{others}</span></>}
          {risk && <> <span className={MORE}>Risk of drowning: {estimate.drowning}</span></>}
        </span>{' '}
        <span className={'tnum text-[11px] opacity-90 ' + (drowning ? 'block short:ml-1 short:inline short:whitespace-nowrap' : 'shrink-0 text-right' + (past ? ' short:ml-1' : ''))}>
          {[
            waterTemp && `Water ${fmt.temp(waterTemp.c)}${waterTemp.fromCommand ? ' (command)' : ''}`,
            elapsedMin !== null && `${formatSurvivalMinutes(elapsedMin)} in`,
          ]
            .filter(Boolean)
            .join(', ')}
          {!drowning && <> <span className="block short:ml-1 short:inline">{JACKET[pfdOf(jacket)]}</span></>}
        </span>
      </div>
    </div>
  )
}

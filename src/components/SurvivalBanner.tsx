import { useNow } from '@/hooks/useNow'
import { useFormat } from '@/hooks/useFormat'
import { useSurvival } from '@/hooks/useSurvival'
import { formatSurvivalMinutes, pfdOf } from '@/lib/survival'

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
 * crew has none, and it says so), the time in the
 * water from the LKP or the incident, and whether there is a life jacket from
 * the description of the person. When the first two are missing there is no
 * strip, rather than one full of dashes; when nobody has said about a life
 * jacket it says that.
 *
 * **Past the window it turns red and stays up.** The window running out is
 * the moment to press a search harder, not the moment to stop, and the
 * wording says so: the model is a table of averages, and people have survived
 * far past it.
 */
export function SurvivalBanner() {
  const now = useNow(30_000)
  const fmt = useFormat()
  const s = useSurvival(now.getTime())
  if (!s.estimate || !s.left || !s.waterTemp) return null
  const past = s.estimate.window === 'past'

  return (
    <div
      role="status"
      className={
        'border-t px-3 py-1.5 text-xs ' +
        (past
          ? 'border-red-400/40 bg-red-950/80 text-red-100'
          : 'border-amber-400/30 bg-amber-950/70 text-amber-100')
      }
    >
      <div className="mx-auto flex max-w-3xl items-center justify-between gap-2">
        <span className="font-semibold">
          {past ? s.left : `Survival: ${s.left.toLowerCase()}`}
          {s.who && <span className="block text-[11px] font-normal">For {s.who}</span>}
          {s.jacket === 'none' && !past && (
            <span className="block text-[11px] font-normal">They can drown long before the cold kills</span>
          )}
          {s.suit && <span className="block text-[11px] font-normal">Immersion suit not counted: likely longer</span>}
        </span>
        <span className="tnum shrink-0 text-right text-[11px] opacity-80">
          Water {fmt.temp(s.waterTemp.c)}
          {s.waterTemp.fromCommand ? ' (command)' : ''}, {formatSurvivalMinutes(s.elapsedMin ?? 0)} in
          <span className="block short:ml-2 short:inline">{JACKET[pfdOf(s.jacket)]}</span>
        </span>
      </div>
    </div>
  )
}

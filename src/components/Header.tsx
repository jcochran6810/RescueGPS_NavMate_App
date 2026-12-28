import { changeTeam } from '@/store/changeTeam'
import { useTeams } from '@/store/useTeams'
import { useTracker } from '@/store/useTracker'
import { useUnsent } from '@/hooks/useUnsent'
import { inWords, refusedCount, sum } from '@/lib/unsent'
import { useOnline } from '@/hooks/useOnline'
import { useClock } from '@/hooks/useNow'
import { gpsChip, type GpsChip as GpsChipState } from '@/lib/navView'
import { AccountButton } from '@/components/AccountButton'
import { SosButton } from '@/components/Sos'
import { ArrowLeft } from 'lucide-react'
import { goBack, goTo, useSection } from '@/store/useSection'

/**
 * The bar across the top: ← back, the NavMate mark (which is the way home),
 * the status badges and the account circle. The sections themselves are in
 * the bottom bar, under the thumb, not in a menu up here.
 */
export function Header() {
  const { teams, activeTeamId } = useTeams()
  const tab = useSection((s) => s.tab)
  const canGoBack = useSection((s) => s.canGoBack)
  const held = useUnsent()
  // The track goes out every few seconds; the incident card says so when it does not.
  const pending = sum(held.waiting) - (held.waiting['track points'] ?? 0)
  const refused = refusedCount(held)
  const online = useOnline()

  return (
    <header className="safe-top sticky top-0 z-30 border-b border-white/10 bg-navy-950/85 backdrop-blur">
      <div className="mx-auto flex max-w-3xl flex-wrap items-center gap-2 px-3 pb-2 short:flex-nowrap short:pb-1">
        {/* The previous screen — exactly what the phone's back button does,
            for the phones (and the installed iPhone app) that have none. */}
        {canGoBack && (
          <button
            onClick={goBack}
            aria-label="Back"
            title="Back to the previous screen"
            className="-ml-1 grid size-11 shrink-0 place-items-center rounded-lg text-slate-200 hover:bg-white/5 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-sky-400"
          >
            <ArrowLeft className="size-5" aria-hidden />
          </button>
        )}

        {/* The mark and the name are the Home button, as a logo is anywhere
            else. NavMate is the field app and stands on its own name;
            RescueGPS is the command system it reports into. `min-w-0` lets
            the name give way to the badges on a narrow phone rather than
            pushing the corner buttons off it. */}
        <button
          onClick={() => goTo('home')}
          aria-label="NavMate — go to Home"
          aria-current={tab === 'home' ? 'page' : undefined}
          className="flex min-w-0 flex-1 items-center gap-2 rounded-lg pr-1 text-left focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-sky-400"
        >
          <img
            src="/emblem-192.png"
            alt=""
            width={192}
            height={192}
            className="size-7 shrink-0"
          />
          <span className={(!online && pending + refused > 0 ? 'max-[374px]:hidden ' : '') + 'min-w-0 truncate text-sm font-semibold tracking-tight text-slate-50 sm:text-base'}>
            NavMate
          </span>
        </button>

        <div className="flex shrink-0 items-center gap-1.5 short:order-2">
          {pending + refused === 0 && !online && (
            <span className="rounded-full bg-amber-500/15 px-2 py-1 text-[11px] font-semibold text-amber-300">
              Offline
            </span>
          )}
          {pending + refused > 0 && (
            <button
              onClick={() => goTo('data')}
              title={refused > 0 ? `${refused} not accepted by the server` : `Waiting to send: ${inWords(held.waiting)}`}
              className={
                'rounded-xl px-2 text-[11px] leading-tight font-semibold ' +
                (refused > 0 ? 'bg-red-500/20 text-red-200' : 'bg-sky-500/15 text-sky-300')
              }
            >
              {/* One badge, two lines: on a 360 px phone two badges push the SOS button off its row. */}
              {!online && <span className="block text-amber-300">Offline</span>}
              {refused > 0 ? `${refused} refused` : `${pending} queued`}
            </button>
          )}
          <GpsChip />
          <SosButton />
          <AccountButton />
        </div>

      {/* The scope switcher only appears once there is something to switch
          between. On a solo account it was a full-width control with exactly
          one option, costing a row of the header on every screen to say
          nothing — and vertical space on a phone held one-handed in the field
          is the scarcest thing this layout has. Sideways it shares the one
          row there is room for. */}
      {teams.length > 0 && (
        <div className="flex min-w-0 basis-full short:order-1 short:basis-48">
          <label className="sr-only" htmlFor="team-switcher">
            Active team
          </label>
          <select
            id="team-switcher"
            value={activeTeamId ?? ''}
            // On a "no" the list goes back by itself: its value is the team in force.
            onChange={(e) => changeTeam(e.target.value || null)}
            className="min-w-0 flex-1 rounded-lg border border-white/10 bg-navy-900 px-2 text-sm text-slate-200 focus:border-sky-400/60 focus:outline-none"
          >
            <option value="">Private, only me</option>
            {teams.map((t) => (
              <option key={t.id} value={t.id}>
                {t.name}
              </option>
            ))}
          </select>
        </div>
      )}
      </div>
    </header>
  )
}

const CHIP_TONE: Record<GpsChipState['kind'], string> = {
  live: 'bg-emerald-500/15 text-emerald-300',
  lost: 'bg-red-500/15 text-red-300',
  fix: 'bg-sky-500/15 text-sky-300',
  off: 'bg-white/5 text-slate-300',
}

/**
 * The GPS badge. Four states, not two: a running watch that has had no fix
 * for 15 s is "GPS lost" — the same test the steering card greys itself on —
 * where it used to stay green "GPS live" beside a card saying the signal was
 * gone. And the badge no longer reads "GPS off" above a fix taken by hand on
 * the Home screen: a fix in hand with no watch running is "GPS fix".
 *
 * Its own component, ticking once a second, so a fix that STOPS arriving is
 * shown without re-rendering the whole header.
 */
function GpsChip() {
  const watching = useTracker((s) => s.watching)
  const fix = useTracker((s) => s.fix)
  // The same clock the steering card reads, so the two never disagree.
  const now = useClock()
  const chip = gpsChip(watching, fix, now)
  return (
    <span
      title={chip.title}
      className={'rounded-full px-2 py-1 text-[11px] font-semibold ' + CHIP_TONE[chip.kind]}
    >
      {chip.label}
    </span>
  )
}

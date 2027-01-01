import { useState } from 'react'
import { Button, Card, EmptyState, Input, Label, Stat } from '@/components/ui'
import { useFormat } from '@/hooks/useFormat'
import { useNow } from '@/hooks/useNow'
import { answerLifeJacket, useSurvival } from '@/hooks/useSurvival'
import { formatDuration } from '@/lib/geo'
import { formatSurvivalRange, handsFailSoon, ONLY_WHILE, pfdOf, SURVIVAL_SOURCE, toneOf, WARM_WATER_F, type PfdStatus, type SurvivalTone } from '@/lib/survival'
import { readNumber } from '@/lib/typedNumber'
import { TEMP_SUFFIX, tempToCelsius } from '@/lib/units'
import { useSarRecords } from '@/store/useSarRecords'
import { goTo } from '@/store/useSection'
import { useTeams } from '@/store/useTeams'
import { toast } from '@/store/useToast'
import { useTracker } from '@/store/useTracker'
import { useUnits } from '@/store/useUnits'
import { isFoundThing } from '@/lib/incident'
import { observationPosition } from '@/lib/sar'
import { NOT_WATER, notWater } from '@/lib/searchDatum'

const JACKET_CHOICES: { id: PfdStatus; label: string }[] = [
  { id: 'yes', label: 'Yes' },
  { id: 'no', label: 'No' },
  { id: 'unknown', label: 'Not known' },
]

const COLOURS: Record<SurvivalTone, string> = {
  danger: 'border-red-400/40 bg-red-500/10',
  caution: 'border-amber-400/40 bg-amber-500/10',
  good: 'border-emerald-400/40 bg-emerald-500/10',
}

const clock = (ms: number) => new Date(ms).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })

/** How long the person can live in this water, and what that rests on. */
export function SurvivalCard() {
  const nowMs = useNow(30_000).getTime()
  const fmt = useFormat()
  const s = useSurvival(nowMs)
  const notOnTheList = !!s.who?.endsWith('not on the list')
  const { estimate: est, since, waterTemp } = s

  const nothingCounted = !s.applies
    ? 'No survival time is counted: nobody has said that somebody is in the water. Say it on the Incident step, or choose a person as the search object in Search datum.'
    : s.ended
      ? 'Everybody on the list is picked up, so no survival time is counted. If somebody else is missing, add them.'
      : null
  if (nothingCounted) {
    return (
      <Card>
        <Label>Survival time</Label>
        <EmptyState>{nothingCounted}</EmptyState>
      </Card>
    )
  }

  const pfd = pfdOf(s.jacket)
  return (
    <Card>
      <Label>Survival time{s.who ? ` for ${s.who}` : ''}</Label>

      {s.left && (
        <div className={'rounded-xl border px-3 py-2.5 ' + COLOURS[est ? toneOf(est) : 'danger']}>
          <div className={'tnum font-semibold text-slate-50 ' + (s.left.length > 30 ? 'text-lg leading-snug' : 'text-2xl')}>{s.left}</div>
          {s.others && <div className="tnum mt-0.5 text-sm text-slate-200">{s.others}</div>}
          {est && (
            <div className="mt-0.5 text-xs text-slate-300">
              Risk of drowning: {est.drowning}. {est.phaseLabel}
            </div>
          )}
        </div>
      )}
      {est ? (
        <>
          <div className="mt-2 grid grid-cols-2 gap-2">
            <Stat
              label="Exhausted or unconscious"
              value={
                est.functionalMax === 0
                  ? 'Now: unconscious'
                  : Number.isFinite(est.functionalMin)
                    ? formatSurvivalRange(est.functionalMin, est.functionalMax)
                    : 'When they tire'
              }
              hint={est.functionalMax === 0 || !Number.isFinite(est.functionalMin) ? undefined : handsFailSoon(est.waterTempF) ? 'arms and hands can fail in 10 to 20 minutes' : 'from going in'}
            />
            {est.window === 'airway' ? (
              <Stat label="Survival window" value="No time given" />
            ) : (
              <Stat
                label={est.primaryThreat === 'drowning' ? 'The cold alone' : 'Survival window'}
                value={(est.waterTempF <= 32.5 ? 'under ' : '') + formatSurvivalRange(est.survivalMin, est.survivalMax)}
                hint={Number.isFinite(est.survivalMin) ? 'from going in' : undefined}
              />
            )}
          </div>
          <p className="mt-2 text-xs text-slate-300">
            These times hold only {ONLY_WHILE}. Without that, drowning takes minutes.
            {est.waterTempF > WARM_WATER_F
              ? ' In water over 20 °C (68 °F) searching for longer than 24 hours should be considered (IMO MSC.1/Circ.1594).'
              : ''}
          </p>
        </>
      ) : (
        <EmptyState>
          {since === null
            ? s.picture.incident && isFoundThing(s.picture.incident)
              ? 'When somebody went into the water is not known. The time it was found does not say.'
              : 'Needs the time the person was last seen. Record the last known position with its time.'
            : s.elapsedMin === null
              ? `The time they went in (${clock(since.ms)}) is later than now. Check it in Search datum.`
              : 'Needs the water temperature.'}
        </EmptyState>
      )}

      {s.note && <p className="mt-2 rounded-xl bg-red-500/10 px-3 py-2 text-xs text-red-100">{s.note}</p>}
      {s.jacket === 'unknown' && (
        <p className="mt-2 rounded-xl bg-red-500/10 px-3 py-2 text-xs text-red-100">
          Life jacket not known: for drowning they count as without one, until somebody says.
        </p>
      )}

      {waterTemp && (
        <p className="tnum mt-2 text-xs text-slate-300">
          Water {fmt.temp(waterTemp.c)},{' '}
          {waterTemp.fromCommand ? `from command, hour of ${clock(waterTemp.atMs)}. Your own reading takes its place.` : `read ${clock(waterTemp.atMs)}.`}
          {since && s.elapsedMin !== null
            ? since.from === 'went_in'
              ? ` In the water ${formatDuration(s.elapsedMin / 60)}.`
              : ` Counted from when they were last seen, ${formatDuration(s.elapsedMin / 60)} ago.`
            : ''}
        </p>
      )}
      {/* Always here: a mistyped one is put right where it is read. */}
      <WaterTempBox incidentId={s.picture.incident?.id ?? null} again={waterTemp !== null && !waterTemp.fromCommand} />

      {s.count > 1 || notOnTheList ? (
        <Button className="mt-2 w-full" onClick={() => goTo('incident')}>
          {s.count > 1 ? `Life jackets of ${s.count} people` : s.who === 'somebody not on the list' ? 'Add the person who is missing' : 'Add the people who are missing'}
        </Button>
      ) : (
        <div className="mt-2">
          <span className="mb-1 block text-xs text-slate-300">Life jacket worn?</span>
          <div className="grid grid-cols-3 gap-1.5">
            {JACKET_CHOICES.map((c) => (
              <button
                key={c.id}
                type="button"
                aria-pressed={pfd === c.id}
                onClick={() => void answerLifeJacket(s, c.id)}
                className={
                  'min-h-11 rounded-lg border px-2 text-xs font-semibold ' +
                  (pfd === c.id
                    ? 'border-sky-400/60 bg-sky-500/15 text-sky-300'
                    : 'border-white/10 text-slate-300 hover:bg-white/5')
                }
              >
                {c.label}
              </button>
            ))}
          </div>
          {!s.person && s.picture.incident && pfd !== 'unknown' && (
            <p className="mt-1 text-xs text-slate-400">
              On this phone only. Describe the person on the Incident step and
              command sees it too.
            </p>
          )}
        </div>
      )}

      <p className="mt-2 text-xs text-slate-400">
        {SURVIVAL_SOURCE}. General guidance for most adults, never a reason to stop. The risk of drowning, and what the
        life jacket, clothing, sea, age, build and condition change, are our own estimates, the same as at command. They
        bring the short end forward and never move the long end past the table. Only an immersion suit does
        {est?.suit ? ', and one is counted here: three times the table' : ''}.
      </p>
    </Card>
  )
}

/** The water temperature, typed here and kept like every other reading. */
function WaterTempBox({ incidentId, again }: { incidentId: string | null; again: boolean }) {
  const unit = useUnits((s) => s.temp)
  const teamId = useTeams((s) => s.activeTeamId)
  const [text, setText] = useState('')

  async function save() {
    const typed = readNumber(text) ?? Number.NaN
    if (!Number.isFinite(typed)) {
      toast('Type the water temperature first', 'error')
      return
    }
    if (notWater(tempToCelsius(typed, unit))) {
      toast(NOT_WATER, 'error')
      return
    }
    const at = observationPosition({ fix: useTracker.getState().fix, nowMs: Date.now() })
    const made = await useSarRecords.getState().createRecord({
      kind: 'environment',
      lat: at?.lat ?? null,
      lon: at?.lon ?? null,
      recorded_at: new Date().toISOString(),
      // Only this. A wind or current copied along would pass for a new reading.
      payload: { water_temp_c: tempToCelsius(typed, unit) },
      note: '',
      team_id: teamId,
      incident_id: incidentId,
    })
    if (made) setText('')
    toast(made ? 'Water temperature recorded' : 'Not saved. Sign in again first.', made ? 'success' : 'error')
  }

  return (
    <form
      className="mt-2 flex gap-2"
      onSubmit={(e) => {
        e.preventDefault()
        void save()
      }}
    >
      <Input
        value={text}
        onChange={(e) => setText(e.target.value)}
        placeholder={`${again ? 'New water' : 'Water'} temperature (${TEMP_SUFFIX[unit]})`}
        inputMode="decimal"
        aria-label="Water temperature"
        className="min-w-0 flex-1"
      />
      <Button type="submit" variant={again ? 'ghost' : 'primary'}>
        Save
      </Button>
    </form>
  )
}

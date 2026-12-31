import { useState } from 'react'
import { CoordInput } from '@/components/CoordInput'
import { AnswerButton, Ask, BigButton, FullScreen } from '@/components/FullScreen'
import { WhenAnswers, WhereAnswers } from '@/components/PlaceAndTime'
import { Field as TextField, Input } from '@/components/ui'
import { useNow } from '@/hooks/useNow'
import { fieldLabel, fieldOf, keyFactStates, optionsOf, sameAnswer, startQuestion, type AnswerState, type Field, type GivenAnswer, answersIn } from '@/lib/wizard/answerStates.js'
import { localDateTimeString, numberProblem, optionsFor, placeValue, savedValue, type PlaceValue } from '@/lib/wizard/answers'
import { KEPT_AT_COMMAND } from '@/lib/wizard/incidentRow'
import { RADII, stillToCome, TIME_KINDS, whenWords } from '@/lib/wizard/start'
import { capital, saidWords, stateWords, valueWords } from '@/lib/wizard/words'
import type { AboutSearch } from '@/hooks/useSearchAnswers'
import type { Incident } from '@/lib/types'
import { isOurs, saveAnswer, sendPlace, type SavedAnswer } from '@/store/saveAnswer'
import { useAuth } from '@/store/useAuth'
import { useCoordFormat } from '@/store/useCoordFormat'
import { toast } from '@/store/useToast'

/** Which question, about whom. */
export interface Asked {
  key: string
  personId: string | null
  /** Straight to the clock. */
  time?: boolean
}

interface Chosen {
  value: unknown
  about: boolean
  positionSource?: string
  /** Which button it came from. */
  way?: string
}
type Set = (c: Chosen | null) => void


/**
 * One answer, by itself on the screen: what is known now, the new answer, and
 * who said so. The old answer stays on the record. On a search command runs,
 * what is about the search goes to command, which decides.
 */
export function AnswerSheet({ incident, about, asked, onSaved, onClose }: {
  incident: Incident
  about: AboutSearch
  asked: Asked
  onSaved: (saved: SavedAnswer) => void
  onClose: () => void
}) {
  const now = useNow(10_000).getTime()
  const format = useCoordFormat((s) => s.format)
  const me = useAuth((s) => s.user?.id ?? null)
  const [chosen, setChosen] = useState<Chosen | null>(null)
  const [saidBy, setSaidBy] = useState('')
  const [at, setAt] = useState<Chosen | null>(null)
  const [saving, setSaving] = useState(false)

  const field = fieldOf(asked.key, incident.incident_type)
  const state = about.states.find((s) => s.key === asked.key && s.personId === asked.personId)
  if (!field || !state) return null

  const hidden = KEPT_AT_COMMAND.includes(field.key)
  const sends = !field.person && !isOurs(incident)
  const label = fieldLabel(field, incident.incident_type)
  const who = state.person !== null && about.people.length > 1 ? `Person ${state.person + 1}. ` : ''
  const start = ['incidentType', 'where', 'when'].includes(field.key)
  const question = start
    ? startQuestion(field.key, incident.incident_type)
    : (keyFactStates(about.answers, about.states).find((q) => q.key === field.key && q.personId === state.personId)?.question ?? label)
  const has = state.state === 'known' ? stateWords(state, now, format) : null

  // A place for a search command runs is an LKP record, and that has a time.
  const place = field.kind === 'place' ? (chosen?.value as PlaceValue | null | undefined) : null
  const asRecord = sends && !!place && place.lat !== null && place.lng !== null
  const commandTime = incident.lkp_time ? Date.parse(incident.lkp_time) : null
  const placeTime = at ? (at.value ? Date.parse(String(at.value)) : null) : commandTime

  const isTime = TIME_KINDS.includes(field.kind)
  const given = isTime ? chosen : asRecord ? at : null
  const ahead = given ? stillToCome(field, given.value, now) : null
  const useYesterday = (ms: number) => {
    const next = { ...given!, value: field.kind === 'datetime' ? localDateTimeString(new Date(ms)) : new Date(ms).toISOString() }
    if (isTime) setChosen(next)
    else setAt(next)
  }

  const wrong = chosen ? numberProblem(field, chosen.value) : null

  const earlier = earlierAnswers(answersIn(about.entries), state)

  async function save() {
    if (!chosen || ahead || wrong || saving) return
    setSaving(true)
    try {
      if (asRecord && placeTime !== null) {
        const p = place as PlaceValue & { lat: number; lng: number }
        const note = [p.words, saidBy.trim() && `Said by ${saidBy.trim()}`].filter(Boolean).join('. ')
        const sent = await sendPlace(incident, p, { gps: chosen.positionSource === 'gps_device', atMs: placeTime, note })
        toast(sent ? 'Sent to command as a last known position. Command decides.' : 'Not saved. Sign in again first.', sent ? 'success' : 'error')
        if (sent) onClose()
        return
      }
      const saved = await saveAnswer(incident.id, { ...asked, value: savedValue(field!, chosen.value), about: chosen.about, saidBy, positionSource: chosen.positionSource })
      if (!saved) {
        toast('Not saved. Sign in again first.', 'error')
        return
      }
      onSaved(saved)
      onClose()
    } finally {
      setSaving(false)
    }
  }

  return (
    <FullScreen
      over
      label={`${who}${label}`}
      title={`${who}${label}`}
      onClose={onClose}
      closeLabel="Back"
      footer={
        <BigButton quiet={!chosen || !!ahead || !!wrong} disabled={saving} onClick={() => void save()}>
          {saving ? 'Saving' : !chosen ? 'Choose an answer' : ahead ? 'That time is still to come' : wrong ? 'Check the number' : sends ? 'Send to command' : hidden ? 'Add it' : 'Save'}
        </BigButton>
      }
    >
      <p className="text-sm leading-snug text-slate-200">
        {hidden
          ? 'What command has is not shown on phones. What you add goes with it.'
          : sends
            ? `Command has: ${has ?? 'no answer'}. Send what you were told. Command decides.`
            : has
              ? `Now: ${has}. ${saidWords(state, now, me, about.whoRead)}.`
              : 'Nobody has answered this yet.'}
      </p>
      <section aria-label={question} className="rounded-2xl border border-white/15 bg-navy-900 px-2.5 py-2">
        <h3 className="mb-1.5 text-sm leading-5 font-semibold text-slate-50">{question}</h3>
        <Editor field={field} title={question} state={state} openTime={asked.time} chosen={chosen} set={setChosen} hidden={hidden} />
      </section>
      {chosen && !['text', 'textarea', 'tel', 'number', 'multiselect'].includes(field.kind) && (
        <p role="status" className="tnum text-center text-base font-semibold text-slate-50">
          {chosen.value === null
            ? 'Not known'
            : isTime
              ? whenWords(Date.parse(String(chosen.value)), chosen.about, now)
              : capital(valueWords(field, chosen.value, chosen.about, now, format))}
        </p>
      )}
      {asRecord && (
        <section aria-label="When were they there?" className="rounded-2xl border border-white/15 bg-navy-900 px-2.5 py-2">
          <h3 className="mb-1.5 text-sm leading-5 font-semibold text-slate-50">When was that?</h3>
          <p className="tnum mb-1.5 text-sm text-slate-200">
            {placeTime === null
              ? 'Time not known: it goes to command as an answer, without a new last known position.'
              : `${whenWords(placeTime, at?.about ?? false, now)}${at ? '' : ', as command has it'}`}
          </p>
          <WhenAnswers
            title="When was that?"
            pressed={at?.way}
            start={placeTime}
            onTime={(ms, isAbout, way) => setAt({ value: new Date(ms).toISOString(), about: isAbout, way })}
            onNotKnown={() => setAt({ value: null, about: false, way: 'not_known' })}
          />
        </section>
      )}
      {wrong && <p role="alert" className="text-sm font-semibold text-amber-200">{wrong}</p>}
      {ahead && (
        <Ask text={ahead.text}>
          {ahead.yesterdayMs !== null && <AnswerButton onClick={() => useYesterday(ahead.yesterdayMs!)}>Yesterday</AnswerButton>}
        </Ask>
      )}
      <Input value={saidBy} onChange={(e) => setSaidBy(e.target.value)} placeholder="Who said so? (optional)" aria-label="Who said so? (optional)" />
      {earlier.length > 0 && !hidden && (
        <section aria-label="Earlier answers" className="rounded-2xl border border-white/10 px-2.5 py-2">
          <h3 className="text-xs font-semibold text-slate-300">Earlier answers</h3>
          <ul className="divide-y divide-white/10">
            {earlier.map((a, i) => (
              <li key={i} className="flex items-center justify-between gap-2 py-1.5">
                <span className="min-w-0 text-sm text-slate-100">
                  {a.state === 'known' ? capital(valueWords(field, a.value, a.about, now, format)) : 'Not known'}
                  <span className="block text-xs text-slate-300">{saidWords(a, now, me)}</span>
                </span>
                <AnswerButton onClick={() => setChosen({ value: a.state === 'known' ? a.value : null, about: a.about })}>Use this</AnswerButton>
              </li>
            ))}
          </ul>
        </section>
      )}
    </FullScreen>
  )
}

/** What was answered before, newest first, without the one that holds. */
function earlierAnswers(all: GivenAnswer[], state: AnswerState): GivenAnswer[] {
  const same = (a: Pick<GivenAnswer, 'state' | 'value'>, b: Pick<GivenAnswer, 'state' | 'value'>) => a.state === b.state && sameAnswer(a.value, b.value)
  const mine = all.filter((a) => a.key === state.key && !a.proposal && (a.personId === state.personId || (a.personId === null && state.person === 0)))
  return mine.reverse().filter((a, i, list) => !same(a, state) && list.findIndex((b) => same(a, b)) === i).slice(0, 5)
}

function NotKnown({ chosen, set }: { chosen: Chosen | null; set: Set }) {
  return (
    <AnswerButton dashed className="w-full" pressed={!!chosen && chosen.value === null} onClick={() => set({ value: null, about: false })}>
      Not known
    </AnswerButton>
  )
}

function AboutIt({ chosen, set }: { chosen: Chosen | null; set: Set }) {
  return (
    <label className="flex min-h-12 items-center gap-3 rounded-xl border border-white/15 px-3 text-sm text-slate-100">
      <input type="checkbox" className="size-6" disabled={!chosen?.value} checked={chosen?.about ?? false} onChange={(e) => chosen && set({ ...chosen, about: e.target.checked })} />
      About, nobody is sure
    </label>
  )
}

/** Numbers that are not always whole ones. */
const HALVES = ['watercraftLength', 'speed', 'fallHeight']

function Editor({ field, title, state, chosen, set, openTime, hidden }: {
  field: Field
  title: string
  state: AnswerState
  chosen: Chosen | null
  set: Set
  openTime?: boolean
  hidden: boolean
}) {
  const known = state.state === 'known' ? state.value : null
  const text = chosen && typeof chosen.value === 'string' ? chosen.value : ''
  const type = (value: string) => set(value.trim() ? { value, about: chosen?.about ?? false } : null)
  const buttons = (options: { value: string; label: string }[]) => (
    <div className={'grid gap-1.5 ' + (options.length > 6 ? 'grid-cols-3' : 'grid-cols-2')}>
      {options.filter((o) => o.value !== 'unknown').map((o) => (
        <AnswerButton key={o.value} pressed={chosen?.value === o.value} onClick={() => set({ value: o.value, about: false })}>
          {o.label}
        </AnswerButton>
      ))}
    </div>
  )

  switch (field.kind) {
    case 'place': {
      const p = chosen?.value as PlaceValue | null | undefined
      const was = known as PlaceValue | null
      const radius = p?.exact ? 0 : (p?.radiusNm ?? null)
      return (
        <div className="space-y-2">
          <WhereAnswers
            title={title}
            pressed={chosen?.way}
            start={was && was.lat !== null && was.lng !== null ? { lat: was.lat, lon: was.lng } : null}
            words={p?.words ?? was?.words ?? ''}
            onPlace={(g) =>
              set({
                value: placeValue(g),
                about: false,
                positionSource: g.way === 'gps' ? 'gps_device' : g.way === 'map' ? 'map_selection' : '',
                way: g.way,
              })
            }
            onWords={(words) => set({ value: { lat: null, lng: null, radiusNm: null, exact: false, words } satisfies PlaceValue, about: false, way: 'words' })}
            onNotKnown={() => set({ value: null, about: false, way: 'not_known' })}
          />
          {p?.lat != null && (
            <>
              <p className="text-xs text-slate-300">How far off could it be?</p>
              <div className="grid grid-cols-5 gap-1.5" role="group" aria-label="How far off could it be?">
                {RADII.map((nm) => (
                  <AnswerButton key={nm} pressed={radius === nm} onClick={() => set({ ...chosen!, value: { ...p, exact: nm === 0 && radius !== 0, radiusNm: nm === 0 || radius === nm ? null : nm } })}>
                    {nm === 0 ? 'Exact' : `${nm} nm`}
                  </AnswerButton>
                ))}
              </div>
            </>
          )}
        </div>
      )
    }
    case 'when':
    case 'time':
      return (
        <WhenAnswers
          title={title}
          pressed={chosen?.way}
          start={chosen?.value ? Date.parse(String(chosen.value)) : known ? Date.parse(String(known)) : null}
          about={state.about ?? false}
          openWith={openTime ? 'time' : undefined}
          onTime={(ms, isAbout, way) => set({ value: new Date(ms).toISOString(), about: isAbout, way })}
          onNotKnown={() => set({ value: null, about: false, way: 'not_known' })}
        />
      )
    case 'yesno':
      return (
        <div className="grid grid-cols-3 gap-1.5">
          <AnswerButton pressed={chosen?.value === true} onClick={() => set({ value: true, about: false })}>Yes</AnswerButton>
          <AnswerButton pressed={chosen?.value === false} onClick={() => set({ value: false, about: false })}>No</AnswerButton>
          <NotKnown chosen={chosen} set={set} />
        </div>
      )
    case 'multiselect': {
      const picked = Array.isArray(chosen?.value) ? (chosen.value as string[]) : []
      return (
        <div className="grid grid-cols-1 gap-1.5 min-[500px]:grid-cols-2">
          {optionsFor(field.options).map((o) => {
            const on = picked.includes(o.value)
            const next = on ? picked.filter((v) => v !== o.value) : [...picked, o.value]
            return (
              <AnswerButton key={o.value} pressed={on} onClick={() => set(next.length ? { value: next, about: false } : null)}>
                {o.label}
              </AnswerButton>
            )
          })}
        </div>
      )
    }
    case 'position': {
      const p = (chosen?.value ?? null) as { lat: number; lng: number } | null
      return (
        <div className="space-y-2">
          <CoordInput
            label={title}
            value={p ? { lat: p.lat, lon: p.lng } : { lat: NaN, lon: NaN }}
            onChange={(v) => set(Number.isFinite(v.lat) && Number.isFinite(v.lon) ? { value: { lat: v.lat, lng: v.lon }, about: false } : null)}
          />
          <NotKnown chosen={chosen} set={set} />
        </div>
      )
    }
    case 'height': {
      const h = (chosen?.value ?? { feet: '', inches: '' }) as { feet: string; inches: string }
      const put = (feet: string, inches: string) => set(feet.trim() ? { value: { feet: feet.trim(), inches: inches.trim() }, about: chosen?.about ?? false } : null)
      return (
        <div className="space-y-2">
          <div className="grid grid-cols-2 gap-2">
            <TextField label="Feet" inputMode="numeric" value={h.feet} onChange={(e) => put(e.target.value, h.inches)} />
            <TextField label="Inches" inputMode="numeric" value={h.inches} onChange={(e) => put(h.feet, e.target.value)} />
          </div>
          <AboutIt chosen={chosen} set={set} />
          <NotKnown chosen={chosen} set={set} />
        </div>
      )
    }
    case 'datetime':
      return (
        <div className="space-y-2">
          <Input type="datetime-local" aria-label={title} value={text} onChange={(e) => type(e.target.value)} />
          <NotKnown chosen={chosen} set={set} />
        </div>
      )
    case 'age':
      return (
        <div className="space-y-2">
          {buttons(optionsFor(field.options))}
          <TextField label="Or the age in years" inputMode="numeric" value={/^\d/.test(text) ? text : ''} onChange={(e) => type(e.target.value.replace(/\D/g, ''))} />
          {/^\d/.test(text) && <AboutIt chosen={chosen} set={set} />}
          <NotKnown chosen={chosen} set={set} />
        </div>
      )
    case 'choice':
    case 'select':
    case 'clothing':
      return (
        <div className="space-y-1.5">
          {buttons(optionsOf(field))}
          {field.kind !== 'choice' && <NotKnown chosen={chosen} set={set} />}
        </div>
      )
    default:
      return (
        <div className="space-y-2">
          {field.kind === 'textarea' ? (
            <textarea
              aria-label={title}
              rows={4}
              value={text}
              placeholder={typeof known === 'string' ? known : undefined}
              onChange={(e) => type(e.target.value)}
              className="w-full rounded-xl border border-white/20 bg-navy-950/60 px-3 py-2 text-slate-100 placeholder:text-slate-400 focus:border-sky-400/60 focus:outline-none"
            />
          ) : (
            <Input
              aria-label={title}
              value={text}
              inputMode={field.kind === 'number' ? 'decimal' : field.kind === 'tel' ? 'tel' : undefined}
              placeholder={typeof known === 'string' ? known : undefined}
              onChange={(e) => type(field.kind === 'number' ? e.target.value.replace(HALVES.includes(field.key) ? /[^\d.]/g : /\D/g, '') : e.target.value)}
            />
          )}
          {field.kind === 'textarea' && typeof known === 'string' && !text && (
            <AnswerButton className="w-full" onClick={() => type(known)}>Start from what is there</AnswerButton>
          )}
          {field.estimate && <AboutIt chosen={chosen} set={set} />}
          {!hidden && <NotKnown chosen={chosen} set={set} />}
        </div>
      )
  }
}

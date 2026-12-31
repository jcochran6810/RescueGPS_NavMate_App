import { useRef, useState, type MouseEvent, type ReactNode } from 'react'
import { AnswerSheet, type Asked } from '@/components/AnswerSheet'
import { AnswerButton, BigButton, FullScreen } from '@/components/FullScreen'
import { NotAccepted } from '@/components/NotAccepted'
import { WhenAnswers, WhereAnswers } from '@/components/PlaceAndTime'
import { useNow } from '@/hooks/useNow'
import { useOnline } from '@/hooks/useOnline'
import { useSearchAnswers, type AboutSearch } from '@/hooks/useSearchAnswers'
import { useSettled } from '@/hooks/useSettled'
import type { Incident } from '@/lib/types'
import { foundOf, nothingKnown, personName } from '@/lib/victim'
import {
  answersIn, countStates, fieldLabel, groupsFor, keyFactStates, nextQuestions, openProposals, type AnswerState, type OpenProposal, type Question,
} from '@/lib/wizard/answerStates.js'
import { isAboutPeople, placeValue, type PlaceValue } from '@/lib/wizard/answers'
import { areaReachNm, KEPT_AT_COMMAND } from '@/lib/wizard/incidentRow'
import { capital, commandDoes, saidWords, stateWords, valueWords } from '@/lib/wizard/words'
import { addPeople, isOurs, saveAnswer, undoAnswer, type Given, type SavedAnswer } from '@/store/saveAnswer'
import { useAnswers } from '@/store/useAnswers'
import { useAuth } from '@/store/useAuth'
import { useCoordFormat } from '@/store/useCoordFormat'
import { toast } from '@/store/useToast'

/**
 * What is known about the open search, and the one question that helps most
 * now: one press answers it, and the next one follows. Everything else is a
 * line under it, with who said it and when.
 */
export function SearchDetails({ incident }: { incident: Incident }) {
  const about = useSearchAnswers(incident)
  const [asked, setAsked] = useState<Asked | null>(null)
  /** The full list is open, on this group. */
  const [group, setGroup] = useState<string | null>(null)
  const [saved, setSaved] = useState<SavedAnswer | null>(null)

  if (!about.ready) {
    return (
      <Panel label="What we know">
        <p className="text-sm text-slate-300">What is known about this search has not reached this phone yet.</p>
      </Panel>
    )
  }
  return (
    <>
      <NextQuestion incident={incident} about={about} saved={saved} onSaved={setSaved} onAsk={setAsked} onGroup={setGroup} />
      <WhatWeKnow incident={incident} about={about} onAsk={setAsked} onAll={() => setGroup('')} />
      <NotAccepted kind="answers" />
      {group !== null && <AllDetails incident={incident} about={about} group={group} onAsk={setAsked} onClose={() => setGroup(null)} />}
      {asked && <AnswerSheet key={`${asked.key} ${asked.personId}`} incident={incident} about={about} asked={asked} onSaved={setSaved} onClose={() => setAsked(null)} />}
    </>
  )
}

function Panel({ label, children, bold = false, onClickCapture }: { label: string; children: ReactNode; bold?: boolean; onClickCapture?: (e: MouseEvent) => void }) {
  return (
    <section aria-label={label} onClickCapture={onClickCapture} className={'rounded-2xl border bg-navy-900 p-3 [@media(max-height:760px)]:py-2 ' + (bold ? 'border-white/30' : 'border-white/15')}>
      {children}
    </section>
  )
}

/** The question that helps most, among those this phone has not asked already. */
function useQuestion(incident: Incident, about: AboutSearch): Question | null {
  const me = useAuth((s) => s.user?.id ?? null)
  const { answers, entries, states, people } = about
  const person = answers.incidentType === 'missing_person_piw'
  const out = new Set(people.filter((p) => foundOf(p)).map((p) => p.id))
  // Sent to command and not decided yet: asked once is enough.
  const sent = answersIn(entries).filter((a) => a.proposal && a.by?.id === me)
  return (
    nextQuestions(answers, entries, states, person && people.length === 1 && out.size === 0 ? ['peopleCount'] : []).find(
      (q) => !(q.personId && out.has(q.personId)) && (isOurs(incident) || isAboutPeople(q) || !sent.some((a) => a.key === q.key)),
    ) ?? null
  )
}

const onItsWay = (waiting: boolean) => (waiting ? 'Goes to command when there is signal.' : 'Sent.')
const whatNow = (about: AboutSearch, sent: { id: string | null; key: string; value: unknown }) => commandDoes(about.answers.incidentType, sent, about.entries, about.people.length)

function NextQuestion({ incident, about, saved, onSaved, onAsk, onGroup }: {
  incident: Incident
  about: AboutSearch
  saved: SavedAnswer | null
  onSaved: (s: SavedAnswer | null) => void
  onAsk: (a: Asked) => void
  onGroup: (id: string) => void
}) {
  const online = useOnline()
  const away = useAnswers((s) => s.putAway.includes(incident.id))
  const waiting = useAnswers((s) => s.pending.some((op) => op.row.id === saved?.entryId))
  const setAway = useAnswers((s) => s.setAway)
  const question = useQuestion(incident, about)
  const facts = keyFactStates(about.answers, about.states)
  const known = facts.filter((f) => f.state === 'known').length
  const ours = isOurs(incident)
  const noPlace = incident.lkp_lat === null
  const settled = useSettled(away ? 'away' : `${question?.key} ${question?.personId}`)

  const saving = useRef(false)
  async function answer(given: Given) {
    if (saving.current) return
    saving.current = true
    try {
      const done = await saveAnswer(incident.id, given)
      if (done) onSaved(done)
      else toast('Not saved. Sign in again first.', 'error')
    } finally {
      saving.current = false
    }
  }

  const line = saved?.incidentId === incident.id && (
    <div role="status" className="mt-2 flex items-center justify-between gap-2 rounded-xl bg-emerald-500/10 py-1 pr-1 pl-3 text-xs leading-snug text-emerald-100">
      <span className="min-w-0">
        <span className="block font-semibold">{saved.description}</span>
        {saved.proposal ? `${onItsWay(waiting)} ${whatNow(about, { id: saved.entryId, key: saved.key, value: saved.value })}` : waiting || !online ? 'Saved on this phone. Goes to command when there is signal.' : 'Saved.'}
      </span>
      {saved.undo && (
        <button
          type="button"
          className="shrink-0 rounded-lg px-3 text-sm font-semibold text-sky-300 hover:bg-white/5"
          onClick={() => {
            void undoAnswer(saved)
            onSaved(null)
          }}
        >
          Undo
        </button>
      )}
    </div>
  )

  if (!question || away) {
    return (
      <Panel label="Questions">
        <div className="flex items-center justify-between gap-2">
          <p className="text-sm text-slate-200">
            {question ? 'The questions are put away on this phone.' : `Nothing left to ask that helps most. ${known} of ${facts.length} known.`}
          </p>
          {question && <AnswerButton onClick={() => setAway(incident.id, false)}>Show them</AnswerButton>}
        </div>
        {line}
      </Panel>
    )
  }

  const { key, personId } = question
  const about1 = { key, personId }
  const who = question.person !== null && about.people.length > 1 ? `${personName(about.people[question.person], question.person)}: ` : ''
  const options = question.answers ?? []
  const press = (value: unknown) => {
    if (value === 'then') return void answer({ ...about1, value: about.answers.lkpTime, about: about.answers.lkpTimeEstimated === true })
    if (value === 'time') return onAsk({ ...about1, time: true })
    if (value === 'more') return onAsk(about1)
    void answer({ ...about1, value })
  }
  return (
    <Panel label="The next question" bold onClickCapture={settled}>
      <div className="flex items-start justify-between gap-2">
        <h3 className="text-base leading-snug font-semibold text-slate-50">{who}{question.question}</h3>
        <span className="tnum shrink-0 pt-0.5 text-xs text-slate-300">{known} of {facts.length}</span>
      </div>
      {question.changes && <p className="mt-0.5 mb-2 text-xs leading-snug text-slate-300 [@media(max-height:760px)]:mb-1.5">{question.changes}</p>}
      {!ours && !isAboutPeople(question) && <p className="mb-2 text-xs text-amber-200">Your answer goes to command. Command decides.</p>}
      {key === 'where' ? (
        ours ? (
          <WhereAnswers
            title={question.question}
            start={null}
            onPlace={(g) =>
              void answer({ ...about1, value: placeValue(g), positionSource: g.way === 'gps' ? 'gps_device' : g.way === 'map' ? 'map_selection' : '' })
            }
            onWords={(words) => void answer({ ...about1, value: { lat: null, lng: null, radiusNm: null, exact: false, words } satisfies PlaceValue })}
            onNotKnown={() => void answer({ ...about1, value: null })}
          />
        ) : (
          <div className="grid grid-cols-2 gap-1.5">
            <AnswerButton onClick={() => onAsk(about1)}>Send a place</AnswerButton>
            <AnswerButton dashed onClick={() => press(null)}>Not known</AnswerButton>
          </div>
        )
      ) : key === 'when' ? (
        <WhenAnswers
          title={question.question}
          start={null}
          onTime={(ms, isAbout) => void answer({ ...about1, value: new Date(ms).toISOString(), about: isAbout })}
          onNotKnown={() => void answer({ ...about1, value: null })}
        />
      ) : (
        <div className={'grid gap-1.5 [@media(max-height:760px)]:gap-y-1 ' + (options.length + (question.also || question.opens ? 1 : 0) === 2 ? 'grid-cols-2' : 'grid-cols-3')}>
          {question.opens && <AnswerButton onClick={() => onGroup(question.opens!)}>Answer</AnswerButton>}
          {options.filter((a) => a.value !== null).map((a) => (
            <AnswerButton key={a.label} onClick={() => press(a.value)}>{a.label}</AnswerButton>
          ))}
          {question.also && <AnswerButton onClick={() => onAsk(about1)}>{question.also === 'number' ? 'Type a number' : 'Type it'}</AnswerButton>}
          {options.filter((a) => a.value === null).map((a) => (
            <AnswerButton key={a.label} dashed onClick={() => press(null)}>{a.label}</AnswerButton>
          ))}
        </div>
      )}
      {noPlace && key !== 'where' && (
        <div className="mt-2 flex items-center justify-between gap-2 rounded-xl bg-amber-500/10 py-1 pr-1 pl-3 text-xs text-amber-100">
          No place yet: no weather, drift or search area.
          <button type="button" className="shrink-0 rounded-lg px-3 text-sm font-semibold text-sky-300 hover:bg-white/5" onClick={() => onAsk({ key: 'where', personId: null })}>
            Give the place
          </button>
        </div>
      )}
      {line}
      <button type="button" className="mt-1 -mb-1 rounded-lg px-2 text-xs text-slate-300 underline-offset-2 hover:underline" onClick={() => setAway(incident.id, true)}>
        Put the questions away
      </button>
    </Panel>
  )
}

const NOT_ON_PHONES = 'Kept at command, not shown on phones.'

/** One answer as a line to press: what it is, who said it, and what a press does. */
function Line({ s, incident, about, sent, onAsk }: { s: AnswerState; incident: Incident; about: AboutSearch; sent: OpenProposal | undefined; onAsk: (a: Asked) => void }) {
  const now = useNow(30_000).getTime()
  const me = useAuth((x) => x.user?.id ?? null)
  const format = useCoordFormat((x) => x.format)
  const label = fieldLabel(s.field, incident.incident_type)
  const hidden = KEPT_AT_COMMAND.includes(s.key)
  const sends = !isAboutPeople(s) && !isOurs(incident)
  const last = hidden ? answersIn(about.entries).filter((a) => a.key === s.key && a.personId === s.personId).pop() : null
  const reach = s.key === 'where' && s.state === 'known' ? areaReachNm(about.answers) : null
  const said = (a: { state: string; value: unknown; about?: boolean }) => (a.state === 'known' ? capital(valueWords(s.field, a.value, a.about, now, format)) : 'Not known')
  return (
    <li>
      <button type="button" onClick={() => onAsk({ key: s.key, personId: s.personId })} className="flex min-h-12! w-full items-center justify-between gap-2 py-1.5 text-left">
        <span className="min-w-0 text-sm leading-snug text-slate-100">
          {label}
          {s.state === 'known' && !hidden ? <strong className="font-semibold text-slate-50">: {stateWords(s, now, format)}{reach !== null && `, the middle of an area that reaches ${Math.ceil(reach * 10) / 10} nm from it`}</strong> : null}
          {s.state !== 'known' && !hidden ? <span className="ml-2 inline-block rounded-full bg-white/10 px-2 text-xs text-slate-200">{stateWords(s, now)}</span> : null}
          <span className="block text-xs text-slate-300">
            {hidden ? `${last ? `${saidWords(last, now, me)}. ` : ''}${NOT_ON_PHONES}` : s.state === 'not_asked' ? '' : s.state === 'not_known' && !s.at ? '' : saidWords(s, now, me, about.whoRead)}
          </span>
          {s.two && <span className="block text-xs text-amber-200">Two answers. The other: {said(s.two)}, {saidWords(s.two, now, me)}</span>}
          {/* Not "since": a position from the LKP card is newer than the answer, and has no entry. */}
          {s.differs && !hidden && <span className="block text-xs text-amber-200">Last answer given: {said(s.differs)}, {saidWords(s.differs, now, me)}</span>}
          {sent && !hidden && <span className="block text-xs text-amber-200">Sent to command: {said(sent)}, {saidWords(sent, now, me)}. {whatNow(about, sent)}</span>}
        </span>
        <span aria-hidden className="shrink-0 rounded-lg border border-white/25 px-3 py-2 text-xs font-semibold text-slate-100">
          {hidden ? 'Add' : sends ? 'Send new' : s.state === 'not_asked' ? 'Answer' : 'Change'}
        </span>
      </button>
    </li>
  )
}

const NOT_HERE = ['incidentPassword']

function Lines({ states, incident, about, onAsk }: { states: AnswerState[]; incident: Incident; about: AboutSearch; onAsk: (a: Asked) => void }) {
  const sent = openProposals(about.states, about.entries)
  return (
    <ul className="divide-y divide-white/10">
      {states.map((s) => (
        <Line
          key={`${s.key} ${s.personId}`}
          s={s}
          incident={incident}
          about={about}
          sent={sent.find((p) => p.key === s.key && p.now.personId === s.personId)}
          onAsk={onAsk}
        />
      ))}
    </ul>
  )
}

/** "Person 1, nothing known yet", or the name. */
function PersonHeading({ about, i }: { about: AboutSearch; i: number }) {
  const p = about.people[i]
  return (
    <h4 className="mt-2 border-t border-white/15 pt-2 text-sm font-semibold text-slate-50">
      {personName(p, i)}{nothingKnown(p) ? ', nothing known yet' : ''}
    </h4>
  )
}

/** The short list: how it started, what helps most, and whatever else is known. */
function WhatWeKnow({ incident, about, onAsk, onAll }: { incident: Incident; about: AboutSearch; onAsk: (a: Asked) => void; onAll: () => void }) {
  const states = about.states.filter((s) => !NOT_HERE.includes(s.key))
  const count = countStates(states)
  const main = keyFactStates(about.answers, about.states).map((q) => `${q.key} ${q.personId}`)
  const show = states.filter((s) => main.includes(`${s.key} ${s.personId}`) || s.state === 'known')
  const lines = (list: AnswerState[]) => <Lines states={list} incident={incident} about={about} onAsk={onAsk} />
  // On a search command runs, what a crew counted counts as soon as it is sent: command adds the people.
  const ours = isOurs(incident)
  const sent = ours ? undefined : openProposals(about.states, about.entries).find((p) => p.key === 'peopleCount' && p.state === 'known')
  const waiting = useAnswers((s) => s.pending.some((op) => op.row.id === sent?.id))
  const now = useNow(30_000).getTime()
  const me = useAuth((s) => s.user?.id ?? null)
  const many = Number(sent ? sent.value : about.answers.peopleCount)
  const missing = about.answers.incidentType === 'missing_person_piw' ? many - about.people.length : 0
  return (
    <Panel label="What we know">
      <div className="mb-1 flex items-center justify-between gap-2">
        <h3 className="text-base font-semibold text-slate-50">What we know</h3>
        <span className="rounded-full bg-emerald-500/15 px-2 py-0.5 text-xs font-semibold text-emerald-300">{count.known} known</span>
      </div>
      <p className="text-xs text-slate-300">Not known {count.not_known}. Not asked {count.not_asked}.</p>
      {lines(show.filter((s) => s.person === null))}
      {about.people.map((p, i) => (
        <div key={p.id}>
          <PersonHeading about={about} i={i} />
          {lines(show.filter((s) => s.person === i))}
        </div>
      ))}
      {missing > 0 && !ours && (
        <p className="mt-2 rounded-xl bg-amber-500/10 px-3 py-2 text-xs text-amber-100">
          {many} people missing{sent ? ` (${saidWords(sent, now, me)})` : ''}, {about.people.length} on the list. {sent ? `${onItsWay(waiting)} ` : ''}Command adds the people.
        </p>
      )}
      {missing > 0 && missing <= 30 && ours && (
        <div className="mt-2 flex items-center justify-between gap-2 rounded-xl bg-amber-500/10 py-1 pr-1 pl-3 text-xs text-amber-100">
          {many} people missing, {about.people.length} on the list.
          <AnswerButton onClick={() => void addPeople(incident.id, missing)}>Add {missing} more</AnswerButton>
        </div>
      )}
      <AnswerButton className="mt-2 w-full" onClick={onAll}>All details</AnswerButton>
    </Panel>
  )
}

/** Every question there is, by group. `open`: the group to start in. */
function AllDetails({ incident, about, group, onAsk, onClose }: { incident: Incident; about: AboutSearch; group: string; onAsk: (a: Asked) => void; onClose: () => void }) {
  const states = about.states.filter((s) => !NOT_HERE.includes(s.key))
  const parts = groupsFor(incident.incident_type).flatMap((g) => {
    const mine = states.filter((s) => s.group === g.id)
    if (g.person !== true) return [{ id: g.id, label: g.label, list: mine }]
    return about.people.map((p, i) => ({
      id: `${g.id} ${p.id}`,
      label: about.people.length > 1 ? `${personName(p, i)}: ${g.label.toLowerCase()}` : g.label,
      list: mine.filter((s) => s.person === i),
    }))
  }).filter((p) => p.list.length > 0)
  const shown = group ? parts.filter((p) => p.id.split(' ')[0] === group) : parts
  return (
    <FullScreen label="All details" title={group ? shown[0]?.label ?? 'Details' : 'All details'} onClose={onClose} footer={<BigButton onClick={onClose}>Done</BigButton>}>
      {!isOurs(incident) && <p className="text-xs text-amber-200">Command runs this search. What is about a person is saved at once; the rest goes to command, which decides.</p>}
      {shown.map((p) => {
        const known = p.list.filter((s) => s.state === 'known').length
        return (
          <details key={p.id} open={!!group || undefined} className="rounded-2xl border border-white/15 bg-navy-900 px-3">
            <summary className="flex min-h-12! cursor-pointer items-center justify-between gap-2 text-sm font-semibold text-slate-50">
              {p.label}
              <span className="text-xs font-normal text-slate-300">{known} of {p.list.length} known</span>
            </summary>
            <Lines states={p.list} incident={incident} about={about} onAsk={onAsk} />
          </details>
        )
      })}
    </FullScreen>
  )
}

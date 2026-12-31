import { useState, type ReactNode } from 'react'
import { AnswerButton, Ask, BigButton, FullScreen } from '@/components/FullScreen'
import { WhenAnswers, WhereAnswers } from '@/components/PlaceAndTime'
import { SimilarLine } from '@/components/SimilarLine'
import { useNow } from '@/hooks/useNow'
import { useOnline } from '@/hooks/useOnline'
import { useSettled } from '@/hooks/useSettled'
import { useSimilarTo } from '@/hooks/useSimilarSearch'
import { formatPlace } from '@/lib/placeText'
import { formatAccuracy } from '@/lib/units'
import { startQuestion } from '@/lib/wizard/answerStates.js'
import { INCIDENT_KINDS, kindLabel } from '@/lib/wizard/answers'
import { draftAsCompared } from '@/lib/wizard/similar'
import {
  RADII,
  hasStarted,
  landQuestion,
  leftToGo,
  nextExtra,
  pickKind,
  placeNotKnown,
  placeOf,
  radiusOf,
  setExtra,
  setPlace,
  setRadius,
  setTime,
  setWords,
  standBy,
  startLabel,
  timeNotKnown,
  timeOf,
  timeQuestion,
  whenWords,
  type Extra,
  type StartDraft,
} from '@/lib/wizard/start'
import { useAuth } from '@/store/useAuth'
import { useCoordFormat } from '@/store/useCoordFormat'
import { goTo, goToTop } from '@/store/useSection'
import { draftOfStart, useStartDraft } from '@/store/useStartDraft'
import { startSearch } from '@/store/startSearch'
import { toast } from '@/store/useToast'
import { useUnits } from '@/store/useUnits'

type Which = 'what' | 'where' | 'when'

/**
 * Starting a search: three questions on one screen, in any order, and one
 * button. The rules are in lib/wizard/start.ts; this only shows them. It is
 * mounted once, in App, and opened from Home and from the Incident screen.
 */
export function StartSearch() {
  const showing = useStartDraft((s) => s.showing)
  const me = useAuth((s) => s.user?.id ?? null)
  const draft = useStartDraft((s) => draftOfStart(s, me))
  return showing && draft ? <StartScreen draft={draft} /> : null
}

export function StartScreen({ draft }: { draft: StartDraft }) {
  const change = useStartDraft((s) => s.change)
  const close = useStartDraft((s) => s.close)
  const online = useOnline()
  const now = useNow(10_000).getTime()
  const format = useCoordFormat((s) => s.format)
  const altitude = useUnits((s) => s.altitude)

  /** An answered question opened again. */
  const [again, setAgain] = useState<Which | null>(null)
  /** It was opened to move the place or change the time: straight to the chart or the clock. */
  const [direct, setDirect] = useState(false)
  const [starting, setStarting] = useState(false)
  /** Start was pressed with this one still to go. */
  const [nudged, setNudged] = useState(false)

  const type = draft.answers.incidentType
  const left = leftToGo(draft)
  const place = placeOf(draft)
  const at = timeOf(draft)
  const odd = timeQuestion(draft, now)
  const onLand = landQuestion(draft)
  const similar = useSimilarTo(draftAsCompared(draft))
  const extra = left.length === 0 && again === null && !odd && !onLand ? nextExtra(draft) : null

  // Everything below folds and moves with each answer.
  const settled = useSettled([type, draft.where, draft.when, again, odd?.kind, onLand, extra?.key].join())
  // The line about a similar search moves nothing, and holds back only a press on itself: never Start.
  const lineSettled = useSettled(`${similar?.id}`)

  const answer = (next: (d: StartDraft) => StartDraft) => {
    change(next)
    setAgain(null)
    setNudged(false)
  }
  const reopen = (w: Which, straight = false) => {
    setAgain(w)
    setDirect(straight)
  }

  async function start() {
    if (left.length > 0) {
      setNudged(true)
      return
    }
    if (starting) return
    setStarting(true)
    try {
      const done = await startSearch(draft)
      if (!done) {
        toast('Could not start the search. Your answers are still here: try again.', 'error')
        return
      }
      close()
      useStartDraft.getState().clear()
      goToTop('incident')
    } finally {
      setStarting(false)
    }
  }

  const isOpen = (w: Which, answered: boolean) => !answered || again === w
  const first = left[0]
  const ring = (w: Which, key: string) => nudged && first === key && isOpen(w, false)

  return (
      <FullScreen
        label="Start a search"
        onClickCapture={settled}
        title="Start a search"
        note={online ? undefined : 'No signal: it starts on this phone, and is sent later'}
        onClose={close}
        actions={
          hasStarted(draft) ? (
            <button
              type="button"
              className="rounded-lg px-3 text-sm text-slate-300 hover:bg-white/5"
              onClick={() => {
                if (!window.confirm('Clear these answers and begin again?')) return
                const s = useStartDraft.getState()
                s.clear()
                s.open()
                setAgain(null)
                setNudged(false)
              }}
            >
              Clear
            </button>
          ) : (
            <button
              type="button"
              className="rounded-lg px-3 text-sm text-slate-300 hover:bg-white/5"
              onClick={() => {
                close()
                goTo('incident')
              }}
            >
              Join one
            </button>
          )
        }
        footer={
          <>
            {/* Above the button, which stays where it is, and under the answers, which stay where they are. */}
            {similar && !starting && (
              <div onClickCapture={lineSettled} className="mb-2 [@media(max-height:760px)]:-mt-1 [@media(max-height:760px)]:mb-1">
                <SimilarLine mine={draft.incidentId} found={similar} />
              </div>
            )}
            <BigButton onClick={() => void start()} disabled={starting} quiet={left.length > 0}>
              {starting ? 'Starting' : startLabel(draft)}
            </BigButton>
          </>
        }
      >
        <Question title={startQuestion('incidentType', type)} ring={ring('what', 'kind')} answered={!!type && again !== 'what' ? (kindLabel(type) ?? '') : null} onChange={() => reopen('what')}>
          {/* Opened again on a small phone there can be a question under both others too: three in a row. */}
          <div className={'grid grid-cols-2 gap-1.5' + (again === 'what' ? ' [@media(max-height:760px)]:grid-cols-3' : '')}>
            {INCIDENT_KINDS.map((t) => (
              <AnswerButton key={t.id} pressed={type === t.id} className={t.id === 'other' ? 'col-span-2' : ''} onClick={() => answer((d) => pickKind(d, t.id))}>
                {t.startLabel}
                {t.startNote ? <span className="text-xs font-normal opacity-80">{t.startNote}</span> : null}
              </AnswerButton>
            ))}
          </div>
        </Question>

        <Question
          title={startQuestion('where', type)}
          ring={ring('where', 'place')}
          answered={draft.where !== null && again !== 'where' ? whereWords(draft, place && formatPlace(place, format), draft.accuracyM != null ? formatAccuracy(draft.accuracyM, altitude) : null) : null}
          detail={draft.where !== null && again !== 'where' ? whereDetail(draft) : undefined}
          onChange={() => reopen('where')}
          below={
            place && again !== 'where' ? (
              onLand ? (
                <Ask text="That place looks like land. A beach, pier or ramp?">
                  <AnswerButton onClick={() => change((d) => standBy(d, 'land'))}>It is right</AnswerButton>
                  <AnswerButton onClick={() => reopen('where', true)}>Move it</AnswerButton>
                </Ask>
              ) : (
                <div className="mt-1.5">
                  <p className="mb-1 text-xs text-slate-300">How far off could it be?</p>
                  <div className="grid grid-cols-5 gap-1.5" role="group" aria-label="How far off could it be?">
                    {RADII.map((nm) => (
                      <AnswerButton key={nm} pressed={radiusOf(draft) === nm} onClick={() => change((d) => setRadius(d, nm))}>
                        {nm === 0 ? 'Exact' : `${nm} nm`}
                      </AnswerButton>
                    ))}
                  </div>
                </div>
              )
            ) : null
          }
        >
          <WhereAnswers
            key={direct ? 'direct' : 'where'}
            title={startQuestion('where', type)}
            pressed={draft.where}
            start={place}
            words={String(draft.answers.areaDescription ?? '')}
            openWith={again === 'where' && direct ? 'chart' : undefined}
            onPlace={(p) => answer((d) => setPlace(d, p, p))}
            onWords={(words) => answer((d) => setWords(d, words))}
            onNotKnown={() => answer(placeNotKnown)}
          />
        </Question>

        <Question
          title={startQuestion('when', type)}
          ring={ring('when', 'time')}
          answered={draft.when !== null && again !== 'when' ? (at === null ? 'Not known' : whenWords(at, draft.answers.lkpTimeEstimated === true, now)) : null}
          detail={draft.when === 'not_known' && again !== 'when' ? 'The drift starts when you press Start, until you give a time.' : undefined}
          onChange={() => reopen('when')}
          below={
            odd && again !== 'when' ? (
              <Ask text={odd.kind === 'future' ? `${odd.text} Left like this, the time is saved as not known.` : odd.text}>
                {odd.kind === 'old' ? (
                  <AnswerButton onClick={() => change((d) => standBy(d, 'old'))}>It is right</AnswerButton>
                ) : odd.yesterdayMs !== null ? (
                  <AnswerButton onClick={() => change((d) => setTime(d, odd.yesterdayMs!, d.answers.lkpTimeEstimated === true))}>Yesterday</AnswerButton>
                ) : null}
                <AnswerButton onClick={() => reopen('when', true)}>Change it</AnswerButton>
                <AnswerButton dashed onClick={() => answer(timeNotKnown)}>Not known</AnswerButton>
              </Ask>
            ) : null
          }
        >
          <WhenAnswers
            key={direct ? 'direct' : 'when'}
            title={startQuestion('when', type)}
            pressed={draft.when}
            start={at}
            about={draft.answers.lkpTimeEstimated === true}
            openWith={again === 'when' && direct ? 'time' : undefined}
            onTime={(ms, about, way) => answer((d) => setTime(d, ms, about, way))}
            onNotKnown={() => answer(timeNotKnown)}
          />
        </Question>

        {extra && <ExtraQuestion extra={extra} onAnswer={(v) => change((d) => setExtra(d, extra.key, v))} />}
      </FullScreen>
  )
}

function whereWords(d: StartDraft, place: string | null, accuracy: string | null): string {
  if (place) return `${place}${d.where === 'gps' ? `, GPS${accuracy ? ` ${accuracy}` : ', error not known'}` : ''}`
  return d.where === 'words' ? String(d.answers.areaDescription) : 'Not known yet'
}
function whereDetail(d: StartDraft): string | undefined {
  if (d.where === 'words') return 'No weather, drift or search area until there is a place.'
  if (d.where === 'not_known') return 'You can start and message crews. No weather, drift or search area until there is a place.'
  return undefined
}

/** One question: its buttons, or once answered one line with what was said. */
function Question({
  title,
  answered,
  detail,
  onChange,
  below,
  ring = false,
  children,
}: {
  title: string
  /** What was answered, or null while the buttons show. */
  answered: string | null
  detail?: string
  onChange: () => void
  below?: ReactNode
  ring?: boolean
  children: ReactNode
}) {
  return (
    <section
      aria-label={title}
      className={'rounded-2xl border bg-navy-900 px-2.5 py-2 [@media(max-height:760px)]:py-1 ' + (ring ? 'border-amber-300 ring-2 ring-amber-300/40' : 'border-white/15')}
    >
      {answered === null ? (
        <>
          <h3 className="mb-1.5 text-sm leading-5 font-semibold text-slate-50">
            {title}
            {ring ? <span className="ml-2 text-amber-200">This one is still to go</span> : null}
          </h3>
          {children}
        </>
      ) : (
        <>
          <div className="flex items-center justify-between gap-2">
            <div className="min-w-0">
              <h3 className="text-xs leading-4 text-slate-300">{title}</h3>
              <p className="tnum text-sm leading-tight font-semibold break-words text-slate-50">{answered}</p>
              {detail ? <p className="text-xs leading-tight text-amber-200">{detail}</p> : null}
            </div>
            <button type="button" onClick={onChange} aria-label={`Change: ${title}`} className="shrink-0 rounded-xl border border-white/25 px-3 text-sm font-semibold text-slate-100 hover:bg-white/5">
              Change
            </button>
          </div>
          {below}
        </>
      )}
    </section>
  )
}

/** A question that helps when it is known already. The search does not wait for it. */
function ExtraQuestion({ extra, onAnswer }: { extra: Extra; onAnswer: (value: unknown) => void }) {
  return (
    <section aria-label={extra.question} className="rounded-2xl border border-dashed border-white/25 px-2.5 py-2 [@media(max-height:760px)]:py-1">
      <div className="mb-1.5 [@media(max-height:760px)]:mb-1 [@media(max-height:760px)]:flex [@media(max-height:760px)]:flex-row-reverse [@media(max-height:760px)]:items-baseline [@media(max-height:760px)]:justify-between [@media(max-height:760px)]:gap-2">
        <p className="shrink-0 text-xs leading-4 text-slate-300">
          If you know it now<span className="[@media(max-height:760px)]:hidden">, not needed to start</span>
        </p>
        <h3 className="text-sm leading-5 font-semibold text-slate-50">{extra.question}</h3>
      </div>
      <div className={'grid gap-1.5 ' + (extra.answers.length === 2 ? 'grid-cols-2' : extra.answers.length > 6 ? 'grid-cols-4' : 'grid-cols-3')}>
        {extra.answers.map((a) => (
          <AnswerButton key={a.label} dashed={a.value === null} onClick={() => onAnswer(a.value)}>
            <span className={extra.answers.length > 6 ? 'text-xs leading-tight' : ''}>{a.label}</span>
          </AnswerButton>
        ))}
      </div>
    </section>
  )
}

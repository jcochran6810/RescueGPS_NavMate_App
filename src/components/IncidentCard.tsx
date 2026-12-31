import { useState } from 'react'
import { useFormat } from '@/hooks/useFormat'
import { JoinAccess, JoinWaiting } from '@/components/JoinRequests'
import { useIncidents } from '@/store/useIncidents'
import { useTeams } from '@/store/useTeams'
import { useAuth } from '@/store/useAuth'
import { useIncidentUnits } from '@/hooks/useIncidentUnits'
import { useTracker } from '@/store/useTracker'
import {
  bearingDeg,
  compassPoint,
  formatDuration,
  haversineNM,
} from '@/lib/geo'
import { useSarRecords } from '@/store/useSarRecords'
import { useOnline } from '@/hooks/useOnline'
import { useSettled } from '@/hooks/useSettled'
import { useNow } from '@/hooks/useNow'
import { useSimilarTo } from '@/hooks/useSimilarSearch'
import { toast } from '@/store/useToast'
import { saveFile } from '@/lib/saveFile'
import {
  canUpdateIncident,
  incidentTypeLabel,
  countsFrom,
  incidentStatusLabel,
  leaveQuestion,
  SUSPENDED_NOTICE,
  incidentHandoff,
} from '@/lib/incident'
import { useSearchPicture } from '@/hooks/useSearchDatum'
import { Button, Card, Label } from '@/components/ui'
import { CloseIncident } from '@/components/CloseIncident'
import { JoinIncidentButton } from '@/components/JoinIncident'
import { NotAccepted } from '@/components/NotAccepted'
import { NotReaching } from '@/components/NotReaching'
import { SearchDetails } from '@/components/SearchDetails'
import { SearchEnded } from '@/components/SearchEnded'
import { SimilarLine } from '@/components/SimilarLine'
import { kindLabel } from '@/lib/wizard/answers'
import { asCompared } from '@/lib/wizard/similar'
import { hasStarted } from '@/lib/wizard/start'
import { capital } from '@/lib/wizard/words'
import { entriesOf, kept, useAnswers } from '@/store/useAnswers'
import { draftOfStart, useStartDraft } from '@/store/useStartDraft'
import { peopleOf, useVictims } from '@/store/useVictims'
import { victimForHandoff } from '@/lib/victim'
import { sendBeforeLeaving } from '@/lib/syncAll'

/**
 * The incident — the search this team is on. One card, three states: open a
 * search, run it, hand it to command.
 *
 * Everyone on the team sees the same incident, so two phones on the same
 * boat — or two boats on the same team — are working the same search and
 * everything they log lands in the same container. When an incident
 * commander stands up RescueGPS, the handoff export carries the whole
 * picture across in that system's own field names.
 */
export function IncidentCard() {
  const fmt = useFormat()
  const activeTeamId = useTeams((s) => s.activeTeamId)
  const incidents = useIncidents()
  const sar = useSarRecords()
  const online = useOnline()
  const now = useNow(30_000)

  const incident = incidents.activeIncident(activeTeamId)
  const me = useAuth((s) => s.user?.id ?? null)
  /*
   * A search this crew walked into rather than started. They are not the
   * incident commander of it, so closing it is not theirs to do — the way out
   * is to leave, and the search carries on without them.
   *
   * Their own team's search is not one of those, whoever on the team opened
   * it: the team reads it, updates it and closes it, and it is the search the
   * team scope puts them on — "leaving" it would last until the next screen.
   * Nor is a search command has handed them as IC. The same rule decides
   * whether the incident row will take their writes at all.
   */
  const joined = !!incident && !canUpdateIncident(incident, me, activeTeamId)
  const units = useIncidentUnits()
  const picture = useSearchPicture()
  const fix = useTracker((s) => s.fix)

  const started = useStartDraft((s) => hasStarted(draftOfStart(s, me)))
  const [closing, setClosing] = useState(false)
  const [leaving, setLeaving] = useState(false)
  const similar = useSimilarTo(incident && asCompared(incident))
  // The question under it moves down when it comes: a press already on its way answers nothing.
  const settled = useSettled(`${incident?.id} ${similar?.id}`)

  if (!incident) {
    const ended = incidents.searchEnded(activeTeamId)
    return (
      <>
        {ended && (
          <SearchEnded
            {...ended}
            onChoose={(i) => {
              incidents.goOnWith(i.id)
              toast(`You are on ${i.incident_number}`, 'success')
            }}
          />
        )}
        <JoinWaiting />
        <Card>
          <Label>Search incident</Label>
          <p className="mb-2 text-xs text-slate-300">
            Three questions, and it runs. Everything the team logs (LKP,
            conditions, markers, clues) then belongs to this search. It works
            without signal.
          </p>
          <Button variant="primary" className="min-h-14! w-full text-base" onClick={() => useStartDraft.getState().open()}>
            {started ? 'Continue the search you started' : 'Start a search'}
          </Button>
          {/* The other way onto a search: one that is already running. A second
              boat, or a unit arriving late, should not have to start a second
              container for the same search. */}
          <JoinIncidentButton />
        </Card>
      </>
    )
  }

  const { atMs, since } = countsFrom(incident)
  const hours = Math.max(0, (now.getTime() - atMs) / 3_600_000)
  const suspended = incident.status === 'suspended'

  return (
    <>
      <section aria-label="Search incident" className="rounded-2xl border border-white/15 bg-navy-900 px-3 py-2 [@media(max-height:760px)]:py-1.5">
        <div className="flex items-center justify-between gap-2">
          <h3 className="min-w-0 text-base leading-snug font-semibold text-slate-50">{kindLabel(incident.incident_type) ?? incidentTypeLabel(incident.incident_type)}</h3>
          <span
            className={
              'shrink-0 rounded-full px-2 py-0.5 text-[11px] font-semibold ' +
              (suspended ? 'bg-amber-500/15 text-amber-300' : 'bg-emerald-500/15 text-emerald-300')
            }
          >
            {incidentStatusLabel(incident)}
          </span>
        </div>
        <p className="tnum text-xs text-slate-300">
          {incident.incident_number}. {capital(formatDuration(hours))} {since}
        </p>
        {incident.incident_name && !incident.incident_name.includes(incident.incident_number) ? (
          <p className="text-xs text-slate-200">{incident.incident_name}</p>
        ) : null}
      {suspended && (
        <div role="status" className="mt-2 rounded-xl bg-amber-500/10 px-3 py-2 text-sm text-amber-100">
          <strong className="block">{SUSPENDED_NOTICE.title}</strong>
          {SUSPENDED_NOTICE.body}
        </div>
      )}

      <NotReaching incidentId={incident.id} />
      <NotAccepted kind="incidents" />
      </section>

      <div className="space-y-3" onClickCapture={settled}>
        {similar && <SimilarLine mine={incident.id} found={similar} open />}
        <SearchDetails key={incident.id} incident={incident} />
      </div>

      <Card>
      {/* Who else is on it, and where. The point of joining a search is that
          everyone can see everyone — so it is said on the card, not only
          drawn on a map the crew may not be looking at. */}
      {units.length > 0 && (
        <ul className="mt-2 space-y-1">
          {units.map((u) => {
            const nm = fix ? haversineNM(fix.lat, fix.lon, u.lat, u.lon) : null
            const deg = fix ? bearingDeg(fix.lat, fix.lon, u.lat, u.lon) : null
            return (
              <li
                key={u.id}
                className={
                  'flex items-center justify-between gap-2 rounded-lg px-2.5 py-1 text-xs ' +
                  (u.stale ? 'bg-white/5 text-slate-400' : 'bg-amber-500/10 text-amber-100')
                }
              >
                <span className="font-semibold">{u.name}</span>
                <span className="tnum">
                  {nm != null && deg != null
                    ? `${fmt.length(nm)} ${compassPoint(deg)}`
                    : '—'}
                  {u.speedKn != null && u.speedKn >= 0.5
                    ? ` · ${fmt.knots(u.speedKn)}`
                    : ''}
                  {u.stale ? ' · no signal' : ''}
                </span>
              </li>
            )
          })}
        </ul>
      )}

      <JoinAccess incident={incident} />

      {/* Left the start screen for this one ("Open that one"): what was answered there is kept. */}
      {started && (
        <Button className="mt-3 w-full" onClick={() => useStartDraft.getState().open()}>
          Continue the search you started
        </Button>
      )}

      {!closing ? (
        <div className="mt-3 grid grid-cols-2 gap-2">
          <Button
            variant="ghost"
            onClick={() => {
              const report = incidentHandoff({
                incident,
                records: sar.visible(),
                entries: entriesOf(useAnswers.getState(), incident.id).map(kept),
                lkp: picture.lkp,
                victims: peopleOf(useVictims.getState(), incident.id).map((p) => victimForHandoff(p, incident.id)),
              })
              const stamp = new Date().toISOString().slice(0, 16).replace(':', '')
              void saveFile(
                `navmate-handoff-${incident.incident_number}-${stamp}.json`,
                report,
                'application/json',
                'Saved on this phone. Nothing was sent: pass the file on yourself',
              )
            }}
          >
            Save handoff file
          </Button>
          {joined ? (
            <Button
              variant="ghost"
              disabled={leaving}
              onClick={async () => {
                setLeaving(true)
                try {
                  const left = online ? await sendBeforeLeaving() : null
                  if (!window.confirm(leaveQuestion(incident.incident_number, left))) return
                  const told = await incidents.leaveIncident(incident.id)
                  const now = useIncidents.getState().activeIncident(activeTeamId)
                  const next = now ? ` You are now on ${now.incident_number}.` : ''
                  toast(
                    told
                      ? `Left ${incident.incident_number}.${next}`
                      : `Left ${incident.incident_number}. Command does not know yet: this phone says so when there is a signal. Until then, tell them by radio.${next}`,
                    told ? 'success' : 'info',
                  )
                } finally {
                  setLeaving(false)
                }
              }}
            >
              {leaving ? 'Sending' : 'Leave search'}
            </Button>
          ) : (
            <Button variant="ghost" onClick={() => setClosing(true)}>
              Close incident
            </Button>
          )}
        </div>
      ) : (
        <CloseIncident incident={incident} onDone={() => setClosing(false)} />
      )}
      </Card>
    </>
  )
}

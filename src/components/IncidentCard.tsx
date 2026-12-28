import { useState } from 'react'
import { useFormat } from '@/hooks/useFormat'
import { useAlerts } from '@/store/useAlerts'
import { useJoinRequests } from '@/store/useJoinRequests'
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
import { useNow } from '@/hooks/useNow'
import { toast } from '@/store/useToast'
import { adoptLkp, adoptOwn, untaggedFor } from '@/lib/adopt'
import { download } from '@/lib/transfer'
import {
  canUpdateIncident,
  incidentTypeLabel,
  newIncidentNumber,
  incidentStatusLabel,
  CLOSE_OPTIONS,
  closePatch,
  incidentHandoff,
} from '@/lib/incident'
import { currentLkp } from '@/lib/searchDatum'
import { useSearchPicture } from '@/hooks/useSearchDatum'
import { Button, Card, Label } from '@/components/ui'
import { JoinIncidentButton } from '@/components/JoinIncident'
import { IncidentWizard } from '@/components/IncidentWizard'
import { NotAccepted } from '@/components/NotAccepted'
import { NotReaching } from '@/components/NotReaching'
import { SearchEnded } from '@/components/SearchEnded'
import { initialAnswers } from '@/lib/wizard/answers'
import { wizardRowsFromAnswers, type Answers } from '@/lib/wizard/rows'
import { peopleOf, useVictims } from '@/store/useVictims'
import { draftOf, victimIsEmpty, victimRow } from '@/lib/victim'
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

  /*
   * The new-incident wizard's answers — the same questions as command's
   * wizard in RescueGPS. Held here, not in the sheet, so a stray tap that
   * closes the sheet keeps everything typed so far.
   */
  const [draft, setDraft] = useState<Answers>(initialAnswers)
  const [wizardOpen, setWizardOpen] = useState(false)
  const [opening, setOpening] = useState(false)
  const [closing, setClosing] = useState(false)
  const [leaving, setLeaving] = useState(false)
  const [closeAs, setCloseAs] = useState(CLOSE_OPTIONS[0].value)

  async function open() {
    setOpening(true)
    try {
      const id =
        typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
          ? crypto.randomUUID()
          : undefined
      const number = newIncidentNumber(new Date(), id)
      // The rows command's own wizard would write for these answers.
      const rows = wizardRowsFromAnswers(draft, { incidentNumber: number, clientId: id ?? null })
      const created = await incidents.openIncident({
        id,
        incident_number: number,
        incident_type: String(rows.incident.incident_type),
        incident_name: String(rows.incident.incident_name ?? ''),
        team_id: activeTeamId,
        wizard_row: rows.incident,
      })
      if (!created) {
        toast('Could not open the incident', 'error')
        return
      }

      // What was logged before the incident existed (lib/adopt). Teammates'
      // phones put theirs on it themselves; the position counts at once.
      const orphans = untaggedFor(created, sar.visible())
      const attached = await adoptOwn(created)
      const lkp = currentLkp(orphans)
      const patch = lkp && (await adoptLkp(created, lkp))
      if (patch) await incidents.updateIncident(created.id, patch)

      if (rows.victims.length > 0) {
        await useVictims.getState().add(created.id, rows.victims, true)
      }

      const password = String(draft.incidentPassword ?? '').trim()
      let passwordNote = ''
      if (password) {
        const r = await useJoinRequests.getState().setPassword(created.id, password)
        if (r === 'waiting') passwordNote = '. The join password is set once there is signal'
        if (r === 'not_allowed') passwordNote = '. The join password was refused: set it below'
      }

      setDraft(initialAnswers())
      setWizardOpen(false)
      toast(
        `${created.incident_number} opened` +
          (attached > 0 ? `, ${attached} record${attached === 1 ? '' : 's'} attached` : '') +
          (online ? '' : ', sent when there is signal') +
          passwordNote,
        'success',
      )
    } finally {
      setOpening(false)
    }
  }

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
          <p className="mb-2 text-xs text-slate-400">
            Open an incident and everything the team logs — LKP, conditions,
            markers, clues — belongs to this search, ready to hand to command.
          </p>
          <Button variant="primary" className="w-full" onClick={() => setWizardOpen(true)}>
            {draft.incidentType ? 'Continue new search incident' : 'Start New Search Incident'}
          </Button>
          <p className="mt-1 text-[11px] text-slate-400">
            The same questions as command's wizard. Answer what you know; command
            completes the rest.
          </p>
          {wizardOpen && (
            <IncidentWizard
              answers={draft}
              onChange={setDraft}
              onSubmit={() => void open()}
              onDismiss={() => setWizardOpen(false)}
              onDiscard={() => {
                setDraft(initialAnswers())
                setWizardOpen(false)
              }}
              busy={opening}
            />
          )}
          {/* The other way onto a search: one that is already running. A second
              boat, or a unit arriving late, should not have to start a second
              container for the same search. */}
          <JoinIncidentButton />
        </Card>
      </>
    )
  }

  const started = incident.incident_time ?? incident.lkp_time ?? incident.created_at
  const hours = Math.max(0, (now.getTime() - new Date(started).getTime()) / 3_600_000)
  const suspended = incident.status === 'suspended'

  return (
    <Card>
      <div className="flex items-start justify-between gap-2">
        <Label>Search incident</Label>
        <span
          className={
            'mb-1.5 rounded-full px-2 py-0.5 text-[11px] font-semibold ' +
            (suspended
              ? 'bg-amber-500/15 text-amber-300'
              : 'bg-emerald-500/15 text-emerald-300')
          }
        >
          {incidentStatusLabel(incident)}
        </span>
      </div>

      <NotAccepted kind="incidents" />

      <div className="text-sm">
        <div className="font-semibold text-slate-50">
          {incident.incident_number}
          {incident.incident_name ? ` — ${incident.incident_name}` : ''}
        </div>
        <div className="text-xs text-slate-300">
          {incidentTypeLabel(incident.incident_type)} · running{' '}
          {formatDuration(hours)}
          {incidents.pendingCount() > 0 && !online ? ' · offline, will sync' : ''}
        </div>
      </div>

      <NotReaching incidentId={incident.id} />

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

      {!closing ? (
        <div className="mt-3 grid grid-cols-2 gap-2">
          <Button
            variant="ghost"
            onClick={() => {
              const report = incidentHandoff({
                incident,
                records: sar.visible(),
                lkp: picture.lkp,
                victims: peopleOf(useVictims.getState(), incident.id)
                  .map(draftOf)
                  .filter((v) => !victimIsEmpty(v))
                  .map((v) => victimRow(v, incident.id)),
              })
              const stamp = new Date().toISOString().slice(0, 16).replace(':', '')
              download(
                `navmate-handoff-${incident.incident_number}-${stamp}.json`,
                report,
                'application/json',
              )
              toast(
                'Handoff exported — RescueGPS table shapes, ready for command',
                'success',
              )
            }}
          >
            Handoff to command
          </Button>
          {joined ? (
            <Button
              variant="ghost"
              disabled={leaving}
              onClick={async () => {
                setLeaving(true)
                try {
                  const left = online ? await sendBeforeLeaving() : null
                  if (left && !window.confirm(`Not sent yet: ${left}. Once you leave, command may refuse what has not been sent. Leave anyway?`)) return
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
              Close incident…
            </Button>
          )}
        </div>
      ) : (
        <div className="mt-3 space-y-2">
          <select
            value={closeAs}
            onChange={(e) => setCloseAs(e.target.value as typeof closeAs)}
            className="min-h-11 w-full rounded-xl border border-white/10 bg-navy-950/60 px-3 text-slate-100 focus:border-sky-400/60 focus:outline-none"
            aria-label="Close incident as"
          >
            {CLOSE_OPTIONS.map((s) => (
              <option key={s.value} value={s.value}>
                {s.label}
              </option>
            ))}
          </select>
          <div className="grid grid-cols-2 gap-2">
            <Button variant="ghost" onClick={() => setClosing(false)}>
              Keep searching
            </Button>
            <Button
              variant="primary"
              onClick={async () => {
                // Not news to the crew that did it.
                useAlerts.getState().tell([], { [`own-close:${incident.id}`]: '1' })
                await incidents.closeIncident(incident.id, closeAs)
                setClosing(false)
                // Says what was written — "Closed · Found alive", or
                // "Cancelled" — in the words the command side will show.
                toast(
                  `${incident.incident_number} — ${incidentStatusLabel({
                    status: 'active',
                    outcome: null,
                    ...closePatch(closeAs),
                  })}`,
                  'success',
                )
              }}
            >
              Close
            </Button>
          </div>
        </div>
      )}
    </Card>
  )
}

import { useMemo, useState } from 'react'
import { useAssignments, type TakeResult } from '@/store/useAssignments'
import { useOnline } from '@/hooks/useOnline'
import { useFieldIdentity, useIncidentAssignments } from '@/hooks/useIncidentFeeds'
import { toast, type ToastTone } from '@/store/useToast'
import {
  ASSIGNMENT_STATUS_LABEL,
  FIELD_STATUS_STEPS,
  assignmentLabel,
  canMoveTo,
  isFinished,
  isForAnyCrew,
  isMine,
  parsePolygon,
  sortAssignments,
} from '@/lib/command'
import { readOrders } from '@/lib/taskOrders'
import { TaskNotes, TaskTrack } from '@/components/TaskTrack'
import { SearchReportButtons } from '@/components/SearchReportForm'
import { useFormat } from '@/hooks/useFormat'
import { NotAccepted } from '@/components/NotAccepted'
import { Button, Card, Label } from '@/components/ui'

const TAKE_SAYS: Record<TakeResult, [string, ToastTone]> = {
  yours: ['The task is yours. Press En route when you go.', 'success'],
  taken: ['Another crew has it, or command has taken it back.', 'warn'],
  not_on: ['Command does not have you on this search, so you cannot take it. Join it first.', 'error'],
  offline: ['No signal. Another crew may take it too, so tell command by radio that you take it.', 'warn'],
  not_ready: ['Not set up at command yet. Tell them by radio that you take it.', 'warn'],
  error: ['Command did not answer. Try again, or tell them by radio.', 'error'],
}

/**
 * The search segments command has assigned on this incident (N5).
 *
 * This crew's own come first, with the field's say in them: En route,
 * Searching, Complete, and how the search ended (nothing found, or found). Everyone else's
 * are listed dimmed below, because knowing which water another boat has is
 * how two boats avoid searching the same water. The segments themselves, and
 * the tracks command worked out for them, are drawn on the maps; this crew can
 * go to theirs and steer it (`TaskTrack`).
 */
export function AssignmentsCard() {
  const { incidentId, userId, unitId } = useFieldIdentity()
  const all = useIncidentAssignments(incidentId)
  const pending = useAssignments((s) => s.pending.length)
  const setStatus = useAssignments((s) => s.setStatus)
  const take = useAssignments((s) => s.take)
  const [taking, setTaking] = useState<string | null>(null)
  const online = useOnline()
  const fmt = useFormat()

  const list = useMemo(() => sortAssignments(all, userId, unitId), [all, userId, unitId])
  if (!incidentId || list.length === 0) return null

  return (
    <Card>
      <Label>Search assignments</Label>
      {pending > 0 && (
        <p className="mb-2 text-xs text-sky-300">
          {pending} status change{pending === 1 ? '' : 's'} waiting to send
          {online ? '' : ' — offline'}.
        </p>
      )}
      <NotAccepted kind="assignment updates" />
      <ul className="space-y-2">
        {list.map((a) => {
          const mine = isMine(a, userId, unitId)
          const open = !mine && isForAnyCrew(a)
          const drawable =
            parsePolygon(a.segment_geom) !== null || readOrders(a.instructions).track !== null
          return (
            <li
              key={a.id}
              className={
                'rounded-xl border px-3 py-2 text-sm ' +
                (mine
                  ? 'border-sky-400/40 bg-sky-500/5'
                  : open
                    ? 'border-amber-300/50 bg-amber-500/5'
                    : 'border-white/10 opacity-60')
              }
            >
              <div className="flex items-start justify-between gap-2">
                <span className="font-semibold text-slate-100">{assignmentLabel(a, fmt)}</span>
                <span
                  className={
                    'shrink-0 rounded-full px-2 py-0.5 text-[11px] font-semibold ' +
                    (a.priority === 'urgent' || a.priority === 'high'
                      ? 'bg-red-500/15 text-red-300'
                      : 'bg-white/10 text-slate-300')
                  }
                >
                  {a.priority}
                </span>
              </div>
              <div className="text-xs text-slate-400">
                {mine ? 'Yours' : open ? 'For any crew' : 'Another unit'} · {ASSIGNMENT_STATUS_LABEL[a.status]}
                {drawable ? '' : ' · nothing to draw on the map'}
              </div>
              <TaskNotes task={a} />
              {open && (
                <Button
                  variant="primary"
                  className="mt-2 w-full"
                  disabled={taking !== null}
                  onClick={async () => {
                    setTaking(a.id)
                    try {
                      const [text, tone] = TAKE_SAYS[await take(a)]
                      toast(text, tone)
                    } finally {
                      setTaking(null)
                    }
                  }}
                >
                  {taking === a.id ? 'Asking command' : 'Take this task'}
                </Button>
              )}
              {mine && !isFinished(a.status) && <TaskTrack task={a} />}
              {mine && !isFinished(a.status) && (
                <div className="mt-2 grid grid-cols-3 gap-2">
                  {FIELD_STATUS_STEPS.map((step) => (
                    <Button
                      key={step.value}
                      variant={a.status === step.value ? 'primary' : 'default'}
                      className="px-2 text-xs"
                      disabled={!canMoveTo(a.status, step.value)}
                      onClick={async () => {
                        const ok = await setStatus(a, step.value)
                        if (ok) {
                          toast(
                            `${step.label}${online ? '' : ' — offline, will send'}`,
                            'success',
                          )
                        }
                      }}
                    >
                      {step.label}
                    </Button>
                  ))}
                </div>
              )}
              {mine && !isFinished(a.status) && <SearchReportButtons task={a} />}
            </li>
          )
        })}
      </ul>
    </Card>
  )
}

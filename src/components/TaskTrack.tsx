import { ChevronRight } from 'lucide-react'
import { Button, Card, Label } from '@/components/ui'
import { SatelliteMap } from '@/components/SatelliteMap'
import { SearchSteps } from '@/components/SearchSteps'
import { SteerCard } from '@/components/SteerCard'
import { useFormat } from '@/hooks/useFormat'
import { useFieldIdentity, useIncidentAssignments } from '@/hooks/useIncidentFeeds'
import { useIncidentOverlay } from '@/hooks/useIncidentOverlay'
import { useIncidentUnits } from '@/hooks/useIncidentUnits'
import { useLiveFix } from '@/hooks/useLiveFix'
import { navigateTo } from '@/store/navigateTo'
import { goTo, useSection } from '@/store/useSection'
import { useTracker } from '@/store/useTracker'
import { runState, steerable, useTaskSteer, type RunState } from '@/store/useTaskSteer'
import { toast } from '@/store/useToast'
import { formatBearing } from '@/lib/geo'
import { readOrders, TRACK_UNREADABLE } from '@/lib/taskOrders'
import { runTo, taskPlace, taskPlan } from '@/lib/taskTrack'
import type { FieldAssignment } from '@/lib/command'

/** What command wrote on a task: the words, never the block the track travels in. */
export function TaskNotes({ task }: { task: FieldAssignment }) {
  const orders = readOrders(task.instructions)
  return (
    <>
      {orders.notes && (
        <p className="mt-1 text-xs whitespace-pre-wrap text-slate-300">{orders.notes}</p>
      )}
      {orders.unreadable && (
        <p className="mt-1 text-xs font-semibold text-amber-300">{TRACK_UNREADABLE}</p>
      )}
    </>
  )
}

/** For a task of this crew: how far it is, the way there, and its legs to steer. */
export function TaskTrack({ task }: { task: FieldAssignment }) {
  const fmt = useFormat()
  const fix = useTracker((s) => s.fix)
  const steering = useTaskSteer((s) => s.run?.taskId === task.id)
  const plan = taskPlan(task)
  const place = taskPlace(task, fix)
  if (!place) return null
  const run = fix ? runTo(fix, place) : null

  return (
    <div className="mt-2">
      <p className="tnum text-xs text-slate-300">
        {plan ? `${plan.legs.length} legs, ${fmt.length(plan.totalNM)}. ` : ''}
        {place.what === 'start' ? 'Start point' : 'Nearest corner'}
        {run ? ` ${fmt.length(run.nm)} at ${formatBearing(run.deg)}.` : ': no GPS position yet, so no distance.'}
      </p>
      {plan?.from === 'phone' && (
        <p className="text-xs text-amber-300">
          Command sent the area, not the legs. This app laid them inside it.
        </p>
      )}
      <div className="mt-2 grid grid-cols-2 gap-2">
        <Button
          onClick={async () => {
            const label = task.title?.trim() || 'your task'
            const ok = await navigateTo({
              lat: place.lat,
              lon: place.lon,
              label: place.what === 'start' ? `Start of ${label}` : label,
            })
            if (ok) goTo('chart')
          }}
        >
          Take me there
        </Button>
        {plan && (
          <Button
            variant="primary"
            onClick={() => {
              if (!steering && !useTaskSteer.getState().start(task)) return
              if (!useTracker.getState().watching) useTracker.getState().start()
              goTo('search')
            }}
          >
            {steering ? 'Back to steering' : 'Steer this pattern'}
          </Button>
        )}
      </div>
    </div>
  )
}

const NOT_THE_SAME: Record<Exclude<RunState, 'same'>, string> = {
  changed: 'Command has changed this task. You are still on the old track.',
  gone: 'Command has taken this task back. Ask before you go on.',
  given: 'Command has given this task to another unit. Ask before you go on.',
  left: 'You are not on this search any more. Ask command before you go on.',
}

/** The Search pattern step while a task's track is being steered. */
export function TaskSteerScreen() {
  const run = useTaskSteer((s) => s.run)
  const setTarget = useTaskSteer((s) => s.setTarget)
  const fix = useTracker((s) => s.fix)
  const trail = useTracker((s) => s.trail)
  const units = useIncidentUnits()
  const picture = useIncidentOverlay()
  const crew = useFieldIdentity()
  const tasks = useIncidentAssignments(crew.incidentId)
  if (!run) return null

  const state = runState(run, tasks, crew)
  const task = tasks.find((t) => t.id === run.taskId)
  return (
    <div className="space-y-3">
      <SearchSteps current="search" />
      <Card>
        <Label>Task from command</Label>
        <h2 className="text-lg font-semibold text-slate-50">{run.title}</h2>
        {run.from === 'phone' && (
          <p className="text-xs text-amber-300">
            Command sent the area, not the legs. This app laid them inside it.
          </p>
        )}
        {state !== 'same' && (
          <div role="alert" className="mt-2 rounded-xl border border-amber-400/50 bg-amber-500/15 px-3 py-2 text-sm text-amber-100">
            {NOT_THE_SAME[state]}
            {state === 'changed' && task && taskPlan(task) && (
              <Button className="mt-2 w-full" onClick={() => useTaskSteer.getState().start(task)}>
                Steer the new track
              </Button>
            )}
          </div>
        )}
        <div className="mt-2 grid grid-cols-2 gap-2">
          <Button onClick={() => goTo('incident')}>Orders</Button>
          <Button
            onClick={() => {
              setTarget(null)
              toast(state === 'same' || state === 'changed' ? 'Stopped steering. The task is still yours.' : 'Stopped steering.', 'info')
            }}
          >
            Stop steering
          </Button>
        </div>
      </Card>
      <SteerCard
        plan={steerable(run)}
        targetIdx={run.target}
        setTargetIdx={setTarget}
        fix={fix}
        lastLabel="Last point. Then tell command how the search went, under Orders."
      />
      <Card>
        <Label>Map</Label>
        <SatelliteMap trail={trail} fix={fix} route={run.points} units={units} incident={picture} height={300} />
      </Card>
    </div>
  )
}

/** The same steering in one line, on the other screens. */
export function TaskSteerBanner() {
  const fmt = useFormat()
  const tab = useSection((s) => s.tab)
  const run = useTaskSteer((s) => s.run)
  const { fix, lost } = useLiveFix()
  if (!run || tab === 'search') return null
  const to = fix ? runTo(fix, run.points[run.target]) : null
  return (
    <button
      type="button"
      onClick={() => goTo('search')}
      className="mx-auto mt-1.5 mb-3 flex min-h-11 w-[calc(100%-1.5rem)] max-w-3xl items-center justify-between gap-2 rounded-xl border border-sky-400/40 bg-sky-500/10 px-3 py-1.5 text-left text-slate-50"
    >
      <span className="min-w-0">
        <span className="block truncate text-xs">{run.title}</span>
        <span className="tnum block text-sm font-semibold">
          {run.target === 0 ? 'Start point' : `Point ${run.target} of ${run.points.length - 1}`}
          {lost ? ' · GPS signal lost' : to ? ` · ${formatBearing(to.deg)} · ${fmt.length(to.nm)}` : ' · no GPS position'}
        </span>
      </span>
      <ChevronRight className="size-5 shrink-0 opacity-70" aria-hidden />
    </button>
  )
}

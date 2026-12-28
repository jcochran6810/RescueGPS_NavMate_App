import { create } from 'zustand'
import { createJSONStorage, persist } from 'zustand/middleware'
import { assignmentLabel, type FieldAssignment } from '@/lib/command'
import { buildLegs, type LatLon } from '@/lib/search'
import { shouldAdvance, type SteerFix, type SteerablePlan } from '@/lib/steer'
import { taskPlan, type TaskPlan } from '@/lib/taskTrack'

/**
 * Steering the search track of a task from command, leg by leg.
 *
 * Kept outside the screen that shows it, and on the phone: the crew looks at
 * the chart, answers a message or restarts the app, and the point they were
 * on is still the one they are steering to. The points are the ones that were
 * there when the crew pressed Steer. If command changes the track they are
 * told and choose; the line under a boat never moves by itself.
 */
export interface TaskRun {
  taskId: string
  incidentId: string
  title: string
  points: LatLon[]
  from: TaskPlan['from']
  /** The point being steered to: 0 is the start of the track. */
  target: number
}

interface TaskSteerState {
  run: TaskRun | null
  /** False when the task has no legs to steer. */
  start: (task: FieldAssignment) => boolean
  setTarget: (i: number | null) => void
  onFix: (fix: SteerFix, arrivalFt: number) => void
}

export const useTaskSteer = create<TaskSteerState>()(
  persist(
    (set, get) => ({
      run: null,

      start: (task) => {
        const plan = taskPlan(task)
        if (!plan) return false
        set({
          run: {
            taskId: task.id,
            incidentId: task.incident_id,
            title: task.title?.trim() || assignmentLabel(task),
            points: plan.points,
            from: plan.from,
            target: 0,
          },
        })
        return true
      },

      setTarget: (i) => {
        const run = get().run
        if (!run) return
        set({ run: i === null ? null : { ...run, target: Math.max(0, Math.min(i, run.points.length - 1)) } })
      },

      onFix: (fix, arrivalFt) => {
        const run = get().run
        if (run && shouldAdvance(steerable(run), run.target, fix, arrivalFt)) {
          set({ run: { ...run, target: run.target + 1 } })
        }
      },
    }),
    { name: 'navmate.tasksteer.v1', storage: createJSONStorage(() => localStorage) },
  ),
)

export function steerable(run: TaskRun): SteerablePlan {
  return { points: run.points, legs: buildLegs(run.points, () => true).legs }
}

export type RunState = 'same' | 'changed' | 'gone'

/** Is the task still the one being steered? */
export function runState(run: TaskRun, tasks: FieldAssignment[]): RunState {
  const task = tasks.find((t) => t.id === run.taskId)
  if (!task || task.status === 'cancelled') return 'gone'
  const now = taskPlan(task)?.points
  return now && JSON.stringify(now) === JSON.stringify(run.points) ? 'same' : 'changed'
}

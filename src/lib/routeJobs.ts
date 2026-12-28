import { chartForHeight } from './overhead'
import { chartIndexesOf, type ChartIndex } from './routeGeometry'
import { planAlternatives, planRoute, type ChartFeatures, type RoutePlan, type RouteRequest } from './routing'

/**
 * The far side of `routePlanner`: one planning job at a time, on a copy of
 * the chart it was sent once. It runs in a worker (`workers/route.worker.ts`);
 * kept apart from it so a test can run the same code.
 */

/** A request without its chart, which is several megabytes and goes over once. */
export type Ask = Omit<RouteRequest, 'features'>

export type RouteJob = { kind: 'plan'; ask: Ask } | { kind: 'alternatives'; ask: Ask; main: RoutePlan }

export interface JobMessage {
  id: number
  /** Which chart to plan on, and the chart itself the first time it is used. */
  chart: number
  features?: ChartFeatures
  /** The charts still wanted: any other is let go. */
  keep: number[]
  job: RouteJob
}

export type JobAnswer =
  /** Sent once, when the worker's code has loaded. */
  | { ready: true }
  /** With any index of the chart built for it, for the checks made on every fix. */
  | { id: number; result: unknown; indexes: ChartIndex[] }
  | { id: number; error: string }

export function runJob(job: RouteJob, features: ChartFeatures) {
  const req = { ...job.ask, features }
  return job.kind === 'plan' ? planRoute(req) : planAlternatives(req, job.main)
}

/**
 * Handles the jobs sent to it. The charts are kept by the same object from
 * one job to the next, because the index over each is cached by that object
 * (`chartIndexFor`): a re-route on the chart the passage was planned on pays
 * for neither the copy nor the index again.
 */
export function routeJobs(answer: (a: JobAnswer) => void): (m: JobMessage) => void {
  const charts = new Map<number, ChartFeatures>()
  const given = new WeakSet<ChartIndex>()
  return ({ id, chart, features, keep, job }) => {
    if (features) charts.set(chart, features)
    for (const held of [...charts.keys()]) if (!keep.includes(held)) charts.delete(held)
    try {
      const on = charts.get(chart)
      if (!on) throw new Error('The chart for this route was not there.')
      const result = runJob(job, on)
      const indexes = chartIndexesOf(chartForHeight(on, job.ask.heightM)).filter((ix) => !given.has(ix))
      indexes.forEach((ix) => given.add(ix))
      answer({ id, result, indexes })
    } catch (e) {
      answer({ id, error: e instanceof Error ? e.message : String(e) })
    }
  }
}

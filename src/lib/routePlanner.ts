import { chartForHeight } from './overhead'
import { adoptChartIndex } from './routeGeometry'
import { runJob, type JobAnswer, type JobMessage, type RouteJob } from './routeJobs'
import type { Alternatives, ChartFeatures, RoutePlan, RouteRequest } from './routing'

/**
 * Route planning, off the thread that draws the screen.
 *
 * A plan takes seconds on a phone, and a re-route is made just when the boat
 * has left its line: planned on the screen's own thread, the map, the
 * steering card and the GPS fixes all stood still until it was done. It runs
 * in a worker instead, and the screen goes on steering the old route.
 *
 * - **One job at a time, the newest first.** A job still running when another
 *   is asked for is stopped: a re-route never waits for the shorter ways of
 *   the route it replaces. The stopped one rejects with `Superseded`.
 * - **The chart goes over once.** Copying it costs more than anything else
 *   sent. The worker keeps the last two, as the screen's thread does.
 * - **It always comes back.** Where there are no workers, or the worker's code
 *   cannot be loaded or dies, the same code runs here, as it used to. One that
 *   goes quiet (a phone short of memory can end it without a word) is given up
 *   on, and says so, rather than leaving "Re-routing" up for good.
 *
 * The live checks on every fix stay on the screen's thread: they are a lookup,
 * and must not wait for a plan. The index they look in comes back with the
 * route, because building it here stopped the screen for longer than anything
 * else that was left, and copying it is nothing.
 */

export class Superseded extends Error {
  constructor() {
    super('A newer route was asked for.')
  }
}

/** The worker's code loads in well under a second. Past this it is not coming. */
export const WORKER_START_MS = 10_000
/** Ten times the longest passage timed on a laptop, and more: past this it has gone quiet. */
export const JOB_MAX_MS = 90_000
export const TOO_LONG = 'Working out the route took too long. Try again.'
/** After this many failures the rest of the visit is planned here. */
const MAX_FAILURES = 2
/** Charts the worker holds: the one planned on, and the one before it. */
const CHARTS_KEPT = 2

/** What is used of a `Worker`; a test hands in its own. */
export interface WorkerLike {
  postMessage: (m: JobMessage) => void
  terminate: () => void
  onmessage: ((e: MessageEvent) => void) | null
  onerror: ((e: ErrorEvent) => void) | null
  onmessageerror: ((e: MessageEvent) => void) | null
}

interface Running {
  id: number
  resolve: (r: unknown) => void
  reject: (e: Error) => void
  /** The chart as this boat reads it, which the index is of. */
  chart: () => ChartFeatures
  /** The same job on this thread. */
  here: () => unknown
  limit: ReturnType<typeof setTimeout>
}

export function createRoutePlanner(spawn: (() => WorkerLike) | null) {
  let worker: WorkerLike | null = null
  let starting: ReturnType<typeof setTimeout> | null = null
  let running: Running | null = null
  let failures = 0
  let jobs = 0
  let charts = 0
  const chartIds = new WeakMap<ChartFeatures, number>()
  /** The charts the worker has, newest last. */
  let held: number[] = []

  /** The job in hand, which is no longer: it has been answered, or never will be. */
  function finish(): Running | null {
    const job = running
    running = null
    if (job) clearTimeout(job.limit)
    return job
  }

  function started() {
    if (starting !== null) clearTimeout(starting)
    starting = null
  }

  function stop() {
    started()
    worker?.terminate()
    worker = null
    held = []
  }

  /** No answer is coming from it: give one from here. */
  function failed() {
    failures++
    stop()
    const job = finish()
    if (!job) return
    try {
      job.resolve(job.here())
    } catch (e) {
      job.reject(e instanceof Error ? e : new Error(String(e)))
    }
  }

  function start(): WorkerLike {
    const w = spawn!()
    w.onmessage = (e) => {
      if (w !== worker) return
      const a = e.data as JobAnswer
      started()
      if ('ready' in a || a.id !== running?.id) return
      const job = finish()!
      if ('error' in a) job.reject(new Error(a.error))
      else {
        // Oldest first, so the newest ends up the first looked in.
        for (const ix of [...a.indexes].reverse()) adoptChartIndex(job.chart(), ix)
        job.resolve(a.result)
      }
    }
    const dead = () => {
      if (w === worker) failed()
    }
    w.onerror = dead
    w.onmessageerror = dead
    starting = setTimeout(dead, WORKER_START_MS)
    return w
  }

  async function run(job: RouteJob, features: ChartFeatures): Promise<unknown> {
    const here = () => runJob(job, features)
    if (!spawn || failures >= MAX_FAILURES) return here()
    const old = finish()
    if (old) {
      stop()
      old.reject(new Superseded())
    }
    return new Promise((resolve, reject) => {
      const id = ++jobs
      const limit = setTimeout(() => {
        failures++
        stop()
        finish()
        reject(new Error(TOO_LONG))
      }, JOB_MAX_MS)
      running = { id, resolve, reject, chart: () => chartForHeight(features, job.ask.heightM), here, limit }
      try {
        worker ??= start()
        let chart = chartIds.get(features)
        if (chart === undefined) chartIds.set(features, (chart = ++charts))
        const known = held.includes(chart)
        held = [...held.filter((c) => c !== chart), chart].slice(-CHARTS_KEPT)
        worker.postMessage({ id, chart, ...(known ? {} : { features }), keep: held, job })
      } catch {
        failed()
      }
    })
  }

  const split = ({ features, ...ask }: RouteRequest) => ({ features, ask })

  return {
    /** `planRoute`, off this thread. */
    findRoute(req: RouteRequest): Promise<RoutePlan> {
      const { features, ask } = split(req)
      return run({ kind: 'plan', ask }, features) as Promise<RoutePlan>
    },
    /** `planAlternatives`, off this thread. */
    findAlternatives(req: RouteRequest, main: RoutePlan): Promise<Alternatives> {
      const { features, ask } = split(req)
      return run({ kind: 'alternatives', ask, main }, features) as Promise<Alternatives>
    },
  }
}

export const { findRoute, findAlternatives } = createRoutePlanner(
  typeof Worker === 'undefined'
    ? null
    : () => new Worker(new URL('../workers/route.worker.ts', import.meta.url), { type: 'module' }),
)

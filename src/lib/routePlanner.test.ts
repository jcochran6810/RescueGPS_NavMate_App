import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { loadGalveston } from './__fixtures__/galveston'
import { routeJobs, type JobMessage } from './routeJobs'
import {
  createRoutePlanner,
  JOB_MAX_MS,
  Superseded,
  TOO_LONG,
  WORKER_START_MS,
  type WorkerLike,
} from './routePlanner'
import { chartForHeight, type OverheadSpan } from './overhead'
import { chartIndexesOf, chartIndexFor, stateAt, toXY } from './routeGeometry'
import { liveChartNear, planAlternatives, planRoute, type RouteRequest } from './routing'

/**
 * A worker standing in for the browser's: the same handler, everything copied
 * on the way in and out as `postMessage` copies it, and nothing answered until
 * the test lets it.
 */
class FakeWorker implements WorkerLike {
  onmessage: ((e: MessageEvent) => void) | null = null
  onerror: ((e: ErrorEvent) => void) | null = null
  onmessageerror: ((e: MessageEvent) => void) | null = null
  sent: JobMessage[] = []
  ended = false
  private todo: JobMessage[] = []
  private handle = routeJobs((a) => {
    const data = structuredClone(a)
    if (!this.ended) this.onmessage?.({ data } as MessageEvent)
  })

  postMessage(m: JobMessage) {
    const copy = structuredClone(m)
    this.sent.push(copy)
    this.todo.push(copy)
  }
  terminate() {
    this.ended = true
  }
  ready() {
    this.onmessage?.({ data: { ready: true } } as MessageEvent)
  }
  /** Do the work it has been sent. */
  work() {
    for (const m of this.todo.splice(0)) this.handle(m)
  }
}

const chart = loadGalveston()
const request = (over: Partial<RouteRequest> = {}): RouteRequest => ({
  from: { lat: 29.307225, lon: -94.815598 },
  to: { lat: 29.314216, lon: -94.785633 },
  safeDepthM: 1.2,
  clearanceM: 15,
  speedKn: 10,
  arrivalFt: 200,
  features: chart,
  ...over,
})

let workers: FakeWorker[]
const planner = () =>
  createRoutePlanner(() => {
    const w = new FakeWorker()
    workers.push(w)
    return w
  })

beforeEach(() => {
  workers = []
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
})
afterEach(() => vi.useRealTimers())

describe('planning in the worker', () => {
  it('gives the very route, and the very shorter ways, planned here', async () => {
    const p = planner()
    const asked = p.findRoute(request())
    workers[0].ready()
    workers[0].work()
    const plan = await asked
    expect(plan.source).toBe('charted')
    expect(plan).toEqual(planRoute(request()))

    const ways = p.findAlternatives(request(), plan)
    workers[0].work()
    expect(await ways).toEqual(planAlternatives(request(), plan))
  })

  it('does nothing on this thread until the answer comes', async () => {
    let got = false
    void planner().findRoute(request()).then(() => (got = true))
    for (let i = 0; i < 30; i++) await Promise.resolve()
    expect(got).toBe(false)
    expect(workers[0].sent).toHaveLength(1)
  })

  it('brings back the index the checks on every fix look in, so none is built here', async () => {
    // A bridge the boat goes under is read as closed to it or not, on a copy of
    // the chart: that copy's index is the one looked in.
    const low: OverheadSpan = {
      kind: 'bridge',
      clearanceM: 2,
      openM: null,
      opens: false,
      paths: [[[-94.83, 29.35], [-94.82, 29.35]]],
    }
    for (const features of [{ ...chart }, { ...chart, overhead: [low] }]) {
      const p = planner()
      const w = workers.length
      const ask = request({ features, heightM: 5 })
      const asked = p.findRoute(ask)
      workers[w].work()
      const plan = await asked
      const read = chartForHeight(features, 5)
      const [ix] = chartIndexesOf(read)
      expect(ix).toBeDefined()
      expect(liveChartNear(ask, plan.points[1], 5)).not.toBeNull()
      expect(chartIndexesOf(read)).toEqual([ix])
      expect(chartIndexesOf(read)[0]).toBe(ix)
      // It reads as one built here does.
      const own = chartIndexFor({ ...read }, ix.bounds)
      for (const at of plan.points) {
        const q = toXY(own.proj, at)
        expect(stateAt(ix, q.x, q.y)).toEqual(stateAt(own, q.x, q.y))
      }
      // And is not sent, and put in its place, a second time.
      void p.findAlternatives(ask, plan)
      workers[w].work()
      expect(chartIndexesOf(read)[0]).toBe(ix)
    }
  })

  it('sends a chart once, and lets go of all but the last two', async () => {
    const p = planner()
    const ask = async (features = chart) => {
      const asked = p.findRoute(request({ features }))
      workers[0].work()
      return asked
    }
    const [second, third] = [{ ...chart }, { ...chart }]
    await ask()
    await ask()
    await ask(second)
    await ask()
    expect(workers[0].sent.map((m) => m.features !== undefined)).toEqual([true, false, true, false])
    // The first was used after the second, so the second is the one dropped.
    await ask(third)
    await ask()
    expect((await ask(second)).source).toBe('charted')
    expect(workers[0].sent.slice(4).map((m) => m.features !== undefined)).toEqual([true, false, true])
    expect(workers).toHaveLength(1)
  })

  it('stops what it is doing for a newer request, and the old one says so', async () => {
    const p = planner()
    const old = p.findRoute(request())
    const newer = p.findRoute(request({ from: { lat: 29.3085, lon: -94.8156 } }))
    await expect(old).rejects.toBeInstanceOf(Superseded)
    expect(workers.map((w) => w.ended)).toEqual([true, false])
    // The new worker has no chart yet, so it is sent again.
    expect(workers[1].sent[0].features).toBeDefined()
    workers[0].work()
    workers[1].work()
    expect((await newer).points[0]).toEqual({ lat: 29.3085, lon: -94.8156 })
  })
})

describe('when there is no worker to be had', () => {
  const want = planRoute(request())

  it('plans here in a browser without them', async () => {
    expect(await createRoutePlanner(null).findRoute(request())).toEqual(want)
  })

  it('plans here when one cannot be made', async () => {
    const p = createRoutePlanner(() => {
      throw new Error('refused')
    })
    expect(await p.findRoute(request())).toEqual(want)
  })

  it('plans here when its code fails to load, and stops trying after the second time', async () => {
    const p = planner()
    for (let i = 0; i < 2; i++) {
      const asked = p.findRoute(request())
      workers[i].onerror?.({} as ErrorEvent)
      expect(await asked).toEqual(want)
      expect(workers[i].ended).toBe(true)
    }
    expect(await p.findRoute(request())).toEqual(want)
    expect(workers).toHaveLength(2)
  })

  it('plans here when its code never comes, but waits for a worker that is only slow', async () => {
    const p = planner()
    const never = p.findRoute(request())
    vi.advanceTimersByTime(WORKER_START_MS)
    expect(await never).toEqual(want)

    const slow = p.findRoute(request())
    workers[1].ready()
    vi.advanceTimersByTime(JOB_MAX_MS - 1)
    expect(workers[1].ended).toBe(false)
    workers[1].work()
    expect(await slow).toEqual(want)
  })

  it('gives up on one that has gone quiet, in words the crew can read', async () => {
    const p = planner()
    const asked = p.findRoute(request())
    workers[0].ready()
    vi.advanceTimersByTime(JOB_MAX_MS)
    await expect(asked).rejects.toThrow(TOO_LONG)
    expect(workers[0].ended).toBe(true)

    // An answered job leaves no such clock running.
    const next = p.findRoute(request())
    workers[1].work()
    await next
    expect(vi.getTimerCount()).toBe(0)
  })

  it('passes on a fault in the planning itself', async () => {
    const p = planner()
    const asked = p.findRoute(request({ from: null as unknown as RouteRequest['from'] }))
    workers[0].work()
    await expect(asked).rejects.toThrow()
    expect(workers).toHaveLength(1)
  })
})

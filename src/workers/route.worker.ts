import { routeJobs, type JobAnswer, type JobMessage } from '@/lib/routeJobs'

/** Route planning, off the screen's own thread (`lib/routePlanner`). */
const port = self as unknown as {
  postMessage: (a: JobAnswer) => void
  onmessage: ((e: MessageEvent<JobMessage>) => void) | null
}
const handle = routeJobs((a) => port.postMessage(a))
port.onmessage = (e) => handle(e.data)
port.postMessage({ ready: true })

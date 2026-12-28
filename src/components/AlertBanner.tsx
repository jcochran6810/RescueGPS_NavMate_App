import { BellRing, X } from 'lucide-react'
import { goTo } from '@/store/useSection'
import { useAlerts } from '@/store/useAlerts'

/** News from the search, above the bottom bar on every screen, until it is opened or put away. */
export function AlertBanner() {
  const list = useAlerts((s) => s.list)
  const dismiss = useAlerts((s) => s.dismiss)
  const first = list.find((a) => a.urgent) ?? list[0]
  if (!first) return null
  return (
    <div
      role="alert"
      className={
        'flex items-stretch border-y ' +
        (first.urgent ? 'border-amber-300 bg-amber-400 text-navy-950' : 'border-sky-400/50 bg-sky-900 text-white')
      }
    >
      <button
        type="button"
        onClick={() => {
          dismiss(first.id)
          goTo(first.section)
        }}
        // The Stamp button stands a little above the bar: keep the last line clear of it.
        className="flex min-h-14 min-w-0 flex-1 items-center gap-3 px-4 pt-2 pb-5 text-left"
      >
        <BellRing className="size-5 shrink-0" aria-hidden />
        <span className="min-w-0">
          <span className="block text-sm font-bold">{first.title}</span>
          {first.body && <span className="line-clamp-2 text-xs [overflow-wrap:anywhere]">{first.body}</span>}
          {list.length > 1 && <span className="block text-xs font-semibold">and {list.length - 1} more</span>}
        </span>
      </button>
      <button
        type="button"
        onClick={() => dismiss(first.id)}
        aria-label="Put this away"
        className="grid min-w-12 place-items-center"
      >
        <X className="size-5" aria-hidden />
      </button>
    </div>
  )
}

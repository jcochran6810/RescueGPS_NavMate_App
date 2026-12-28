import { useState } from 'react'
import { useUnsent } from '@/hooks/useUnsent'
import { discardRefused, retryRefused } from '@/lib/unsent'
import { Card, Label } from '@/components/ui'

const BUTTON = 'min-h-11 rounded-lg border px-3 text-xs font-semibold disabled:opacity-50 '

/**
 * Work the server refused: what it is, why, and the two things a crew can do.
 * `kind` shows one kind on the card it belongs to; without it, everything.
 */
export function NotAccepted({ kind }: { kind?: string }) {
  const { refused } = useUnsent()
  const [sending, setSending] = useState(false)
  const groups = refused.filter((g) => !kind || g.kind === kind)
  if (groups.length === 0) return null

  const send = async (only: string) => {
    setSending(true)
    try {
      await retryRefused(only)
    } finally {
      setSending(false)
    }
  }

  return (
    <div className="mb-2 space-y-2" role="status">
      {groups.map((g) => (
        <div key={g.kind} className="rounded-xl bg-red-500/10 px-3 py-2 text-sm text-red-200">
          <p className="font-semibold">Not accepted. Command does not have this:</p>
          <ul className="mt-1 max-h-40 space-y-0.5 overflow-y-auto">
            {g.items.map((it, i) => (
              <li key={i}>
                {it.what}
                <span className="block text-xs text-slate-300">{it.reason}</span>
              </li>
            ))}
          </ul>
          <div className="mt-2 flex gap-2">
            <button
              type="button"
              disabled={sending}
              onClick={() => void send(g.kind)}
              className={BUTTON + 'border-white/20 text-slate-100 hover:bg-white/5'}
            >
              {sending ? 'Sending...' : 'Send again'}
            </button>
            <button
              type="button"
              disabled={sending}
              onClick={() => {
                if (confirm('Delete this from the phone for good? Command will not get it.')) discardRefused(g.kind)
              }}
              className={BUTTON + 'border-red-400/30 text-red-200 hover:bg-red-500/10'}
            >
              Delete
            </button>
          </div>
        </div>
      ))}
    </div>
  )
}

/** Everything the server refused, on the Data screen. */
export function NotAcceptedCard() {
  const { refused } = useUnsent()
  if (refused.length === 0) return null
  return (
    <Card className="border-red-500/30">
      <Label>Not accepted</Label>
      <NotAccepted />
    </Card>
  )
}

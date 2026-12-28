import { useState } from 'react'
import { Button, Card, Input, Label } from '@/components/ui'
import { useAuth } from '@/store/useAuth'
import { useJoinRequests } from '@/store/useJoinRequests'
import { toast } from '@/store/useToast'
import type { Incident } from '@/lib/types'

const clock = (iso: string) => new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })

/** While command has not answered: what was asked, and a way to take it back. */
export function JoinWaiting() {
  const userId = useAuth((s) => s.user?.id ?? null)
  const all = useJoinRequests((s) => s.asked)
  const asked = all.filter((a) => a.userId === userId)
  if (asked.length === 0) return null
  return (
    <Card>
      <Label>Waiting for approval</Label>
      <ul className="space-y-2">
        {asked.map((a) => (
          <li key={a.incidentId} className="flex items-center justify-between gap-2 text-sm">
            <span className="text-slate-100">
              {a.number}
              <span className="block text-xs text-slate-400">Asked at {clock(a.at)}. You are told as soon as there is an answer.</span>
            </span>
            <Button
              className="shrink-0"
              onClick={async () => {
                const gone = await useJoinRequests.getState().withdraw(a.incidentId)
                toast(gone ? 'Request taken back' : 'Not waiting any more. Command may still see the request.', 'info')
              }}
            >
              Take back
            </Button>
          </li>
        ))}
      </ul>
    </Card>
  )
}

/** For the person in charge: who asks to join, and the word that lets a crew in without asking. */
export function JoinAccess({ incident }: { incident: Incident }) {
  const userId = useAuth((s) => s.user?.id ?? null)
  const incoming = useJoinRequests((s) => s.incoming)
  const waitingWord = useJoinRequests((s) => s.passwords[incident.id] !== undefined)
  const [busy, setBusy] = useState<string | null>(null)
  const [editing, setEditing] = useState(false)
  const [word, setWord] = useState('')
  const runs = !!userId && incident.current_ic_id === userId
  if (!runs && incident.created_by !== userId) return null
  const requests = incoming.filter((r) => r.incident_id === incident.id)

  return (
    <div className="mt-3 space-y-2">
      {runs && requests.length > 0 && (
        <div className="rounded-xl border border-amber-400/50 bg-amber-500/10 px-3 py-2">
          <Label>Asks to join</Label>
          <ul className="space-y-3">
            {requests.map((r) => (
              <li key={r.id}>
                <p className="text-sm font-semibold text-slate-50">
                  {r.name ?? 'No name given'}
                  <span className="ml-2 text-xs font-normal text-slate-300">at {clock(r.created_at)}</span>
                </p>
                <div className="mt-1 grid grid-cols-2 gap-2">
                  {([true, false] as const).map((yes) => (
                    <Button
                      key={String(yes)}
                      variant={yes ? 'primary' : 'default'}
                      disabled={busy === r.id}
                      onClick={async () => {
                        setBusy(r.id)
                        const ok = await useJoinRequests.getState().answer(r, yes)
                        setBusy(null)
                        const who = r.name ?? 'The crew'
                        toast(
                          ok ? (yes ? `${who} is on the search` : `${who} was told no`) : 'Not saved. Check the signal and the list.',
                          ok ? 'success' : 'error',
                        )
                      }}
                    >
                      {yes ? 'Let in' : 'Say no'}
                    </Button>
                  ))}
                </div>
              </li>
            ))}
          </ul>
        </div>
      )}

      {waitingWord && (
        <p className="text-xs text-amber-300">The join password is not set yet. It is sent as soon as there is signal.</p>
      )}
      {editing ? (
        <form
          onSubmit={async (e) => {
            e.preventDefault()
            const r = await useJoinRequests.getState().setPassword(incident.id, word.trim())
            setWord('')
            setEditing(false)
            toast(
              r === 'set'
                ? 'Join password set'
                : r === 'waiting'
                  ? 'Kept on this phone. It is set as soon as there is signal.'
                  : 'Refused. Only the person in charge can set it.',
              r === 'set' ? 'success' : r === 'waiting' ? 'info' : 'error',
            )
          }}
        >
          <Label>Join password</Label>
          <Input
            value={word}
            onChange={(e) => setWord(e.target.value)}
            placeholder="New password for this search"
            aria-label="New join password"
            autoComplete="off"
            maxLength={100}
          />
          <p className="mt-1 text-xs text-slate-400">
            Whoever knows it joins without asking. It replaces the one before.
          </p>
          <div className="mt-2 grid grid-cols-2 gap-2">
            <Button type="button" variant="ghost" onClick={() => setEditing(false)}>
              Back
            </Button>
            <Button variant="primary" type="submit" disabled={!word.trim()}>
              Set
            </Button>
          </div>
        </form>
      ) : (
        <Button variant="ghost" className="w-full" onClick={() => setEditing(true)}>
          Join password
        </Button>
      )}
    </div>
  )
}

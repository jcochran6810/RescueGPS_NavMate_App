import { useState } from 'react'
import { Button, Field, Label, Segmented } from '@/components/ui'
import { CoordInput } from '@/components/CoordInput'
import { Sheet } from '@/components/Sheet'
import { confirmFar } from '@/lib/positionCheck'
import { sayFixLoaded } from '@/lib/sayFix'
import { toLocalInput } from '@/lib/localTime'
import { VICTIM_STATUS, foundOf, readFound, type VictimRow } from '@/lib/victim'
import { toast } from '@/store/useToast'
import { useTracker } from '@/store/useTracker'

/**
 * One person found: what happened, when and where. Nothing is filled in but
 * the time, which is now. Where is the crew's to say, and may be not known.
 */
export function FoundSheet({
  person,
  name,
  onSave,
  onDismiss,
}: {
  person: VictimRow
  name: string
  onSave: (patch: Record<string, unknown>) => Promise<void>
  onDismiss: () => void
}) {
  const was = foundOf(person)
  const [status, setStatus] = useState(was ? String(person.status) : '')
  const [at, setAt] = useState(() => toLocalInput(was?.at ? new Date(was.at) : new Date()))
  const [known, setKnown] = useState<'yes' | 'no'>(was && !was.position ? 'no' : 'yes')
  const [where, setWhere] = useState(was?.position ?? { lat: NaN, lon: NaN })
  const [problem, setProblem] = useState('')
  const [busy, setBusy] = useState(false)

  async function useHere() {
    const fix = await useTracker.getState().once()
    if (!fix) return toast('No GPS position yet', 'error')
    setWhere({ lat: fix.lat, lon: fix.lon })
    sayFixLoaded(fix)
  }

  async function save() {
    const read = readFound({ status, at, where: known === 'yes' ? where : null }, Date.now())
    if ('problem' in read) return setProblem(read.problem)
    if (known === 'yes' && status !== 'missing' && !confirmFar(where, useTracker.getState().fix)) return
    setBusy(true)
    await onSave(read.patch)
    onDismiss()
  }

  return (
    <Sheet label={`${name}: found`} onDismiss={onDismiss}>
      <Label>{name}</Label>
      <div className="grid grid-cols-2 gap-2" role="group" aria-label="What happened">
        {VICTIM_STATUS.filter((s) => was || s.value !== 'missing').map((s) => (
          <Button
            key={s.value}
            variant={status === s.value ? 'primary' : 'default'}
            aria-pressed={status === s.value}
            className="px-2 text-xs"
            onClick={() => setStatus(s.value)}
          >
            {s.value === 'missing' ? 'Still missing' : s.label}
          </Button>
        ))}
      </div>
      {status !== 'missing' && (
        <div className="mt-3 space-y-3">
          <Field label="When (your local time)" type="datetime-local" value={at} onChange={(e) => setAt(e.target.value)} />
          <div>
            <Label>Where</Label>
            <Segmented
              label="Is the place known"
              className="[&>button]:min-h-11"
              value={known}
              onChange={setKnown}
              options={[
                { id: 'yes', label: 'Position' },
                { id: 'no', label: 'Not known' },
              ]}
            />
            {known === 'yes' && (
              <div className="mt-2">
                <CoordInput label="Found" value={where} onChange={setWhere} onUseFix={useHere} />
              </div>
            )}
          </div>
        </div>
      )}
      <p className="mt-3 text-xs text-slate-400">
        {status === 'located'
          ? 'Their survival clock keeps running until they are out of the water.'
          : status === 'missing'
            ? 'This takes back that they were found.'
            : 'Tell command by radio as well.'}
      </p>
      {problem && (
        <p role="alert" className="mt-2 text-sm text-red-300">
          {problem}
        </p>
      )}
      <div className="mt-3 grid grid-cols-2 gap-2">
        <Button variant="ghost" onClick={onDismiss}>
          Cancel
        </Button>
        <Button variant="primary" disabled={busy} onClick={() => void save()}>
          Save
        </Button>
      </div>
    </Sheet>
  )
}

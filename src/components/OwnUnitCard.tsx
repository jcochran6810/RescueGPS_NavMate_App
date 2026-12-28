import { useState } from 'react'
import { useFieldIdentity } from '@/hooks/useIncidentFeeds'
import { NotAccepted } from '@/components/NotAccepted'
import { Button, Card, Input, Label } from '@/components/ui'
import { readNumber } from '@/lib/typedNumber'
import { toast } from '@/store/useToast'
import {
  CREW_STATUSES,
  UNIT_STATUS_LABEL,
  UNIT_TYPE_LABEL,
  useOwnUnit,
  withPendingUnit,
  type UnitPatch,
} from '@/store/useOwnUnit'

/** This crew's unit as command has it, and the crew's own say in it. */
export function OwnUnitCard() {
  const { incidentId, unitId } = useFieldIdentity()
  const kept = useOwnUnit((s) => (incidentId ? s.units[incidentId] : undefined))
  const pending = useOwnUnit((s) => s.pending)
  const [hours, setHours] = useState<string | null>(null)
  if (!kept || kept.id !== unitId) return null
  const unit = withPendingUnit(kept, pending)
  const waiting = pending.some((op) => op.unitId === unit.id)

  const say = async (patch: UnitPatch, done: string) => {
    await useOwnUnit.getState().say(unit, patch)
    const still = useOwnUnit.getState().pending.some((op) => op.unitId === unit.id)
    toast(still ? `${done} Goes to command when it can.` : `${done} Command has it.`, 'success')
  }

  const known = unit.endurance_hrs === null || unit.endurance_hrs === undefined ? '' : String(Number(unit.endurance_hrs))
  const typed = hours ?? known
  const saveHours = async () => {
    const n = readNumber(typed)
    if (n !== null && !(n > 0 && n <= 2000)) {
      toast('Type the hours as a number, like 6 or 4.5', 'error')
      return
    }
    await say({ endurance_hrs: n }, n === null ? 'Hours cleared.' : `${n} h saved.`)
    setHours(null)
  }

  return (
    <Card>
      <Label>Your unit</Label>
      <p className="text-sm text-slate-100">
        {unit.name ?? unit.unit_id ?? 'Your unit'}
        <span className="text-slate-400"> · command has it as </span>
        <span className="font-semibold">{unit.status ? UNIT_STATUS_LABEL[unit.status] : 'status not known'}</span>
        {waiting ? <span className="text-xs text-sky-300"> (waiting to send)</span> : null}
      </p>
      <NotAccepted kind="unit updates" />
      <div className="mt-2 grid grid-cols-2 gap-2" role="group" aria-label="Status of your unit">
        {CREW_STATUSES.map((s) => (
          <button
            key={s}
            type="button"
            aria-pressed={unit.status === s}
            onClick={() => unit.status !== s && void say({ status: s }, `${UNIT_STATUS_LABEL[s]}.`)}
            className={`min-h-12 rounded-xl border px-3 text-sm font-semibold ${
              unit.status === s ? 'border-sky-400/60 bg-sky-500/20 text-sky-100' : 'border-white/15 text-slate-200 hover:bg-white/5'
            }`}
          >
            {UNIT_STATUS_LABEL[s]}
          </button>
        ))}
      </div>
      <label className="mt-3 block text-xs text-slate-300">
        Kind of unit
        <select
          value={unit.resource_type ?? ''}
          onChange={(e) => void say({ resource_type: e.target.value }, `${UNIT_TYPE_LABEL[e.target.value]}.`)}
          className="mt-1 min-h-11 w-full rounded-xl border border-white/10 bg-navy-950/60 px-3 text-base text-slate-100 focus:border-sky-400/60 focus:outline-none"
        >
          {!unit.resource_type && <option value="">Not said</option>}
          {Object.entries(UNIT_TYPE_LABEL).map(([value, label]) => (
            <option key={value} value={value}>
              {label}
            </option>
          ))}
        </select>
      </label>
      {'endurance_hrs' in unit ? (
        <div className="mt-3 flex items-end gap-2">
          <label className="min-w-0 flex-1 text-xs text-slate-300">
            Hours you can stay out
            <Input inputMode="decimal" value={typed} placeholder="Not said" onChange={(e) => setHours(e.target.value)} />
          </label>
          <Button variant="ghost" disabled={typed === known} onClick={() => void saveHours()}>
            Save
          </Button>
        </div>
      ) : (
        <p className="mt-3 text-xs text-slate-400">
          How long you can stay out cannot be sent from here yet. Say it to command by radio.
        </p>
      )}
      <p className="mt-2 text-xs text-slate-400">
        A new unit starts as a boat on scene: put it right if it is not. With your positions, command also gets how full
        this phone's battery is, where the phone tells.
      </p>
    </Card>
  )
}

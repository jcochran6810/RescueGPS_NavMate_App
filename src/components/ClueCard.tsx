import { useState } from 'react'
import { useMayChange } from '@/hooks/useMayChange'
import { estimateWords, NO_PLACE, type Place } from '@/lib/clues'
import { formatPosition } from '@/lib/coords'
import { CLUE_LABEL } from '@/lib/otherCrews'
import { confirmFar } from '@/lib/positionCheck'
import type { CluePayload, SarRecord } from '@/lib/types'
import { logClue, placeClue } from '@/store/logClue'
import { useCoordFormat } from '@/store/useCoordFormat'
import { useSarRecords } from '@/store/useSarRecords'
import { toast } from '@/store/useToast'
import { useTracker } from '@/store/useTracker'
import { PlacePicker } from '@/components/PlacePicker'
import { Button, Card, Input, Label, Segmented } from '@/components/ui'
import { WaypointPhoto } from '@/components/WaypointPhoto'
import { cluePhotos } from '@/lib/photoExport'

const CLUE_TYPES = Object.entries(CLUE_LABEL) as [CluePayload['clue_type'], string][]

const WHERE = [
  { id: 'here', label: 'Where I am now' },
  { id: 'elsewhere', label: 'Somewhere else' },
] as const

/** True when the place can be used; says what is missing when not. */
function usable(p: Place): boolean {
  if (!Number.isFinite(p.lat) || !Number.isFinite(p.lon)) {
    toast('Type the position, or choose it on the map', 'error')
    return false
  }
  return p.source === 'gps' || confirmFar(p, useTracker.getState().fix)
}

/** What was found, where and when. A clue always has a time; one without a position asks for it until it has one. */
export function ClueCard({
  clues,
  teamId,
  incidentId,
}: {
  clues: SarRecord[]
  teamId: string | null
  incidentId: string | null
}) {
  const mayChange = useMayChange()
  const format = useCoordFormat((s) => s.format)
  const [clueType, setClueType] = useState<CluePayload['clue_type']>('debris')
  const [note, setNote] = useState('')
  const [photo, setPhoto] = useState<File | null>(null)
  const [photoKey, setPhotoKey] = useState(0)
  const [where, setWhere] = useState<'here' | 'elsewhere'>('here')
  const [place, setPlace] = useState<Place>(NO_PLACE)
  const [busy, setBusy] = useState(false)
  /** The clue whose position is being changed. */
  const [placing, setPlacing] = useState<string | null>(null)

  async function log() {
    if (where === 'elsewhere' && !usable(place)) return
    setBusy(true)
    try {
      const { id, placed } = await logClue({
        type: clueType,
        note,
        photo,
        place: where === 'elsewhere' ? place : null,
        teamId,
        incidentId,
      })
      if (!id) return
      setNote('')
      setPhoto(null)
      setPhotoKey((k) => k + 1)
      setWhere('here')
      setPlace(NO_PLACE)
      if (!placed) setPlacing(id)
    } finally {
      setBusy(false)
    }
  }

  return (
    <Card>
      <Label>Clue log</Label>
      <p className="mb-2 text-xs text-slate-400">
        Anything found gets a position and a time. RescueGPS works back from
        each one to where it came from, and files each one as evidence,
        photograph included.
      </p>

      <div className="flex gap-2">
        <select
          value={clueType}
          onChange={(e) => setClueType(e.target.value as CluePayload['clue_type'])}
          className="min-h-11 w-32 shrink-0 rounded-xl border border-white/10 bg-navy-950/60 px-3 text-slate-100 focus:border-sky-400/60 focus:outline-none"
          aria-label="Clue type"
        >
          {CLUE_TYPES.map(([id, label]) => (
            <option key={id} value={id}>
              {label}
            </option>
          ))}
        </select>
        <Input
          value={note}
          onChange={(e) => setNote(e.target.value)}
          placeholder="What did you find?"
          aria-label="Clue description"
        />
      </div>
      <label className="mt-2 flex min-h-11 items-center gap-2 rounded-xl border border-white/10 px-3 text-xs text-slate-300">
        <span className="shrink-0 font-semibold text-slate-200">Photo</span>
        <input
          key={photoKey}
          type="file"
          accept="image/*"
          capture="environment"
          onChange={(e) => setPhoto(e.target.files?.[0] ?? null)}
          className="min-h-11 min-w-0 text-xs text-slate-300 file:mr-2 file:min-h-11 file:rounded-lg file:border-0 file:bg-white/10 file:px-3 file:text-slate-100"
          aria-label="Clue photo (optional)"
        />
      </label>

      <span className="mt-2 mb-1 block text-xs text-slate-300">Where was it?</span>
      <Segmented label="Where was it?" value={where} onChange={setWhere} options={[...WHERE]} />
      {where === 'elsewhere' && (
        <div className="mt-2">
          <PlacePicker label="Clue" hint="Tap where it was found" value={place} onChange={setPlace} />
        </div>
      )}

      <Button variant="primary" className="mt-2 w-full" disabled={busy} onClick={() => void log()}>
        {where === 'here' ? 'Log clue at my position' : 'Log clue at this position'}
      </Button>

      {clues.length > 0 && (
        <ul className="mt-3 space-y-2">
          {clues.map((c) => {
            const p = c.payload as CluePayload
            const has = c.lat !== null && c.lon !== null
            const estimate = estimateWords(p)
            return (
              <li key={c.id} className="rounded-xl border border-white/10 px-3 py-2 text-sm">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-slate-100">{CLUE_LABEL[p.clue_type] ?? p.clue_type}</span>
                  <div className="flex items-center gap-2">
                    <span className="text-xs text-slate-400">
                      {new Date(c.recorded_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                    </span>
                    {mayChange(c) && (
                      <button
                        onClick={() => {
                          if (!confirm('Remove this clue?')) return
                          void useSarRecords.getState().removeRecord(c.id).then(() => toast('Clue removed'))
                        }}
                        aria-label="Remove this clue"
                        className="min-h-11 min-w-11 rounded-lg border border-red-500/30 text-red-300 hover:bg-red-500/10"
                      >
                        ×
                      </button>
                    )}
                  </div>
                </div>
                {has ? (
                  <div className="tnum text-xs text-slate-300">{formatPosition(c.lat!, c.lon!, format)}</div>
                ) : (
                  <p className="text-xs font-semibold text-amber-300">
                    No position. Command cannot put it on the map or work back from it.
                  </p>
                )}
                {has && estimate && <p className="text-xs text-amber-200">{estimate}.</p>}
                {c.note && <p className="text-xs text-slate-300">{c.note}</p>}
                {p.photo_path && (
                  <div className="mt-1.5">
                    <WaypointPhoto path={p.photo_path} save={cluePhotos(c)[0]} />
                  </div>
                )}
                {mayChange(c) &&
                  (placing === c.id ? (
                    <EditPlace
                      clue={c}
                      onDone={() => setPlacing(null)}
                    />
                  ) : (
                    <Button
                      variant={has ? 'ghost' : 'primary'}
                      className="mt-2 w-full"
                      onClick={() => setPlacing(c.id)}
                    >
                      {has ? 'Change the position' : 'Say where it was found'}
                    </Button>
                  ))}
              </li>
            )
          })}
        </ul>
      )}
    </Card>
  )
}

function EditPlace({ clue, onDone }: { clue: SarRecord; onDone: () => void }) {
  const [place, setPlace] = useState<Place>(() =>
    clue.lat !== null && clue.lon !== null
      ? {
          lat: clue.lat,
          lon: clue.lon,
          source: (clue.payload as CluePayload).position_source ?? 'gps',
          accuracy_m: (clue.payload as CluePayload).accuracy_m ?? null,
        }
      : NO_PLACE,
  )
  return (
    <div className="mt-2 rounded-xl border border-white/10 p-2">
      <PlacePicker label="Clue" hint="Tap where it was found" value={place} onChange={setPlace} />
      <div className="mt-2 grid grid-cols-2 gap-2">
        <Button variant="ghost" onClick={onDone}>
          Cancel
        </Button>
        <Button
          variant="primary"
          onClick={async () => {
            if (!usable(place)) return
            await placeClue(clue.id, place)
            onDone()
            toast('Position of the clue saved', 'success')
          }}
        >
          Save position
        </Button>
      </div>
    </div>
  )
}

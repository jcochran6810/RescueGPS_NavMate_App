import { useState } from 'react'
import { CoordInput } from '@/components/CoordInput'
import { SatelliteMap } from '@/components/SatelliteMap'
import type { Place } from '@/lib/clues'
import { sayFixLoaded } from '@/lib/sayFix'
import { placeOfFix } from '@/store/logClue'
import { toast } from '@/store/useToast'
import { useTracker } from '@/store/useTracker'

/** A position typed in, tapped on the map or taken from GPS, and which of the three it was. */
export function PlacePicker({
  label,
  hint,
  value,
  onChange,
}: {
  /** What this position is, for screen readers. */
  label: string
  /** Said over the map while it waits for a tap. */
  hint: string
  value: Place
  onChange: (p: Place) => void
}) {
  const [picking, setPicking] = useState(false)
  const fix = useTracker((s) => s.fix)
  return (
    <>
      <CoordInput
        label={label}
        value={value}
        onChange={(p) => onChange({ ...p, source: 'typed', accuracy_m: null })}
        onUseFix={async () => {
          const got = await useTracker.getState().once()
          if (!got) {
            toast(useTracker.getState().error ?? 'No GPS fix', 'error')
            return
          }
          onChange(placeOfFix(got))
          sayFixLoaded(got)
          setPicking(false)
        }}
        onPickOnMap={() => setPicking((v) => !v)}
        picking={picking}
      />
      {picking && (
        <div className="mt-2">
          <SatelliteMap
            base="hybrid"
            trail={[]}
            fix={fix}
            height={260}
            markers={
              Number.isFinite(value.lat) && Number.isFinite(value.lon)
                ? [{ id: 'picked', name: label, lat: value.lat, lon: value.lon }]
                : []
            }
            pickHint={hint}
            onPick={(p) => onChange({ lat: p.lat, lon: p.lon, source: 'map', accuracy_m: null })}
          />
        </div>
      )}
    </>
  )
}

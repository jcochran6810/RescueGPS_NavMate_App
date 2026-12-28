import { useEffect, useMemo, useRef, useState } from 'react'
import { useFormat } from '@/hooks/useFormat'
import { toDD, toDMS } from '@/lib/coords'
import {
  bearingDeg,
  formatBearing,
  haversineNM,
  isAtPosition,
} from '@/lib/geo'
import { useWaypoints } from '@/store/useWaypoints'
import { useTracker } from '@/store/useTracker'
import { useTeams } from '@/store/useTeams'
import { useAuth } from '@/store/useAuth'
import { useOnline } from '@/hooks/useOnline'
import { toast } from '@/store/useToast'
import { useMapAction } from '@/store/useMapAction'
import { useWaypointView } from '@/store/useWaypointView'
import { WaypointPhoto } from '@/components/WaypointPhoto'
import { Button, Card, EmptyState, Input, Label, Spinner } from '@/components/ui'
import { CoordInput } from '@/components/CoordInput'
import { confirmFar } from '@/lib/positionCheck'
import { sayFixLoaded } from '@/lib/sayFix'
import { SatelliteMap } from '@/components/SatelliteMap'
import type { Waypoint } from '@/lib/types'

export function WaypointsTab() {
  const { visible, create, load, loading } = useWaypoints()
  const once = useTracker((s) => s.once)
  const fix = useTracker((s) => s.fix)
  const { activeTeamId, teams, members, myRole } = useTeams()
  const userId = useAuth((s) => s.user?.id)
  const online = useOnline()

  const role = myRole(userId)
  const isAdmin = role === 'owner' || role === 'admin'

  const [name, setName] = useState('')
  const [pos, setPos] = useState({ lat: NaN, lon: NaN })
  const [note, setNote] = useState('')
  const [photos, setPhotos] = useState<File[]>([])
  const [saving, setSaving] = useState(false)
  /** True while the map below the boxes is open and waiting for a tap. */
  const [picking, setPicking] = useState(false)
  const [filter, setFilter] = useState('')
  const fileRef = useRef<HTMLInputElement>(null)

  const all = visible()
  const activeTeam = teams.find((t) => t.id === activeTeamId) ?? null

  // The header switcher scopes the list: "Private" shows only unshared
  // waypoints, a team shows what that team can see.
  const scoped = useMemo(
    () =>
      all.filter((w) =>
        activeTeamId ? w.team_id === activeTeamId : w.team_id === null,
      ),
    [all, activeTeamId],
  )

  const shown = useMemo(() => {
    const q = filter.trim().toLowerCase()
    if (!q) return scoped
    return scoped.filter(
      (w) =>
        w.name.toLowerCase().includes(q) || w.note.toLowerCase().includes(q),
    )
  }, [scoped, filter])

  useEffect(() => {
    void load()
  }, [load])

  const previews = useMemo(
    () => photos.map((f) => ({ file: f, url: URL.createObjectURL(f) })),
    [photos],
  )
  useEffect(
    () => () => previews.forEach((p) => URL.revokeObjectURL(p.url)),
    [previews],
  )

  function nameFor(w: Waypoint): string | null {
    if (w.user_id === userId) return null
    const m = members.find((x) => x.user_id === w.user_id)
    return m?.profile?.call_sign || m?.profile?.full_name || 'a teammate'
  }

  async function save() {
    const pLat = pos.lat
    const pLon = pos.lon
    if (!Number.isFinite(pLat) || !Number.isFinite(pLon)) {
      toast('Enter a valid latitude and longitude', 'error')
      return
    }
    if (!confirmFar(pos, useTracker.getState().fix)) return
    setSaving(true)
    try {
      const created = await create(
        {
          name: name.trim() || `Waypoint ${scoped.length + 1}`,
          lat: pLat,
          lon: pLon,
          note: note.trim(),
          team_id: activeTeamId,
        },
        photos,
      )
      if (!created) {
        toast('Could not save waypoint', 'error')
        return
      }
      setName('')
      setPos({ lat: NaN, lon: NaN })
      setPicking(false)
      setNote('')
      setPhotos([])
      if (fileRef.current) fileRef.current.value = ''
      toast(
        online
          ? 'Waypoint saved'
          : 'Saved offline — will sync when back online',
        'success',
      )
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="space-y-3">
      <div>
        <h2 className="text-lg font-semibold text-slate-50">Waypoints</h2>
        <p className="text-sm text-slate-300">
          {activeTeam
            ? `Shared with ${activeTeam.name}.`
            : 'Private to your account.'}{' '}
          {/* The scope switcher is only in the header once the account is on a
              team, so pointing at it before then sends the crew looking for a
              control that is not there. */}
          {teams.length > 0 && 'Switch scope in the bar above.'}
        </p>
      </div>

      <Card>
        <Label>New waypoint</Label>
        <Input
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder="Name (e.g. Marker 12)"
          maxLength={200}
        />
        <div className="mt-2">
          <CoordInput
            label="Waypoint"
            value={pos}
            onChange={setPos}
            onUseFix={async () => {
              const f = await once()
              if (!f) {
                toast(useTracker.getState().error ?? 'No fix', 'error')
                return
              }
              setPicking(false)
              setPos({ lat: f.lat, lon: f.lon })
              sayFixLoaded(f)
            }}
            onPickOnMap={() => setPicking((p) => !p)}
            picking={picking}
          />
        </div>

        {picking && (
          <div className="mt-2">
            <SatelliteMap
              trail={[]}
              fix={fix}
              markers={
                Number.isFinite(pos.lat) && Number.isFinite(pos.lon)
                  ? [{ id: 'new', name: name.trim() || 'New waypoint', lat: pos.lat, lon: pos.lon }]
                  : []
              }
              height={260}
              onPick={setPos}
              pickHint="Tap where the waypoint goes"
            />
          </div>
        )}
        <textarea
          value={note}
          onChange={(e) => setNote(e.target.value)}
          placeholder="Notes…"
          rows={2}
          className="mt-2 w-full rounded-xl border border-white/10 bg-navy-950/60 px-3 py-2 text-slate-100 placeholder:text-slate-400 focus:border-sky-400/60 focus:outline-none"
        />

        <div className="mt-2">
          <input
            ref={fileRef}
            type="file"
            accept="image/*"
            multiple
            hidden
            onChange={(e) => {
              const picked = Array.from(e.target.files ?? [])
              setPhotos((p) => [...p, ...picked].slice(0, 8))
            }}
          />
          <Button variant="ghost" onClick={() => fileRef.current?.click()}>
            Add photos
          </Button>
          {!online && photos.length > 0 && (
            <p className="mt-1.5 text-xs text-amber-300">
              No signal — the photos are kept on this phone and attach when signal returns.
            </p>
          )}
          {previews.length > 0 && (
            <div className="mt-2 flex flex-wrap gap-2">
              {previews.map((p, i) => (
                <button
                  key={p.url}
                  onClick={() => setPhotos((prev) => prev.filter((_, j) => j !== i))}
                  title="Remove"
                  className="relative"
                >
                  <img
                    src={p.url}
                    alt=""
                    className="size-16 rounded-lg border border-white/10 object-cover"
                  />
                  <span className="absolute -top-1.5 -right-1.5 grid size-5 place-items-center rounded-full bg-red-600 text-xs text-white">
                    ×
                  </span>
                </button>
              ))}
            </div>
          )}
        </div>

        <div className="mt-3">
          <Button variant="primary" className="w-full" onClick={save} disabled={saving}>
            {saving && <Spinner />}
            Save waypoint
          </Button>
        </div>
      </Card>

      {scoped.length > 3 && (
        <Input
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
          placeholder="Search waypoints…"
          aria-label="Search waypoints"
        />
      )}

      {loading && shown.length === 0 ? (
        <EmptyState>
          <Spinner className="text-slate-300" />
        </EmptyState>
      ) : shown.length === 0 ? (
        <EmptyState>
          {filter ? 'No waypoints match that search.' : 'No waypoints yet.'}
        </EmptyState>
      ) : (
        <ul className="space-y-2">
          {shown.map((w) => (
            <li key={w.id}>
              <WaypointCard
                waypoint={w}
                savedBy={nameFor(w)}
                // Matches the RLS rule: your own waypoints, or anything in a
                // team you administer. Offering a control the database would
                // refuse would leave a failed write stuck at the head of the
                // offline queue.
                canEdit={w.user_id === userId || (isAdmin && w.team_id !== null)}
                activeTeamId={activeTeamId}
              />
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

/** Shared look for the card's non-destructive controls. */
const ACTION =
  'min-h-9 rounded-lg border border-white/10 px-2.5 text-xs text-slate-300 hover:bg-white/5'

/** One saved waypoint, with an inline edit form for whoever may change it. */
function WaypointCard({
  waypoint: w,
  savedBy,
  canEdit,
  activeTeamId,
}: {
  waypoint: Waypoint
  savedBy: string | null
  canEdit: boolean
  activeTeamId: string | null
}) {
  const fmt = useFormat()
  const update = useWaypoints((s) => s.update)
  const remove = useWaypoints((s) => s.remove)
  const askMapAction = useMapAction((s) => s.ask)
  const openWaypoint = useWaypointView((s) => s.open)
  const addPhotos = useWaypoints((s) => s.addPhotos)
  const userId = useAuth((s) => s.user?.id)
  const online = useOnline()
  const fix = useTracker((s) => s.fix)

  // Only shown once there is a fix to measure from — a bearing with no origin
  // is worse than no bearing at all.
  const relative = useMemo(
    () =>
      fix
        ? {
            distanceNM: haversineNM(fix.lat, fix.lon, w.lat, w.lon),
            bearing: bearingDeg(fix.lat, fix.lon, w.lat, w.lon),
          }
        : null,
    [fix, w.lat, w.lon],
  )

  const [editing, setEditing] = useState(false)
  const [uploading, setUploading] = useState(false)
  const photoRef = useRef<HTMLInputElement>(null)
  const cameraRef = useRef<HTMLInputElement>(null)
  const [draft, setDraft] = useState({
    name: w.name,
    lat: w.lat,
    lon: w.lon,
    note: w.note,
  })

  function beginEdit() {
    setDraft({ name: w.name, lat: w.lat, lon: w.lon, note: w.note })
    setEditing(true)
  }

  async function commit() {
    const { lat, lon } = draft
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) {
      toast('Enter a valid latitude and longitude', 'error')
      return
    }
    const moved = toDD(lat) !== toDD(w.lat) || toDD(lon) !== toDD(w.lon)
    if (moved && !confirmFar(draft, fix)) return
    const name = draft.name.trim() || 'Waypoint'
    const note = draft.note.trim()
    setEditing(false)

    // Send only what actually changed, so two people editing different fields
    // of the same shared waypoint do not overwrite each other. Coordinates are
    // still compared through toDD() rather than as raw numbers: the form
    // round-trips a position through a 6-decimal rendering, so comparing
    // full-precision values would flag every edit as a coordinate change and
    // silently re-round the position each time.
    const patch: Partial<Waypoint> = {}
    if (name !== w.name) patch.name = name
    if (note !== w.note) patch.note = note
    if (toDD(lat) !== toDD(w.lat)) patch.lat = lat
    if (toDD(lon) !== toDD(w.lon)) patch.lon = lon
    if (Object.keys(patch).length === 0) return

    await update(w.id, patch)
    toast('Waypoint updated', 'success')
  }

  /** Attach photographs to a waypoint that is already saved. */
  async function attach(files: File[]) {
    if (files.length === 0) return
    setUploading(true)
    try {
      const n = await addPhotos(w.id, files)
      toast(`${n} photo${n === 1 ? '' : 's'} added`, 'success')
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Photo upload failed', 'error')
    } finally {
      setUploading(false)
    }
  }

  if (editing) {
    return (
      <Card>
        <Label>Edit waypoint</Label>
        <Input
          value={draft.name}
          onChange={(e) => setDraft({ ...draft, name: e.target.value })}
          placeholder="Name"
          maxLength={200}
          aria-label="Waypoint name"
        />
        <div className="mt-2">
          <CoordInput
            label="Waypoint"
            value={{ lat: draft.lat, lon: draft.lon }}
            onChange={(v) => setDraft({ ...draft, lat: v.lat, lon: v.lon })}
          />
        </div>
        <textarea
          value={draft.note}
          onChange={(e) => setDraft({ ...draft, note: e.target.value })}
          placeholder="Notes…"
          rows={2}
          aria-label="Notes"
          className="mt-2 w-full rounded-xl border border-white/10 bg-navy-950/60 px-3 py-2 text-slate-100 placeholder:text-slate-400 focus:border-sky-400/60 focus:outline-none"
        />

        <input
          ref={photoRef}
          type="file"
          accept="image/*"
          multiple
          hidden
          onChange={(e) => {
            void attach(Array.from(e.target.files ?? []))
            e.target.value = ''
          }}
        />
        <input
          ref={cameraRef}
          type="file"
          accept="image/*"
          capture="environment"
          hidden
          onChange={(e) => {
            void attach(Array.from(e.target.files ?? []))
            e.target.value = ''
          }}
        />
        <div className="mt-2 grid grid-cols-2 gap-2">
          <Button
            variant="ghost"
            onClick={() => cameraRef.current?.click()}
            disabled={uploading || !online}
          >
            {uploading && <Spinner />}
            Take photo
          </Button>
          <Button
            variant="ghost"
            onClick={() => photoRef.current?.click()}
            disabled={uploading || !online}
          >
            Choose photos
          </Button>
        </div>
        {!online && (
          <p className="mt-1.5 text-xs text-amber-300">
            Photos upload straight to storage, so they need a connection. The
            rest of this form works offline.
          </p>
        )}

        <div className="mt-3 grid grid-cols-2 gap-2">
          <Button variant="ghost" onClick={() => setEditing(false)}>
            Cancel
          </Button>
          <Button variant="primary" onClick={() => void commit()}>
            Save changes
          </Button>
        </div>
      </Card>
    )
  }

  return (
    <Card>
      {/* The detail spans the full card and the controls sit under it. They
          used to share the row as a narrow right-hand column, which stacked
          four buttons vertically — it made every card twice as tall as its
          content, squeezed the name into half the width, and put Delete
          directly beneath Edit, where a thumb aiming for one lands on the
          other. */}
      <div className="flex items-baseline justify-between gap-3">
        {/* The name opens the same sheet a tap opens everywhere else, so the
            photographs and the note are one tap from every list rather than
            only from this one. */}
        <button
          type="button"
          onClick={() => openWaypoint(w.id)}
          className="min-w-0 truncate text-left font-semibold text-slate-50 hover:underline"
        >
          {w.name}
        </button>
        {/* The field question is "how far, and which way" — it was only ever
            answered on the home screen's nearest-four list. */}
        {relative && (
          <div className="tnum shrink-0 text-sm text-slate-300">
            {fmt.length(relative.distanceNM)}
            <span className="text-slate-400">
              {' · '}
              {isAtPosition(relative.distanceNM)
                ? 'here'
                : formatBearing(relative.bearing)}
            </span>
          </div>
        )}
      </div>
      <div className="tnum text-sm text-slate-300">
        {toDD(w.lat)}, {toDD(w.lon)}
      </div>
      <div className="tnum text-xs text-slate-400">
        {toDMS(w.lat, 'lat')} {toDMS(w.lon, 'lon')}
      </div>
      {savedBy && (
        <div className="mt-1 text-xs text-sky-300/80">Saved by {savedBy}</div>
      )}

      {w.note && (
        <p className="mt-2 text-sm whitespace-pre-wrap text-slate-300">{w.note}</p>
      )}

      <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
        <button
          onClick={async () => {
            const text = `${w.name}: ${toDD(w.lat)}, ${toDD(w.lon)}`
            try {
              await navigator.clipboard.writeText(text)
              toast('Copied', 'success')
            } catch {
              toast(text)
            }
          }}
          className={ACTION}
        >
          Copy
        </button>
        {/* Every waypoint, whoever made it. A teammate's sighting is exactly
            the one a crew needs to get to, and until now the only way was to
            copy the numbers and retype them into the plotter. Editing stays
            gated by what the database will actually allow; going somewhere
            is not a write and is nobody's to gate. */}
        <button
          onClick={() =>
            askMapAction('navigate', { lat: w.lat, lon: w.lon, label: w.name })
          }
          className={ACTION}
        >
          Navigate
        </button>
        {canEdit && (
          <button onClick={beginEdit} className={ACTION}>
            Edit
          </button>
        )}
        {activeTeamId && w.team_id === activeTeamId && w.user_id === userId && (
          <button
            onClick={() => void update(w.id, { team_id: null })}
            className={ACTION}
          >
            Unshare
          </button>
        )}
        {!activeTeamId && w.user_id === userId && (
          <ShareButton waypointId={w.id} />
        )}
        {canEdit && (
          <button
            onClick={() => {
              if (!confirm(`Delete “${w.name}”?`)) return
              void remove(w.id)
              toast('Waypoint deleted')
            }}
            // Pushed to the opposite end of the row, so the destructive
            // control is never the neighbour of the one next reached for.
            className="ml-auto min-h-9 rounded-lg border border-red-500/30 px-2.5 text-xs text-red-300 hover:bg-red-500/10"
          >
            Delete
          </button>
        )}
      </div>

      {w.photos.length > 0 && (
        <div className="mt-2 flex flex-wrap gap-2">
          {w.photos.map((p) => (
            <WaypointPhoto key={p} path={p} />
          ))}
        </div>
      )}
    </Card>
  )
}

/** Move a private waypoint into one of the user's teams. */
function ShareButton({ waypointId }: { waypointId: string }) {
  const teams = useTeams((s) => s.teams)
  const update = useWaypoints((s) => s.update)
  const [open, setOpen] = useState(false)

  if (teams.length === 0) return null

  if (!open) {
    return (
      <button
        onClick={() => setOpen(true)}
        className="rounded-lg border border-white/10 px-2.5 py-1.5 text-xs text-slate-300 hover:bg-white/5"
      >
        Share
      </button>
    )
  }

  return (
    <select
      autoFocus
      defaultValue=""
      onBlur={() => setOpen(false)}
      onChange={(e) => {
        const teamId = e.target.value
        setOpen(false)
        if (!teamId) return
        void update(waypointId, { team_id: teamId })
        toast('Shared with team', 'success')
      }}
      className="rounded-lg border border-white/10 bg-navy-900 px-1.5 py-1.5 text-xs text-slate-200"
    >
      <option value="">Share with…</option>
      {teams.map((t) => (
        <option key={t.id} value={t.id}>
          {t.name}
        </option>
      ))}
    </select>
  )
}

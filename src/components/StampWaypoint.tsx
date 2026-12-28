import { useEffect, useMemo, useRef, useState } from 'react'
import { useTracker } from '@/store/useTracker'
import { useTeams } from '@/store/useTeams'
import { useWaypoints } from '@/store/useWaypoints'
import { useFormat } from '@/hooks/useFormat'
import { useOnline } from '@/hooks/useOnline'
import { toast } from '@/store/useToast'
import { describeFix } from '@/lib/sayFix'
import { WaypointPhoto } from '@/components/WaypointPhoto'
import { Sheet } from '@/components/Sheet'
import { Button, Input, Label, Spinner } from '@/components/ui'
import type { Waypoint } from '@/lib/types'
import { Crosshair } from 'lucide-react'

const NO_PHOTOS: string[] = []

/**
 * Drop a waypoint at the current position in one press, then describe it.
 *
 * The button is the centre of the bottom bar and stays under the thumb however far
 * the screen has been scrolled — stamping a position is the one thing on this
 * app that is sometimes done in a hurry, and hunting for the control is not
 * something anyone should have to do while a boat is moving.
 *
 * The position is written the instant the button is released, before the crew
 * has typed anything, because the thing that must not be lost is the fix. The
 * name, the note and the photographs are all edits to a waypoint that already
 * exists, so walking away mid-sentence costs a caption, not a location.
 */
export function StampWaypoint() {
  const once = useTracker((s) => s.once)
  const { create, update, addPhotos, stagePhotos, stagedFor } = useWaypoints()
  const activeTeamId = useTeams((s) => s.activeTeamId)
  const online = useOnline()
  const fmt = useFormat()

  const [stamping, setStamping] = useState(false)
  const [stamped, setStamped] = useState<Waypoint | null>(null)
  const [name, setName] = useState('')
  const [note, setNote] = useState('')
  const [uploading, setUploading] = useState(false)
  /** Why this stamp may be off, when the fix was poor. */
  const [rough, setRough] = useState<string | null>(null)
  const cameraRef = useRef<HTMLInputElement>(null)
  const libraryRef = useRef<HTMLInputElement>(null)

  // Photos already attached — read from the store, so an upload that lands
  // while the sheet is open (including a staged batch draining on reconnect)
  // shows up without any bookkeeping here.
  const photoPaths = useWaypoints((s) => {
    if (!stamped) return NO_PHOTOS
    return s.visible().find((w) => w.id === stamped.id)?.photos ?? NO_PHOTOS
  })
  const stagedCount = useWaypoints((s) =>
    stamped ? (s.stagedPhotoCount[stamped.id] ?? 0) : 0,
  )

  const previews = useMemo(
    () =>
      stamped
        ? stagedFor(stamped.id).map((f) => ({
            file: f,
            url: URL.createObjectURL(f),
          }))
        : [],
    [stamped, stagedCount, stagedFor],
  )
  useEffect(
    () => () => previews.forEach((p) => URL.revokeObjectURL(p.url)),
    [previews],
  )

  async function stamp() {
    setStamping(true)
    try {
      const fix = await once()
      if (!fix) {
        toast(useTracker.getState().error ?? 'No GPS fix', 'error')
        return
      }
      const quality = describeFix(fix)
      const created = await create({
        name: defaultName(),
        lat: fix.lat,
        lon: fix.lon,
        // In the note, where everyone who opens the waypoint sees it: there is
        // no column for how good the fix was.
        note: quality.note,
        team_id: activeTeamId,
      })
      if (!created) {
        toast('Could not save waypoint', 'error')
        return
      }
      setStamped(created)
      setName(created.name)
      setNote(created.note)
      setRough(quality.ok ? null : quality.text)
      toast(
        online ? 'Position stamped' : 'Stamped offline — will sync later',
        'success',
      )
    } finally {
      setStamping(false)
    }
  }

  async function attach(files: File[]) {
    if (!stamped || files.length === 0) return
    if (!online) {
      // Kept on the phone (IndexedDB, survives closing the app) and sent on
      // the next sync pass once there is signal.
      await stagePhotos(stamped.id, files)
      toast('No signal — photos kept on this phone, they send when signal returns.', 'info')
      return
    }
    setUploading(true)
    try {
      const n = await addPhotos(stamped.id, files)
      const kept = files.length - n
      toast(
        `${n} photo${n === 1 ? '' : 's'} added${kept > 0 ? ` — ${kept} kept on this phone to retry` : ''}`,
        'success',
      )
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Photo upload failed', 'error')
    } finally {
      setUploading(false)
    }
  }

  /** Commit whatever has been typed and close. Every exit route runs this —
   *  including "Stamp another", which used to throw the typing away. */
  async function done() {
    if (!stamped) return
    const patch: Partial<Waypoint> = {}
    const trimmed = name.trim() || stamped.name
    if (trimmed !== stamped.name) patch.name = trimmed
    if (note.trim() !== stamped.note) patch.note = note.trim()
    setStamped(null)
    if (Object.keys(patch).length > 0) {
      await update(stamped.id, patch)
      toast('Waypoint saved', 'success')
    }
  }

  return (
    <>
      {/* The centre of the bottom bar, raised above it: the biggest target
          on the screen, in the same place on every screen. */}
      <button
        onClick={() => void stamp()}
        disabled={stamping}
        aria-label="Stamp my position"
        className="group flex h-full w-full flex-col items-center justify-end gap-0.5 pb-1 text-[11px] short:flex-row short:justify-center short:gap-2 short:pb-0 font-semibold text-sky-300 disabled:opacity-60 focus-visible:outline-none"
      >
        <span className="-mt-6 grid size-14 short:mt-0 short:size-11 place-items-center rounded-full border-4 border-navy-950 bg-sky-500 text-navy-950 shadow-lg shadow-black/40 group-hover:bg-sky-400 group-active:bg-sky-600 group-focus-visible:outline-2 group-focus-visible:outline-offset-2 group-focus-visible:outline-sky-400">
          {stamping ? <Spinner /> : <Crosshair className="size-7" aria-hidden />}
        </span>
        Stamp
      </button>

      {stamped && (
        <Sheet
          label="Add detail to the stamped waypoint"
          // Dismissing commits rather than discards, so a tap outside the sheet
          // cannot quietly throw away a note someone has just typed.
          onDismiss={() => void done()}
        >
          <Label>Stamped — add detail</Label>
          <p className="tnum mb-2 text-sm text-slate-300">{fmt.position(stamped)}</p>
          {rough ? (
            <p className="mb-2 rounded-xl bg-amber-500/10 px-3 py-2 text-xs text-amber-200">
              {rough} The waypoint is saved, with this in its note.
            </p>
          ) : null}

          <Input
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="Name"
            maxLength={200}
            aria-label="Waypoint name"
          />
          <textarea
            value={note}
            onChange={(e) => setNote(e.target.value)}
            placeholder="Notes — what is here, what you found, who was told…"
            rows={3}
            aria-label="Notes"
            className="mt-2 w-full rounded-xl border border-white/10 bg-navy-950/60 px-3 py-2 text-slate-100 placeholder:text-slate-400 focus:border-sky-400/60 focus:outline-none"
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
          <input
            ref={libraryRef}
            type="file"
            accept="image/*"
            multiple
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
              disabled={uploading}
            >
              {uploading ? <Spinner /> : null} Take photo
            </Button>
            <Button
              variant="ghost"
              onClick={() => libraryRef.current?.click()}
              disabled={uploading}
            >
              Choose photo
            </Button>
          </div>

          {photoPaths.length > 0 && (
            <div className="mt-2 flex flex-wrap gap-2">
              {photoPaths.map((p) => (
                <WaypointPhoto key={p} path={p} />
              ))}
            </div>
          )}

          {previews.length > 0 && (
            <>
              <div className="mt-2 flex flex-wrap gap-2">
                {previews.map((p) => (
                  <img
                    key={p.url}
                    src={p.url}
                    alt=""
                    className="size-16 rounded-lg border border-amber-400/40 object-cover opacity-70"
                  />
                ))}
              </div>
              <p className="mt-1.5 text-xs text-amber-300">
                {previews.length} photo{previews.length === 1 ? '' : 's'} waiting
                for a connection. They are kept on this phone and upload
                automatically when signal comes back, even after the app is closed.
              </p>
            </>
          )}

          <div className="mt-3 grid grid-cols-2 gap-2">
            <Button
              variant="ghost"
              onClick={() =>
                void (async () => {
                  await done()
                  await stamp()
                })()
              }
              disabled={stamping}
            >
              Stamp another
            </Button>
            <Button variant="primary" onClick={() => void done()}>
              Done
            </Button>
          </div>
        </Sheet>
      )}
    </>
  )
}

/** `WP 14:32` — enough to tell two stamps apart before anyone renames them. */
function defaultName(): string {
  return `WP ${new Date().toLocaleTimeString([], {
    hour: '2-digit',
    minute: '2-digit',
  })}`
}

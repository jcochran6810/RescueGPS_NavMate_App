import { useEffect, useState } from 'react'
import type { PhotoToSave } from '@/lib/photoExport'
import { savePhoto } from '@/store/savePhotos'
import { useWaypoints } from '@/store/useWaypoints'

/**
 * Photos live in a private bucket, so each thumbnail needs a signed URL.
 * With `save`, a button under it saves the photo with its place and time.
 */
export function WaypointPhoto({ path, save }: { path: string; save?: PhotoToSave }) {
  const [saving, setSaving] = useState(false)
  const photoUrl = useWaypoints((s) => s.photoUrl)
  const [url, setUrl] = useState<string | null>(null)
  const [failed, setFailed] = useState(false)

  useEffect(() => {
    let cancelled = false
    photoUrl(path).then((u) => {
      if (cancelled) return
      if (u) setUrl(u)
      else setFailed(true)
    })
    return () => {
      cancelled = true
    }
  }, [path, photoUrl])

  if (failed) {
    /*
     * "offline" was said for every failure, and it hid a real one: a teammate
     * with full signal saw it on every photograph somebody else had taken,
     * because the storage read policy could never match a shared waypoint.
     * A signed-URL request for an object RLS hides comes back as an ordinary
     * not-found, so the app had no way to tell the two apart — but the
     * browser does know whether it has a connection, and saying which failure
     * this is would have pointed straight at the policy.
     */
    return (
      <div className="grid size-16 place-items-center rounded-lg border border-white/10 bg-navy-950 px-1 text-center text-[10px] text-slate-400">
        {navigator.onLine ? 'no access' : 'offline'}
      </div>
    )
  }

  if (!url) {
    return <div className="size-16 animate-pulse rounded-lg bg-white/5" />
  }

  const picture = (
    <a href={url} target="_blank" rel="noreferrer">
      <img
        src={url}
        alt={save ? `Photo of ${save.title}` : 'Waypoint photo'}
        loading="lazy"
        className="size-16 rounded-lg border border-white/10 object-cover"
      />
    </a>
  )
  if (!save) return picture
  return (
    <div className="w-16">
      {picture}
      <button
        disabled={saving}
        aria-label={`Save this photo of ${save.title} with its place and time`}
        onClick={() => {
          setSaving(true)
          void savePhoto(save).finally(() => setSaving(false))
        }}
        className="mt-1 w-full rounded-lg border border-white/10 text-xs font-semibold text-slate-300 hover:bg-white/5 disabled:opacity-50"
      >
        {saving ? 'Wait' : 'Save'}
      </button>
    </div>
  )
}

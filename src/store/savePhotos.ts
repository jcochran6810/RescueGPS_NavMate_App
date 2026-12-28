import { stripLines, photoPage, withStrip, type PhotoToSave } from '@/lib/photoExport'
import { saveFile } from '@/lib/saveFile'
import { useCoordFormat } from '@/store/useCoordFormat'
import { toast } from '@/store/useToast'
import { useWaypoints } from '@/store/useWaypoints'

/** A photo that has not come in this long is not coming. */
const WAIT_MS = 60_000

async function fetched(path: string): Promise<Blob | null> {
  const url = await useWaypoints.getState().photoUrl(path)
  if (!url) return null
  const stop = new AbortController()
  const timer = setTimeout(() => stop.abort(), WAIT_MS)
  try {
    const answer = await fetch(url, { signal: stop.signal })
    return answer.ok ? await answer.blob() : null
  } catch {
    return null
  } finally {
    clearTimeout(timer)
  }
}

async function drawn(p: PhotoToSave, maxEdge: number): Promise<{ jpeg: string; lines: string[] } | null> {
  const photo = await fetched(p.path)
  if (!photo) return null
  const lines = stripLines(p, useCoordFormat.getState().format)
  try {
    return { jpeg: await withStrip(photo, lines, maxEdge), lines }
  } catch (e) {
    console.warn('photo could not be drawn', e instanceof Error ? e.message : String(e))
    return null
  }
}

const day = () => new Date().toISOString().slice(0, 10)

export async function savePhoto(p: PhotoToSave): Promise<boolean> {
  const one = await drawn(p, 4096)
  if (!one) {
    toast(navigator.onLine ? 'Not saved: the photo could not be fetched' : 'Not saved: photos need a signal', 'error')
    return false
  }
  const name = p.title.replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-|-$/g, '').slice(0, 40).toLowerCase()
  return saveFile(`navmate-photo-${name || p.of}-${day()}.jpg`, { base64: one.jpeg }, 'image/jpeg', 'Photo saved with its place and time')
}

/** All in one file. `onDone` hears how many have been tried. */
export async function savePhotos(list: PhotoToSave[], onDone: (n: number) => void): Promise<boolean> {
  const got: { jpeg: string; lines: string[] }[] = []
  // One at a time: a phone has no room for a hundred open pictures.
  for (const [i, p] of list.entries()) {
    const one = await drawn(p, list.length > 20 ? 1400 : 2000)
    if (one) got.push(one)
    onDone(i + 1)
  }
  if (got.length === 0) {
    toast('Not saved: no photo could be fetched. Try again with a better signal', 'error')
    return false
  }
  const missing = list.length - got.length
  const left = missing > 0 ? `${missing} more could not be fetched and ${missing === 1 ? 'is' : 'are'} not here.` : null
  return saveFile(`navmate-photos-${day()}.html`, photoPage(got, left), 'text/html', left ? `Saved ${got.length} photos. ${left}` : `Saved ${got.length} photo${got.length === 1 ? '' : 's'} in one file`)
}

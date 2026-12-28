/**
 * Giving the crew a file: a track, waypoints, a handoff, a report.
 *
 * In a browser that is a download link. Inside the Android app such a link
 * does nothing at all, so there the phone's own "save as" screen is asked for
 * (android/.../SaveFilePlugin.java) and "saved" is said only once it is written.
 */
import { Capacitor, registerPlugin } from '@capacitor/core'
import { isNativeApp } from '@/lib/native'
import { errorMessage } from '@/lib/supabase'
import { toast } from '@/store/useToast'

interface SaveFilePlugin {
  choose(options: { name: string; mime: string }): Promise<{ chosen: boolean }>
  write(options: { text: string }): Promise<void>
}
const SaveFile = registerPlugin<SaveFilePlugin>('SaveFile')

function downloadLink(filename: string, body: string, mime: string): void {
  const url = URL.createObjectURL(new Blob([body], { type: mime }))
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  document.body.appendChild(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

/** `done` is what the crew is told when it worked. True when it did. */
export async function saveFile(filename: string, body: string, mime: string, done: string): Promise<boolean> {
  try {
    if (!isNativeApp()) downloadLink(filename, body, mime)
    else {
      if (!Capacitor.isPluginAvailable('SaveFile')) {
        toast('Not saved: this version of the app cannot save files. Update the app, or use the website', 'error')
        return false
      }
      // Without "; charset=...": Android takes only the kind itself.
      const { chosen } = await SaveFile.choose({ name: filename, mime: mime.split(';')[0].trim() })
      if (!chosen) {
        toast('Not saved')
        return false
      }
      await SaveFile.write({ text: body })
    }
    toast(done, 'success')
    return true
  } catch (e) {
    toast(`Not saved. ${errorMessage(e)}`, 'error')
    return false
  }
}

import { usePhoneStorage } from '@/lib/phoneStorage'

/** The phone has no room left: said on every screen, because every screen records something. */
export function StorageBanner() {
  const level = usePhoneStorage((s) => s.level)
  if (level === 'ok') return null
  const full = level === 'full'
  return (
    <div
      role="alert"
      className={
        'mx-auto max-w-3xl border-b px-3 py-2 text-sm ' +
        (full ? 'border-red-400/40 bg-red-500/15 text-red-100' : 'border-amber-400/30 bg-amber-500/15 text-amber-100')
      }
    >
      <p className="font-semibold">Phone storage is full.</p>
      <p>
        {full
          ? 'Do not close the app: the newest records are only in its memory. Delete something from this phone, or go where there is a signal so they can be sent.'
          : 'What you record is still kept. After closing the app, lists from command and your team may be missing until there is a signal. Delete something from this phone to make room.'}
      </p>
    </div>
  )
}

import { useEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import { useAuth } from '@/store/useAuth'
import { inWords, refusedCount, sum, unsent } from '@/lib/unsent'
import { toast } from '@/store/useToast'
import { Button, Input, Spinner } from '@/components/ui'
import { useBackDismiss } from '@/store/useSection'

/**
 * The account: a small circle in the top right, showing the user's initials.
 * Opens a panel with the profile (name and callsign, editable) and sign out.
 */
export function AccountButton() {
  const { profile, user, updateProfile, signOut, signOutEverywhere } = useAuth()

  const [open, setOpen] = useState(false)
  const [fullName, setFullName] = useState('')
  const [callsign, setCallsign] = useState('')
  const [saving, setSaving] = useState(false)
  const [leaving, setLeaving] = useState(false)

  useEffect(() => {
    setFullName(profile?.full_name ?? '')
    setCallsign(profile?.call_sign ?? '')
  }, [profile?.full_name, profile?.call_sign])

  useBackDismiss(open, () => setOpen(false))

  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open])

  const label =
    profile?.call_sign || profile?.full_name || user?.email || 'Account'

  return (
    <>
      <button
        onClick={() => setOpen(true)}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={`Account — ${label}`}
        className="grid size-11 shrink-0 place-items-center rounded-full border border-sky-400/40 bg-sky-500/15 text-xs font-bold text-sky-200 hover:bg-sky-500/25"
      >
        {initials(profile?.full_name, profile?.call_sign, user?.email)}
      </button>

      {open &&
        createPortal(
          <div
            className="fixed inset-0 z-40 bg-black/60"
            onClick={() => setOpen(false)}
            role="presentation"
          >
            <div
              role="dialog"
              aria-modal="true"
              aria-label="Your account"
              onClick={(e) => e.stopPropagation()}
              className="safe-top absolute top-0 right-0 m-2 w-[min(20rem,calc(100vw-1rem))] rounded-2xl border border-white/10 bg-navy-900 p-4 shadow-2xl shadow-black/50"
            >
              <div className="flex items-center justify-between gap-2">
                <span className="min-w-0 truncate text-sm text-slate-300">
                  {user?.email}
                </span>
                <button
                  onClick={() => setOpen(false)}
                  aria-label="Close the account panel"
                  className="grid size-11 shrink-0 place-items-center rounded-lg border border-white/10 text-slate-300 hover:bg-white/5"
                >
                  ✕
                </button>
              </div>

              <div className="mt-3 space-y-2">
                <Input
                  value={fullName}
                  onChange={(e) => setFullName(e.target.value)}
                  placeholder="Name"
                  aria-label="Your name"
                />
                <Input
                  value={callsign}
                  onChange={(e) => setCallsign(e.target.value)}
                  placeholder="Callsign"
                  aria-label="Your callsign"
                />
                <Button
                  className="w-full"
                  disabled={saving}
                  onClick={async () => {
                    setSaving(true)
                    try {
                      const { error } = await updateProfile({
                        full_name: fullName.trim(),
                        call_sign: callsign.trim(),
                      })
                      toast(error ?? 'Profile saved', error ? 'error' : 'success')
                    } finally {
                      setSaving(false)
                    }
                  }}
                >
                  {saving && <Spinner />} Save profile
                </Button>
                <p className="text-xs text-slate-400">
                  Teammates see this next to waypoints you share.
                </p>
              </div>

              <Button
                variant="ghost"
                className="mt-3 w-full"
                disabled={leaving}
                onClick={() => {
                  if (!mayLeave('Sign out anyway?')) return
                  setOpen(false)
                  void signOut()
                }}
              >
                Sign out
              </Button>
              <Button
                variant="ghost"
                className="mt-2 w-full"
                disabled={leaving}
                onClick={async () => {
                  if (!mayLeave('Sign out on every device?', 'For a lost phone. You are signed out here, at the command post and on every other device.'))
                    return
                  setLeaving(true)
                  try {
                    const { error } = await signOutEverywhere()
                    if (error) {
                      toast(error, 'error')
                      return
                    }
                    toast('Signed out here. Your other devices follow within the hour.', 'success')
                  } finally {
                    setLeaving(false)
                  }
                }}
              >
                {leaving && <Spinner />} Sign out on all devices
              </Button>
            </div>
          </div>,
          document.body,
        )}
    </>
  )
}

/**
 * Signing out keeps the work on this phone, but nothing is sent until this
 * person signs in here again. Asked only when there is something to say.
 */
function mayLeave(question: string, first = ''): boolean {
  const held = unsent()
  const left = [
    first,
    sum(held.waiting) > 0 ? `Not sent yet: ${inWords(held.waiting)}.` : '',
    refusedCount(held) > 0 ? `Not accepted by the server: ${refusedCount(held)}.` : '',
    sum(held.waiting) > 0 || refusedCount(held) > 0
      ? 'It stays on this phone and goes out when you sign in here again.'
      : '',
  ].filter(Boolean)
  return left.length === 0 || confirm(`${left.join(' ')} ${question}`)
}

/** Two letters for the circle: callsign first, then name, then email. */
function initials(
  fullName?: string | null,
  callsign?: string | null,
  email?: string | null,
): string {
  const cs = (callsign ?? '').trim()
  if (cs) return cs.slice(0, 2).toUpperCase()
  const name = (fullName ?? '').trim()
  if (name) {
    const parts = name.split(/\s+/)
    return (parts[0][0] + (parts[1]?.[0] ?? '')).toUpperCase()
  }
  return (email ?? '?').slice(0, 2).toUpperCase()
}

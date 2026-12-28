import { useState } from 'react'
import { createPortal } from 'react-dom'
import { AuthScreen } from '@/components/AuthScreen'
import { Button } from '@/components/ui'
import { useBackDismiss } from '@/store/useSection'

/**
 * The server ended this sign-in (signed out on another device, password
 * changed). The app stays open for recording, and says what is not happening.
 */
export function SignedOutBanner() {
  const [open, setOpen] = useState(false)
  useBackDismiss(open, () => setOpen(false))

  return (
    <>
      <div
        role="alert"
        className="mx-auto flex max-w-3xl items-center gap-3 border-b border-amber-400/30 bg-amber-500/15 px-3 py-2"
      >
        <p className="min-w-0 flex-1 text-sm text-amber-100">
          You are signed out. Nothing is sent, and nothing new comes in. What you record is kept on this phone.
        </p>
        <Button variant="primary" className="shrink-0" onClick={() => setOpen(true)}>
          Sign in
        </Button>
      </div>
      {open &&
        createPortal(
          <div role="dialog" aria-modal="true" aria-label="Sign in" className="safe-top fixed inset-0 z-50 overflow-y-auto bg-navy-950">
            <AuthScreen onLater={() => setOpen(false)} />
          </div>,
          document.body,
        )}
    </>
  )
}

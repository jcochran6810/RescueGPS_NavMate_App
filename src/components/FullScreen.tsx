import { useEffect, type MouseEvent, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { useOpensAndCloses } from '@/hooks/useSettled'
import { useBackDismiss } from '@/store/useSection'

/**
 * One whole screen over everything else: a title with a way out at the top,
 * one big button at the bottom that never moves, and the rest between them.
 * Used where a crew answers something with one thumb, so nothing is under a
 * scroll and the button is where it was a moment ago.
 */
export function FullScreen({
  label,
  title,
  note,
  actions,
  footer,
  children,
  onClose,
  closeLabel = 'Close',
  over = false,
  onClickCapture,
}: {
  /** Announced to screen readers as the name of the dialog. */
  label: string
  title: string
  /** One small line under the title. */
  note?: string
  /** Beside the way out. */
  actions?: ReactNode
  footer: ReactNode
  children: ReactNode
  onClose: () => void
  closeLabel?: string
  /** On top of another one of these. */
  over?: boolean
  /** Before any press in here (hooks/useSettled). */
  onClickCapture?: (e: MouseEvent) => void
}) {
  useBackDismiss(true, onClose)
  useOpensAndCloses()
  useEffect(() => {
    const previous = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    return () => {
      document.body.style.overflow = previous
    }
  }, [])

  const screen = (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={label}
      onClickCapture={onClickCapture}
      onKeyDown={(e) => {
        if (e.key !== 'Escape') return
        e.stopPropagation()
        onClose()
      }}
      className={'fixed inset-0 flex flex-col bg-navy-950 ' + (over ? 'z-[45]' : 'z-40')}
    >
      <div className="safe-top border-b border-white/10 bg-navy-900 px-3">
        <div className="mx-auto flex h-11 max-w-2xl items-center justify-between gap-2">
          <div className="min-w-0">
            <h2 className="truncate text-base leading-tight font-semibold text-slate-50">{title}</h2>
            {note ? <p className="truncate text-xs leading-tight text-amber-200">{note}</p> : null}
          </div>
          <div className="flex shrink-0 items-center">
            {actions}
            <button type="button" onClick={onClose} className="rounded-lg px-3 text-sm font-semibold text-sky-300 hover:bg-white/5">
              {closeLabel}
            </button>
          </div>
        </div>
      </div>
      <div data-scroll className="min-h-0 flex-1 overflow-y-auto px-3 py-2 [@media(max-height:760px)]:py-1">
        <div className="mx-auto flex max-w-2xl flex-col gap-2 [@media(max-height:760px)]:gap-1">{children}</div>
      </div>
      <div className="safe-bottom border-t border-white/10 bg-navy-900 px-3 pt-2">
        <div className="mx-auto max-w-2xl">{footer}</div>
      </div>
    </div>
  )
  // On the body: no card around it can clip it. Rendered to text (tests), there is none.
  return typeof document === 'undefined' ? screen : createPortal(screen, document.body)
}

/** The one big button at the bottom. */
export function BigButton({ children, onClick, disabled, quiet = false }: { children: ReactNode; onClick: () => void; disabled?: boolean; quiet?: boolean }) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      className={
        'flex min-h-14! w-full items-center justify-center rounded-2xl px-4 text-base font-semibold transition-colors ' +
        'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-sky-300 disabled:cursor-not-allowed disabled:opacity-50 ' +
        (quiet ? 'border border-sky-400/50 bg-sky-500/15 text-sky-100' : 'bg-sky-500 text-navy-950 hover:bg-sky-400 active:bg-sky-600')
      }
    >
      {children}
    </button>
  )
}

/** An answer, for a gloved thumb. `dashed`: "not known". */
export function AnswerButton({
  children,
  onClick,
  pressed = false,
  dashed = false,
  className = '',
  disabled,
}: {
  children: ReactNode
  onClick: () => void
  pressed?: boolean
  dashed?: boolean
  className?: string
  disabled?: boolean
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={pressed}
      disabled={disabled}
      className={
        'flex min-h-12! flex-col items-center justify-center rounded-xl border px-2 py-1 text-center text-sm leading-tight font-semibold transition-colors ' +
        'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-sky-400 disabled:opacity-60 ' +
        (pressed
          ? 'border-sky-300 bg-sky-600 text-white '
          : 'text-slate-50 hover:bg-white/10 ' + (dashed ? 'border-dashed border-white/35 bg-transparent ' : 'border-white/20 bg-navy-800 ')) +
        className
      }
    >
      {children}
    </button>
  )
}

/** Something odd in an answer, and what can be done about it. */
export function Ask({ text, children }: { text: string; children: ReactNode }) {
  return (
    <div role="alert" className="mt-1.5 rounded-xl border border-amber-400/40 bg-amber-500/10 p-2 [@media(max-height:760px)]:mt-1 [@media(max-height:760px)]:p-1.5">
      <p className="mb-1.5 text-xs leading-4 text-amber-100 [@media(max-height:760px)]:mb-1">{text}</p>
      <div className="grid auto-cols-fr grid-flow-col gap-1.5">{children}</div>
    </div>
  )
}

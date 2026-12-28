import { useEffect, useRef, useState, type ReactNode } from 'react'
import { vibrate } from '@/lib/alarm'

/**
 * A button that has to be held, so it cannot go off in a pocket or under a
 * wet sleeve. Letting go early does nothing. The space bar and Enter work the
 * same way for a crew using a keyboard or a switch.
 */
export function HoldButton({
  seconds,
  onHeld,
  disabled = false,
  children,
}: {
  seconds: number
  onHeld: () => void
  disabled?: boolean
  children: ReactNode
}) {
  /** 0 to 1 while held. */
  const [held, setHeld] = useState(0)
  const since = useRef<number | null>(null)
  const frame = useRef(0)
  const done = useRef(onHeld)
  useEffect(() => {
    done.current = onHeld
  })

  const stop = () => {
    cancelAnimationFrame(frame.current)
    since.current = null
    setHeld(0)
  }
  useEffect(() => () => cancelAnimationFrame(frame.current), [])

  const start = () => {
    if (disabled || since.current !== null) return
    since.current = performance.now()
    vibrate(30)
    const step = () => {
      if (since.current === null) return
      const part = (performance.now() - since.current) / (seconds * 1000)
      if (part >= 1) {
        stop()
        vibrate([200, 80, 200])
        done.current()
        return
      }
      setHeld(part)
      frame.current = requestAnimationFrame(step)
    }
    frame.current = requestAnimationFrame(step)
  }

  return (
    <button
      type="button"
      disabled={disabled}
      onPointerDown={(e) => {
        if (e.button === 0) start()
      }}
      onPointerUp={stop}
      onPointerLeave={stop}
      onPointerCancel={stop}
      onBlur={stop}
      onContextMenu={(e) => e.preventDefault()}
      onKeyDown={(e) => {
        if (e.key === ' ' || e.key === 'Enter') {
          e.preventDefault()
          if (!e.repeat) start()
        }
      }}
      onKeyUp={(e) => {
        if (e.key === ' ' || e.key === 'Enter') stop()
      }}
      className="relative min-h-20 w-full touch-none overflow-hidden rounded-2xl border-2 border-red-300 bg-red-700 px-4 text-lg font-bold text-white select-none disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white"
    >
      <span
        aria-hidden
        className="absolute inset-0 origin-left bg-red-400"
        style={{ transform: `scaleX(${held})` }}
      />
      <span className="relative">{held > 0 ? 'Keep holding…' : children}</span>
    </button>
  )
}

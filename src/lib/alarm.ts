/**
 * The app's sounds, and the vibration that goes with them.
 *
 *   setAlarm(true)  a two-tone siren until setAlarm(false): SOS, Stand Down
 *                   and emergency messages. Never muted.
 *   chime(urgent)   one short sound for a message, a task or a report.
 *
 * A browser allows sound only after somebody has touched the page. One audio
 * context is opened at the first touch and kept, and `soundBlocked` says when
 * there is none yet, so the screen can ask for that touch instead of staying
 * silent. (The Android app has no such rule.)
 */
type AudioContextClass = typeof AudioContext

let ctx: AudioContext | null = null
let siren: (() => void) | null = null
let wanted = false

function audioClass(): AudioContextClass | null {
  if (typeof window === 'undefined') return null
  const w = window as unknown as { AudioContext?: AudioContextClass; webkitAudioContext?: AudioContextClass }
  return w.AudioContext ?? w.webkitAudioContext ?? null
}

export function soundBlocked(): boolean {
  return audioClass() !== null && ctx?.state !== 'running'
}

/** Call from a tap or a key press. */
export async function unlockSound(): Promise<void> {
  const C = audioClass()
  if (!C) return
  try {
    if (!ctx || ctx.state === 'closed') ctx = new C()
    if (ctx.state !== 'running') await ctx.resume()
    if (wanted) startSiren()
  } catch {
    // The screen and the vibration still tell.
  }
}

/** Open the sound at the first touch anywhere. Returns a stop function. */
export function unlockSoundOnTouch(): () => void {
  if (typeof window === 'undefined') return () => {}
  const once = () => {
    void unlockSound().then(() => {
      if (!soundBlocked()) off()
    })
  }
  const off = () => {
    window.removeEventListener('pointerup', once)
    window.removeEventListener('keydown', once)
  }
  window.addEventListener('pointerup', once)
  window.addEventListener('keydown', once)
  // Allowed straight away in the Android app, and in a browser that trusts the site.
  once()
  return off
}

function startSiren(): void {
  if (siren || !ctx || ctx.state !== 'running') return
  const osc = ctx.createOscillator()
  const gain = ctx.createGain()
  osc.type = 'square'
  gain.gain.value = 0.15
  osc.connect(gain)
  gain.connect(ctx.destination)
  osc.start()
  let high = false
  const timer = setInterval(() => {
    high = !high
    osc.frequency.value = high ? 880 : 440
  }, 450)
  siren = () => {
    clearInterval(timer)
    try {
      osc.stop()
      osc.disconnect()
      gain.disconnect()
    } catch {
      // Already stopped.
    }
  }
}

export function setAlarm(on: boolean): void {
  wanted = on
  if (on) {
    if (!siren) void unlockSound()
  } else {
    siren?.()
    siren = null
  }
}

export function vibrate(pattern: number | number[]): void {
  try {
    navigator.vibrate?.(pattern)
  } catch {
    // Not on this device.
  }
}

export function chime(urgent = false): void {
  vibrate(urgent ? [200, 100, 200, 100, 200] : [120])
  if (!ctx || ctx.state !== 'running') return
  try {
    const notes = urgent ? [784, 988, 784, 988] : [660, 880]
    for (const [i, hz] of notes.entries()) {
      const at = ctx.currentTime + i * 0.18
      const osc = ctx.createOscillator()
      const gain = ctx.createGain()
      osc.frequency.value = hz
      gain.gain.setValueAtTime(0.18, at)
      gain.gain.exponentialRampToValueAtTime(0.001, at + 0.16)
      osc.connect(gain)
      gain.connect(ctx.destination)
      osc.start(at)
      osc.stop(at + 0.17)
    }
  } catch {
    // The banner still tells.
  }
}

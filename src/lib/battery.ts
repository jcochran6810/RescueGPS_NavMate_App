/**
 * How full this phone's battery is, for command: a unit whose phone is about
 * to die goes silent, and that is worth knowing before it happens. Null when
 * the browser does not say (iPhones never do). A browser that cannot tell
 * reports "full and charging", so that answer counts as not knowing.
 */
interface Battery {
  level: number
  charging: boolean
  chargingTime: number
  dischargingTime: number
}

let asked: Promise<Battery | null> | null = null

/** A phone that never answers must not hold up the position the answer goes with. */
const ANSWER_MS = 1_000

export async function batteryPct(): Promise<number | null> {
  const nav = navigator as Navigator & { getBattery?: () => Promise<Battery> }
  // The object keeps itself up to date: asked for once.
  asked ??= nav.getBattery ? nav.getBattery().catch(() => null) : Promise.resolve(null)
  let timer: ReturnType<typeof setTimeout> | undefined
  const b = await Promise.race([asked, new Promise<null>((r) => (timer = setTimeout(r, ANSWER_MS, null)))])
  clearTimeout(timer)
  if (!b || !Number.isFinite(b.level) || b.level < 0 || b.level > 1) return null
  if (b.level === 1 && b.charging && b.chargingTime === 0 && b.dischargingTime === Infinity) return null
  return Math.round(b.level * 100)
}

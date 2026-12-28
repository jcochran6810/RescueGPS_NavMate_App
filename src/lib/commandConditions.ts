/**
 * The weather and water command has on this search, as it records them hour by
 * hour (`environmental_data`, source `rescuegps_hourly`).
 *
 * Each value stands for itself: the newest hour often has no water
 * temperature, and that must not hide the one from the hour before. Every
 * value carries its hour, and one that is too old is not shown at all. Wind
 * and waves are told as where they come FROM, current as where it goes TOWARD.
 */
export interface CommandHour {
  /** The start of the hour it is about. */
  valid_time: string
  source_name: string | null
  is_manual_override: boolean | null
  wind_speed_kts: number | string | null
  wind_direction: number | string | null
  wind_gust_kts: number | string | null
  wave_height_ft: number | string | null
  wave_period_sec: number | string | null
  current_speed_kts: number | string | null
  current_direction: number | string | null
  water_temp_f: number | string | null
  visibility_nm: number | string | null
  deleted_at?: string | null
}
export const COMMAND_HOUR_COLUMNS =
  'valid_time, source_name, is_manual_override, wind_speed_kts, wind_direction, wind_gust_kts, wave_height_ft, wave_period_sec, current_speed_kts, current_direction, water_temp_f, visibility_nm, deleted_at'

const HOUR_MS = 3_600_000
/** The weather turns; water keeps its temperature for longer. */
const WEATHER_AGE_MS = 3 * HOUR_MS
const WATER_AGE_MS = 12 * HOUR_MS

export interface CommandConditions {
  wind: { atMs: number; kts: number; fromDeg: number | null; gustKts: number | null } | null
  waves: { atMs: number; heightFt: number; periodS: number | null } | null
  current: { atMs: number; kts: number; towardDeg: number | null } | null
  waterTemp: { atMs: number; c: number } | null
  visibility: { atMs: number; nm: number } | null
  /** Where command says it has them from, in its own words. */
  sources: string[]
  /** Something in them was typed in at command. */
  typed: boolean
}

const num = (v: unknown): number | null => {
  const n = v === null || v === undefined || v === '' ? NaN : Number(v)
  return Number.isFinite(n) ? n : null
}

/** Null when there is nothing recent enough to say. `atMs` is the start of the hour it stands for. */
export function commandConditions(rows: CommandHour[], nowMs: number): CommandConditions | null {
  const hours = rows
    .filter((r) => !r.deleted_at && Number.isFinite(Date.parse(r.valid_time)))
    .map((r) => ({ r, start: Date.parse(r.valid_time) }))
    // An hour ahead is a forecast or a wrong clock: not what it is like out there.
    .filter(({ start }) => start <= nowMs)
    .sort((a, b) => b.start - a.start)
  const used = new Set<CommandHour>()
  const newest = <T>(maxAgeMs: number, read: (r: CommandHour) => T | null): (T & { atMs: number }) | null => {
    for (const { r, start } of hours) {
      if (nowMs - (start + HOUR_MS) > maxAgeMs) return null
      const got = read(r)
      if (got === null) continue
      used.add(r)
      return { ...got, atMs: start }
    }
    return null
  }
  const wind = newest(WEATHER_AGE_MS, (r) => {
    const kts = num(r.wind_speed_kts)
    return kts === null ? null : { kts, fromDeg: num(r.wind_direction), gustKts: num(r.wind_gust_kts) }
  })
  const waves = newest(WEATHER_AGE_MS, (r) => {
    const heightFt = num(r.wave_height_ft)
    return heightFt === null ? null : { heightFt, periodS: num(r.wave_period_sec) }
  })
  const current = newest(WEATHER_AGE_MS, (r) => {
    const kts = num(r.current_speed_kts)
    return kts === null ? null : { kts, towardDeg: num(r.current_direction) }
  })
  const visibility = newest(WEATHER_AGE_MS, (r) => {
    const nm = num(r.visibility_nm)
    return nm === null ? null : { nm }
  })
  const waterTemp = newest(WATER_AGE_MS, (r) => {
    const f = num(r.water_temp_f)
    return f === null ? null : { c: ((f - 32) * 5) / 9 }
  })
  if (used.size === 0) return null
  return {
    wind, waves, current, waterTemp, visibility,
    sources: [...new Set([...used].map((r) => r.source_name?.trim()).filter((s): s is string => !!s))],
    typed: [...used].some((r) => r.is_manual_override === true),
  }
}

/** A `datetime-local` value as ISO, or null when the box is empty or unparsable. */
export function isoOrNull(local: string): string | null {
  if (!local.trim()) return null
  const d = new Date(local)
  return Number.isNaN(d.getTime()) ? null : d.toISOString()
}

export function toLocalInput(d: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`
}

export const clockOf = (atMs: number) => new Date(atMs).toLocaleString([], { dateStyle: 'short', timeStyle: 'short' })

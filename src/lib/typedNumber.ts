/**
 * A number as typed in a box: null when the box is empty, NaN when it is not a
 * plain number. A comma is the decimal mark: some phones have no point on their
 * number keys, and "0,8" read as 0 was a wind that never blew. Nothing else is
 * guessed at ("8 to 10", "1e3", "3.5 ft").
 */
export function readNumber(text: string): number | null {
  const t = text.trim()
  if (t === '') return null
  return /^-?(\d+([.,]\d*)?|[.,]\d+)$/.test(t) ? Number(t.replace(',', '.')) : Number.NaN
}

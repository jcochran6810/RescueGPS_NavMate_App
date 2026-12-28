/**
 * A person's height and weight, in both sets of columns.
 *
 * The table has them twice: this app reads and writes feet, inches and
 * pounds; the command system reads and writes centimetres and kilograms. Each
 * showed a blank for what the other had entered. This app writes both, with
 * command's own rounding.
 */
const CM_PER_INCH = 2.54
const KG_PER_POUND = 0.453592

const number = (v: unknown): number | null => {
  const n = v === null || v === undefined || v === '' ? NaN : Number(v)
  return Number.isFinite(n) && n > 0 ? n : null
}

/** `height_ft` alone is that many feet. Null when neither is known. */
const inches = (ft: unknown, inch: unknown) => {
  const total = (number(ft) ?? 0) * 12 + (number(inch) ?? 0)
  return total > 0 ? total : null
}

export const cmOf = (ft: unknown, inch: unknown): number | null => {
  const total = inches(ft, inch)
  return total === null ? null : Math.round(total * CM_PER_INCH)
}
export const kgOf = (lbs: unknown): number | null => {
  const n = number(lbs)
  return n === null ? null : Math.round(n * KG_PER_POUND)
}

/**
 * The feet, inches and pounds of a row, from the metric columns where those
 * say something else: this app always writes the two together, so when they
 * differ command wrote its own after it.
 */
export function inFeetAndPounds(row: Record<string, unknown>): { height_ft: unknown; height_in: unknown; weight_lbs: unknown } {
  const cm = number(row.height_cm)
  const kg = number(row.weight_kg)
  const tall = cm === null ? null : Math.round(cm / CM_PER_INCH)
  const heavy = kg === null ? null : Math.round(kg / KG_PER_POUND)
  const sameHeight = tall === null || tall === inches(row.height_ft, row.height_in) || cm === cmOf(row.height_ft, row.height_in)
  const sameWeight = heavy === null || heavy === number(row.weight_lbs) || kg === kgOf(row.weight_lbs)
  return {
    height_ft: sameHeight ? row.height_ft : Math.floor(tall / 12),
    height_in: sameHeight ? row.height_in : tall % 12,
    weight_lbs: sameWeight ? row.weight_lbs : heavy,
  }
}

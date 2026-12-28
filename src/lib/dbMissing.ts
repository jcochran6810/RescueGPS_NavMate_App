/**
 * The shared database does not have this table yet.
 *
 * Changes to it are run by hand, so an app version can be on phones before
 * the table it writes to. That is not a refusal and not a lost signal: the
 * caller keeps the work, or says plainly what was not saved.
 */
export function isTableMissing(error: unknown): boolean {
  const code = String((error as { code?: unknown } | null)?.code ?? '')
  return code === 'PGRST205' || code === '42P01'
}

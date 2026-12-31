/**
 * Nothing a drive script does may leave this machine: every request and every
 * web socket to another host is refused, whatever the build was pointed at.
 *
 * Call `keepLocal(context)` straight after `newContext`. Playwright asks the
 * route added last first, so a stand-in the script adds afterwards still answers.
 *
 * `DATABASE` matches the database of either kind of build: the committed
 * address, and the stand-in one:
 *   VITE_SUPABASE_URL=http://127.0.0.1:4999 VITE_SUPABASE_PUBLISHABLE_KEY=local \
 *   VITE_PUBLIC_ORIGIN=http://127.0.0.1:4999 npm run build
 */
export const DATABASE = (url) => url.hostname.endsWith('.supabase.co') || url.port === '4999'

export async function keepLocal(context) {
  await context.routeWebSocket(/./, (ws) => ws.close())
  await context.route((url) => url.hostname !== '127.0.0.1' || url.port === '4999', (r) => r.abort())
  // The host's own script. A plain file server answers it with the page, which is an error on every page.
  await context.route('**/_vercel/**', (r) => r.abort())
}

import { useRef, useState } from 'react'
import { flushAll } from '@/lib/syncAll'
import { inWords, refusedCount, sum, unsent } from '@/lib/unsent'
import { useUnsent } from '@/hooks/useUnsent'
import { useWaypoints } from '@/store/useWaypoints'
import { useTeams } from '@/store/useTeams'
import { useOnline } from '@/hooks/useOnline'
import { toast } from '@/store/useToast'
import { download, parseImport, serialize, type ExportFormat } from '@/lib/transfer'
import { toDD } from '@/lib/coords'
import { NotAcceptedCard } from '@/components/NotAccepted'
import { Button, Card, Input, Label, Spinner } from '@/components/ui'

const FORMATS: { id: ExportFormat; label: string }[] = [
  { id: 'json', label: 'JSON' },
  { id: 'gpx', label: 'GPX' },
  { id: 'csv', label: 'CSV' },
]

export function DataTab() {
  const {
    visible,
    importMany,
    clearLocal,
    load,
    lastSyncedAt,
  } = useWaypoints()
  const { activeTeamId, activeTeam } = useTeams()
  const online = useOnline()

  const [email, setEmail] = useState('')
  const [importing, setImporting] = useState(false)
  const [scopeAll, setScopeAll] = useState(false)
  const fileRef = useRef<HTMLInputElement>(null)

  // Everything still on this phone, all kinds (lib/unsent).
  const held = useUnsent()
  const waiting = sum(held.waiting)
  const [sending, setSending] = useState(false)

  async function syncNow() {
    setSending(true)
    try {
      await flushAll()
      await load()
    } finally {
      setSending(false)
    }
    // What is true now, not that the button was pressed.
    const after = unsent()
    const left = sum(after.waiting)
    const no = refusedCount(after)
    if (left + no === 0) toast('Everything is sent', 'success')
    else if (left > 0) toast(`Not sent yet: ${inWords(after.waiting)}`, 'error')
    else toast(`${no} not accepted. See below`, 'error')
  }

  const team = activeTeam()
  const all = visible()

  // Default to the scope shown on the Waypoints tab, so the count here matches
  // the list the user just looked at.
  const waypoints = scopeAll
    ? all
    : all.filter((w) =>
        activeTeamId ? w.team_id === activeTeamId : w.team_id === null,
      )

  const scopeLabel = scopeAll
    ? 'every waypoint on this account'
    : team
      ? `shared with ${team.name}`
      : 'private waypoints'

  return (
    <div className="space-y-3">
      <div>
        <h2 className="text-lg font-semibold text-slate-50">Data</h2>
        <p className="text-sm text-slate-300">
          Waypoints sync to your account. Export or back them up here.
        </p>
      </div>

      <Card>
        <Label>Sync</Label>
        <div className="flex items-center justify-between gap-3">
          <div className="text-sm text-slate-300">
            {waiting > 0 ? (
              <span className="text-sky-300">Still on this phone: {inWords(held.waiting)}</span>
            ) : refusedCount(held) > 0 ? (
              <span className="text-red-300">{refusedCount(held)} not accepted. See below</span>
            ) : (
              <span className="text-emerald-300">Everything on this phone has reached the server</span>
            )}
            <div className="text-xs text-slate-400">
              {lastSyncedAt
                ? `Last synced ${new Date(lastSyncedAt).toLocaleString()}`
                : 'Not synced yet'}
              {!online && ' · offline'}
            </div>
          </div>
          <Button onClick={() => void syncNow()} disabled={sending || !online}>
            {sending && <Spinner />}
            Sync now
          </Button>
        </div>
      </Card>

      <NotAcceptedCard />

      <Card>
        <Label>
          Save to device ({waypoints.length} waypoint
          {waypoints.length === 1 ? '' : 's'})
        </Label>
        <div className="mb-3 flex gap-1">
          {[
            { id: false, label: team ? team.name : 'Private' },
            { id: true, label: 'Everything' },
          ].map((s) => (
            <button
              key={String(s.id)}
              onClick={() => setScopeAll(s.id)}
              className={
                'flex-1 truncate rounded-lg border px-2 py-1.5 text-xs font-semibold ' +
                (scopeAll === s.id
                  ? 'border-sky-400/60 bg-sky-500/15 text-sky-300'
                  : 'border-white/10 text-slate-300 hover:bg-white/5')
              }
            >
              {s.label}
            </button>
          ))}
        </div>
        <div className="grid grid-cols-3 gap-2">
          {FORMATS.map((f) => (
            <Button
              key={f.id}
              onClick={() => {
                if (waypoints.length === 0)
                  return toast('No waypoints to export', 'error')
                const { filename, body, mime } = serialize(waypoints, f.id)
                download(filename, body, mime)
                toast(`Exported ${f.label}`, 'success')
              }}
            >
              {f.label}
            </Button>
          ))}
        </div>
        <p className="mt-1.5 text-xs text-slate-400">
          Exporting {scopeLabel}. Photos are not embedded — they stay in cloud
          storage and travel with your account.
        </p>
      </Card>

      <Card>
        <Label>Send by email</Label>
        <Input
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          placeholder="recipient@example.com"
          inputMode="email"
          type="email"
        />
        <Button
          className="mt-2"
          onClick={() => {
            if (waypoints.length === 0)
              return toast('No waypoints to send', 'error')
            const body = waypoints
              .map(
                (w) =>
                  `${w.name}\n${toDD(w.lat)}, ${toDD(w.lon)}${
                    w.note ? `\n${w.note}` : ''
                  }`,
              )
              .join('\n\n')
            window.location.href =
              `mailto:${encodeURIComponent(email.trim())}` +
              `?subject=${encodeURIComponent('NavMate waypoints')}` +
              `&body=${encodeURIComponent(body)}`
          }}
        >
          Open email with data
        </Button>
        <p className="mt-1.5 text-xs text-slate-400">
          Opens your mail app with the waypoints pasted in. For a file
          attachment, export JSON above and attach it.
        </p>
      </Card>

      <Card>
        <Label>Restore from a backup file</Label>
        <input
          ref={fileRef}
          type="file"
          accept="application/json,.json,.gpx,application/gpx+xml,text/csv,.csv"
          hidden
          onChange={async (e) => {
            const file = e.target.files?.[0]
            if (!file) return
            setImporting(true)
            try {
              const text = await file.text()
              const { waypoints: parsed, skipped } = parseImport(text, file.name)
              if (parsed.length === 0) {
                toast(
                  skipped > 0
                    ? `No usable waypoints — all ${skipped} rows lacked a readable coordinate`
                    : 'No usable waypoints in that file',
                  'error',
                )
                return
              }
              const n = await importMany(parsed, activeTeamId)
              toast(
                `Imported ${n} waypoint${n === 1 ? '' : 's'}` +
                  (skipped > 0 ? ` — ${skipped} row${skipped === 1 ? '' : 's'} skipped` : ''),
                skipped > 0 ? 'info' : 'success',
              )
            } catch (err) {
              toast(
                `Import failed: ${err instanceof Error ? err.message : 'bad file'}`,
                'error',
              )
            } finally {
              setImporting(false)
              if (fileRef.current) fileRef.current.value = ''
            }
          }}
        />
        <Button onClick={() => fileRef.current?.click()} disabled={importing}>
          {importing && <Spinner />}
          Import JSON / GPX / CSV
        </Button>
        <p className="mt-1.5 text-xs text-slate-400">
          Imported waypoints go into your current scope
          {activeTeamId ? ' and are shared with the active team' : ' as private'}.
        </p>
      </Card>

      <Card className="border-red-500/25">
        <Label>Danger zone</Label>
        <Button
          variant="danger"
          onClick={() => {
            if (
              !confirm(
                'Clear the waypoints on this phone? What was sent stays in your ' +
                  'account and comes back. Waypoints not sent yet are lost.',
              )
            )
              return
            clearLocal()
            void load()
            toast('Local copy cleared')
          }}
        >
          Clear local copy
        </Button>
        <p className="mt-1.5 text-xs text-slate-400">
          This does not delete waypoints from your account — delete those
          individually on the Waypoints tab.
        </p>
      </Card>
    </div>
  )
}

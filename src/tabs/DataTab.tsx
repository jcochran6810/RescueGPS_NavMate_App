import { useEffect, useRef, useState } from 'react'
import { useWaypointsHere } from '@/hooks/useWaypointsHere'
import { flushAll } from '@/lib/syncAll'
import { inWords, refusedCount, sum, unsent } from '@/lib/unsent'
import { useUnsent } from '@/hooks/useUnsent'
import { useWaypoints } from '@/store/useWaypoints'
import { useTeams } from '@/store/useTeams'
import { useOnline } from '@/hooks/useOnline'
import { toast } from '@/store/useToast'
import { cluePhotos, waypointPhotos } from '@/lib/photoExport'
import { saveFile } from '@/lib/saveFile'
import { savePhotos } from '@/store/savePhotos'
import { useSarRecords } from '@/store/useSarRecords'
import { importReport, parseImport, serialize, type ExportFormat } from '@/lib/transfer'
import { activeVessel } from '@/store/useNavigation'
import { useSavedRoutes } from '@/store/useSavedRoutes'
import { useFormat } from '@/hooks/useFormat'
import { NotAcceptedCard } from '@/components/NotAccepted'
import { Button, Card, Input, Label, Spinner } from '@/components/ui'

const FORMATS: { id: ExportFormat; label: string }[] = [
  { id: 'json', label: 'JSON' },
  { id: 'gpx', label: 'GPX' },
  { id: 'kml', label: 'KML' },
  { id: 'csv', label: 'CSV' },
]

export function DataTab() {
  const fmt = useFormat()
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
  /** What the last file brought in. Stays, because a toast is gone before it is read. */
  const [report, setReport] = useState<{ file: string; said: string[] } | null>(null)
  const reportRef = useRef<HTMLDivElement>(null)
  // Middle of the screen: at the bottom it lies under the toast and the alerts.
  useEffect(() => {
    // Not returned: newer browsers answer with a promise, and React would call it.
    reportRef.current?.scrollIntoView({ block: 'center' })
  }, [report])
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
  const here = useWaypointsHere()
  const waypoints = scopeAll ? all : here

  const { visible: records } = useSarRecords()
  const photos = [...waypoints.flatMap(waypointPhotos), ...records().flatMap(cluePhotos)]
  /** How many photos are done. Null: none are being saved. */
  const [drawing, setDrawing] = useState<number | null>(null)

  const scopeLabel = scopeAll
    ? 'every waypoint on this account'
    : team
      ? `the waypoints shared with ${team.name}`
      : 'your private waypoints'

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
        <div className="grid grid-cols-4 gap-2">
          {FORMATS.map((f) => (
            <Button
              key={f.id}
              onClick={() => {
                if (waypoints.length === 0)
                  return toast('No waypoints to export', 'error')
                const { filename, body, mime } = serialize(waypoints, f.id)
                void saveFile(filename, body, mime, `Exported ${f.label}`)
              }}
            >
              {f.label}
            </Button>
          ))}
        </div>
        <p className="mt-1.5 text-xs text-slate-400">
          Exporting {scopeLabel}. The photos are saved separately, below.
        </p>
      </Card>

      <Card>
        <Label>Save photos ({photos.length})</Label>
        <Button
          className="w-full"
          disabled={photos.length === 0 || !online || drawing !== null}
          onClick={async () => {
            setDrawing(0)
            try {
              await savePhotos(photos, setDrawing)
            } finally {
              setDrawing(null)
            }
          }}
        >
          {drawing !== null && <Spinner />}
          {drawing === null ? 'All photos in one file' : `Photo ${Math.min(drawing + 1, photos.length)} of ${photos.length}`}
        </Button>
        <p className="mt-1.5 text-xs text-slate-400">
          Photos of these waypoints and of your clues, each with its place, time and note printed
          under it. The file opens in any browser and can be printed. To save one photo as a
          picture, press Save under it on the Waypoints or Clue log screen.
          {!online && ' This needs a signal.'}
          {held.waiting.photos > 0 && ` ${held.waiting.photos} not sent yet ${held.waiting.photos === 1 ? 'is' : 'are'} left out.`}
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
                  `${w.name}\n${fmt.position(w)}${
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
        <Label>Open a file: a backup, or from a plotter or a map</Label>
        <input
          ref={fileRef}
          type="file"
          accept="application/json,.json,.gpx,application/gpx+xml,.kml,application/vnd.google-earth.kml+xml,text/csv,.csv"
          hidden
          onChange={async (e) => {
            const file = e.target.files?.[0]
            if (!file) return
            setImporting(true)
            try {
              const text = await file.text()
              const parsed = parseImport(text, file.name)
              const waypoints = await importMany(parsed.waypoints, activeTeamId)
              const lines = useSavedRoutes.getState().keepLines(parsed.lines ?? [], activeVessel()?.cruise_speed_kn ?? 20)
              const said = importReport(parsed, { waypoints, lines })
              setReport({ file: file.name, said })
              toast(said[0], waypoints + lines === 0 ? 'error' : said.length > 1 ? 'info' : 'success')
            } catch (err) {
              setReport(null)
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
          Import JSON / GPX / KML / CSV
        </Button>
        <p className="mt-1.5 text-xs text-slate-400">
          Waypoints go into your current scope
          {activeTeamId ? ' and are shared with the active team' : ' as private'}. Routes, tracks
          and lines in a GPX or KML file are kept on this phone as saved routes.
        </p>
        {report && (
          <div role="status" ref={reportRef} className="mt-2 rounded-xl border border-white/10 px-3 py-2 text-xs text-slate-300">
            <p className="font-semibold break-words text-slate-100">{report.file}</p>
            <ul className="mt-1 space-y-1">
              {report.said.map((line, i) => (
                <li key={i} className="break-words">{line}</li>
              ))}
            </ul>
          </div>
        )}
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

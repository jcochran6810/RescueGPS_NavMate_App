import { startSyncLoop } from '@/lib/syncAll'
import { useCallback, useEffect, useRef } from 'react'
import { useAuth } from '@/store/useAuth'
import { useTeams } from '@/store/useTeams'
import { toast } from '@/store/useToast'
import { useTides } from '@/store/useTides'
import { useSarRecords } from '@/store/useSarRecords'
import { useIncidents } from '@/store/useIncidents'
import { useVessels } from '@/store/useVessels'
import { useWaypoints } from '@/store/useWaypoints'
import { useAdmin } from '@/store/useAdmin'
import { useSupport } from '@/store/useSupport'
import { installErrorReporting } from '@/lib/errlog'
import { AuthScreen } from '@/components/AuthScreen'
import { SignedOutBanner } from '@/components/SignedOutBanner'
import { StorageBanner } from '@/components/StorageBanner'
import { RecoverPassword } from '@/components/RecoverPassword'
import { Header } from '@/components/Header'
import { UpdateBanner } from '@/components/UpdateBanner'
import { MapActionHost } from '@/components/MapActionHost'
import { NavBanner } from '@/components/NavBanner'
import { WaypointSheet } from '@/components/WaypointSheet'
import { useIncidentTelemetry } from '@/hooks/useIncidentUnits'
import { useIncidentFeeds } from '@/hooks/useIncidentFeeds'
import { useAlertFeed } from '@/hooks/useAlertFeed'
import { useNavigationEngine } from '@/hooks/useNavigationEngine'
import { useNavigation } from '@/store/useNavigation'
import { useNavUi } from '@/store/useNavUi'
import { useCoordFormat } from '@/store/useCoordFormat'
import { useTracker } from '@/store/useTracker'
import { hemispheresAt } from '@/lib/coordBoxes'
import { initialTab, showNavBanner } from '@/lib/navView'
import { AlertBanner } from '@/components/AlertBanner'
import { AlarmOverlay } from '@/components/AlarmOverlay'
import { SosBanner } from '@/components/Sos'
import { TaskSteerBanner, TaskSteerScreen } from '@/components/TaskTrack'
import { useTaskSteering } from '@/hooks/useTaskSteering'
import { useTaskSteer } from '@/store/useTaskSteer'
import { PatternSteerBanner } from '@/components/PatternSteer'
import { useOwnPattern, useSteeringOwnPattern } from '@/hooks/useOwnPattern'
import { useSearchPlan } from '@/store/useSearchPlan'
import { useSearchReports } from '@/store/useSearchReports'
import { useAlerts } from '@/store/useAlerts'
import { currentSos, useSos } from '@/store/useSos'
import { unlockSoundOnTouch } from '@/lib/alarm'
import { BottomBar } from '@/components/BottomBar'
import { goTo, startSections, useSection } from '@/store/useSection'
import { SurvivalBanner } from '@/components/SurvivalBanner'
import { Toast } from '@/components/Toast'
import { Spinner } from '@/components/ui'
import { HomeTab } from '@/tabs/HomeTab'
import { DatumTab } from '@/tabs/DatumTab'
import { SearchTab } from '@/tabs/SearchTab'
import { AdminTab } from '@/tabs/AdminTab'
import { ChartTab } from '@/tabs/ChartTab'
import { ConvertTab } from '@/tabs/ConvertTab'
import { TrackTab } from '@/tabs/TrackTab'
import { EtaTab } from '@/tabs/EtaTab'
import { TidesTab } from '@/tabs/TidesTab'
import { CompassTab } from '@/tabs/CompassTab'
import { WaypointsTab } from '@/tabs/WaypointsTab'
import { TeamTab } from '@/tabs/TeamTab'
import { DataTab } from '@/tabs/DataTab'
import { HelpTab } from '@/tabs/HelpTab'
import { SettingsTab } from '@/tabs/SettingsTab'
import { useAdoptOwnRecords } from '@/hooks/useAdoptOwnRecords'
import { useRouteLink } from '@/hooks/useRouteLink'
import { useSavedRoutes } from '@/store/useSavedRoutes'

/** Room under the page for the bottom bar and up to four strips above it. */
const CLEARANCE = ['pb-28', 'pb-44', 'pb-60', 'pb-76', 'pb-92']

export default function App() {
  // `user` opens the app, not `session`: out of signal the sign-in can run
  // out, and the crew must keep recording (store/useAuth).
  const { session, user, signedOut, ready, recovering, init } = useAuth()
  const userId = user?.id ?? null
  // The section on screen, kept in step with the browser's history so the
  // phone's back button goes to the previous screen (store/useSection). A
  // reload keeps its section; a reload mid-passage opens on the steering card
  // instead — the navigation store is rehydrated before this first render.
  const tab = useSection((s) => s.tab)
  const steeringTask = useTaskSteer((s) => s.run !== null)
  const steeringOwn = useSteeringOwnPattern()
  useEffect(() => {
    const status = useNavigation.getState().status
    return startSections(initialTab(status) === 'chart' ? 'chart' : null)
  }, [])

  // A new section starts at its top, not wherever the last one was scrolled to.
  useEffect(() => {
    window.scrollTo({ top: 0 })
  }, [tab])

  useEffect(() => init(), [init])

  // A shared route link (`/?route=…`), opened once signed in, on the chart.
  const openChart = useCallback(() => goTo('chart'), [])
  useRouteLink(ready && !!session, openChart)

  // Steering runs whichever tab is open — see hooks/useNavigationEngine.ts
  // (mounted as <NavigationEngine/> inside the signed-in tree below: it keeps
  // the GPS on and re-plans, neither of which belongs on the sign-in screen).
  // It is shown whichever tab is open: the Chart tab has the full card, every
  // other tab — and the Chart tab while its card is scrolled out of view — a
  // one-line banner above the stamp button. Steering paused for the crew to
  // review a changed route keeps the banner up too, as an alert.
  const navStatus = useNavigation((s) => s.status)
  const navReconfirm = useNavigation((s) => s.reconfirm)
  const cardInView = useNavUi((s) => s.cardInView)
  const showBanner = showNavBanner({
    onChartTab: tab === 'chart',
    status: navStatus,
    reconfirm: navReconfirm,
    cardInView,
  })
  const alertOpen = useAlerts((s) => s.list.length > 0)
  const sosOpen = useSos((s) => currentSos(s.entries, userId) !== null)
  const strips = [showBanner, (steeringTask || steeringOwn) && tab !== 'search', alertOpen, sosOpen].filter(Boolean).length

  // Which side of the world this phone is on: what a typed position is held
  // against when there is no fix (lib/positionCheck).
  useEffect(
    () =>
      useTracker.subscribe(({ fix }) => {
        const side = hemispheresAt(fix)
        if (side) useCoordFormat.getState().setSide(side)
      }),
    [],
  )

  // Browsers allow sound only after a touch: the first one opens it.
  useEffect(() => unlockSoundOnTouch(), [])

  // Runtime errors feed the admin dashboard's health numbers.
  useEffect(() => installErrorReporting(), [])

  // Everything held on this phone — queued writes, photos taken out of
  // signal, the shared track — goes in one ordered pass (lib/syncAll): every
  // 20 s, when the signal returns and when the app comes back to the front.
  useEffect(() => {
    if (!ready || !userId) return
    return startSyncLoop()
  }, [ready, userId, session])

  const lastUser = useRef<string | null>(null)
  useEffect(() => {
    /*
     * Wait for auth to have an answer before acting on the lack of a session.
     *
     * On the first render `session` is null because it has not been restored
     * yet, not because anyone signed out — and treating that as a sign-out
     * ran `useTeams.reset()`, which cleared the selected team. The load that
     * followed then found `activeTeamId` already null, decided the stored
     * selection was stale and **deleted it from localStorage**, so every
     * refresh dropped the crew back to "Private — only me" for good.
     */
    if (!ready) return
    const before = lastUser.current
    lastUser.current = userId
    // Signed out, or somebody else signed in on a phone that was still open
    // for the last person.
    if (!userId || (before && before !== userId)) {
      // The passage — destination, route, the names of another crew's
      // waypoints — goes with the account. First, so the team reset below
      // does not look like a boat change to a route still being steered.
      useNavigation.getState().reset()
      useTaskSteer.getState().setTarget(null)
      useSearchPlan.getState().reset()
      useTeams.getState().reset()
      // The waypoint cache is deliberately NOT cleared here — it may hold an
      // unsynced queue, and its ownerId guard stops another account from
      // inheriting it. The tide station pin carries no such protection.
      useTides.getState().reset()
      useAdmin.getState().reset()
      useSupport.getState().reset()
    }
    if (!userId) return
    // A passage left on this phone by another account is not this crew's.
    useNavigation.getState().bindOwner(userId)
    useSavedRoutes.getState().bindOwner(userId)
    useSearchPlan.getState().bindOwner(userId)
    void useTeams.getState().load()
    void useWaypoints.getState().load()
    void useSarRecords.getState().load()
    void useIncidents.getState().load()
    void useVessels.getState().load()
    void useSearchReports.getState().load()
    void useAdmin.getState().check()
  }, [userId, session, ready])

  /*
   * An invite link: `?join=ABC123`.
   *
   * The code is the credential, so following the link is the whole consent —
   * asking again would be asking somebody to confirm the thing they just
   * tapped. The parameter is removed as soon as it has been used, so a
   * refresh does not replay it and the code does not sit in the address bar
   * of a phone that gets passed round a boat.
   *
   * It runs only once there is a session, which is what lets the link survive
   * the sign-in screen for somebody installing NavMate because of it.
   */
  useEffect(() => {
    if (!ready || !session) return
    const params = new URLSearchParams(window.location.search)
    const code = params.get('join')
    if (!code) return
    params.delete('join')
    const rest = params.toString()
    // Keeps the history entry's state: it is what the back button reads.
    window.history.replaceState(
      window.history.state,
      '',
      window.location.pathname + (rest ? `?${rest}` : '') + window.location.hash,
    )
    void (async () => {
      const { team, error } = await useTeams.getState().joinTeam(code.trim())
      if (error) {
        toast(error, 'error')
        return
      }
      if (team) {
        useTeams.getState().setActiveTeam(team.id)
        toast(`Joined ${team.name}`, 'success')
      }
    })()
  }, [session, ready])

  if (!ready) {
    return (
      <div className="grid min-h-full place-items-center text-slate-300">
        <Spinner />
      </div>
    )
  }

  if (!userId) {
    return (
      <>
        <AuthScreen />
        <Toast />
      </>
    )
  }

  if (recovering) {
    return (
      <>
        <RecoverPassword />
        <Toast />
      </>
    )
  }

  return (
    <div className="min-h-full">
      {/* This boat's fixes go to the search, and the other units come back —
          from here rather than from a map, because a crew reading the datum
          worksheet is still a unit on the search. */}
      <IncidentTelemetry />
      <NavigationEngine />
      <Header />
      <UpdateBanner />
      {signedOut && <SignedOutBanner />}
      <StorageBanner />
      {/* Clears the bottom bar and the strips above it. */}
      <main
        className={
          'mx-auto max-w-3xl px-3 pt-3 ' + CLEARANCE[strips]
        }
      >
        {tab === 'home' && <HomeTab onNavigate={goTo} />}
        {tab === 'incident' && <DatumTab section="incident" onNavigate={goTo} />}
        {tab === 'datum' && <DatumTab section="datum" onNavigate={goTo} />}
        {tab === 'clues' && <DatumTab section="clues" onNavigate={goTo} />}
        {/* A task from command being steered takes the place of the crew's own pattern. */}
        {tab === 'search' && (steeringTask ? <TaskSteerScreen /> : <SearchTab />)}
        {tab === 'track' && <TrackTab />}
        {tab === 'eta' && <EtaTab />}
        {tab === 'tides' && <TidesTab />}
        {tab === 'compass' && <CompassTab />}
        {tab === 'chart' && <ChartTab />}
        {tab === 'convert' && <ConvertTab />}
        {tab === 'waypoints' && <WaypointsTab />}
        {tab === 'team' && <TeamTab />}
        {tab === 'data' && <DataTab />}
        {tab === 'settings' && <SettingsTab />}
        {tab === 'help' && <HelpTab />}
        {tab === 'admin' && <AdminTab />}
      </main>

      {/* What a long press on any map in the app asked for — the sheet it
          opens, or the handover to the chart plotter. Here because both need
          something no map can reach: the tab, and a sheet that contains a map. */}
      <MapActionHost onNavigate={goTo} />
      {/* One waypoint sheet for the whole app, opened by tapping a waypoint
          in any list or on any map. */}
      <WaypointSheet />

      {/* The bottom bar: the main sections either side of the stamp button.
          Stamping is the one action that can be urgent, so it sits on every
          screen, in the same place, however far the page has scrolled. */}
      <div className="safe-bottom fixed inset-x-0 bottom-0 z-30 border-t border-white/10 bg-navy-950/95 backdrop-blur">
        {/* This crew's own SOS: whether command has it, on every screen. */}
        <SosBanner />
        <AlertBanner />
        <TaskSteerBanner />
        <PatternSteerBanner />
        {/* Above the bottom bar, so the clock is read on the way to the one
            control that is on every screen. It renders nothing at all unless
            the search already knows the water temperature and when the person
            went in. */}
        <SurvivalBanner />
        {showBanner && (
          <div className="pt-1.5">
            <NavBanner
              onOpen={() => {
                // On the Chart tab the card is only scrolled away: bring it back.
                if (tab === 'chart') window.scrollTo({ top: 0, behavior: 'smooth' })
                else goTo('chart')
              }}
            />
          </div>
        )}
        <div className="pt-1">
          <BottomBar />
        </div>
      </div>

      {/* Another crew's SOS, a Stand Down or an emergency message covers
          whatever screen is open until it is answered. */}
      <AlarmOverlay />

      <Toast />
    </div>
  )
}

/**
 * Nothing to draw — it exists so the telemetry and the command feeds run
 * wherever the crew is.
 */
function IncidentTelemetry() {
  useIncidentTelemetry()
  useIncidentFeeds()
  useAdoptOwnRecords()
  useAlertFeed()
  useTaskSteering()
  useOwnPattern()
  return null
}

/** The navigation engine, for the signed-in crew only. */
function NavigationEngine() {
  useNavigationEngine()
  return null
}

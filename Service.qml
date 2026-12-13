import QtQuick
import Quickshell
import Quickshell.Io
import "Model.js" as ClockModel
import "HeyModel.js" as HeyModel

// Shared HEY Calendar sync service, instantiated once per Omarchy shell via the
// `service` plugin kind. Every bar widget instance (across monitors) shares
// this cache and single `hey watch` connection.
Item {
  id: root

  property var shell: null
  property var settings: ({})
  // Local fallback instance stays inert when the shell provides a shared service.
  property bool active: true

  property bool probed: false
  property bool installed: true
  property bool authenticated: true
  property bool liveConnected: false
  property bool loading: false
  property string lastError: ""
  property date lastUpdated: new Date(0)

  // Map of "YYYY-MM-DD" -> array of HEY event objects (each tagged with `circled`).
  property var eventsByDate: ({})
  property var caldavEvents: []
  property bool nodeAvailable: false
  property bool nodeProbed: false
  property bool _caldavResetCache: false
  property bool caldavLoading: false
  property string caldavError: ""
  property bool caldavReady: false
  readonly property var sources: Array.isArray(setting("sources", ["hey"])) ? setting("sources", ["hey"]) : ["hey"]
  readonly property bool heyEnabled: sources.indexOf("hey") !== -1
  readonly property bool caldavEnabled: sources.indexOf("caldav") !== -1
  onSourcesChanged: {
    if (!heyEnabled) stopWatch()
    if (active && heyEnabled) ensureProbedAndLoaded()
    if (active && caldavEnabled) refreshCaldav()
    rebuildEventMap()
  }
  onSettingsChanged: {
    _caldavLastFetch = 0
    _caldavResetCache = true
    if (active && caldavEnabled) refreshCaldav()
  }

  readonly property bool liveUpdatesEnabled: setting("liveUpdates", true) !== false
  readonly property string openAction: {
    var v = String(setting("openAction", "app"))
    return (v === "app" || v === "browser" || v === "none") ? v : "app"
  }

  // Internal week cache: anchorDateKey -> array of circled events.
  property var _weekCache: ({})
  property var _weekCacheOrder: []
  property var _activeAnchors: []
  property var _fetchQueue: []
  property var _inFlight: ({})
  property int _generation: 0

  property string _probeStdout: ""
  property string _probeStderr: ""
  property bool _watchStopping: false
  property string _watchLastStderr: ""
  property int _watchRestartMs: 0
  property double _watchStartedAtMs: 0
  property double _watchWindowStartMs: 0
  property int _watchEventCount: 0
  property bool _watchRateLimited: false

  readonly property int refreshIntervalMs: 15 * 60 * 1000
  // Stale-while-revalidate window on panel open: keeps existing dots/circles
  // visible immediately while silently refreshing in the background to pick up
  // async external calendar imports (e.g. Google/Holiday subscriptions).
  readonly property int openStaleMs: 15 * 1000
  readonly property int watchEventLimit: 256
  readonly property int watchEventWindowMs: 1000
  readonly property int watchAbuseRestartMs: 60000

  function setting(name, fallback) {
    var value = settings ? settings[name] : undefined
    return value === undefined || value === null ? fallback : value
  }

  onActiveChanged: {
    if (!active) {
      stopWatch()
      return
    }
    if (heyEnabled) ensureProbedAndLoaded()
    if (caldavEnabled) refreshCaldav()
  }

  onLiveUpdatesEnabledChanged: {
    if (!active) return
    if (liveUpdatesEnabled && installed && authenticated) startWatch(false)
    else stopWatch()
  }

  Component.onCompleted: {
    if (active) {
      // Pre-warm the current month as soon as the shell starts so clicking
      // the clock shows circled dates immediately.
      var now = new Date()
      var grid = ClockModel.monthGrid(now.getFullYear(), now.getMonth(), 0, ClockModel.keyForDate(now))
      _activeAnchors = HeyModel.weekAnchorsForGrid(grid)
      if (heyEnabled) ensureProbedAndLoaded()
      if (caldavEnabled) refreshCaldav()
    }
  }

  function ensureProbedAndLoaded() {
    if (!active || !heyEnabled) return
    if (probeProcess.running) return
    _probeStdout = ""
    _probeStderr = ""
    probeProcess.running = true
  }

  // Called by Panel.qml whenever the visible month grid changes or panel opens.
  function ensureGrid(weeks) {
    if (!active) return
    var anchors = HeyModel.weekAnchorsForGrid(weeks)
    _activeAnchors = anchors
    if (caldavEnabled) refreshCaldav(false)
    if (!heyEnabled) return
    if (!probed) {
      ensureProbedAndLoaded()
      return
    }
    if (!installed || !authenticated) {
      // Retry probe when panel opens so logging in externally recovers automatically.
      ensureProbedAndLoaded()
      return
    }
    scheduleMissingAnchors(anchors)
  }

  // Invalidate cache and reload the currently active month grid (used on manual
  // refresh or live HEY watch updates). Keeps current UI state until new weeks arrive.
  function refreshAll() {
    if (!active) return
    if (caldavEnabled) refreshCaldav(true)
    if (!heyEnabled) return
    _generation++
    _weekCache = ({})
    _weekCacheOrder = []
    _fetchQueue = []
    _inFlight = ({})
    if (!probed || !installed || !authenticated) {
      ensureProbedAndLoaded()
      return
    }
    scheduleMissingAnchors(_activeAnchors)
  }

  // Background stale-while-revalidate for the visible month without wiping
  // cached weeks for other months or flickering the current UI.
  function revalidateActive() {
    if (!active) return
    if (!probed || !installed || !authenticated) {
      ensureProbedAndLoaded()
      return
    }
    if (!Array.isArray(_activeAnchors) || _activeAnchors.length === 0) return
    for (var i = 0; i < _activeAnchors.length; i++) {
      var key = _activeAnchors[i]
      if (!HeyModel.isDateKey(key)) continue
      if (_inFlight[key]) continue
      if (_fetchQueue.indexOf(key) !== -1) continue
      _fetchQueue.push(key)
    }
    dispatchWorkers()
  }

  function refreshIfStale() {
    if (!active) return
    if (caldavEnabled) refreshCaldav(false)
    if (!heyEnabled) return
    var age = Date.now() - (lastUpdated instanceof Date ? lastUpdated.getTime() : 0)
    if (!probed || !installed || !authenticated) {
      refreshAll()
    } else if (age >= refreshIntervalMs) {
      refreshAll()
    } else if (age >= openStaleMs) {
      revalidateActive()
    } else {
      scheduleMissingAnchors(_activeAnchors)
    }
  }

  function openDayInHey(dateKey) {
    if (openAction === "none") return
    var url = HeyModel.dayUrl(dateKey)
    if (!url) return
    if (openAction === "app") Quickshell.execDetached(["omarchy-launch-webapp", url])
    else Qt.openUrlExternally(url)
  }

  function rebuildEventMap() {
    var lists = []
    if (heyEnabled) for (var k in _weekCache) {
      if (Object.prototype.hasOwnProperty.call(_weekCache, k)) {
        lists.push(_weekCache[k])
      }
    }
    eventsByDate = HeyModel.buildDateEventMap(lists.concat(caldavEnabled ? [caldavEvents] : []))
  }

  function scheduleMissingAnchors(anchors) {
    if (!active || !installed || !authenticated) return
    if (!Array.isArray(anchors) || anchors.length === 0) return

    for (var i = 0; i < anchors.length; i++) {
      var key = anchors[i]
      if (!HeyModel.isDateKey(key)) continue
      if (Object.prototype.hasOwnProperty.call(_weekCache, key)) continue
      if (_inFlight[key]) continue
      if (_fetchQueue.indexOf(key) !== -1) continue
      _fetchQueue.push(key)
    }
    dispatchWorkers()
  }

  function dispatchWorkers() {
    if (!active || !installed || !authenticated) return
    var anyRunning = false
    for (var i = 0; i < workerPool.count; i++) {
      var worker = workerPool.itemAt(i)
      if (!worker) continue
      if (worker.busy) {
        anyRunning = true
        continue
      }
      if (_fetchQueue.length > 0) {
        var nextKey = _fetchQueue.shift()
        _inFlight[nextKey] = true
        worker.startFetch(nextKey, _generation)
        anyRunning = true
      }
    }
    loading = anyRunning || _fetchQueue.length > 0
  }

  function handleWorkerDone(anchorKey, gen, exitCode, stdout, stderr) {
    delete _inFlight[anchorKey]

    if (gen === _generation) {
      if (exitCode === 0) {
        var parsed = HeyModel.parseWeekEvents(stdout)
        if (parsed.ok) {
          _weekCache[anchorKey] = parsed.events
          var idx = _weekCacheOrder.indexOf(anchorKey)
          if (idx !== -1) _weekCacheOrder.splice(idx, 1)
          _weekCacheOrder.push(anchorKey)
          _weekCacheOrder = HeyModel.pruneWeekCache(_weekCache, _weekCacheOrder, HeyModel.MAX_CACHED_WEEKS)
          lastError = ""
          lastUpdated = new Date()
          rebuildEventMap()
        } else {
          lastError = HeyModel.cleanText(parsed.error || "Could not parse HEY week response", 140)
        }
      } else {
        var failure = HeyModel.parseWeekEvents(stdout)
        if (exitCode === 3 || failure.code === "auth") {
          authenticated = false
          stopWatch()
        } else {
          lastError = HeyModel.cleanText(failure.error || stderr || "Could not read HEY Calendar", 140)
        }
      }
    }

    dispatchWorkers()
  }

  function finishProbe(exitCode, stdout, stderr) {
    probed = true
    var text = String(stdout || "").trim()
    if (text === "missing") {
      installed = false
      authenticated = false
      rebuildEventMap()
      lastError = ""
      stopWatch()
      return
    }
    installed = true

    var auth = HeyModel.parseAuthStatus(text)
    if (!auth.ok) {
      authenticated = false
      lastError = HeyModel.cleanText(stderr || auth.error || "Could not check HEY status", 140)
      stopWatch()
      return
    }

    authenticated = auth.authenticated
    if (!authenticated) {
      rebuildEventMap()
      lastError = ""
      stopWatch()
      return
    }

    lastError = ""
    if (liveUpdatesEnabled) startWatch(false)
    scheduleMissingAnchors(_activeAnchors)
  }

  function startWatch(isRetry) {
    if (!active || !heyEnabled || !liveUpdatesEnabled || !installed || !authenticated) return
    if (watchProcess.running) return
    _watchStopping = false
    _watchRateLimited = false
    _watchLastStderr = ""
    _watchStartedAtMs = Date.now()
    if (!isRetry) _watchRestartMs = 0
    watchProcess.command = [
      "env", "HEY_NONINTERACTIVE=1",
      "hey", "watch", "--json",
      "--events",
      "recording_added,recording_updated,recording_deleted,calendar_added,calendar_updated,calendar_deleted,calendar_resync"
    ]
    watchProcess.running = true
  }

  function stopWatch() {
    watchRestartTimer.stop()
    watchDebounce.stop()
    liveConnected = false
    if (watchProcess.running) {
      _watchStopping = true
      watchProcess.running = false
    }
  }

  function handleWatchLine(line) {
    var now = Date.now()
    if (_watchWindowStartMs <= 0 || now - _watchWindowStartMs >= watchEventWindowMs) {
      _watchWindowStartMs = now
      _watchEventCount = 0
    }
    _watchEventCount++
    if (_watchEventCount > watchEventLimit) {
      _watchRateLimited = true
      liveConnected = false
      watchDebounce.stop()
      if (watchProcess.running) watchProcess.running = false
      calendarSyncFollowup.restart()
      return
    }

    var ev = HeyModel.parseWatchLine(line)
    if (!ev) return
    if (ev.isDisconnected) {
      liveConnected = false
      return
    }
    if (ev.isReady) {
      liveConnected = true
      return
    }
    if (ev.isCalendarChange) {
      watchDebounce.restart()
      if (ev.change === "calendar_added" || ev.change === "calendar_updated" || ev.change === "calendar_resync") {
        calendarSyncFollowup.restart()
      }
    }
  }

  function handleWatchExited(exitCode) {
    liveConnected = false
    watchDebounce.stop()
    if (_watchStopping) {
      _watchStopping = false
      return
    }
    if (!active || !heyEnabled || !liveUpdatesEnabled || !installed || !authenticated) return
    if (_watchRateLimited) {
      watchRestartTimer.interval = watchAbuseRestartMs
      watchRestartTimer.restart()
      return
    }
    if (exitCode === 3) {
      authenticated = false
      return
    }
    var ranForMs = Date.now() - _watchStartedAtMs
    _watchRestartMs = ranForMs > 60000 ? 2000 : Math.min(60000, Math.max(2000, _watchRestartMs * 2))
    watchRestartTimer.interval = _watchRestartMs
    watchRestartTimer.restart()
  }

  // Parallel CalDAV transport; Node handles timezone-aware iCalendar outside QML.
  property string _caldavWindow: ""
  property double _caldavLastFetch: 0
  function refreshCaldav(force) {
    if (!active || !caldavEnabled || caldavProcess.running || !_activeAnchors.length) return
    if (!nodeProbed) { if (!nodeProbe.running) nodeProbe.running = true; return }
    if (!nodeAvailable) { caldavError = "node-missing"; return }
    var from = _activeAnchors[0] + "T00:00:00Z"
    var last = _activeAnchors[_activeAnchors.length - 1]
    var to = new Date(Date.parse(last + "T00:00:00Z") + 7 * 86400000).toISOString()
    var windowKey = from + "/" + to
    if (!force && windowKey === _caldavWindow && Date.now() - _caldavLastFetch < refreshIntervalMs) return
    var transportUrl = String(Qt.resolvedUrl("caldav-transport.js"))
    if (!/^file:\/\/\/.+/.test(transportUrl)) {
      caldavError = "CalDAV transport path is invalid"
      return
    }
    var transportPath = transportUrl.replace(/^file:\/\//, "")
    _caldavWindow = windowKey
    caldavLoading = true
    caldavProcess.command = ["node", transportPath, JSON.stringify({
      from: from, to: to,
      caldavCalendarUrls: setting("caldavCalendarUrls", []),
      caldavCircledCategories: setting("caldavCircledCategories", []),
      caldavCircledCalendars: setting("caldavCircledCalendars", []),
      resetCache: _caldavResetCache
    })]
    _caldavResetCache = false
    caldavProcess.running = true
  }

  Process {
    id: nodeProbe
    running: false
    command: ["bash", "-c", "command -v node >/dev/null 2>&1"]
    onExited: function(exitCode) {
      root.nodeProbed = true
      root.nodeAvailable = exitCode === 0
      if (root.nodeAvailable) root.refreshCaldav(false)
      else root.caldavError = "node-missing"
    }
  }

  Process {
    id: caldavProcess
    running: false
    command: []
    stdout: StdioCollector { id: caldavOutput; waitForEnd: true }
    stderr: StdioCollector { waitForEnd: true }
    onExited: function(exitCode) {
      root.caldavLoading = false
      try {
        var response = JSON.parse(caldavOutput.text)
        if (exitCode !== 0 || !response.ok || !Array.isArray(response.events)) throw Error(response.error || "CalDAV sync failed")
        root.caldavEvents = response.events
        root.caldavError = response.errors && response.errors.length ? "Some CalDAV calendars failed; previous events retained" : ""
        root.caldavReady = true
        root._caldavLastFetch = Date.now()
        root.rebuildEventMap()
      } catch (e) { root.caldavError = "CalDAV sync failed; previous events retained" }
      if (root._activeAnchors.length && root._caldavWindow.indexOf(root._activeAnchors[0] + "T00:00:00Z/") !== 0)
        Qt.callLater(function() { root.refreshCaldav(false) })
    }
  }

  Timer {
    interval: root.refreshIntervalMs
    running: root.active && root.caldavEnabled
    repeat: true
    onTriggered: root.refreshCaldav(true)
  }

  // Periodic safety-net refresh alongside live `hey watch`.
  Timer {
    id: periodicRefreshTimer
    interval: root.refreshIntervalMs
    repeat: true
    running: root.active && root.heyEnabled && root.installed && root.authenticated
    onTriggered: root.refreshAll()
  }

  Timer {
    id: watchDebounce
    interval: 400
    repeat: false
    onTriggered: root.refreshAll()
  }

  // External calendar subscriptions finish importing events a few seconds after
  // `calendar_added` fires; re-check silently so all-day/holiday imports appear.
  Timer {
    id: calendarSyncFollowup
    interval: 5000
    repeat: false
    onTriggered: root.refreshAll()
  }

  Timer {
    id: watchRestartTimer
    repeat: false
    onTriggered: root.startWatch(true)
  }

  // Probe whether `hey` is installed and signed in without touching the network.
  Process {
    id: probeProcess
    running: false
    command: [
      "bash", "-c",
      "command -v hey >/dev/null 2>&1 || { printf missing; exit 0; }; HEY_NONINTERACTIVE=1 timeout 10 hey auth status --json"
    ]
    stdout: StdioCollector {
      id: probeStdout
      waitForEnd: true
      onStreamFinished: root._probeStdout = text
    }
    stderr: StdioCollector {
      id: probeStderr
      waitForEnd: true
      onStreamFinished: root._probeStderr = text
    }
    onExited: function(exitCode) {
      root.finishProbe(
        exitCode,
        String(probeStdout.text || root._probeStdout || ""),
        String(probeStderr.text || root._probeStderr || "")
      )
    }
  }

  // Live websocket subscription to HEY Calendar changes.
  Process {
    id: watchProcess
    running: false
    command: []
    stdout: SplitParser {
      onRead: function(data) { root.handleWatchLine(data) }
    }
    stderr: SplitParser {
      onRead: function(data) { root._watchLastStderr = HeyModel.cleanText(data, 180) }
    }
    onExited: function(exitCode) { root.handleWatchExited(exitCode) }
  }

  // Bounded 4-worker pool to fetch visible week windows in parallel without
  // shell interpolation or unbounded subprocess spawning.
  Repeater {
    id: workerPool
    model: 4

    Item {
      id: workerItem
      property bool busy: workerProc.running
      property string currentAnchor: ""
      property int currentGen: 0
      property string outBuf: ""
      property string errBuf: ""

      function startFetch(anchorKey, gen) {
        currentAnchor = anchorKey
        currentGen = gen
        outBuf = ""
        errBuf = ""
        workerProc.command = [
          "timeout", "15",
          "env", "HEY_NONINTERACTIVE=1",
          "hey", "event", "week", anchorKey, "--all", "--json"
        ]
        workerProc.running = true
      }

      Process {
        id: workerProc
        running: false
        command: []
        stdout: StdioCollector {
          id: workerStdout
          waitForEnd: true
          onStreamFinished: workerItem.outBuf = text
        }
        stderr: StdioCollector {
          id: workerStderr
          waitForEnd: true
          onStreamFinished: workerItem.errBuf = text
        }
        onExited: function(exitCode) {
          root.handleWorkerDone(
            workerItem.currentAnchor,
            workerItem.currentGen,
            exitCode,
            String(workerStdout.text || workerItem.outBuf || ""),
            String(workerStderr.text || workerItem.errBuf || "")
          )
        }
      }
    }
  }
}

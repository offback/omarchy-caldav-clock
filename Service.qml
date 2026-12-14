import QtQuick
import Quickshell
import Quickshell.Io
import "Model.js" as ClockModel
import "EventsModel.js" as EventsModel

// Shared CalDAV sync service, instantiated once per shell.
// Bar widgets across monitors share the same event snapshot.
Item {
  id: root

  property var shell: null
  property var settings: ({})
  // Local fallback instance stays inert when the shell provides a shared service.
  property bool active: true

  // Events remain visible while a refresh is pending or fails.
  property var eventsByDate: ({})
  property var caldavEvents: []
  property var calendars: []
  property string zone: ""
  property var _reply: null
  property string _input: ""
  property bool nodeAvailable: false
  property bool nodeProbed: false
  property bool _caldavResetCache: false
  property bool _caldavPending: false
  property bool caldavLoading: false
  property string caldavError: ""
  property bool caldavReady: false
  onSettingsChanged: {
    _caldavLastFetch = 0
    _caldavResetCache = true
    if (caldavLoading) { _caldavPending = true; return }
    if (active) refreshCaldav()
  }

  property var _activeAnchors: []
  readonly property int refreshIntervalMs: 15 * 60 * 1000

  function setting(name, fallback) {
    var value = settings ? settings[name] : undefined
    return value === undefined || value === null ? fallback : value
  }

  onActiveChanged: if (active) refreshCaldav()

  Component.onCompleted: {
    if (active) {
      var now = new Date()
      var grid = ClockModel.monthGrid(now.getFullYear(), now.getMonth(), 0, ClockModel.keyForDate(now))
      _activeAnchors = EventsModel.weekAnchorsForGrid(grid)
      refreshCaldav()
    }
  }

  function ensureGrid(weeks) {
    if (!active) return
    _activeAnchors = EventsModel.weekAnchorsForGrid(weeks)
    refreshCaldav(false)
  }

  function refreshAll() { refreshCaldav(true) }
  function refreshIfStale() { refreshCaldav(false) }
  function rebuildEventMap() {
    eventsByDate = EventsModel.buildDateEventMap([caldavEvents])
  }

  // CalDAV transport; Node handles timezone-aware iCalendar outside QML.
  property string _caldavWindow: ""
  property double _caldavLastFetch: 0
  function refreshCaldav(force) {
    if (!active || !_activeAnchors.length) return
    if (caldavLoading) { if (force || _reply) _caldavPending = true; return }
    if (!nodeProbed) { if (!nodeProbe.running) nodeProbe.running = true; return }
    if (!nodeAvailable) { caldavError = "node-missing"; return }
    var range = EventsModel.syncWindow(_activeAnchors)
    var from = range.from, to = range.to
    var windowKey = from + "/" + to
    if (!force && windowKey === _caldavWindow && Date.now() - _caldavLastFetch < refreshIntervalMs) return
    _caldavWindow = windowKey
    if (startWorker({
      from: from, to: to,
      caldavCircledCategories: setting("caldavCircledCategories", []),
      caldavCircledCalendars: setting("caldavCircledCalendars", []),
      resetCache: _caldavResetCache
    }, null)) _caldavResetCache = false
  }

  function edit(request, callback) {
    if (!active || !nodeAvailable || caldavLoading || !request.action) return false
    return startWorker(request, callback)
  }

  function startWorker(request, callback) {
    const url = String(Qt.resolvedUrl("caldav-transport.js"))
    if (!url.startsWith("file:///")) { caldavError = "configuration-failure"; return false }
    // A literal '%' in the plugin path makes decodeURIComponent throw; never leave
    // caldavLoading latched, or refresh/edit stay refused until the shell restarts.
    let worker = ""
    try { worker = decodeURIComponent(url.slice(7)) } catch (e) { worker = "" }
    if (!worker) { caldavError = "configuration-failure"; return false }
    request.caldavCalendarUrls = setting("caldavCalendarUrls", [])
    _input = JSON.stringify(request) + "\n"
    _reply = callback
    caldavLoading = true
    caldavProcess.command = ["node", worker, "--stdin"]
    caldavProcess.stdinEnabled = true
    caldavProcess.running = true
    return true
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
    onStarted: {
      write(root._input)
      root._input = ""
      stdinEnabled = false
    }
    running: false
    command: []
    stdout: StdioCollector { id: caldavOutput; waitForEnd: true }
    stderr: StdioCollector { waitForEnd: true }
    onExited: function(exitCode) {
      const callback = root._reply
      root._reply = null
      root._input = ""
      root.caldavLoading = false
      var response = null
      try { response = JSON.parse(caldavOutput.text) } catch (e) {}
      if (callback) {
        if (!response || (exitCode !== 0 && response.ok)) response = {ok:false, code:"transport"}
        if (response.ok && response.resetCache) {
          root.caldavEvents = []
          root.rebuildEventMap()
          root._caldavResetCache = true
          root._caldavPending = true
        }
        if (root._caldavPending) {
          root._caldavPending = false
          Qt.callLater(root.refreshAll)
        }
        callback(response)
        return
      }
      try {
        if (exitCode !== 0 || !response.ok || !Array.isArray(response.events)) {
          root.caldavError = response.code || "configuration-failure"
        } else {
          root.caldavEvents = response.events
          root.calendars = response.calendars || []
          root.zone = response.zone || ""
          root.caldavError = response.code || ""
          root.caldavReady = true
          root._caldavLastFetch = Date.now()
          root.rebuildEventMap()
        }
      } catch (e) { root.caldavError = "CalDAV sync failed; previous events retained" }
      const current = root._activeAnchors.length ? EventsModel.syncWindow(root._activeAnchors) : null
      if (root._caldavPending || (current && root._caldavWindow !== current.from + "/" + current.to)) {
        root._caldavPending = false
        Qt.callLater(root.refreshAll)
      }
    }
  }

  Timer {
    interval: root.refreshIntervalMs
    running: root.active
    repeat: true
    onTriggered: root.refreshCaldav(true)
  }

}

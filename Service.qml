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
  // One slot per distinct visible grid, shared by panels on the same month.
  property var _windows: []
  property var _inFlight: null
  property string _accountKey: ""
  property int _generation: 0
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
  property string failedResource: ""
  property bool caldavReady: false
  property string _syncSettings: ""
  onSettingsChanged: {
    // Different panels can assign equivalent settings objects to this service.
    const signature = JSON.stringify([setting("caldavCalendarUrls", []),
      setting("caldavCircledCategories", []), setting("caldavCircledCalendars", [])])
    if (signature === _syncSettings) return
    _syncSettings = signature
    invalidateWindows()
    _caldavResetCache = true
    if (caldavLoading) { _caldavPending = true; return }
    if (active) refreshCaldav()
  }

  readonly property int refreshIntervalMs: 15 * 60 * 1000

  function setting(name, fallback) {
    var value = settings ? settings[name] : undefined
    return value === undefined || value === null ? fallback : value
  }

  onActiveChanged: if (active) refreshCaldav()

  Component.onCompleted: {
    if (active && !_windows.length) {
      var now = new Date()
      var grid = ClockModel.monthGrid(now.getFullYear(), now.getMonth(), 0, ClockModel.keyForDate(now))
      ensureGrid(grid, root)
    }
  }

  function ensureGrid(weeks, owner) {
    if (!active) return
    const anchors = EventsModel.weekAnchorsForGrid(weeks)
    if (!anchors.length) return
    const range = EventsModel.syncWindow(anchors)
    const key = range.from + "/" + range.to
    const slot = _windows.find(w => w.key === key) || {
      key: key, range: range, owners: [], events: [], fetched: 0, error: "", queued: false
    }
    owner = owner || root
    // Drop the startup placeholder once a real panel registers.
    for (const w of _windows) w.owners = w.owners.filter(o => o && o !== root && o !== owner)
    slot.owners.push(owner)
    _windows = _windows.filter(w => w !== slot && w.owners.length).concat([slot])
    rebuildEventMap()
    if (slot !== _inFlight && Date.now() - slot.fetched >= refreshIntervalMs) slot.queued = true
    runNext()
  }

  function releaseGrid(owner) {
    for (const w of _windows) w.owners = w.owners.filter(o => o && o !== owner)
    _windows = _windows.filter(w => w.owners.length)
    rebuildEventMap()
  }

  function coversDay(day) {
    return _windows.some(w => w.fetched && day > w.range.from.slice(0, 10)
      && day < EventsModel.addDaysToKey(w.range.to.slice(0, 10), -1))
  }

  function invalidateWindows() {
    _generation++
    calendars = []
    for (const w of _windows) {
      w.events = []
      w.fetched = 0
      w.error = ""
    }
    rebuildEventMap()
  }

  function rebuildEventMap() {
    eventsByDate = EventsModel.buildDateEventMap(_windows.map(w => w.events))
    caldavReady = _windows.some(w => w.fetched > 0)
    const failed = _windows.find(w => w.error)
    failedResource = failed && failed.resource ? failed.resource : ""
    caldavError = failed ? failed.error : ""
  }

  function refreshAll() { refreshCaldav(true) }
  function refreshCaldav(force) {
    if (!active) return
    for (const w of _windows) {
      if (force || Date.now() - w.fetched >= refreshIntervalMs) w.queued = true
    }
    runNext()
  }

  function runNext() {
    if (!active || caldavLoading) return
    const slot = _windows.find(w => w.queued)
    if (!slot) return
    if (!nodeProbed) { if (!nodeProbe.running) nodeProbe.running = true; return }
    if (!nodeAvailable) { caldavError = "node-missing"; return }
    slot.queued = false
    slot.generation = _generation
    _inFlight = slot
    if (startWorker({
      from: slot.range.from, to: slot.range.to,
      caldavCircledCategories: setting("caldavCircledCategories", []),
      caldavCircledCalendars: setting("caldavCircledCalendars", []),
      resetCache: _caldavResetCache
    }, null)) _caldavResetCache = false
    else _inFlight = null
  }

  function finishSync(response, exitCode) {
    const slot = _inFlight
    _inFlight = null
    if (!slot || slot.generation !== _generation) return
    if (response && response.accountKey && _accountKey !== response.accountKey) {
      if (_accountKey) {
        invalidateWindows()
        for (const w of _windows) if (w !== slot) w.queued = true
      }
      _accountKey = response.accountKey
    }
    // A denial in one window must also revoke cached copies on other bars.
    const denied = ((response && response.errors) || []).filter(e => /^http (401|403)$/.test(e.reason))
    if (denied.length) {
      for (const w of _windows) {
        w.events = w.events.filter(event => !denied.some(e => event.key.startsWith("caldav|" + e.url + "|")))
        w.fetched = 0
        w.error = "http-error"
        w.resource = ""
      }
      calendars = calendars.filter(c => !denied.some(e => e.url === c.calendarUrl))
      rebuildEventMap()
    }
    if (!_windows.includes(slot)) return
    const valid = exitCode === 0 && response && response.ok && Array.isArray(response.events)
    slot.error = (response && response.code) || (valid ? "" : "configuration-failure")
    const problem = response && (response.errors || []).find(e => e.href)
    slot.resource = problem ? EventsModel.safeDisplayText(problem.href.split("/").pop(), 80) : ""
    slot.fetched = slot.error ? 0 : Date.now()
    if (valid) {
      slot.events = response.events
      calendars = (response.calendars || []).filter(c => !denied.some(e => e.url === c.calendarUrl))
      zone = response.zone || ""
    }
    rebuildEventMap()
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
          root.invalidateWindows()
          root._caldavResetCache = true
          root._caldavPending = true
        }
        if (root._caldavPending) {
          root._caldavPending = false
          Qt.callLater(root.refreshAll)
        } else Qt.callLater(root.runNext)
        callback(response)
        return
      }
      root.finishSync(response, exitCode)
      if (root._caldavPending) {
        root._caldavPending = false
        Qt.callLater(root.refreshAll)
      } else Qt.callLater(root.runNext)
    }
  }

  Timer {
    interval: root.refreshIntervalMs
    running: root.active
    repeat: true
    onTriggered: root.refreshCaldav(true)
  }

}
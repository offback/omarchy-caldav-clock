import QtQuick
import "EventsModel.js" as Dates

// Lives outside KeyboardPanel's loader. Closing the popup doesn't discard edits.
QtObject {
  id: state
  required property var service
  required property var strings
  property string day: ""
  readonly property var events: service.eventsByDate[day] || []
  readonly property var writable: service.calendars.filter(c => c.rights.create === true)
  property var selected: null
  property var resource: null
  property string calendar: ""
  property bool form: false
  property bool busy: false
  property bool confirming: false
  property bool canDelete: false
  property bool canUpdate: false
  property bool locked: false
  property string message: ""
  property string title: ""
  property string originalTitle: ""
  property string location: ""
  property string description: ""
  property string startDate: ""
  property string endDate: ""
  property string startTime: ""
  property string endTime: ""
  property string zone: ""
  property bool allDay: false

  function t(key) { return strings.t("editor." + key) }
  function show(key) {
    if (busy || form) return
    back()
    day = key
    if (service.caldavReady && !service.caldavLoading && !service.caldavError
        && service.coversDay(day) && !events.length && writable.length) add()
  }
  function back() {
    if (busy) return
    form = confirming = locked = canUpdate = canDelete = false
    selected = resource = null
    message = originalTitle = title = location = description = calendar = ""
  }
  function fill(d) {
    originalTitle = title = d.title
    description = d.description
    location = d.location
    allDay = d.allDay
    zone = d.zone || service.zone
    startDate = d.start.slice(0, 10)
    endDate = allDay ? Dates.addDaysToKey(d.end, -1) : d.end.slice(0, 10)
    startTime = allDay ? "09:00" : d.start.slice(11)
    endTime = allDay ? "10:00" : d.end.slice(11)
    form = true
  }
  function add() {
    if (!writable.length || busy || form) return
    back()
    calendar = writable[0].calendarUrl
    canUpdate = true
    fill({title:"", description:"", location:"", allDay:false, zone:service.zone,
          start:day + "T09:00", end:day + "T10:00"})
  }
  function selectEvent(item) {
    if (busy || form) return
    back()
    selected = item
    if (!item.resource) { message = t("unsupported"); return }
    submit({action:"load", resource:item.resource})
  }
  function save() {
    if (busy || locked || !form || !canUpdate || confirming) return
    if (!resource && !writable.some(c => c.calendarUrl === calendar)) {
      message = t("readonly")
      return
    }
    const request = resource ? {action:"update", resource:resource} : {action:"create", calendarUrl:calendar}
    request.draft = {title:title, location:location, description:description, allDay:allDay, zone:zone,
      start:allDay ? startDate : startDate + "T" + startTime,
      end:allDay ? Dates.addDaysToKey(endDate, 1) : endDate + "T" + endTime}
    submit(request)
  }
  function removeEvent() {
    if (!busy && !locked && resource && canDelete && confirming)
      submit({action:"delete", resource:resource, confirmed:true})
  }
  function submit(request) {
    busy = true
    confirming = false
    message = ""
    const loading = request.action === "load"
    if (!service.edit(request, function(result) {
      state.busy = false
      if (result.ok && loading && result.draft && result.resource) {
        state.resource = result.resource
        state.canUpdate = result.canUpdate === true
        state.canDelete = result.canDelete === true
        state.fill(result.draft)
        if (!state.canUpdate) state.message = state.t("readonly")
      } else if (result.ok && !loading && result.resetCache) {
        state.back()
        state.day = ""
      } else {
        const code = result.code || "transport"
        state.locked = !loading && ["conflict", "transport", "weak-etag"].includes(code)
        state.message = ["unsupported", "conflict", "transport", "invalid-date", "invalid-range",
                         "invalid-text", "invalid-zone", "ambiguous-time", "authorization", "read-only",
                         "invalid-resource", "weak-etag"].includes(code) ? state.t(code) : state.t("failed")
      }
    })) {
      busy = false
      message = t("failed")
    }
  }
}

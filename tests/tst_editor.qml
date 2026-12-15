import QtQuick
import QtTest
import ".."
import "../EventsModel.js" as Dates

TestCase {
  name: "NativeDay"
  width: 500; height: 600
  visible: true
  when: windowShown
  QtObject {
    id: mock
    property var eventsByDate: ({})
    property var calendars: [{name:"Locked",rights:{}}, {name:"Work",calendarUrl:"mock",rights:{create:true}}]
    property string zone: "UTC"
    property bool caldavLoading: false
    property bool caldavReady: true
    function coversDay(day) { return day >= "2028-02-01" && day <= "2028-03-10" }
    property string caldavError: ""
    property string failedResource: ""
    property var sent
    property var answer
    function edit(request, callback) { sent = request; answer = callback; return true }
    function t(key) { return key }
  }
  EventSession { id: session; service: mock; strings: mock }
  EventView { id: view; anchors.fill: parent; session: session }
  function test_onlyAutoAddKnownEmptyDay() {
    mock.caldavReady = false
    session.show("2028-02-28")
    const premature = session.form
    session.back()
    mock.caldavReady = true
    session.show("2030-01-01")
    const outside = session.form
    session.back()
    verify(!premature && !outside)
  }
  function test_waitForSync() {
    mock.caldavLoading = true
    session.show("2028-02-28")
    verify(!session.form)
    mock.caldavLoading = false
    session.back()
  }
  function test_unresolvedZoneWarning() {
    const ev = {title:"Trip",calendarName:"Work",startsAt:"2026-03-10T12:00:00Z",endsAt:"2026-03-10T13:00:00Z", zoneUnresolved:true}
    const labels = {zoneUnresolved:"Check timezone"}
    verify(view.summary(ev).includes("clock.zoneUnresolved"))
    verify(Dates.formatDayTooltip([ev], labels).includes("Check timezone"))
    ev.zoneUnresolved = false
    verify(!view.summary(ev).includes("clock.zoneUnresolved"))
    verify(!Dates.formatDayTooltip([ev], labels).includes("Check timezone"))
  }
  function test_dates() {
    const range = Dates.syncWindow(["2028-02-28", "2028-03-06"])
    compare(range.from, "2028-02-27T00:00:00Z")
    compare(range.to, "2028-03-14T00:00:00Z")
    const text = view.summary({title:"Trip",calendarName:"Work",allDay:true,
      startsAt:"2028-02-28T00:00:00Z", endsAt:"2028-02-29T00:00:00Z"})
    verify(text.endsWith("2028-02-28 → 2028-02-29"))
  }
  function test_flow() {
    const day = "2028-02-29"
    session.show(day)
    compare(session.calendar, "mock")
    const field = findChild(this, "eventTitle")
    field.forceActiveFocus()
    keyClick(Qt.Key_L)
    compare(session.title, "l")
    session.title = "Lunch"
    compare(field.text, "Lunch")
    const toggle = findChild(this, "allDayToggle")
    tryVerify(() => toggle && toggle.visible && toggle.width > 0)
    mouseClick(toggle)
    verify(session.allDay)
    const save = findChild(this, "saveEvent")
    verify(save.visible)
    mouseClick(save)
    compare(mock.sent.action, "create")
    compare(mock.sent.draft.end, "2028-03-01")
    mock.answer({ok:false,code:"invalid-text"})
    compare(session.title, "Lunch")
    session.save()
    mock.answer({ok:true,resetCache:true})
    const item = {title:"Old",calendarName:"Work",resource:{etag:"old"},startsAt:day,endsAt:day}
    mock.eventsByDate = {"2028-02-29":[item]}
    session.show(day)
    verify(!session.form)
    session.selectEvent(item)
    compare(mock.sent.action,"load")
    mock.answer({ok:true,resource:{etag:"fresh"},canUpdate:true,canDelete:true,
      draft:{title:"Fresh",location:"",description:"",allDay:false,start:day+"T10:00:15",end:day+"T11:00:00",zone:"UTC"}})
    session.save()
    compare(mock.sent.resource.etag,"fresh")
    compare(mock.sent.draft.start,day+"T10:00:15")
    mock.answer({ok:false,code:"conflict"})
    compare(session.title,"Fresh")
    session.removeEvent()
    compare(mock.sent.action,"update")
    session.back()
    session.selectEvent(item)
    mock.answer({ok:true,resource:item.resource,canUpdate:false,canDelete:true,
      draft:{title:"Fresh",location:"",description:"",allDay:true,start:day,end:"2028-03-01",zone:""}})
    session.save()
    session.removeEvent()
    compare(mock.sent.action,"load")
    session.confirming = true
    session.removeEvent()
    compare(mock.sent.action,"delete")
    verify(mock.sent.confirmed)
    mock.answer({ok:true,resetCache:true})
  }
  // Guards the panel Escape regression: only real text focus may block keys.
  function test_inputFocusedTracksTextField() {
    session.back()
    session.show("2028-03-02")
    const field = findChild(this, "eventTitle")
    tryVerify(() => field && field.visible && field.width > 0)
    verify(!view.inputFocused)
    field.forceActiveFocus()
    tryVerify(() => view.inputFocused, 2000)
    session.back()
    tryVerify(() => !view.inputFocused, 2000)
  }
}

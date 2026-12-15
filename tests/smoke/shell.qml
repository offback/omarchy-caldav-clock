import QtQuick
import Quickshell
import "fixture" as Clock

// Offscreen smoke test for the CalDAV sync + native editor path.
// Do not run this in place: quickshell refuses imports outside its config folder,
// so run.sh assembles this file plus a fixture/ of symlinks in a temp dir.
// Prints "Smoke passed" and exits 0 when sync, create and cache reset all land.
ShellRoot {
  QtObject { id: january }
  Clock.Service {
    id: svc
    settings: ({caldavCalendarUrls:['mock']})
    property int stage: 0
    function grid(day) { return [{days:[{key:day}]}] }
    Timer { interval: 8000; running: true; onTriggered: Qt.exit(4) }
    onCaldavLoadingChanged: if (!caldavLoading) Qt.callLater(check)
    function check() {
      if (stage === 0 && caldavReady) {
        stage = 1
        ensureGrid(grid('2028-01-01'), january)
      } else if (stage === 1 && eventsByDate['2028-01-01']) {
        stage = 2
        ensureGrid(grid('2028-08-01'), session)
      } else if (stage === 2 && caldavError === 'timeout') {
        stage = 3
        ensureGrid(grid('2028-08-01'), session)
      } else if (stage === 3 && eventsByDate['2028-08-01']) {
        if (!eventsByDate['2028-01-01'] || !coversDay('2028-01-01') || coversDay('2028-02-29')) { Qt.exit(5); return }
        stage = 4
        ensureGrid(grid('2028-02-29'), session)
      } else if (stage === 4 && coversDay('2028-02-29')) {
        if (eventsByDate['2028-08-01']) { Qt.exit(6); return }
        releaseGrid(january)
        if (eventsByDate['2028-01-01'] || !coversDay('2028-02-29')) { Qt.exit(7); return }
        stage = 5
        session.show('2028-02-29')
        session.title = 'Example'
        session.save()
      } else if (stage === 5 && !session.day && zone === 'Reset' && !caldavLoading && !_caldavResetCache) {
        stage = 6
        ensureGrid(grid('2028-04-01'), session)
      } else if (stage === 6 && caldavError) {
        if (failedResource !== 'bad.ics' || coversDay('2028-04-01') || !eventsByDate['2028-04-01']) { Qt.exit(8); return }
        console.log('Smoke passed')
        Qt.quit()
      }
    }
  }
  Clock.EventSession { id:session; service:svc; strings: QtObject {function t(key){return key}} }
}

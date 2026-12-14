import QtQuick
import Quickshell
import "fixture" as Clock

// Offscreen smoke test for the CalDAV sync + native editor path.
// Do not run this in place: quickshell refuses imports outside its config folder,
// so run.sh assembles this file plus a fixture/ of symlinks in a temp dir.
// Prints "Smoke passed" and exits 0 when sync, create and cache reset all land.
ShellRoot {
  Clock.Service {
    id: svc
    settings: ({caldavCalendarUrls:['mock']})
    property int stage: 0
    onCaldavErrorChanged: if (caldavError) Qt.exit(2)
    onCaldavLoadingChanged: if (!caldavLoading) Qt.callLater(check)
    function check() {
      if (stage === 0 && caldavReady) {
        stage = 1
        session.show('2028-02-29')
        session.title = 'Example'
        session.save()
      } else if (stage === 1 && !session.day && zone === 'Reset' && !caldavLoading && !_caldavResetCache) {
        console.log('Smoke passed')
        Qt.quit()
      }
    }
  }
  Clock.EventSession { id:session; service:svc; strings: QtObject {function t(key){return key}} }
}

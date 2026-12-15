import QtQuick
import Quickshell
import qs.Commons
import qs.Commons as Commons
import qs.Ui
import "Model.js" as Model
import "EventsModel.js" as EventsModel

// Omarchy clock calendar popup with CalDAV event indicators.
Panel {
  id: root
  moduleName: "offback.caldav-clock"
  ipcTarget: "omarchy.clock"
  manageIpc: false

  property var anchorItem: null
  property var hostWidget: null
  readonly property var barIdentity: hostWidget || root

  // Optional static map `{ "YYYY-MM-DD": [event, ...] }` for offline previews.
  property var previewCircledDates: null

  Commons.Translations {
    id: strings
    directory: Qt.resolvedUrl("i18n")
  }

  // ---- Shared CalDAV service (one per shell across all monitors), with a
  //      local fallback when instantiated standalone.
  readonly property var sharedService: bar && bar.shell && typeof bar.shell.serviceFor === "function"
    ? bar.shell.serviceFor(root.moduleName)
    : null
  readonly property var service: sharedService || localService

  function pushServiceSettings() {
    if (service) service.settings = root.settings
  }

  Component.onDestruction: if (service) service.releaseGrid(root)
  onSettingsChanged: pushServiceSettings()
  onServiceChanged: {
    pushServiceSettings()
    if (service && !previewCircledDates) service.ensureGrid(root.weeks, root)
  }

  Service {
    id: localService
    active: root.sharedService === null && root.previewCircledDates === null
  }

  // ---- Clock display preferences from shell.json
  readonly property string circleStyle: {
    var v = String(setting("circleStyle", "handdrawn"))
    return v === "ring" ? "ring" : "handdrawn"
  }
  readonly property string circleColorMode: {
    var v = String(setting("circleColor", "accent"))
    return (v === "calendar") ? v : "accent"
  }
  readonly property string openAction: {
    var v = String(setting("openAction", "native"))
    return (v === "app" || v === "browser" || v === "none") ? v : "native"
  }

  readonly property var activeEventsByDate: previewCircledDates !== null
    ? previewCircledDates
    : (service ? service.eventsByDate : ({}))


  readonly property string caldavStatusNotice: {
    if (previewCircledDates !== null || !service) return ""
    if (service.caldavError === "node-missing") return strings.t("caldav.nodeMissing")
    if (service.caldavError === "credential-missing") return strings.t("caldav.credentialMissing")
    if (service.caldavError === "credential-unreadable") return strings.t("caldav.credentialUnreadable")
    if (service.caldavError === "credential-mode") return strings.t("caldav.credentialMode")
    if (service.caldavError === "credential-origin-missing") return strings.t("caldav.originMissing")
    if (service.caldavError === "credential-origin-invalid") return strings.t("caldav.originInvalid")
    if (service.caldavError === "credential-origin-not-allowed") return strings.t("caldav.originNotAllowed")
    if (service.caldavError === "origin-mismatch") return strings.t("caldav.originMismatch")
    if (service.caldavError === "password-command-invalid") return strings.t("caldav.passwordCommandInvalid")
    if (service.caldavError === "response-cap-exceeded") return strings.t("caldav.limit")
    if (service.failedResource) return strings.t("caldav.partial").arg(service.failedResource)
    if (service.caldavError) return strings.t("caldav.error")
    if (!service.caldavReady && !service.caldavLoading) return strings.t("caldav.setup")
    return ""
  }

  // ---- Today. The wall clock keeps this honest across midnight so the
  //      highlight rolls over without the panel being reopened.
  property date today: new Date()
  readonly property string todayKey: Model.keyForDate(today)

  property int viewYear: today.getFullYear()
  property int viewMonth: today.getMonth()
  property real wheelAccumulator: 0

  readonly property date viewDate: new Date(viewYear, viewMonth, 1, 12)
  readonly property bool viewingCurrentMonth: viewYear === today.getFullYear() && viewMonth === today.getMonth()

  readonly property real yearDone: Model.yearProgress(today.getFullYear(), today.getMonth(), today.getDate())
  readonly property int yearDonePercent: Model.yearProgressPercent(today.getFullYear(), today.getMonth(), today.getDate())

  readonly property int birthYear: Model.parseBirthYear(setting("birthYear", 0), today.getFullYear())
  readonly property int age: Model.ageFromBirthYear(birthYear, today.getFullYear())
  readonly property int lifeExpectancy: Model.parseLifeExpectancy(setting("lifeExpectancy", 0))
  readonly property real lifeDone: Model.lifeProgress(age, lifeExpectancy)
  readonly property int lifeDonePercent: Model.lifeProgressPercent(age, lifeExpectancy)
  property bool editingLife: false

  readonly property int weekStart: Model.normalizedWeekStart(setting("weekStartDay", null), labelLocale.firstDayOfWeek)
  readonly property var labelLocale: Qt.locale(Commons.I18n.formatLocale)
  readonly property string monthYearLabel: Commons.I18n.t("clock.monthYear")
    .arg(labelLocale.standaloneMonthName(viewMonth, Locale.LongFormat))
    .arg(viewDate.toLocaleDateString(labelLocale, "yyyy"))
  readonly property string nextWeekStartLabel: labelLocale.dayName(Model.toggledWeekStart(weekStart), Locale.LongFormat)
  readonly property var weekdays: Model.weekdayOrder(weekStart)
  readonly property var weeks: Model.monthGrid(viewYear, viewMonth, weekStart, todayKey)

  onWeeksChanged: {
    if (service && previewCircledDates === null) service.ensureGrid(weeks, root)
  }

  readonly property color contentForeground: bar ? bar.foreground : Commons.Color.foreground
  readonly property string contentFontFamily: bar ? bar.fontFamily : Style.font.family

  readonly property int cellWidth: Style.space(52)
  readonly property int cellHeight: Style.space(34)
  readonly property int cellSpacing: Style.space(2)
  readonly property int weekColumnWidth: Style.space(32)
  readonly property int gutterWidth: Style.space(14)

  function eventsFor(dateKey) {
    var map = root.activeEventsByDate
    if (!map || typeof map !== "object") return []
    var list = map[dateKey]
    return Array.isArray(list) ? list : []
  }

  function circleColorFor(events) {
    if (root.circleColorMode === "calendar") {
      var firstCircled = EventsModel.firstCircledEvent(events)
      var firstColor = firstCircled && firstCircled.calendarColor ? firstCircled.calendarColor : ""
      if (/^#[0-9a-fA-F]{6}$/.test(firstColor)) return firstColor
    }
    return Commons.Color.accent
  }

  EventSession {
    id: editor
    service: root.service
    strings: stringsProvider
  }

  readonly property var stringsProvider: strings

  function openDay(dateKey, rightClick) {
    if (openAction === "native" && rightClick !== true && previewCircledDates === null) {
      editor.show(dateKey)
      return
    }
    var url = dayUrl(dateKey)
    if (!url) return
    if (openAction === "app") Quickshell.execDetached(["omarchy-launch-webapp", url])
    else Qt.openUrlExternally(url)
  }

  function dayUrl(dateKey) {
    if (openAction === "none" || !service || !/^\d{4}-\d{2}-\d{2}$/.test(dateKey)) return ""
    var template = String(setting("caldavDayUrlTemplate", ""))
    var match = /^https:\/\/(?:[a-zA-Z0-9_-]+(?:\.[a-zA-Z0-9_-]+)*|\[([a-fA-F0-9:]+)\])(?::([0-9]{1,5}))?\/[^\s{}\\\x00-\x1f\x7f]*\{date\}[^\s{}\\\x00-\x1f\x7f]*$/.exec(template)
    if (!match || (match[2] && (+match[2] < 1 || +match[2] > 65535))) return ""
    if (match[1] && !validIPv6(match[1])) return ""
    return template.replace("{date}", dateKey)
  }

  function validIPv6(address) {
    var sides = address.split("::")
    if (sides.length > 2) return false
    var count = 0
    for (var i = 0; i < sides.length; i++) {
      if (!sides[i]) continue
      var groups = sides[i].split(":")
      for (var j = 0; j < groups.length; j++) {
        if (!/^[a-fA-F0-9]{1,4}$/.test(groups[j])) return false
      }
      count += groups.length
    }
    return sides.length === 2 ? count < 8 : count === 8
  }

  function tooltipForDay(events) {
    if (!Array.isArray(events) || events.length === 0) return ""
    var labels = {
      zoneUnresolved: strings.t("clock.zoneUnresolved"),
      allDay: strings.t("clock.allDay"),
      untitled: strings.t("clock.untitled"),
      moreEvents: function(n) {
        return strings.tn("clock.moreEvents", n).arg(Commons.I18n.formatNumber(n))
      }
    }
    return EventsModel.formatDayTooltip(events, labels, function(ms) {
      return new Date(ms).toLocaleTimeString(root.labelLocale, Locale.ShortFormat)
    })
  }

  function open() {
    refresh()
    if (service && previewCircledDates === null) {
      service.ensureGrid(root.weeks, root)
    }
    root.controller.show()
  }

  function close() {
    if (root.editingLife) root.cancelEditingLife()
    root.controller.hide()
  }

  function toggle() {
    if (root.opened) root.close()
    else root.open()
  }

  function switchPanel(direction) {
    if (root.bar && typeof root.bar.switchPanelFrom === "function")
      return root.bar.switchPanelFrom(root.barIdentity, direction)
    return false
  }

  function refresh() {
    root.today = new Date()
    root.goToToday()
  }

  function resync() {
    clock.resync()
    if (service && previewCircledDates === null) service.ensureGrid(root.weeks, root)
  }

  function goToToday() {
    root.viewYear = today.getFullYear()
    root.viewMonth = today.getMonth()
  }

  function moveMonth(delta) {
    var next = Model.stepMonth(viewYear, viewMonth, delta)
    root.viewYear = next.year
    root.viewMonth = next.month
  }

  function moveYear(delta) {
    moveMonth(delta * 12)
  }

  function persistSettings(values) {
    var entry = { id: root.moduleName }
    for (var existing in root.settings) if (existing !== "id") entry[existing] = root.settings[existing]
    for (var key in values) entry[key] = values[key]

    root.settings = entry
    if (root.hostWidget && "settings" in root.hostWidget) root.hostWidget.settings = entry
    if (root.bar && root.bar.shell && typeof root.bar.shell.updateEntryInline === "function")
      root.bar.shell.updateEntryInline(root.moduleName, entry)
  }

  function setWeekStart(day) {
    var next = Model.normalizedWeekStart(day, root.weekStart)
    if (next === root.weekStart) return
    persistSettings({ weekStartDay: Model.weekStartSettingName(next) })
  }

  function startEditingLife() {
    root.editingLife = true
    Qt.callLater(function() {
      var content = panel.loadedContent
      if (!content) return
      var bornField = content.bornField
      var expectancyField = content.expectancyField
      bornField.text = root.birthYear > 0 ? String(root.birthYear) : ""
      expectancyField.text = String(root.lifeExpectancy)
      bornField.selectAll()
      bornField.forceActiveFocus()
    })
  }

  function cancelEditingLife() {
    root.editingLife = false
    Qt.callLater(function() { if (panel.loadedContent) panel.loadedContent.forceActiveFocus() })
  }

  function handleLifeKey(event, other) {
    if (event.key === Qt.Key_Escape) {
      root.cancelEditingLife()
      event.accepted = true
    } else if (event.key === Qt.Key_Return || event.key === Qt.Key_Enter) {
      root.commitLife()
      event.accepted = true
    } else if (event.key === Qt.Key_Tab || event.key === Qt.Key_Backtab) {
      other.selectAll()
      other.forceActiveFocus()
      event.accepted = true
    }
  }

  function clearLife() {
    if (root.birthYear <= 0) return
    persistSettings({ birthYear: 0 })
  }

  function commitLife() {
    var content = panel.loadedContent
    if (!content) return
    var bornField = content.bornField
    var expectancyField = content.expectancyField
    var born = Model.parseBirthYear(bornField.text, today.getFullYear())
    var span = Model.parseLifeExpectancy(expectancyField.text)
    if (born !== root.birthYear || span !== root.lifeExpectancy)
      persistSettings({ birthYear: born, lifeExpectancy: span })
    cancelEditingLife()
  }

  function toggleWeekStart() {
    setWeekStart(Model.toggledWeekStart(root.weekStart))
  }

  function weekdayLabel(weekday) {
    return String(labelLocale.dayName(weekday, Locale.ShortFormat)).toUpperCase()
  }

  WallClock {
    id: clock
    onDateChanged: {
      if (Model.keyForDate(clock.date) === String(root.todayKey)) return
      var followToday = root.viewingCurrentMonth
      root.today = clock.date
      if (followToday) root.goToToday()
    }
  }

  KeyboardPanel {
    id: panel
    anchorItem: root.anchorItem
    owner: root.barIdentity
    bar: root.bar
    open: root.opened
    centerOnBar: false
    focusTarget: panel.loadedContent
    contentWidth: panel.fittedContentWidth(Style.space(560))
    contentHeight: panel.fittedContentHeight(panel.loadedContentHeight)

    content: PanelKeyCatcher {
      id: keyCatcher
      property alias bornField: bornField
      property alias expectancyField: expectancyField
      implicitHeight: editor.day ? Style.space(560) : calendarColumn.implicitHeight
      anchors.fill: parent
      // Only a focused text input may swallow keys: opening the day view must never
      // disable Escape, which still has to dismiss the panel.
      blocked: root.editingLife || (!!editor.day && dayView.inputFocused)
      onMoveRequested: function(dx, dy) {
        if (editor.day) return
        if (dx !== 0) root.moveMonth(dx)
        if (dy !== 0) root.moveYear(dy)
      }
      onActivateRequested: if (!editor.day) root.goToToday()
      onCloseRequested: root.close()
      onTabRequested: function(direction) { root.switchPanel(direction) }
      onTextKey: function(t) {
        // The day view only gets Escape from this catcher; month shortcuts and
        // actions that persist settings or hit the network stay in the calendar.
        if (editor.day) return
        if (t === "[") root.moveMonth(-1)
        else if (t === "]") root.moveMonth(1)
        else if (t === "{") root.moveYear(-1)
        else if (t === "}") root.moveYear(1)
        else if (t === "t" || t === "T") root.goToToday()
        else if (t === "w" || t === "W") root.toggleWeekStart()
        else if (t === "r" || t === "R") {
          if (root.service && root.previewCircledDates === null) root.service.refreshAll()
        }
      }

      EventView {
        id: dayView
        anchors.fill: parent
        visible: !!editor.day
        session: editor
        foreground: root.contentForeground
        accent: Commons.Color.accent
        family: root.contentFontFamily
        webAvailable: root.dayUrl(editor.day) !== ""
        onWeb: root.openDay(editor.day, true)
      }

      Flickable {
        id: calendarScroll
        visible: !editor.day
        anchors.fill: parent
        contentWidth: calendarColumn.width
        contentHeight: calendarColumn.implicitHeight
        clip: true
        boundsBehavior: Flickable.StopAtBounds
        interactive: contentHeight > height || contentWidth > width

        Column {
          id: calendarColumn
          width: Math.max(calendarScroll.width, gridColumn.width)
          spacing: Style.space(8)

          // ---- Hero: today, centered.
          Item {
            width: parent.width
            height: heroRow.height

            Row {
              id: heroRow
              anchors.horizontalCenter: parent.horizontalCenter
              spacing: Style.space(22)

              PlainText {
                anchors.baseline: heroDate.baseline
                text: "󰃭"
                color: heroMouse.containsMouse
                  ? Style.hoverStateColor(root.contentForeground, Commons.Color.accent)
                  : root.contentForeground
                font.family: root.contentFontFamily
                font.pixelSize: 48
              }

              PlainText {
                id: heroDate
                anchors.verticalCenter: parent.verticalCenter
                text: root.today.toLocaleDateString(root.labelLocale, Commons.I18n.t("clock.dayMonthFormat"))
                color: heroMouse.containsMouse
                  ? Style.hoverStateColor(root.contentForeground, Commons.Color.accent)
                  : root.contentForeground
                font.family: root.contentFontFamily
                font.pixelSize: 52
                font.bold: true
              }
            }

            MouseArea {
              id: heroMouse
              x: heroRow.x
              y: heroRow.y
              width: heroRow.width
              height: heroRow.height
              enabled: !root.viewingCurrentMonth
              hoverEnabled: enabled
              cursorShape: Qt.PointingHandCursor
              onClicked: root.goToToday()

              PanelToolTip {
                visible: heroMouse.containsMouse
                text: Commons.I18n.t("clock.backToToday")
                fontFamily: root.contentFontFamily
              }
            }
          }

          // ---- Year progress bar (double-tap for Memento Mori).
          Item {
            width: parent.width
            height: yearBlock.y + yearBlock.height

            Item {
              id: yearBlock
              y: Style.space(6)
              anchors.horizontalCenter: parent.horizontalCenter
              width: gridColumn.width
              height: Math.max(yearLabel.implicitHeight, Style.space(10))

              TapHandler {
                enabled: !root.editingLife
                onDoubleTapped: root.startEditingLife()
              }

              Row {
                visible: root.editingLife
                anchors.horizontalCenter: parent.horizontalCenter
                anchors.verticalCenter: parent.verticalCenter
                spacing: Style.space(10)

                PlainText {
                  anchors.verticalCenter: parent.verticalCenter
                  text: Commons.I18n.t("clock.born")
                  color: Qt.darker(root.contentForeground, 1.5)
                  font.family: root.contentFontFamily
                  font.pixelSize: Style.font.bodySmall
                  font.letterSpacing: 1
                }

                TextField {
                  id: bornField
                  width: Style.space(70)
                  anchors.verticalCenter: parent.verticalCenter
                  placeholderText: Commons.I18n.t("clock.year")
                  foreground: root.contentForeground
                  font.family: root.contentFontFamily
                  inputMethodHints: Qt.ImhDigitsOnly
                  Keys.onPressed: function(event) { root.handleLifeKey(event, expectancyField) }
                }

                PlainText {
                  anchors.verticalCenter: parent.verticalCenter
                  leftPadding: Style.space(6)
                  text: Commons.I18n.t("clock.liveTo")
                  color: Qt.darker(root.contentForeground, 1.5)
                  font.family: root.contentFontFamily
                  font.pixelSize: Style.font.bodySmall
                  font.letterSpacing: 1
                }

                TextField {
                  id: expectancyField
                  width: Style.space(60)
                  anchors.verticalCenter: parent.verticalCenter
                  placeholderText: "90"
                  foreground: root.contentForeground
                  font.family: root.contentFontFamily
                  inputMethodHints: Qt.ImhDigitsOnly
                  Keys.onPressed: function(event) { root.handleLifeKey(event, bornField) }
                }
              }

              PlainText {
                id: yearLabel
                visible: !root.editingLife
                anchors.left: parent.left
                anchors.verticalCenter: parent.verticalCenter
                text: Commons.I18n.formatNumber(root.today.getFullYear())
                color: Qt.darker(root.contentForeground, 1.5)
                font.family: root.contentFontFamily
                font.pixelSize: Style.font.bodySmall
                font.letterSpacing: 1
              }

              PlainText {
                id: yearPercent
                visible: !root.editingLife
                anchors.right: parent.right
                anchors.verticalCenter: parent.verticalCenter
                text: Commons.I18n.formatNumber(root.yearDonePercent) + "%"
                color: root.contentForeground
                font.family: root.contentFontFamily
                font.pixelSize: Style.font.bodySmall
              }

              Rectangle {
                id: yearTrack
                visible: !root.editingLife
                anchors.left: yearLabel.right
                anchors.right: yearPercent.left
                anchors.leftMargin: Style.space(12)
                anchors.rightMargin: Style.space(12)
                anchors.verticalCenter: parent.verticalCenter
                height: Style.space(6)
                radius: Style.cornerRadius > 0 ? height / 2 : 0
                color: Qt.rgba(root.contentForeground.r, root.contentForeground.g, root.contentForeground.b, 0.12)

                Rectangle {
                  width: Math.round(parent.width * root.yearDone)
                  height: parent.height
                  radius: parent.radius
                  color: Style.selectedStateColor(root.contentForeground, Commons.Color.accent)

                  Behavior on width { NumberAnimation { duration: Style.duration(160); easing.type: Easing.OutCubic } }
                }
              }
            }
          }

          // ---- Memento mori.
          Item {
            visible: root.birthYear > 0
            width: parent.width
            height: visible ? lifeBlock.height : 0

            Item {
              id: lifeBlock
              anchors.horizontalCenter: parent.horizontalCenter
              width: gridColumn.width
              height: Math.max(lifeLabel.implicitHeight, Style.space(10))

              PlainText {
                id: lifeLabel
                anchors.left: parent.left
                anchors.verticalCenter: parent.verticalCenter
                text: Commons.I18n.t("clock.life")
                color: Qt.darker(root.contentForeground, 1.5)
                font.family: root.contentFontFamily
                font.pixelSize: Style.font.bodySmall
                font.letterSpacing: 1
              }

              PlainText {
                id: lifePercent
                anchors.right: parent.right
                anchors.verticalCenter: parent.verticalCenter
                text: Commons.I18n.formatNumber(root.lifeDonePercent) + "%"
                color: root.contentForeground
                font.family: root.contentFontFamily
                font.pixelSize: Style.font.bodySmall
              }

              Rectangle {
                anchors.left: lifeLabel.right
                anchors.right: lifePercent.left
                anchors.leftMargin: Style.space(12)
                anchors.rightMargin: Style.space(12)
                anchors.verticalCenter: parent.verticalCenter
                height: Style.space(6)
                radius: Style.cornerRadius > 0 ? height / 2 : 0
                color: Qt.rgba(root.contentForeground.r, root.contentForeground.g, root.contentForeground.b, 0.12)

                Rectangle {
                  width: Math.round(parent.width * root.lifeDone)
                  height: parent.height
                  radius: parent.radius
                  color: Style.selectedStateColor(root.contentForeground, Commons.Color.accent)

                  Behavior on width { NumberAnimation { duration: Style.duration(160); easing.type: Easing.OutCubic } }
                }
              }

              TapHandler {
                onDoubleTapped: root.clearLife()
              }

              MouseArea {
                id: lifeMouse
                anchors.fill: parent
                hoverEnabled: true
                acceptedButtons: Qt.NoButton

                PanelToolTip {
                  visible: lifeMouse.containsMouse
                  text: "Memento Mori"
                  fontFamily: root.contentFontFamily
                }
              }
            }
          }

          // ---- Month grid: week numbers + 7 day columns with circled event rings.
          Item {
            width: parent.width
            height: gridColumn.y + gridColumn.height

            WheelHandler {
              onWheel: function(event) {
                var wheel = Util.wheelSteps(root.wheelAccumulator, event.angleDelta.y)
                root.wheelAccumulator = wheel.remainder
                if (wheel.steps !== 0) root.moveMonth(-wheel.steps)
              }
            }

            Column {
              id: gridColumn
              y: Style.space(18)
              anchors.horizontalCenter: parent.horizontalCenter
              spacing: Style.space(3)

              Row {
                id: headerRow
                spacing: root.cellSpacing

                Rectangle {
                  width: root.weekColumnWidth
                  height: Style.space(16)
                  radius: Style.cornerRadius
                  color: weekStartMouse.containsMouse
                    ? Style.hoverFillFor(root.contentForeground, Commons.Color.accent)
                    : "transparent"

                  PlainText {
                    anchors.centerIn: parent
                    text: Commons.I18n.t("clock.weekShort")
                    color: weekStartMouse.containsMouse
                      ? Style.hoverStateColor(root.contentForeground, Commons.Color.accent)
                      : Qt.darker(root.contentForeground, 1.9)
                    font.family: root.contentFontFamily
                    font.pixelSize: Style.font.caption
                    font.letterSpacing: 1
                    font.bold: true
                  }

                  MouseArea {
                    id: weekStartMouse
                    anchors.fill: parent
                    hoverEnabled: true
                    cursorShape: Qt.PointingHandCursor
                    onClicked: root.toggleWeekStart()
                  }

                  PanelToolTip {
                    visible: weekStartMouse.containsMouse
                    text: Commons.I18n.t("clock.startWeeksOn").arg(root.nextWeekStartLabel)
                    fontFamily: root.contentFontFamily
                  }
                }

                Item {
                  width: root.gutterWidth
                  height: Style.space(16)
                }

                Repeater {
                  model: root.weekdays

                  PlainText {
                    required property var modelData
                    width: root.cellWidth
                    height: Style.space(16)
                    horizontalAlignment: Text.AlignHCenter
                    verticalAlignment: Text.AlignVCenter
                    text: root.weekdayLabel(modelData)
                    color: Qt.darker(root.contentForeground, 1.5)
                    font.family: root.contentFontFamily
                    font.pixelSize: Style.font.caption
                    font.letterSpacing: 1
                    font.bold: true
                  }
                }
              }

              Repeater {
                model: root.weeks

                Row {
                  required property var modelData
                  spacing: root.cellSpacing

                  PlainText {
                    width: root.weekColumnWidth
                    height: root.cellHeight
                    horizontalAlignment: Text.AlignHCenter
                    verticalAlignment: Text.AlignVCenter
                    text: Commons.I18n.formatNumber(modelData.week)
                    color: Qt.darker(root.contentForeground, 1.9)
                    font.family: root.contentFontFamily
                    font.pixelSize: Style.font.caption
                  }

                  Item {
                    width: root.gutterWidth
                    height: root.cellHeight
                  }

                  Repeater {
                    model: modelData.days

                    Rectangle {
                      id: dayCell
                      required property var modelData

                      readonly property var dayEvents: root.eventsFor(modelData.key)
                      readonly property bool hasEvents: dayEvents.length > 0
                      readonly property bool isCircled: EventsModel.hasCircledEvent(dayEvents)
                      readonly property color ringColor: root.circleColorFor(dayEvents)
                      readonly property bool clickable: (root.openAction === "native" && root.previewCircledDates === null) || root.dayUrl(modelData.key) !== ""

                      width: root.cellWidth
                      height: root.cellHeight
                      radius: Style.cornerRadius
                      color: dayMouse.containsMouse
                        ? Style.hoverFillFor(root.contentForeground, Commons.Color.accent)
                        : "transparent"
                      border.width: modelData.today ? Style.spacing.hairline : 0
                      border.color: Style.normalBorderFor(root.contentForeground, Commons.Color.accent)

                      CircledDayRing {
                        anchors.centerIn: parent
                        width: parent.width - Style.space(2)
                        height: parent.height - Style.space(2)
                        active: dayCell.isCircled
                        inMonth: dayCell.modelData.inMonth
                        hovered: dayMouse.containsMouse
                        dayNumber: dayCell.modelData.day
                        circleStyle: root.circleStyle
                        strokeColor: dayCell.modelData.inMonth
                          ? dayCell.ringColor
                          : root.contentForeground
                      }

                      // Subtle dot beneath the numeral for days with regular
                      // Other events; hidden on circled days so the X-circle stays clean.
                      Rectangle {
                        anchors.horizontalCenter: parent.horizontalCenter
                        anchors.bottom: parent.bottom
                        anchors.bottomMargin: Style.space(3)
                        width: Style.space(4)
                        height: Style.space(4)
                        radius: width / 2
                        visible: opacity > 0.01
                        opacity: (dayCell.hasEvents && !dayCell.isCircled)
                          ? (dayCell.modelData.inMonth
                              ? (dayMouse.containsMouse ? 0.92 : 0.48)
                              : 0.24)
                          : 0
                        color: (dayCell.modelData.inMonth && dayMouse.containsMouse)
                          ? Commons.Color.accent
                          : root.contentForeground

                        Behavior on opacity {
                          NumberAnimation {
                            duration: Style.duration(160)
                            easing.type: Easing.OutCubic
                          }
                        }
                      }

                      PlainText {
                        anchors.centerIn: parent
                        text: Commons.I18n.formatNumber(dayCell.modelData.day)
                        color: dayCell.modelData.inMonth
                          ? (dayCell.modelData.weekend ? Qt.darker(root.contentForeground, 1.45) : root.contentForeground)
                          : Qt.darker(root.contentForeground, 2.2)
                        font.family: root.contentFontFamily
                        font.pixelSize: Style.font.body
                        font.bold: dayCell.modelData.today || dayCell.isCircled
                      }

                      PlainText {
                        anchors.top: parent.top
                        anchors.right: parent.right
                        visible: dayCell.dayEvents.some(ev => ev.zoneUnresolved)
                        text: "!"
                        color: root.contentForeground
                        font.pixelSize: Style.space(11)
                        font.bold: true
                      }

                      MouseArea {
                        id: dayMouse
                        anchors.fill: parent
                        hoverEnabled: true
                        acceptedButtons: (dayCell.clickable ? Qt.LeftButton : Qt.NoButton) | (root.dayUrl(dayCell.modelData.key) ? Qt.RightButton : Qt.NoButton)
                        cursorShape: dayCell.clickable ? Qt.PointingHandCursor : Qt.ArrowCursor
                        onClicked: function(mouse) {
                          if (dayCell.clickable && root.service) {
                            root.openDay(dayCell.modelData.key, mouse.button === Qt.RightButton)
                          }
                        }

                        PanelToolTip {
                          visible: dayCell.hasEvents && dayMouse.containsMouse
                          text: root.tooltipForDay(dayCell.dayEvents)
                          fontFamily: root.contentFontFamily
                          width: Math.min(implicitWidth, Style.space(320))
                        }
                      }
                    }
                  }
                }
              }
            }

            // Hairline down the week-number gutter.
            Rectangle {
              readonly property real gutterOffset: root.weekColumnWidth + root.cellSpacing + Math.round((root.gutterWidth - width) / 2)
              x: LayoutMirroring.enabled
                ? gridColumn.x + gridColumn.width - gutterOffset - width
                : gridColumn.x + gutterOffset
              y: gridColumn.y + headerRow.height + gridColumn.spacing
              width: Style.spacing.hairline
              height: gridColumn.height - headerRow.height - gridColumn.spacing
              color: root.contentForeground
              opacity: 0.1
            }
          }

          // ---- Month stepping rail.
          Item {
            width: parent.width
            height: monthNav.height

            Item {
              id: monthNav
              anchors.horizontalCenter: parent.horizontalCenter
              width: gridColumn.width
              height: monthLabel.implicitHeight + Style.space(10)

              PlainText {
                id: monthLabel
                anchors.horizontalCenter: parent.horizontalCenter
                anchors.verticalCenter: parent.verticalCenter
                width: Style.space(130)
                horizontalAlignment: Text.AlignHCenter
                text: root.monthYearLabel.toUpperCase()
                color: Qt.darker(root.contentForeground, 1.4)
                font.family: root.contentFontFamily
                font.pixelSize: Style.font.body
                font.letterSpacing: 1
              }

              PanelActionButton {
                anchors.left: parent.left
                anchors.leftMargin: -Style.space(8)
                anchors.verticalCenter: parent.verticalCenter
                iconText: Commons.I18n.rightToLeft ? "󰅂" : "󰅁"
                tooltipText: Commons.I18n.t("clock.previousMonth")
                foreground: root.contentForeground
                fontFamily: root.contentFontFamily
                onClicked: root.moveMonth(-1)
              }

              PanelActionButton {
                anchors.right: parent.right
                anchors.rightMargin: -Style.space(8)
                anchors.verticalCenter: parent.verticalCenter
                iconText: Commons.I18n.rightToLeft ? "󰅁" : "󰅂"
                tooltipText: Commons.I18n.t("clock.nextMonth")
                foreground: root.contentForeground
                fontFamily: root.contentFontFamily
                onClicked: root.moveMonth(1)
              }
            }
          }

          Item {
            visible: root.caldavStatusNotice !== ""
            width: parent.width
            height: visible ? caldavNoticeText.implicitHeight + Style.space(4) : 0
            PlainText {
              id: caldavNoticeText
              anchors.horizontalCenter: parent.horizontalCenter
              width: gridColumn.width
              horizontalAlignment: Text.AlignHCenter
              wrapMode: Text.WordWrap
              text: root.caldavStatusNotice
              color: Qt.darker(root.contentForeground, 1.65)
              font.family: root.contentFontFamily
              font.pixelSize: Style.font.caption
            }
          }
        }
      }
    }
  }
}

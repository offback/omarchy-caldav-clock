pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Controls.Basic as Controls
import QtQuick.Layouts

Flickable {
  id: view
  required property var session
  property color foreground: "white"
  property color accent: "skyblue"
  property string family: "sans-serif"
  property bool webAvailable: false
  signal web()
  readonly property var s: session
  readonly property color wash: Qt.rgba(foreground.r, foreground.g, foreground.b, 0.09)
  // Counts text inputs that currently hold focus, so the panel's key catcher
  // short-circuits for typing but still handles Escape when none does. Counting
  // focus directly avoids depending on Window.activeFocusItem's type.
  property int _textFocus: 0
  readonly property bool inputFocused: !!s.form && view._textFocus > 0
  function trackTextFocus(gained) {
    view._textFocus = Math.max(0, view._textFocus + (gained ? 1 : -1))
  }
  clip: true
  contentWidth: width
  contentHeight: body.implicitHeight + 16
  boundsBehavior: Flickable.StopAtBounds
  Controls.ScrollBar.vertical: Controls.ScrollBar {}
  Connections {
    target: view.session
    function onFormChanged() { view.contentY = 0; if (!view.session.form) view._textFocus = 0 }
    function onDayChanged() { view.contentY = 0 }
  }
  function summary(ev) {
    if (!ev) return ""
    // Sync already projects inclusive civil days. Only load returns an exclusive end.
    const heading = (ev.title || s.strings.t("clock.untitled")) + " · " + ev.calendarName + "\n"
      + (ev.zoneUnresolved ? s.strings.t("clock.zoneUnresolved") + "\n" : "")
    if (ev.allDay) return heading + s.strings.t("clock.allDay") + " · " + ev.startsAt.slice(0,10) + " → " + ev.endsAt.slice(0,10)
    const format = "yyyy-MM-dd HH:mm"
    return heading + Qt.formatDateTime(new Date(ev.startsAt), format) + " → " + Qt.formatDateTime(new Date(ev.endsAt), format)
  }
  component Caption: Text {
    textFormat: Text.PlainText
    wrapMode: Text.Wrap
    font.family: view.family
    color: view.foreground
    Layout.fillWidth: true
  }
  component Choice: Controls.Button {
    id: button
    property bool marked: false
    implicitHeight: Math.max(34, contentItem.implicitHeight + 14)
    opacity: enabled ? 1 : 0.5
    background: Rectangle {
      radius: 6
      color: view.wash
      border.color: button.marked || button.activeFocus || button.hovered ? view.accent : "transparent"
    }
    contentItem: Caption {
      text: button.text
      horizontalAlignment: Text.AlignHCenter
      verticalAlignment: Text.AlignVCenter
      color: button.marked ? view.accent : view.foreground
    }
  }
  component Field: Controls.TextField {
    required property string field
    Layout.fillWidth: true
    Layout.minimumWidth: 0
    implicitWidth: 100
    color: view.foreground
    font.family: view.family
    selectByMouse: true
    readOnly: !view.s.canUpdate || view.s.busy || view.s.confirming
    text: view.s[field]
    onTextEdited: view.s[field] = text
    onActiveFocusChanged: view.trackTextFocus(activeFocus)
    Component.onDestruction: if (activeFocus) view.trackTextFocus(false)
    background: Rectangle {
      radius: 5
      color: view.wash
      border.color: parent.activeFocus ? view.accent : "transparent"
    }
  }
  ColumnLayout {
    id: body
    x: 10; y: 8
    width: view.width - 20
    spacing: 8
    RowLayout {
      Layout.fillWidth: true
      Choice {
        text: s.form && s.canUpdate ? s.t("discard") : s.t("back")
        enabled: !s.busy
        onClicked: {
          if (s.form || s.selected) s.back()
          else s.day = ""
        }
      }
      Caption { text: s.day; font.bold: true; horizontalAlignment: Text.AlignHCenter }
      Choice { visible: view.webAvailable; text: s.t("web"); onClicked: view.web() }
      Choice {
        text: s.t("refresh")
        enabled: !s.busy && !s.service.caldavLoading
        onClicked: s.service.refreshAll()
      }
    }
    Caption {
      visible: s.service.caldavLoading || !!s.service.caldavError
      text: s.service.caldavLoading ? s.t("working")
        : s.service.caldavError === "response-cap-exceeded" ? s.strings.t("caldav.limit")
        : s.service.failedResource ? s.strings.t("caldav.partial").arg(s.service.failedResource)
        : s.strings.t("caldav.error")
    }
    ColumnLayout {
      Layout.fillWidth: true
      visible: !s.form && !s.selected
      enabled: !s.busy && !s.service.caldavLoading
      Choice {
        Layout.fillWidth: true
        marked: true
        enabled: !!s.writable.length
        text: enabled ? s.t("add") : s.t("readonly")
        onClicked: s.add()
      }
      Repeater {
        model: s.events
        Choice {
          required property var modelData
          Layout.fillWidth: true
          text: view.summary(modelData)
          onClicked: s.selectEvent(modelData)
        }
      }
    }
    Caption {
      visible: !!s.selected
      text: s.form ? (s.selected ? s.selected.calendarName : "") : view.summary(s.selected)
      color: view.accent
    }
    ColumnLayout {
      visible: s.form
      Layout.fillWidth: true
      ColumnLayout {
        visible: !s.resource
        Layout.fillWidth: true
        Caption { text: s.t("calendar") }
        Repeater {
          model: s.writable
          Choice {
            required property var modelData
            required property int index
            Layout.fillWidth: true
            marked: s.calendar === modelData.calendarUrl
            text: (marked ? "✓ " : "") + (index + 1) + " · " + (modelData.name || s.t("calendar"))
            enabled: !s.busy && !s.locked
            onClicked: s.calendar = modelData.calendarUrl
          }
        }
      }
      Caption { text: s.t("title") }
      Field { field: "title"; objectName: "eventTitle" }
      RowLayout {
        Choice {
          objectName: "allDayToggle"
          text: (s.allDay ? "✓ " : "") + s.strings.t("clock.allDay")
          enabled: s.canUpdate && !s.busy && !s.confirming
          marked: s.allDay
          onClicked: s.allDay = !s.allDay
        }
        Caption { text: s.allDay ? s.t("inclusive") : s.zone + " · YYYY-MM-DD  HH:mm[:ss]" }
      }
      Repeater {
        model: ["start", "end"]
        RowLayout {
          required property string modelData
          Layout.fillWidth: true
          Caption { text: s.t(modelData); Layout.preferredWidth: 60; Layout.fillWidth: false }
          Field { field: modelData + "Date" }
          Field { field: modelData + "Time"; visible: !s.allDay }
        }
      }
      Caption { text: s.t("location") }
      Field { field: "location" }
      Caption { text: s.t("description") }
      Controls.TextArea {
        Layout.fillWidth: true
        Layout.minimumWidth: 0
        Layout.minimumHeight: 70
        textFormat: TextEdit.PlainText
        wrapMode: TextEdit.Wrap
        selectByMouse: true
        font.family: view.family
        color: view.foreground
        readOnly: !s.canUpdate || s.busy || s.confirming
        text: s.description
        onTextChanged: if (activeFocus && !readOnly) s.description = text
        onActiveFocusChanged: view.trackTextFocus(activeFocus)
        Component.onDestruction: if (activeFocus) view.trackTextFocus(false)
        background: Rectangle { radius: 5; color: view.wash; border.color: parent.activeFocus ? view.accent : "transparent" }
      }
    }
    Caption { visible: !!s.message; text: s.message; color: view.accent }
    Caption { visible: s.confirming; text: s.t("confirm") + " “" + s.originalTitle + "”" }
    RowLayout {
      visible: s.form && !s.locked
      enabled: !s.busy && !s.service.caldavLoading
      Choice { objectName: "saveEvent"; visible: s.canUpdate && !s.confirming; marked: true; text: s.t("save"); onClicked: s.save() }
      Choice { visible: s.confirming; text: s.t("cancel"); onClicked: s.confirming = false }
      Choice {
        visible: s.canDelete
        text: s.t(s.confirming ? "permanent" : "delete")
        onClicked: { if (s.confirming) s.removeEvent(); else s.confirming = true }
      }
    }
  }
}

import QtQuick
import qs.Commons
import qs.Commons as Commons

// Draws a hand-drawn pen circle (or crisp geometric ring) tightly around a
// day numeral inside the 52x34 calendar cell, leaving room for Today's outer
// rectangular hairline border so both states coexist cleanly.
Item {
  id: root

  property bool active: false
  property bool inMonth: true
  property bool hovered: false
  property int dayNumber: 1
  property string circleStyle: "handdrawn"
  property color strokeColor: Commons.Color.accent

  readonly property real targetOpacity: !active ? 0 : (inMonth ? (hovered ? 1.0 : 0.92) : 0.24)

  visible: opacity > 0.01
  opacity: targetOpacity
  scale: active ? (hovered ? 1.04 : 1.0) : 0.95

  Behavior on opacity {
    NumberAnimation {
      duration: Style.duration(180)
      easing.type: Easing.OutCubic
    }
  }

  Behavior on scale {
    NumberAnimation {
      duration: Style.duration(180)
      easing.type: Easing.Bezier
      easing.bezierCurve: Style.easeOut
    }
  }

  // ---- Crisp geometric ring mode (plain closed circle)
  Rectangle {
    visible: root.circleStyle === "ring"
    anchors.centerIn: parent
    width: Math.min(parent.width, Style.space(28))
    height: Math.min(parent.height, Style.space(28))
    radius: width / 2
    color: "transparent"
    border.width: Math.max(1.5, Style.space(2) * 0.9)
    border.color: root.strokeColor
    antialiasing: true
  }

  // ---- Crossed-top circle mode: a perfect circle whose two ends continue
  //      tangentially at the top, crossing cleanly into an X with short, even
  //      tips sticking out like little ears.
  Canvas {
    id: penCanvas
    visible: root.circleStyle !== "ring"
    anchors.centerIn: parent
    width: Math.min(parent.width, Style.space(40))
    height: Style.space(36)
    antialiasing: true

    property color colorKey: root.strokeColor
    property bool hoverKey: root.hovered

    onColorKeyChanged: requestPaint()
    onHoverKeyChanged: requestPaint()
    onWidthChanged: requestPaint()
    onHeightChanged: requestPaint()
    onVisibleChanged: if (visible) requestPaint()

    onPaint: {
      var ctx = getContext("2d")
      var w = width
      var h = height
      ctx.reset()
      ctx.clearRect(0, 0, w, h)
      if (w <= 4 || h <= 4) return

      // Circle geometry centered on the numeral, with room at the top for the
      // crossed X tips.
      var cx = w / 2
      var r = Math.min(w, h) * 0.36
      var cy = h / 2 + h * 0.02

      // Tight symmetric tangent takeoff angle near 12 o'clock so the body reads
      // as a true round circle (not a teardrop) while the ends still cross
      // cleanly into an even X at the top.
      var theta = 23 * Math.PI / 180
      var cosT = Math.cos(theta)
      var sinT = Math.sin(theta)
      var angleRight = -Math.PI / 2 + theta
      var angleLeft = -Math.PI / 2 - theta

      // Exact intersection of the two tangents directly above cx.
      var crossX = cx
      var crossY = cy - r / cosT
      // Even short tips protruding past the X crossing on both sides.
      var earLen = r * 0.36

      // Right tangent continues up-left past crossX/crossY -> left ear tip.
      var leftEarX = crossX - earLen * cosT
      var leftEarY = crossY - earLen * sinT

      // Left tangent continues up-right past crossX/crossY -> right ear tip.
      var rightEarX = crossX + earLen * cosT
      var rightEarY = crossY - earLen * sinT

      ctx.save()
      ctx.strokeStyle = root.strokeColor
      ctx.lineWidth = Math.max(1.5, r * 0.145)
      ctx.lineCap = "round"
      ctx.lineJoin = "round"

      // One continuous path: left ear tip -> through X -> tangent onto circle
      // at top-right -> perfect circular arc around bottom -> tangent off
      // circle at top-left -> through X -> right ear tip.
      ctx.beginPath()
      ctx.moveTo(leftEarX, leftEarY)
      ctx.lineTo(cx + r * sinT, cy - r * cosT)
      ctx.arc(cx, cy, r, angleRight, angleLeft, false)
      ctx.lineTo(rightEarX, rightEarY)
      ctx.stroke()
      ctx.restore()
    }
  }
}

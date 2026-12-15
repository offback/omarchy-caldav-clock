// Pure, Qt-free Event week-anchor calculation,
// date-span mapping, tooltip formatting, and input sanitization.
// Unit tested under Node (tests/events-model.test.js) and imported by QML.

var MS_PER_DAY = 86400000
var MAX_TITLE_CHARS = 140
var MAX_CALENDAR_NAME_CHARS = 80
var MAX_SPAN_DAYS = 62
var MAX_TOOLTIP_EVENTS = 6
var MAX_CACHED_WEEKS = 36

function pad2(value) {
  var n = Number(value)
  return (n < 10 ? "0" : "") + n
}

function isDateKey(value) {
  return typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value)
}

function parseDateKeyUTC(key) {
  if (!isDateKey(key)) return null
  var parts = key.split("-")
  var year = parseInt(parts[0], 10)
  var month = parseInt(parts[1], 10) - 1
  var day = parseInt(parts[2], 10)
  var d = new Date(Date.UTC(year, month, day))
  if (d.getUTCFullYear() !== year || d.getUTCMonth() !== month || d.getUTCDate() !== day) return null
  return d
}

function formatDateKeyUTC(date) {
  return date.getUTCFullYear() + "-" + pad2(date.getUTCMonth() + 1) + "-" + pad2(date.getUTCDate())
}

function localDateKey(date) {
  return date.getFullYear() + "-" + pad2(date.getMonth() + 1) + "-" + pad2(date.getDate())
}

function addDaysToKey(key, deltaDays) {
  var d = parseDateKeyUTC(key)
  if (!d) return ""
  d.setUTCDate(d.getUTCDate() + Number(deltaDays || 0))
  return formatDateKeyUTC(d)
}

// Strip control chars, collapse whitespace, and cap length.
function cleanText(value, maxChars) {
  var limit = maxChars || MAX_TITLE_CHARS
  var text = String(value === undefined || value === null ? "" : value)
  text = text.replace(/[\u0000-\u001F\u007F]/g, " ").replace(/\s+/g, " ").trim()
  if (text.length > limit) text = text.slice(0, Math.max(0, limit - 1)).trim() + "…"
  return text
}

// Defense-in-depth neutralization for dynamic text passed into shared tooltip or
// notification sinks: breaks any HTML/XML tag opener so Qt AutoText cannot
// interpret untrusted event titles as rich text.
function neutralizeMarkup(value) {
  var text = String(value === undefined || value === null ? "" : value)
  return text.replace(/</g, "<\u200B")
}

function safeDisplayText(value, maxChars) {
  return neutralizeMarkup(cleanText(value, maxChars))
}

// Compute the minimal set of week-query dates covering all 42 cells of a
// 6-row Omarchy month grid regardless of whether the server or Omarchy starts weeks
// on Sunday, Monday, or any other weekday.
function weekAnchorsForGrid(weeks) {
  if (!Array.isArray(weeks) || weeks.length === 0) return []
  var flat = []
  for (var w = 0; w < weeks.length; w++) {
    var row = weeks[w]
    if (!row || !Array.isArray(row.days)) continue
    for (var d = 0; d < row.days.length; d++) {
      var cell = row.days[d]
      if (cell && isDateKey(cell.key)) flat.push(cell.key)
    }
  }
  if (flat.length === 0) return []

  var anchors = []
  var seen = {}
  for (var i = 0; i < flat.length; i += 7) {
    var key = flat[i]
    if (!seen[key]) {
      seen[key] = true
      anchors.push(key)
    }
  }
  var lastKey = flat[flat.length - 1]
  if (lastKey && !seen[lastKey]) {
    seen[lastKey] = true
    anchors.push(lastKey)
  }
  return anchors
}

// Pad UTC queries so local midnight at either grid edge remains in range.
function syncWindow(anchors) {
  return { from: addDaysToKey(anchors[0], -1) + "T00:00:00Z",
           to: addDaysToKey(anchors[anchors.length - 1], 8) + "T00:00:00Z" }
}

// Resolve every civil "YYYY-MM-DD" date spanned by an event.
function eventDateKeys(event, opts) {
  if (!event || typeof event !== "object") return []
  var options = opts || {}
  var toLocalKey = typeof options.toLocalDateKey === "function" ? options.toLocalDateKey : localDateKey
  var isMidnightLocal = typeof options.isLocalMidnight === "function"
    ? options.isLocalMidnight
    : function(d) { return d.getHours() === 0 && d.getMinutes() === 0 && d.getSeconds() === 0 && d.getMilliseconds() === 0 }

  var startsRaw = String(event.starts_at || "").trim()
  if (!startsRaw) return []
  var endsRaw = String(event.ends_at || "").trim()

  var startKey = ""
  var endKey = ""

  if (event.all_day === true) {
    var startMatch = startsRaw.match(/^(\d{4}-\d{2}-\d{2})/)
    if (!startMatch) return []
    startKey = startMatch[1]
    endKey = startKey

    // All-day events use inclusive civil dates (e.g. a 1-day event
    // on Dec 31 has starts_at = ends_at = "2026-12-31T00:00:00Z").
    if (endsRaw) {
      var endMatch = endsRaw.match(/^(\d{4}-\d{2}-\d{2})/)
      if (endMatch) endKey = endMatch[1]
    }
  } else {
    var startMs = Date.parse(startsRaw)
    if (!isFinite(startMs)) return []
    var startDate = new Date(startMs)
    startKey = toLocalKey(startDate)
    endKey = startKey

    if (endsRaw) {
      var endMs = Date.parse(endsRaw)
      if (isFinite(endMs) && endMs > startMs) {
        var endDate = new Date(endMs)
        if (isMidnightLocal(endDate)) {
          endDate = new Date(endMs - 1)
        }
        endKey = toLocalKey(endDate)
      }
    }
  }

  if (!isDateKey(startKey)) return []
  if (!isDateKey(endKey) || endKey < startKey) endKey = startKey

  var keys = []
  var cursor = startKey
  for (var count = 0; count < MAX_SPAN_DAYS; count++) {
    keys.push(cursor)
    if (cursor >= endKey) break
    cursor = addDaysToKey(cursor, 1)
    if (!cursor) break
  }
  return keys
}

// Merge cached week event lists into a map: { "YYYY-MM-DD": [event, ...] }.
// Deduplicates occurrences across overlapping week windows and sorts each day:
// circled events first, then all-day events, then timed events chronologically.
function buildDateEventMap(weekEventLists) {
  var map = Object.create(null)
  var seenPerDay = Object.create(null)
  if (!Array.isArray(weekEventLists)) return map

  for (var w = 0; w < weekEventLists.length; w++) {
    var list = weekEventLists[w]
    if (!Array.isArray(list)) continue
    for (var i = 0; i < list.length; i++) {
      var ev = list[i]
      if (!ev || !Array.isArray(ev.dates)) continue
      for (var d = 0; d < ev.dates.length; d++) {
        var dayKey = ev.dates[d]
        if (!isDateKey(dayKey)) continue
        if (!map[dayKey]) {
          map[dayKey] = []
          seenPerDay[dayKey] = Object.create(null)
        }
        var dedupeKey = ev.key || (ev.id + "|" + ev.startsAt + "|" + ev.title)
        if (seenPerDay[dayKey][dedupeKey]) continue
        seenPerDay[dayKey][dedupeKey] = true
        map[dayKey].push(ev)
      }
    }
  }

  for (var k in map) {
    map[k].sort(function(a, b) {
      if (!!a.circled !== !!b.circled) return a.circled ? -1 : 1
      if (!!a.allDay !== !!b.allDay) return a.allDay ? -1 : 1
      if (a.startsMs !== b.startsMs) return a.startsMs - b.startsMs
      return String(a.title || "").localeCompare(String(b.title || ""))
    })
  }
  return map
}

function hasCircledEvent(events) {
  if (!Array.isArray(events)) return false
  for (var i = 0; i < events.length; i++) {
    if (events[i] && events[i].circled === true) return true
  }
  return false
}

function firstCircledEvent(events) {
  if (!Array.isArray(events)) return null
  for (var i = 0; i < events.length; i++) {
    if (events[i] && events[i].circled === true) return events[i]
  }
  return null
}

// Format a safe, multi-line tooltip string for a day's events (both circled
// and regular). Circled events carry a subtle `◎` prefix for visibility
// when a day holds a mix of circled and regular events.
function formatDayTooltip(events, labels, formatTime) {
  if (!Array.isArray(events) || events.length === 0) return ""
  var l = labels || {}
  var allDayLabel = String(l.allDay || "All day")
  var untitledLabel = String(l.untitled || "Untitled event")
  var moreLabelFn = typeof l.moreEvents === "function"
    ? l.moreEvents
    : function(n) { return "+" + n + " more" }

  var lines = []
  var visibleCount = Math.min(events.length, MAX_TOOLTIP_EVENTS)
  for (var i = 0; i < visibleCount; i++) {
    var ev = events[i]
    var title = safeDisplayText(ev && ev.title ? ev.title : untitledLabel, MAX_TITLE_CHARS) || untitledLabel
    var timePrefix = ""
    if (ev && ev.allDay) {
      timePrefix = allDayLabel
    } else if (ev && ev.startsMs > 0 && typeof formatTime === "function") {
      timePrefix = safeDisplayText(formatTime(ev.startsMs), 32)
    }
    var marker = ev && ev.circled === true ? "◎ " : ""
    var warning = ev && ev.zoneUnresolved ? " · " + (l.zoneUnresolved || "Time zone unknown") : ""
    lines.push(marker + (timePrefix ? (timePrefix + " · " + title) : title) + warning)
  }

  var extra = events.length - visibleCount
  if (extra > 0) lines.push(safeDisplayText(moreLabelFn(extra), 64))
  return lines.join("\n")
}

// Evict oldest week keys when cache grows past MAX_CACHED_WEEKS.
function pruneWeekCache(cache, order, maxEntries) {
  var cap = maxEntries || MAX_CACHED_WEEKS
  var nextOrder = Array.isArray(order) ? order.slice() : []
  while (nextOrder.length > cap) {
    var dropKey = nextOrder.shift()
    if (dropKey && cache && Object.prototype.hasOwnProperty.call(cache, dropKey)) {
      delete cache[dropKey]
    }
  }
  return nextOrder
}

if (typeof module !== "undefined") {
  module.exports = {
    MAX_CACHED_WEEKS: MAX_CACHED_WEEKS,
    isDateKey: isDateKey,
    addDaysToKey: addDaysToKey,
    cleanText: cleanText,
    neutralizeMarkup: neutralizeMarkup,
    safeDisplayText: safeDisplayText,
    weekAnchorsForGrid: weekAnchorsForGrid,
    eventDateKeys: eventDateKeys,
    buildDateEventMap: buildDateEventMap,
    hasCircledEvent: hasCircledEvent,
    firstCircledEvent: firstCircledEvent,
    formatDayTooltip: formatDayTooltip,
    pruneWeekCache: pruneWeekCache
  }
}

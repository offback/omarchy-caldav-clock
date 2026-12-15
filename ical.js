// Bounded RFC5545 subset; deliberately independent of QML and network APIs.
var MAX_BYTES = 2 * 1024 * 1024
var MAX_EVENTS = 500
var MAX_SPAN_DAYS = 62
var MAX_STEPS = 200000
var clock = function () { return require('node:perf_hooks').performance.now() }
function budget(opts) { if (opts.now() >= opts.deadline) throw Error('parse-budget-exceeded') }
function fail(message) { return { ok: false, error: message, events: [] } }
function text(v) { return String(v || '').replace(/\\([nN,;\\])/g, function (_, c) { return /[nN]/.test(c) ? '\n' : c }) }
function lines(raw) { return raw.replace(/\r\n|\r/g, '\n').replace(/\n[ \t]/g, '').split('\n') }
function props(block) {
  var out = {}
  block.forEach(function (line) {
    var colon = -1, quote = false
    for (var i = 0; i < line.length; i++) { if (line[i] === '"') quote = !quote; if (line[i] === ':' && !quote) { colon = i; break } }
    if (colon < 0) return
    var parts = line.slice(0, colon).split(';'), name = parts.shift().toUpperCase(), params = {}
    parts.forEach(function (p) { var j = p.indexOf('='); if (j > 0) params[p.slice(0, j).toUpperCase()] = p.slice(j + 1).replace(/^"|"$/g, '') })
    if (!out[name]) out[name] = []
    out[name].push({ value: line.slice(colon + 1), params: params })
  })
  return out
}
function first(p, name) { return p[name] && p[name][0] }
// VTIMEZONE observances win over host timezone data. Transitions are local civil times.
function zoneOffset(value) {
  var m = /^([+-])(\d{2})(\d{2})(\d{2})?$/.exec(value || '')
  if (!m || +m[2] > 23 || +m[3] > 59 || +m[4] > 59) throw Error('Invalid timezone offset')
  return (m[1] === '-' ? -1 : 1) * (+m[2] * 3600000 + +m[3] * 60000 + +(m[4] || 0) * 1000)
}
function timezoneOffsets(raw) {
  var zones = Object.create(null), current = null, obs = null, count = 0
  lines(raw).forEach(function (line) {
    if (line === 'BEGIN:VTIMEZONE') { current = { parts: [] }; return }
    if (line === 'END:VTIMEZONE') { if (current && current.id) { if (!Object.hasOwn(zones, current.id) && ++count > 32) throw Error('timezone-cap-exceeded'); zones[current.id] = current.parts } current = null; return }
    if (!current) return
    if (line === 'BEGIN:STANDARD' || line === 'BEGIN:DAYLIGHT') { obs = []; return }
    if (line === 'END:STANDARD' || line === 'END:DAYLIGHT') { if (obs) { if (current.parts.length >= 64) throw Error('timezone-cap-exceeded'); current.parts.push(props(obs)) } obs = null; return }
    if (obs) obs.push(line)
    else if (line.slice(0, 5) === 'TZID:') current.id = line.slice(5)
  })
  return zones
}
function buildTransitions(parts, opts) {
  var transitions = []
  parts.forEach(function (part) {
    budget(opts)
    var start = first(part, 'DTSTART'), to = first(part, 'TZOFFSETTO'), from = first(part, 'TZOFFSETFROM')
    if (!start || !to || !from) return
    var after = zoneOffset(to.value), before = zoneOffset(from.value), rule = first(part, 'RRULE')
    if (!rule) { transitions.push({ at: civilMs(start.value), before: before, after: after }); return }
    var parsed = parseRule(rule.value)
    if (parsed.FREQ !== 'YEARLY') throw Error('Unsupported timezone recurrence')
    var base = civilMs(start.value), hour = base % 86400000
    for (var y = opts.zoneStartYear - 2; y <= opts.zoneEndYear + 1; y++) {
      for (var day = Date.UTC(y, 0, 1), n = 0; day < Date.UTC(y + 1, 0, 1); day += 86400000, n++) {
        if ((n & 31) === 0) budget(opts)
        var candidate = day + hour
        if (candidate >= base && matches(candidate, base, parsed)) transitions.push({ at: candidate, before: before, after: after })
      }
    }
  })
  transitions.sort(function (a, b) { return a.at - b.at })
  return transitions
}
function offsetFor(zone, civil, opts) {
  budget(opts)
  var parts = opts.timezones && opts.timezones[zone]
  if (parts && parts.length) {
    var transitions = opts.transitions[zone]
    if (!transitions) transitions = opts.transitions[zone] = buildTransitions(parts, opts)
    var target = civilMs(civil.length > 8 ? civil : civil + 'T120000')
    var lo = 0, hi = transitions.length
    while (lo < hi) { var mid = (lo + hi) >> 1; if (transitions[mid].at <= target) lo = mid + 1; else hi = mid }
    if (lo) return transitions[lo - 1].after
    if (transitions.length) return transitions[0].before
  }
  if (typeof opts.resolveZoneOffset === 'function') {
    var resolved = opts.resolveZoneOffset(zone, civil)
    if (typeof resolved === 'number' && isFinite(resolved) && Math.abs(resolved) <= 86400000) return resolved
  }
  var entry = opts.zoneOffsets && opts.zoneOffsets[zone]
  if (entry && typeof entry === 'object') {
    if (typeof entry.transition === 'string' && typeof entry.before === 'number' && typeof entry.after === 'number') entry = civil < entry.transition.replace(/[-:]/g, '') ? entry.before : entry.after
    else entry = entry[civil] === undefined ? entry[civil.slice(0, 4) + '-' + civil.slice(4, 6) + '-' + civil.slice(6, 8)] : entry[civil]
  }
  return typeof entry === 'number' && isFinite(entry) && Math.abs(entry) <= 86400000 ? entry : null
}
function civilMs(c) { return Date.UTC(+c.slice(0, 4), +c.slice(4, 6) - 1, +c.slice(6, 8), +(c.slice(9, 11) || 0), +(c.slice(11, 13) || 0), +(c.slice(13, 15) || 0)) }
function civilOf(ms) { var d = new Date(ms); return String(d.getUTCFullYear()).padStart(4, '0') + String(d.getUTCMonth() + 1).padStart(2, '0') + String(d.getUTCDate()).padStart(2, '0') + 'T' + String(d.getUTCHours()).padStart(2, '0') + String(d.getUTCMinutes()).padStart(2, '0') + String(d.getUTCSeconds()).padStart(2, '0') }
function date(prop, opts) {
  opts = opts || {}
  if (!prop) throw Error('Missing date')
  var v = prop.value, m = /^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})(Z)?)?$/.exec(v)
  if (!m) throw Error('Invalid date')
  var y = +m[1], mo = +m[2], d = +m[3], h = +(m[4] || 0), mi = +(m[5] || 0), s = +(m[6] || 0)
  var naive = Date.UTC(y, mo - 1, d, h, mi, s)
  var check = new Date(naive)
  if (check.getUTCFullYear() !== y || check.getUTCMonth() !== mo - 1 || check.getUTCDate() !== d || check.getUTCHours() !== h || check.getUTCMinutes() !== mi || check.getUTCSeconds() !== s) throw Error('Invalid date')
  var allDay = !m[4] || prop.params.VALUE === 'DATE'
  if (prop.params.VALUE === 'DATE' && m[4]) throw Error('Invalid DATE')
  var zone = prop.params.TZID
  var ms = naive
  var unknownZone = false
  if (!allDay && !m[7]) {
    if (!zone) ms = new Date(y, mo - 1, d, h, mi, s).getTime()
    else {
      var offset = offsetFor(zone, v, opts)
      if (offset === null) { unknownZone = zone !== opts.systemZone; ms = new Date(y, mo - 1, d, h, mi, s).getTime() }
      else { ms = naive - offset; unknownZone = !opts.timezones[zone] && zone !== opts.systemZone }
    }
  }
  return { ms: ms, allDay: allDay, civil: v.slice(0, 8) + (m[4] ? 'T' + m[4] + m[5] + m[6] : 'T000000'), zone: zone || '', utc: !!m[7], unknownZone: unknownZone, raw: v }
}
function duration(v) {
  var m = /^([+-])?P(?:(\d+)W|(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?)$/.exec(v)
  if (!m || !/[0-9]/.test(v)) throw Error('Invalid DURATION')
  return (m[1] === '-' ? -1 : 1) * ((+(m[2] || 0) * 7 + +(m[3] || 0)) * 86400000 + +(m[4] || 0) * 3600000 + +(m[5] || 0) * 60000 + +(m[6] || 0) * 1000)
}
function parseRule(v) {
  var rule = {}
  v.split(';').forEach(function (part) { var pair = part.split('='); if (pair.length !== 2 || rule[pair[0]]) throw Error('Invalid RRULE'); rule[pair[0]] = pair[1] })
  var allowed = ['FREQ', 'INTERVAL', 'COUNT', 'UNTIL', 'BYDAY', 'BYMONTHDAY', 'BYMONTH', 'WKST']
  Object.keys(rule).forEach(function (k) { if (allowed.indexOf(k) < 0) throw Error('Unsupported RRULE: ' + k) })
  if (['DAILY', 'WEEKLY', 'MONTHLY', 'YEARLY'].indexOf(rule.FREQ) < 0) throw Error('Unsupported FREQ')
  if (rule.INTERVAL && (!/^\d+$/.test(rule.INTERVAL) || +rule.INTERVAL < 1)) throw Error('Invalid INTERVAL')
  if (rule.COUNT && (!/^\d+$/.test(rule.COUNT) || +rule.COUNT < 1)) throw Error('Invalid COUNT')
  if (rule.COUNT && +rule.COUNT > MAX_STEPS) throw Error('Recurrence count cap exceeded')
  if (rule.WKST && !/^(MO|TU|WE|TH|FR|SA|SU)$/.test(rule.WKST)) throw Error('Invalid WKST')
  if (rule.BYDAY && !rule.BYDAY.split(',').every(function (v) { return /^([+-]?[1-5])?(MO|TU|WE|TH|FR|SA|SU)$/.test(v) })) throw Error('Invalid BYDAY')
  if (rule.BYMONTH && !rule.BYMONTH.split(',').every(function (v) { return /^\d+$/.test(v) && +v >= 1 && +v <= 12 })) throw Error('Invalid BYMONTH')
  if (rule.BYMONTHDAY && !rule.BYMONTHDAY.split(',').every(function (v) { return /^-?\d+$/.test(v) && +v !== 0 && Math.abs(+v) <= 31 })) throw Error('Invalid BYMONTHDAY')
  return rule
}
var weekdays = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA']
function matches(candidate, base, rule) {
  var c = new Date(candidate), b = new Date(base), day = c.getUTCDate(), month = c.getUTCMonth(), wd = c.getUTCDay()
  if (rule.BYMONTH && rule.BYMONTH.split(',').map(Number).indexOf(month + 1) < 0) return false
  var mdays = new Date(Date.UTC(c.getUTCFullYear(), month + 1, 0)).getUTCDate()
  if (rule.BYMONTHDAY && !rule.BYMONTHDAY.split(',').map(Number).some(function (n) { return day === (n < 0 ? mdays + n + 1 : n) })) return false
  if (rule.BYDAY && !rule.BYDAY.split(',').some(function (part) {
    var m = /^([+-]?\d+)?(MO|TU|WE|TH|FR|SA|SU)$/.exec(part)
    if (weekdays[wd] !== m[2]) return false
    if (!m[1]) return true
    var nth = +m[1]
    return nth > 0 ? Math.ceil(day / 7) === nth : Math.ceil((mdays - day + 1) / 7) === -nth
  })) return false
  if (!rule.BYDAY && !rule.BYMONTHDAY && (rule.FREQ === 'MONTHLY' || rule.FREQ === 'YEARLY') && day !== b.getUTCDate()) return false
  if (!rule.BYMONTH && rule.FREQ === 'YEARLY' && month !== b.getUTCMonth()) return false
  if (!rule.BYDAY && rule.FREQ === 'WEEKLY' && wd !== b.getUTCDay()) return false
  return true
}
function occurrences(start, rule, from, to, opts) {
  var out = [], interval = +(rule.INTERVAL || 1), base = civilMs(start.civil), until = rule.UNTIL ? date({ value: rule.UNTIL, params: {} }, opts) : null
  var day0 = Date.UTC(new Date(base).getUTCFullYear(), new Date(base).getUTCMonth(), new Date(base).getUTCDate()), seen = 0
  var wkst = weekdays.indexOf(rule.WKST || 'MO')
  // Keep interval alignment relative to DTSTART. The caller already includes the
  // overlap lookback; allow one more day for timezone offsets. COUNT needs history.
  var firstStep = rule.COUNT ? 0 : Math.max(0, Math.floor((from - base) / 86400000) - 1)
  for (var step = firstStep; step - firstStep < MAX_STEPS; step++) {
    if ((step & 31) === 0) budget(opts)
    var candidate = day0 + step * 86400000 + (base - day0)
    var civil = civilOf(candidate), instance = date({ value: civil.slice(0, 8) + (start.allDay ? '' : civil.slice(8) + (start.utc ? 'Z' : '')), params: { TZID: start.zone } }, opts)
    if (until && (rule.UNTIL.endsWith('Z') ? instance.ms > until.ms : civil > until.civil) || instance.ms >= to + MAX_SPAN_DAYS * 86400000) return out
    var c = new Date(candidate), days = step
    var monthDiff = (c.getUTCFullYear() - new Date(base).getUTCFullYear()) * 12 + c.getUTCMonth() - new Date(base).getUTCMonth()
    var weekStart = Math.floor((days + (new Date(base).getUTCDay() - wkst + 7) % 7) / 7)
    var aligned = rule.FREQ === 'DAILY' ? days % interval === 0 : rule.FREQ === 'WEEKLY' ? weekStart % interval === 0 : rule.FREQ === 'MONTHLY' ? monthDiff % interval === 0 : (c.getUTCFullYear() - new Date(base).getUTCFullYear()) % interval === 0
    if (aligned && matches(candidate, base, rule)) {
      seen++
      if (instance.ms >= from && instance.ms < to) {
        if (out.length >= MAX_EVENTS) throw Error('Occurrence cap exceeded')
        out.push(instance)
      }
      if (rule.COUNT && seen >= +rule.COUNT) return out
    }
  }
  throw Error('Recurrence scan cap exceeded')
}
function civilKey(ms) { var d = new Date(ms); return d.getUTCFullYear() + '-' + String(d.getUTCMonth() + 1).padStart(2, '0') + '-' + String(d.getUTCDate()).padStart(2, '0') }
function keys(start, end, allDay, zone, opts, civil) {
  // The panel formats timed instants in the host zone, including UTC resources.
  if (opts.localDays && !allDay) zone = ''
  var local = allDay || !!zone && zone !== 'UTC' && zone !== opts.systemZone && offsetFor(zone, civil.slice(0, 8), opts) !== null
  function key(ms) { var d = new Date(ms); return local ? civilKey(ms + offsetFor(zone, civil.slice(0, 8), opts)) : zone === 'UTC' ? civilKey(ms) : d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0') }
  var out = [], a = allDay ? civil.slice(0, 4) + '-' + civil.slice(4, 6) + '-' + civil.slice(6, 8) : key(start)
  var last = allDay ? civilKey(Math.max(start, end - 1)) : key(Math.max(start, end - 1))
  var limit = MAX_SPAN_DAYS + (opts.localDays && !allDay ? 1 : 0)
  for (var k = a, i = 0; k <= last && i < limit; i++, k = civilKey(Date.parse(k + 'T00:00:00Z') + 86400000)) out.push(k)
  if (k <= last) throw Error('Event span cap exceeded')
  return out
}
function parse(raw, opts) {
  opts = opts || {}
  if (typeof raw !== 'string' || raw.length > MAX_BYTES) return fail('Invalid or oversized calendar')
  try {
    var now = opts.now || clock, started = now()
    opts = Object.assign({}, opts, { now: now, deadline: Math.min(opts.deadline === undefined ? Infinity : opts.deadline, started + 1200), transitions: Object.create(null) })
    budget(opts)
    opts.timezones = timezoneOffsets(raw)
    budget(opts)
    var blocks = [], block = null, insideZone = false, insideAlarm = false
    lines(raw).forEach(function (line) {
      if (line === 'BEGIN:VTIMEZONE') { insideZone = true; return }
      if (line === 'END:VTIMEZONE') { insideZone = false; return }
      if (insideZone) return
      if (line === 'BEGIN:VEVENT') { if (block) throw Error('Nested VEVENT'); block = []; return }
      if (line === 'END:VEVENT') { if (!block) throw Error('Unbalanced VEVENT'); blocks.push(props(block)); block = null; return }
      if (block && /^BEGIN:VALARM$/i.test(line)) { insideAlarm = true; return }
      if (block && /^END:VALARM$/i.test(line)) { insideAlarm = false; return }
      if (block && !insideAlarm) block.push(line)
    })
    if (block || !/^BEGIN:VCALENDAR(?:\r?\n)/.test(raw) || !/END:VCALENDAR\s*$/.test(raw)) throw Error('Malformed calendar')
    if (blocks.length > MAX_EVENTS) throw Error('Event cap exceeded')
    var from = Date.parse(opts.from || '1970-01-01T00:00:00Z'), to = Date.parse(opts.to || '1970-02-01T00:00:00Z')
    opts.zoneStartYear = new Date(from - MAX_SPAN_DAYS * 86400000).getUTCFullYear()
    opts.zoneEndYear = new Date(to + MAX_SPAN_DAYS * 86400000).getUTCFullYear()
    if (!isFinite(from) || !isFinite(to) || to <= from || to - from > MAX_SPAN_DAYS * 86400000) throw Error('Invalid window')
    var overrides = {}, masters = []
    blocks.forEach(function (p) {
      budget(opts)
      if (!first(p, 'UID') || !first(p, 'DTSTART')) throw Error('Missing UID or DTSTART')
      var rid = first(p, 'RECURRENCE-ID')
      if (rid) overrides[first(p, 'UID').value + '|' + date(rid, opts).civil] = p
      else masters.push(p)
    })
    var events = [], consumed = {}
    function emit(p, original, master) {
      if (first(p, 'STATUS') && first(p, 'STATUS').value.toUpperCase() === 'CANCELLED') return
      var st = date(first(p, 'DTSTART'), opts), endProp = first(p, 'DTEND'), durProp = first(p, 'DURATION')
      if (endProp && durProp) throw Error('Both DTEND and DURATION')
      var length = endProp ? civilMs(date(endProp, opts).civil) - civilMs(st.civil) : durProp ? duration(durProp.value) : st.allDay ? 86400000 : 0
      if (length < 0 || length > MAX_SPAN_DAYS * 86400000) throw Error('Invalid event duration')
      var occurrence = original || st, actual = master ? occurrence.ms : st.ms
      var endCivil = civilOf(civilMs(master ? occurrence.civil : st.civil) + length)
      var end = st.allDay ? actual + length : endProp && !master ? date(endProp, opts).ms : master && endProp ? date({ value: endCivil + (st.utc ? 'Z' : ''), params: { TZID: st.zone } }, opts).ms : actual + length
      if (end <= from || actual >= to) return
      var uid = first(p, 'UID').value, categories = (p.CATEGORIES || []).map(function (x) { return x.value.split(/(?<!\\),/).map(text) }).flat()
      var circles = opts.circledCategories || [], calendars = opts.circledCalendars || []
      var allDay = st.allDay, startAt = allDay ? occurrence.civil.slice(0, 4) + '-' + occurrence.civil.slice(4, 6) + '-' + occurrence.civil.slice(6, 8) + 'T00:00:00Z' : new Date(actual).toISOString()
      var endAt = allDay ? civilKey(Math.max(actual, end - 1)) + 'T00:00:00Z' : new Date(end).toISOString()
      events.push({ key: 'caldav|' + String(opts.calendarUrl || '') + '|' + uid + '|' + occurrence.civil, id: uid, title: text(first(p, 'SUMMARY') && first(p, 'SUMMARY').value).slice(0, 140), circled: categories.some(function (x) { return circles.indexOf(x) >= 0 }) || calendars.indexOf(opts.calendarUrl) >= 0, allDay: allDay, zoneUnresolved: st.unknownZone || occurrence.unknownZone, startsAt: startAt, endsAt: endAt, startsMs: allDay ? 0 : actual, calendarName: String(opts.calendarName || '').slice(0, 80), calendarColor: /^#[0-9a-fA-F]{3}(?:[0-9a-fA-F]{3})?$/.test(opts.calendarColor || '') ? opts.calendarColor.toLowerCase() : '', dates: keys(actual, end, allDay, st.utc ? 'UTC' : st.zone, opts, master ? occurrence.civil : st.civil) })
      if (events.length > MAX_EVENTS) throw Error('Occurrence cap exceeded')
    }
    masters.forEach(function (p) {
      budget(opts)
      var st = date(first(p, 'DTSTART'), opts), rule = first(p, 'RRULE'), uid = first(p, 'UID').value
      var starts = rule ? occurrences(st, parseRule(rule.value), from - MAX_SPAN_DAYS * 86400000, to, opts) : [st]
      ;(p.RDATE || []).forEach(function (r) { r.value.split(',').forEach(function (v) { if (starts.length >= MAX_EVENTS) throw Error('Occurrence cap exceeded'); starts.push(date({ value: v, params: r.params }, opts)) }) })
      var excluded = {}
      ;(p.EXDATE || []).forEach(function (r) { r.value.split(',').forEach(function (v) { excluded[date({ value: v, params: r.params }, opts).civil] = true }) })
      var seen = {}
      starts.forEach(function (s) {
        budget(opts)
        if (seen[s.civil]) return; seen[s.civil] = true
        var id = uid + '|' + s.civil, override = overrides[id]
        if (override) { consumed[id] = true; emit(override, s) }
        else if (!excluded[s.civil]) emit(p, s, p)
      })
    })
    Object.keys(overrides).forEach(function (id) { if (!consumed[id]) emit(overrides[id], date(first(overrides[id], 'RECURRENCE-ID'), opts)) })
    return { ok: true, error: '', events: events }
  } catch (e) { return fail(e.message || 'Malformed calendar') }
}
if (typeof module !== 'undefined') module.exports = { parse: parse, unfold: lines, parseRule: parseRule }

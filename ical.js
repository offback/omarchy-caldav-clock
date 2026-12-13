// Bounded RFC5545 subset; deliberately independent of QML and network APIs.
var MAX_BYTES = 2 * 1024 * 1024
var MAX_EVENTS = 500
var MAX_SPAN_DAYS = 62
var MAX_STEPS = 200000
function fail(message) { return { ok: false, error: message, events: [] } }
function text(v) { return String(v || '').replace(/\\[nN]/g, '\n').replace(/\\([,;\\])/g, '$1') }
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
function zoneOffset(ms, zone) {
  var f = new Intl.DateTimeFormat('en-US', { timeZone: zone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' })
  var o = {}; f.formatToParts(new Date(ms)).forEach(function (x) { o[x.type] = Number(x.value) })
  return Date.UTC(o.year, o.month - 1, o.day, o.hour, o.minute, o.second) - ms
}
function date(prop) {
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
  if (!allDay && !m[7]) {
    if (zone) { ms = naive - zoneOffset(naive, zone); ms = naive - zoneOffset(ms, zone) }
    else ms = new Date(y, mo - 1, d, h, mi, s).getTime()
  }
  return { ms: ms, allDay: allDay, civil: v.slice(0, 8), zone: zone || '', raw: v }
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
  if (rule.COUNT && +rule.COUNT > MAX_EVENTS) throw Error('Occurrence cap exceeded')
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
function occurrences(start, rule, from, to) {
  var out = [], interval = +(rule.INTERVAL || 1), base = new Date(start.ms), until = rule.UNTIL ? date({ value: rule.UNTIL, params: {} }).ms : Infinity
  var day0 = Date.UTC(base.getUTCFullYear(), base.getUTCMonth(), base.getUTCDate()), seen = 0
  var wkst = weekdays.indexOf(rule.WKST || 'MO')
  for (var step = 0; step < MAX_STEPS; step++) {
    var candidate = day0 + step * 86400000 + (start.ms - day0)
    if (candidate > until || candidate >= to + MAX_SPAN_DAYS * 86400000) return out
    var c = new Date(candidate), days = Math.floor((Date.UTC(c.getUTCFullYear(), c.getUTCMonth(), c.getUTCDate()) - day0) / 86400000)
    var monthDiff = (c.getUTCFullYear() - base.getUTCFullYear()) * 12 + c.getUTCMonth() - base.getUTCMonth()
    var weekStart = Math.floor((days + (base.getUTCDay() - wkst + 7) % 7) / 7)
    var aligned = rule.FREQ === 'DAILY' ? days % interval === 0 : rule.FREQ === 'WEEKLY' ? weekStart % interval === 0 : rule.FREQ === 'MONTHLY' ? monthDiff % interval === 0 : (c.getUTCFullYear() - base.getUTCFullYear()) % interval === 0
    if (aligned && matches(candidate, start.ms, rule)) {
      seen++
      if (seen > MAX_EVENTS) throw Error('Occurrence cap exceeded')
      if (candidate >= from && candidate < to) out.push(candidate)
      if (rule.COUNT && seen >= +rule.COUNT) return out
    }
  }
  throw Error('Recurrence scan cap exceeded')
}
function civilKey(ms) { var d = new Date(ms); return d.getUTCFullYear() + '-' + String(d.getUTCMonth() + 1).padStart(2, '0') + '-' + String(d.getUTCDate()).padStart(2, '0') }
function keys(start, end, allDay) {
  var out = [], a = allDay ? civilKey(start) : civilKey(Date.UTC(new Date(start).getFullYear(), new Date(start).getMonth(), new Date(start).getDate()))
  var last = allDay ? civilKey(Math.max(start, end - 1)) : civilKey(Date.UTC(new Date(Math.max(start, end - 1)).getFullYear(), new Date(Math.max(start, end - 1)).getMonth(), new Date(Math.max(start, end - 1)).getDate()))
  for (var k = a, i = 0; k <= last && i < MAX_SPAN_DAYS; i++, k = civilKey(Date.parse(k + 'T00:00:00Z') + 86400000)) out.push(k)
  if (k <= last) throw Error('Event span cap exceeded')
  return out
}
function parse(raw, opts) {
  opts = opts || {}
  if (typeof raw !== 'string' || raw.length > MAX_BYTES) return fail('Invalid or oversized calendar')
  try {
    var blocks = [], block = null, insideZone = false
    lines(raw).forEach(function (line) {
      if (line === 'BEGIN:VTIMEZONE') { insideZone = true; return }
      if (line === 'END:VTIMEZONE') { insideZone = false; return }
      if (insideZone) return
      if (line === 'BEGIN:VEVENT') { if (block) throw Error('Nested VEVENT'); block = []; return }
      if (line === 'END:VEVENT') { if (!block) throw Error('Unbalanced VEVENT'); blocks.push(props(block)); block = null; return }
      if (block) block.push(line)
    })
    if (block || !/^BEGIN:VCALENDAR(?:\r?\n)/.test(raw) || !/END:VCALENDAR\s*$/.test(raw)) throw Error('Malformed calendar')
    if (blocks.length > MAX_EVENTS) throw Error('Event cap exceeded')
    var from = Date.parse(opts.from || '1970-01-01T00:00:00Z'), to = Date.parse(opts.to || '1970-02-01T00:00:00Z')
    if (!isFinite(from) || !isFinite(to) || to <= from || to - from > MAX_SPAN_DAYS * 86400000) throw Error('Invalid window')
    var overrides = {}, masters = []
    blocks.forEach(function (p) {
      if (!first(p, 'UID') || !first(p, 'DTSTART')) throw Error('Missing UID or DTSTART')
      var rid = first(p, 'RECURRENCE-ID')
      if (rid) overrides[first(p, 'UID').value + '|' + date(rid).ms] = p
      else masters.push(p)
    })
    var events = [], consumed = {}
    function emit(p, original, master) {
      if (first(p, 'STATUS') && first(p, 'STATUS').value.toUpperCase() === 'CANCELLED') return
      var st = date(first(p, 'DTSTART')), endProp = first(p, 'DTEND'), durProp = first(p, 'DURATION')
      if (endProp && durProp) throw Error('Both DTEND and DURATION')
      var length = endProp ? date(endProp).ms - st.ms : durProp ? duration(durProp.value) : st.allDay ? 86400000 : 0
      if (length < 0 || length > MAX_SPAN_DAYS * 86400000) throw Error('Invalid event duration')
      var start = original === undefined ? st.ms : original, actual = master ? st.ms + (start - date(first(master, 'DTSTART')).ms) : st.ms
      if (actual + length <= from || actual >= to) return
      var uid = first(p, 'UID').value, categories = (p.CATEGORIES || []).map(function (x) { return x.value.split(/(?<!\\),/).map(text) }).flat()
      var circles = opts.circledCategories || [], calendars = opts.circledCalendars || []
      var allDay = st.allDay, startAt = allDay ? civilKey(actual) + 'T00:00:00Z' : new Date(actual).toISOString()
      var endAt = allDay ? civilKey(Math.max(actual, actual + length - 1)) + 'T00:00:00Z' : new Date(actual + length).toISOString()
      events.push({ key: 'caldav|' + String(opts.calendarUrl || '') + '|' + uid + '|' + start, id: uid, title: text(first(p, 'SUMMARY') && first(p, 'SUMMARY').value).slice(0, 140), circled: categories.some(function (x) { return circles.indexOf(x) >= 0 }) || calendars.indexOf(opts.calendarUrl) >= 0, allDay: allDay, startsAt: startAt, endsAt: endAt, startsMs: allDay ? 0 : actual, calendarName: String(opts.calendarName || '').slice(0, 80), calendarColor: /^#[0-9a-fA-F]{3}(?:[0-9a-fA-F]{3})?$/.test(opts.calendarColor || '') ? opts.calendarColor.toLowerCase() : '', dates: keys(actual, actual + length, allDay) })
      if (events.length > MAX_EVENTS) throw Error('Occurrence cap exceeded')
    }
    masters.forEach(function (p) {
      var st = date(first(p, 'DTSTART')), rule = first(p, 'RRULE'), uid = first(p, 'UID').value
      var starts = rule ? occurrences(st, parseRule(rule.value), from - MAX_SPAN_DAYS * 86400000, to) : [st.ms]
      ;(p.RDATE || []).forEach(function (r) { r.value.split(',').forEach(function (v) { starts.push(date({ value: v, params: r.params }).ms) }) })
      var excluded = {}
      ;(p.EXDATE || []).forEach(function (r) { r.value.split(',').forEach(function (v) { excluded[date({ value: v, params: r.params }).ms] = true }) })
      var seen = {}
      starts.forEach(function (s) {
        if (seen[s]) return; seen[s] = true
        var id = uid + '|' + s, override = overrides[id]
        if (override) { consumed[id] = true; emit(override, s) }
        else if (!excluded[s]) emit(p, s, p)
      })
    })
    Object.keys(overrides).forEach(function (id) { if (!consumed[id]) emit(overrides[id], date(first(overrides[id], 'RECURRENCE-ID')).ms) })
    return { ok: true, error: '', events: events }
  } catch (e) { return fail(e.message || 'Malformed calendar') }
}
if (typeof module !== 'undefined') module.exports = { parse: parse, unfold: lines, parseRule: parseRule }

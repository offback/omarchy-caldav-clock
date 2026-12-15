'use strict'
// Edit only the direct properties of one unambiguous VEVENT. Keep physical
// lines for everything else, including folded extension properties and alarms.
const { randomUUID } = require('node:crypto')
const DAY = 86400000
const fail = code => { throw Object.assign(Error(code), { editorCode: code }) }
const unsupported = () => fail('unsupported')
const compact = value => value.replace(/[-:]/g, '')
const stamp = ms => compact(new Date(ms).toISOString().slice(0, 19)) + 'Z'
function fold(line) {
  let out = '', size = 0
  for (const char of line) {
    const bytes = Buffer.byteLength(char)
    if (size + bytes > 75) { out += '\r\n '; size = 1 }
    out += char
    size += bytes
  }
  return out
}
function escape(value) { return value.replace(/[\\;,\n]/g, c => c === '\n' ? '\\n' : '\\' + c) }
function unescape(value) { return value.replace(/\\([nN\\;,])/g, (_, c) => /[nN]/.test(c) ? '\n' : c) }

// Round-trip candidate offsets on both sides of a transition. Never let Date
// normalize an invalid date or silently pick a side of a DST gap/fold.
function instant(value, allDay, zone) {
  const pattern = allDay ? /^\d{4}-\d\d-\d\d$/ : /^\d{4}-\d\d-\d\dT\d\d:\d\d(:\d\d)?$/
  if (typeof value !== 'string' || !pattern.test(value) || value.startsWith('0000')) fail('invalid-date')
  const iso = allDay ? value + 'T00:00:00' : value.length === 16 ? value + ':00' : value
  const naive = Date.parse(iso + 'Z')
  if (!Number.isFinite(naive) || new Date(naive).toISOString().slice(0, 19) !== iso) fail('invalid-date')
  if (allDay || zone === 'UTC') return naive
  if (typeof zone !== 'string' || !/^[A-Za-z0-9_+./-]{1,100}$/.test(zone)) fail('invalid-zone')
  let fmt
  try {
    fmt = new Intl.DateTimeFormat('en-US', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' })
  } catch (_) { fail('invalid-zone') }
  function civil(ms) {
    const p = Object.fromEntries(fmt.formatToParts(ms).map(x => [x.type, x.value]))
    return Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second)
  }
  const candidates = new Set()
  for (const ms of [naive - DAY, naive, naive + DAY]) {
    const utc = naive - (civil(ms) - ms)
    if (civil(utc) === naive) candidates.add(utc)
  }
  if (candidates.size !== 1) fail('ambiguous-time')
  return [...candidates][0]
}
function dates(draft, preserveZone) {
  const { start, end, zone, allDay } = draft
  if (typeof allDay !== 'boolean') fail('invalid-date')
  const a = instant(start, allDay, zone), b = instant(end, allDay, zone)
  if (b <= a || b - a > 62 * DAY) fail('invalid-range')
  function format(value, ms) {
    if (allDay) return ';VALUE=DATE:' + compact(value)
    if (preserveZone) return ';TZID=' + zone + ':' + compact(value) + (value.length === 16 ? '00' : '')
    return ':' + stamp(ms)
  }
  return { DTSTART: format(start, a), DTEND: format(end, b) }
}
function parseDate(prop) {
  if (!prop) unsupported()
  const { params, value } = prop
  const m = /^(\d{4})(\d\d)(\d\d)(?:T(\d\d)(\d\d)(\d\d)(Z)?)?$/.exec(value)
  if (!m) unsupported()
  const date = `${m[1]}-${m[2]}-${m[3]}`
  if (!m[4] && /^;VALUE=DATE$/i.test(params)) return { value: date, zone: '', allDay: true }
  const tz = /^;TZID=([A-Za-z0-9_+./-]+)$/i.exec(params)
  if (!m[4] || !(m[7] ? !params : tz)) unsupported()
  return { value: `${date}T${m[4]}:${m[5]}:${m[6]}`, zone: tz ? tz[1] : 'UTC', allDay: false }
}
const fields = { SUMMARY: 'title', LOCATION: 'location', DESCRIPTION: 'description' }
function inspect(raw, uid) {
  if (typeof raw !== 'string' || raw.length > 2097152 || /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f\ufffd]|\r(?!\n)/.test(raw)) unsupported()
  // A BOM or a trailing blank line would otherwise parse as a stray property.
  const lines = raw.replace(/^\ufeff/, '').replace(/(?:\r?\n)+$/, '').split(/\r?\n(?![ \t])/)
  const props = Object.create(null)
  let component = '', seen = false, insert = -1
  for (const [index, physical] of lines.entries()) {
    const line = physical.replace(/\r?\n[ \t]/g, '')
    const match = /^([\w-]+)(;[^:]*)?:(.*)$/s.exec(line)
    if (!match) unsupported()
    const name = match[1].toUpperCase(), params = match[2] || '', value = match[3]
    if (name === 'BEGIN' || name === 'END') {
      if (params) unsupported()
      if (name === 'BEGIN') {
        if (value === 'VCALENDAR' && index === 0) component = value
        else if (value === 'VEVENT' && component === 'VCALENDAR' && !seen) { seen = true; component = value; insert = index + 1 }
        else if (value === 'VALARM' && component === 'VEVENT') component = value
        else unsupported()
      } else {
        if (component !== value || !component) unsupported()
        if (value === 'VCALENDAR' && index !== lines.length - 1) unsupported()

        component = value === 'VALARM' ? 'VEVENT' : value === 'VEVENT' ? 'VCALENDAR' : ''
      }
      continue
    }
    if (!component) unsupported()
    // A VALARM body is preserved verbatim, so its own properties (a legal
    // ACTION:EMAIL alarm carries ATTENDEE and DURATION) must not fail the
    // VEVENT blocklist. A calendar-level METHOD still means an iTIP message.
    if (component !== 'VEVENT') { if (name === 'METHOD' && component === 'VCALENDAR') unsupported(); continue }
    if (/^(METHOD|ATTENDEE|ORGANIZER|REQUEST-STATUS|RECURRENCE-ID|RRULE|RDATE|EXRULE|EXDATE|PARTICIPANT)$/.test(name)) unsupported()
    if (name === 'DURATION' || (name === 'STATUS' && /^CANCELLED$/i.test(value))) unsupported()
    if (!Object.hasOwn(fields, name) && !/^(UID|DTSTART|DTEND|DTSTAMP|LAST-MODIFIED|SEQUENCE)$/.test(name)) continue
    if (props[name] || (params && !['DTSTART','DTEND'].includes(name))) unsupported()
    props[name] = { params, value, index }
  }
  if (component || !seen || !uid || props.UID?.value !== uid) unsupported()
  if (props.SEQUENCE && (!/^\d{1,10}$/.test(props.SEQUENCE.value) || +props.SEQUENCE.value >= 2147483647)) unsupported()
  const a = parseDate(props.DTSTART)
  // RFC 5545 §3.6.1: an implicit DATE end is the next civil day, exclusive.
  const b = a.allDay && !props.DTEND
    ? { ...a, value: new Date(instant(a.value, true, '') + DAY).toISOString().slice(0, 10) }
    : parseDate(props.DTEND)
  if (a.zone !== b.zone || a.allDay !== b.allDay) unsupported()
  const draft = { start: a.value, end: b.value, zone: a.zone, allDay: a.allDay }
  for (const [name, field] of Object.entries(fields)) {
    const encoded = props[name]?.value || ''
    if (encoded.replace(/\\[nN\\;,]/g, '').includes('\\')) unsupported()
    const value = unescape(encoded)
    if (value.length > (field === 'description' ? 32768 : 1024) || value.includes('\t') ||
        (field !== 'description' && /[\n\u2028\u2029]/.test(value))) unsupported()
    draft[field] = value
  }
  dates(draft)
  return { lines, props, insert, draft }
}
function serialize(draft, original, uid) {
  if (!draft || typeof draft !== 'object') fail('invalid-text')
  const old = original?.draft
  if (old && !old.allDay && !draft.allDay && draft.zone !== old.zone) fail('invalid-zone')
  const changes = dates(draft, old && !old.allDay && old.zone !== 'UTC')
  for (const [name, field] of Object.entries(fields)) {
    const value = draft[field]
    if (typeof value !== 'string' || value.length > (field === 'description' ? 32768 : 1024) || /[\x00-\x09\x0b-\x1f\x7f\ud800-\udfff]/u.test(value) ||
        (field !== 'description' && /[\n\u2028\u2029]/.test(value)) || (field === 'title' && !value.trim())) fail('invalid-text')
    if (value !== old?.[field] && (value || old)) changes[name] = ':' + escape(value)
  }
  changes.DTSTAMP = ':' + stamp(Date.now())
  if (!original) {
    return ['BEGIN:VCALENDAR','VERSION:2.0','PRODID:-//CalDAV Clock//EN','BEGIN:VEVENT','UID:' + uid,
      ...Object.entries(changes).map(([k, v]) => fold(k + v)), 'END:VEVENT','END:VCALENDAR',''].join('\r\n')
  }
  const { lines, props, insert } = original
  if (props['LAST-MODIFIED']) changes['LAST-MODIFIED'] = changes.DTSTAMP
  if (props.SEQUENCE) changes.SEQUENCE = ':' + (Number(props.SEQUENCE.value) + 1)
  const added = []
  for (const [key, suffix] of Object.entries(changes)) {
    if (props[key]) lines[props[key].index] = fold(key + suffix)
    else added.push(fold(key + suffix))
  }
  lines.splice(insert, 0, ...added)
  return lines.join('\r\n') + '\r\n'
}
module.exports = { inspect, serialize, randomUUID, fail }

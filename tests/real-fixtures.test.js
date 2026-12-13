const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const ical = require('../ical.js')
const transport = require('../caldav-transport.js')
const dir = path.join(__dirname, 'fixtures')
const files = fs.readdirSync(dir).filter(x => x.endsWith('.ics')).sort()
function options(raw) {
  const match = /BEGIN:VEVENT[\s\S]*?DTSTART(?:;[^:]*)?:(\d{4})(\d{2})(\d{2})/.exec(raw)
  assert.ok(match, 'event DTSTART')
  const day = Date.parse(`${match[1]}-${match[2]}-${match[3]}T00:00:00Z`)
  return { from: new Date(day - 86400000).toISOString(), to: new Date(day + 60 * 86400000).toISOString() }
}
test('family trip retains civil 8 dates and precise timezone instants', () => {
  const raw = fs.readFileSync(path.join(dir, 'family-3.ics'), 'utf8')
  const r = ical.parse(raw, options(raw))
  assert.equal(r.ok, true, r.error)
  assert.equal(r.events[0].startsAt, '2027-01-02T05:00:00.000Z')
  assert.equal(r.events[0].endsAt, '2027-01-09T18:00:00.000Z')
  assert.equal(r.events[0].dates.length, 8)
  console.log('family-3:', r.events[0].startsAt, r.events[0].endsAt, r.events[0].dates.length, 'date keys')
})
test('weekly 09:00 civil recurrence straddles New York spring DST', () => {
  const raw = fs.readFileSync(path.join(dir, 'family-3.ics'), 'utf8')
  const zone = raw.slice(raw.indexOf('BEGIN:VTIMEZONE'), raw.indexOf('END:VTIMEZONE') + 'END:VTIMEZONE'.length)
  const event = 'BEGIN:VEVENT\nUID:weekly-dst\nDTSTART;TZID=America/New_York:20260301T090000\nDTEND;TZID=America/New_York:20260301T100000\nRRULE:FREQ=WEEKLY;COUNT=3\nEND:VEVENT'
  const r = ical.parse('BEGIN:VCALENDAR\n' + zone + '\n' + event + '\nEND:VCALENDAR', { from: '2026-03-01T00:00:00Z', to: '2026-03-25T00:00:00Z' })
  assert.equal(r.ok, true, r.error)
  assert.deepEqual(r.events.map(e => e.startsAt), ['2026-03-01T14:00:00.000Z', '2026-03-08T13:00:00.000Z', '2026-03-15T13:00:00.000Z'])
  console.log('DST weekly:', r.events.map(e => e.startsAt).join(', '))
})
test('foreign TZID without VTIMEZONE uses Intl and flags unresolved', () => {
  const raw = 'BEGIN:VCALENDAR\nBEGIN:VEVENT\nUID:foreign\nDTSTART;TZID=Asia/Tokyo:20270102T090000\nEND:VEVENT\nEND:VCALENDAR'
  const r = ical.parse(raw, { from: '2027-01-01T00:00:00Z', to: '2027-01-10T00:00:00Z', systemZone: 'America/New_York', resolveZoneOffset: transport.intlOffset })
  assert.equal(r.ok, true, r.error)
  assert.equal(r.events[0].zoneUnresolved, true)
  assert.equal(r.events[0].startsAt, '2027-01-02T00:00:00.000Z')
  console.log('Intl fallback:', r.events[0].startsAt, 'unresolved:', r.events[0].zoneUnresolved)
})
for (const enabled of [false, true]) test(`all ${files.length} real ICS fixtures parse with Intl ${enabled ? 'present' : 'deleted'}`, () => {
  const saved = globalThis.Intl
  try {
    if (!enabled) globalThis.Intl = undefined
    for (const file of files) {
      const raw = fs.readFileSync(path.join(dir, file), 'utf8')
      const r = ical.parse(raw, options(raw))
      assert.equal(r.ok, true, `${file}: ${r.error}`)
    }
    console.log(`fixtures: ${files.length}/${files.length}, Intl ${enabled ? 'present' : 'deleted'}`)
  } finally { globalThis.Intl = saved }
})

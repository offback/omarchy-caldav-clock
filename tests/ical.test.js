const { test } = require('node:test')
const assert = require('node:assert/strict')
const { performance } = require('node:perf_hooks')
const ical = require('../ical.js')
const eventsModel = require('../EventsModel.js')
const window = { from: '2026-01-01T00:00:00Z', to: '2026-03-01T00:00:00Z' }
function calendar(events) { return 'BEGIN:VCALENDAR\r\nVERSION:2.0\r\n' + events.join('\r\n') + '\r\nEND:VCALENDAR' }
function event(uid, body) { return 'BEGIN:VEVENT\r\nUID:' + uid + '\r\n' + body + '\r\nEND:VEVENT' }
function parse(events, opts = {}) { return ical.parse(calendar(events), { ...window, ...opts }) }
test('UTC RECURRENCE-ID replaces the same Berlin slot as a TZID override', () => {
  const series = event('berlin', 'DTSTART;TZID=Europe/Berlin:20240101T100000\r\nRRULE:FREQ=DAILY;COUNT=3\r\nSUMMARY:M')
  function moved(rid) {
    const r = parse([series, event('berlin', 'RECURRENCE-ID' + rid + '\r\nDTSTART;TZID=Europe/Berlin:20240102T150000\r\nSUMMARY:Moved')], {
      from: '2024-01-01T00:00:00Z', to: '2024-01-04T00:00:00Z', zoneOffsets: { 'Europe/Berlin': 3600000 }
    })
    assert.equal(r.ok, true, r.error)
    return r.events
  }
  const utc = moved(':20240102T090000Z')
  assert.deepEqual(utc.map(e => [e.title, e.startsAt]), [
    ['M', '2024-01-01T09:00:00.000Z'], ['Moved', '2024-01-02T14:00:00.000Z'], ['M', '2024-01-03T09:00:00.000Z']
  ])
  assert.deepEqual(utc, moved(';TZID=Europe/Berlin:20240102T100000'))
})
test('mixed-zone DTEND preserves the exact duration across recurring DST changes', () => {
  const options = { from: '2026-03-01T00:00:00Z', to: '2026-03-12T00:00:00Z',
    zoneOffsets: { 'America/New_York': {transition:'20260308T020000', before:-18000000, after:-14400000},
      'America/Los_Angeles': -28800000 } }
  const start = 'DTSTART;TZID=America/New_York:20260302T090000\r\n'
  const r = parse([event('ny', start + 'DTEND:20260302T200000Z\r\nRRULE:FREQ=WEEKLY;COUNT=2'),
    event('flight', start + 'DTEND;TZID=America/Los_Angeles:20260302T080000')], options)
  assert.equal(r.ok, true, r.error)
  assert.deepEqual(r.events.map(e => [e.startsAt, e.endsAt]), [
    ['2026-03-02T14:00:00.000Z', '2026-03-02T20:00:00.000Z'],
    ['2026-03-09T13:00:00.000Z', '2026-03-09T19:00:00.000Z'],
    ['2026-03-02T14:00:00.000Z', '2026-03-02T16:00:00.000Z']
  ])
})
test('UTC EXDATE removes the Berlin occurrence at the same instant', () => {
  const r = parse([event('x', 'DTSTART;TZID=Europe/Berlin:20240101T100000\r\nRRULE:FREQ=DAILY;COUNT=3\r\nEXDATE:20240102T090000Z')], {
    from: '2024-01-01T00:00:00Z', to: '2024-01-04T00:00:00Z', zoneOffsets: { 'Europe/Berlin': 3600000 }
  })
  assert.equal(r.ok, true, r.error)
  assert.deepEqual(r.events.map(e => e.dates[0]), ['2024-01-01', '2024-01-03'])
})
test('moved all-day event displays its actual date without moving other slots', () => {
  const r = parse([event('m', 'DTSTART;VALUE=DATE:20260101\r\nRRULE:FREQ=DAILY;COUNT=3'),
    event('m', 'RECURRENCE-ID;VALUE=DATE:20260102\r\nDTSTART;VALUE=DATE:20260110')])
  assert.equal(r.ok, true, r.error)
  assert.deepEqual(r.events.map(e => e.startsAt.slice(0, 10)), ['2026-01-01', '2026-01-10', '2026-01-03'])
  assert.equal(r.events[1].startsAt, r.events[1].endsAt)
  assert.deepEqual(r.events[1].dates, ['2026-01-10'])
  assert.match(r.events[1].key, /20260102/)
})
test('historical daily instances do not consume the output budget or hide unrelated events', () => {
  const r = parse([
    event('series', 'DTSTART:20240101T090000Z\r\nRRULE:FREQ=DAILY'),
    event('other', 'DTSTART:20260102T120000Z')
  ], { to: '2026-01-04T00:00:00Z' })
  assert.equal(r.ok, true, r.error)
  assert.deepEqual(r.events.map(e => e.id), ['series', 'series', 'series', 'other'])
  assert.equal(r.events[0].startsAt, '2026-01-01T09:00:00.000Z')
})
test('a finite daily series counts past instances but emits only remaining ones', () => {
  const r = parse([event('finite', 'DTSTART:20240101T090000Z\r\nRRULE:FREQ=DAILY;COUNT=733')])
  assert.equal(r.ok, true, r.error)
  assert.deepEqual(r.events.map(e => e.dates[0]), ['2026-01-01', '2026-01-02'])
})
test('large VTIMEZONE rejects by cap quickly, without partial events', () => {
  const zone = n => 'BEGIN:VTIMEZONE\nTZID:Test/Zone\n' + Array.from({ length: n }, () => 'BEGIN:STANDARD\nDTSTART:20200101T000000\nTZOFFSETFROM:+0000\nTZOFFSETTO:+0100\nRRULE:FREQ=YEARLY\nEND:STANDARD').join('\n') + '\nEND:VTIMEZONE'
  const event = 'BEGIN:VEVENT\nUID:zone\nDTSTART;TZID=Test/Zone:20260101T090000\nEND:VEVENT'
  for (const n of [200, 5000]) {
    const start = performance.now()
    const result = ical.parse(calendar([zone(n), event]), window)
    const elapsed = performance.now() - start
    assert.equal(result.ok, false)
    assert.equal(result.error, 'timezone-cap-exceeded')
    assert.deepEqual(result.events, [])
    assert.ok(elapsed < 300, `${n} observances took ${elapsed.toFixed(1)}ms`)
    console.log(`VTIMEZONE ${n}: ${elapsed.toFixed(1)}ms, timezone-cap-exceeded`)
  }
})
test('32 TZIDs accepted, 33 rejected; expired deadline fails without partial events', () => {
  const zones = Array.from({ length: 33 }, (_, i) => `BEGIN:VTIMEZONE\nTZID:Test/${i}\nBEGIN:STANDARD\nDTSTART:20200101T000000\nTZOFFSETFROM:+0000\nTZOFFSETTO:+0100\nEND:STANDARD\nEND:VTIMEZONE`)
  const event = 'BEGIN:VEVENT\nUID:one\nDTSTART;TZID=Test/0:20260101T090000\nEND:VEVENT'
  assert.equal(ical.parse(calendar([...zones.slice(0, 32), event]), window).ok, true)
  assert.equal(ical.parse(calendar([...zones, event]), window).error, 'timezone-cap-exceeded')
  const many = Array.from({ length: 400 }, (_, i) => `BEGIN:VEVENT\nUID:${i}\nDTSTART;TZID=Test/${i % 32}:20260101T090000\nEND:VEVENT`)
  let tick = 0
  const result = ical.parse(calendar([...zones.slice(0, 32), ...many]), { ...window, now: () => ++tick * 10, deadline: 400 })
  assert.ok(tick > 2, 'deadline reached during parsing, not before it')
  assert.equal(result.error, 'parse-budget-exceeded')
  assert.deepEqual(result.events, [])
})
test('weekly COUNT limits occurrences', () => { const r = parse([event('a', 'DTSTART:20260106T100000Z\r\nDTEND:20260106T110000Z\r\nRRULE:FREQ=WEEKLY;COUNT=3\r\nSUMMARY:Meeting')]); assert.equal(r.ok, true, r.error); assert.deepEqual(r.events.map(x => x.dates[0]), ['2026-01-06', '2026-01-13', '2026-01-20']) })
test('monthly ordinal second Tuesday', () => { const r = parse([event('a', 'DTSTART:20260113T100000Z\r\nRRULE:FREQ=MONTHLY;COUNT=2;BYDAY=2TU')]); assert.equal(r.ok, true, r.error); assert.deepEqual(r.events.map(x => x.dates[0]), ['2026-01-13', '2026-02-10']) })
test('EXDATE and RECURRENCE-ID override retain identity', () => { const r = parse([event('a', 'DTSTART:20260106T100000Z\r\nRRULE:FREQ=WEEKLY;COUNT=4\r\nEXDATE:20260113T100000Z'), event('a', 'RECURRENCE-ID:20260120T100000Z\r\nDTSTART:20260121T120000Z\r\nSUMMARY:Moved')]); assert.equal(r.ok, true, r.error); assert.deepEqual(r.events.map(x => x.dates[0]), ['2026-01-06', '2026-01-21', '2026-01-27']); assert.match(r.events[1].key, /20260120|1768903200000/) })
test('exclusive DATE DTEND becomes inclusive calendar days', () => { const r = parse([event('a', 'DTSTART;VALUE=DATE:20260103\r\nDTEND;VALUE=DATE:20260106')]); assert.equal(r.ok, true, r.error); assert.deepEqual(r.events[0].dates, ['2026-01-03', '2026-01-04', '2026-01-05']); assert.equal(r.events[0].endsAt, '2026-01-05T00:00:00Z') })
test('TZID crossing UTC midnight', () => { const r = parse([event('a', 'DTSTART;TZID=America/New_York:20260106T230000\r\nDURATION:PT2H')], { zoneOffsets: { 'America/New_York': -18000000 } }); assert.equal(r.ok, true, r.error); assert.equal(r.events[0].startsAt, '2026-01-07T04:00:00.000Z'); assert.deepEqual(r.events[0].dates, ['2026-01-06', '2026-01-07']) })
test('folded escaped TEXT and markup remain neutralized by display path', () => { const r = parse([event('a', 'DTSTART:20260106T100000Z\r\nSUMMARY:<img src=x onerror=alert(1)>\\, team\r\n meeting\r\nCATEGORIES:Circle')], { circledCategories: ['Circle'] }); assert.equal(r.ok, true, r.error); assert.equal(r.events[0].circled, true); assert.match(r.events[0].title, /, teammeeting/); assert.doesNotMatch(eventsModel.safeDisplayText(r.events[0].title), /<img/) })
test('malicious recurrence fails rather than truncating silently', () => { const r = parse([event('a', 'DTSTART:20260101T100000Z\r\nRRULE:FREQ=DAILY;COUNT=200001')]); assert.equal(r.ok, false); assert.match(r.error, /cap/) })
test('malformed ICS and unsupported RRULE return errors', () => { assert.equal(ical.parse('BEGIN:VCALENDAR\nBEGIN:VEVENT').ok, false); assert.equal(parse([event('a', 'DTSTART:20260101T100000Z\r\nRRULE:FREQ=MONTHLY;BYSETPOS=1')]).ok, false) })
test('RDATE and cancelled overrides', () => { const r = parse([event('a', 'DTSTART:20260101T100000Z\r\nRDATE:20260103T100000Z\r\nRRULE:FREQ=DAILY;COUNT=2'), event('a', 'RECURRENCE-ID:20260102T100000Z\r\nDTSTART:20260102T100000Z\r\nSTATUS:CANCELLED')]); assert.equal(r.ok, true, r.error); assert.deepEqual(r.events.map(x => x.dates[0]), ['2026-01-01', '2026-01-03']) })
test('weekly civil 9am survives spring DST with RDATE, EXDATE and override', () => {
  const zone = 'America/New_York', zoneOffsets = { [zone]: { '20260301': -18000000, '20260308': -14400000, '20260315': -14400000, '20260316': -14400000, '20260322': -14400000 } }
  const r = parse([event('dst', 'DTSTART;TZID=' + zone + ':20260301T090000\r\nDTEND;TZID=' + zone + ':20260301T100000\r\nRRULE:FREQ=WEEKLY;COUNT=4\r\nRDATE;TZID=' + zone + ':20260322T090000\r\nEXDATE;TZID=' + zone + ':20260308T090000'), event('dst', 'RECURRENCE-ID;TZID=' + zone + ':20260315T090000\r\nDTSTART;TZID=' + zone + ':20260316T090000\r\nDURATION:PT1H')], { from: '2026-03-01T00:00:00Z', to: '2026-04-01T00:00:00Z', zoneOffsets })
  assert.equal(r.ok, true, r.error)
  assert.deepEqual(r.events.map(x => x.startsAt), ['2026-03-01T14:00:00.000Z', '2026-03-16T13:00:00.000Z', '2026-03-22T13:00:00.000Z'])
  assert.deepEqual(r.events.map(x => x.dates[0]), ['2026-03-01', '2026-03-16', '2026-03-22'])
  assert.match(r.events[1].key, /20260315T090000/)
})
test('TZID civil dates parse with Intl unavailable', () => {
  const saved = globalThis.Intl
  try {
    Object.defineProperty(globalThis, 'Intl', { value: undefined, configurable: true })
    const r = parse([event('berlin', 'DTSTART;TZID=Europe/Berlin:20260106T100000\r\nRRULE:FREQ=WEEKLY;COUNT=2')])
    assert.equal(r.ok, true, r.error)
    assert.deepEqual(r.events.map(e => e.dates[0]), ['2026-01-06', '2026-01-13'])
    assert.equal(r.events[0].zoneUnresolved, true)
  } finally { Object.defineProperty(globalThis, 'Intl', { value: saved, configurable: true }) }
})
test('unknown DTEND timezone warns even if the start is known', () => {
  const r = parse([event('end', 'DTSTART:20260106T090000Z\r\nDTEND;TZID=Mars/Olympus:20260107T090000')])
  assert.equal(r.ok, true, r.error)
  assert.equal(r.events[0].zoneUnresolved, true)
})
test('unknown TZID is flagged rather than inferred', () => {
  const r = parse([event('unknown', 'DTSTART;TZID=Mars/Olympus:20260106T090000')])
  assert.equal(r.ok, true, r.error)
  assert.equal(r.events[0].zoneUnresolved, true)
  assert.equal(r.events[0].startsAt, new Date(2026, 0, 6, 9).toISOString())
})
test('host systemZone uses local timezone including DST without Intl', () => {
  const { spawnSync } = require('node:child_process')
  const source = `const ical = require('./ical.js'); console.log(JSON.stringify(ical.parse(${JSON.stringify(calendar([event('host', 'DTSTART;TZID=America/New_York:20260301T090000\r\nRRULE:FREQ=WEEKLY;COUNT=3')]))}, {from:'2026-03-01T00:00:00Z',to:'2026-03-25T00:00:00Z',systemZone:'America/New_York'}).events.map(e => e.startsAt)))`
  const result = spawnSync(process.execPath, ['-e', source], { cwd: require('node:path').resolve(__dirname, '..'), env: { ...process.env, TZ: 'America/New_York' }, encoding: 'utf8' })
  assert.equal(result.status, 0, result.stderr)
  assert.deepEqual(JSON.parse(result.stdout), ['2026-03-01T14:00:00.000Z', '2026-03-08T13:00:00.000Z', '2026-03-15T13:00:00.000Z'])
})

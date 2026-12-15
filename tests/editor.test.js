'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const { run } = require('../caldav-transport')
const dav = require('../caldav')
const calendarUrl = 'https://example.org/books/a/'
const href = calendarUrl + 'item.ics'
const resource = { calendarUrl, href, uid: 'abc', etag: '"1"' }
const draft = { title: 'Lunch', location: 'A,B;C', description: 'x\\n\nBEGIN:VEVENT', allDay: false, start: '2026-03-07T13:00', end: '2026-03-08T13:00', zone: 'America/New_York' }
const calendar = ['BEGIN:VCALENDAR','VERSION:2.0','BEGIN:VEVENT','UID:abc','DTSTART:20260307T180000Z','DTEND:20260308T170000Z','SUMMARY:Lunch','X-TEST:keep',' folded','BEGIN:VALARM','ACTION:DISPLAY','DESCRIPTION:private','TRIGGER:-PT5M','END:VALARM','END:VEVENT','END:VCALENDAR',''].join('\r\n')
function fixture(t) {
  const dir = fs.mkdtempSync(os.tmpdir() + '/caldav-edit-test-')
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const f = { calls: [], cacheFile: dir + '/cache', credentials: { origin: 'https://example.org', username: 'tester', config: 'mock' }, rights: { create: true, update: true, delete: true }, data: calendar, tag: resource.etag,
    request(url, method, body, config, depth, condition) {
      f.calls.push({ url, method, body, condition })
      if (method === 'PROPFIND') return [{ href: calendarUrl, rights: f.rights, ctag: 'a' }]
      if (method === 'REPORT') return [{ href, calendarData: f.data, etag: f.tag }]
      if (method === 'GET') return { body: f.data, etag: f.tag }
      if (f.error) throw Error(f.error)
      return {}
    },
    go(action, fields = {}) { return run({ caldavCalendarUrls: [calendarUrl], from: '2026-03-01', to: '2026-04-01', action, resource, draft, ...fields }, f) }
  }
  return f
}
test('late local create stays on selected day after UTC sync and zone changes invalidate cache', t => {
  const previous = process.env.TZ
  t.after(() => { if (previous === undefined) delete process.env.TZ; else process.env.TZ = previous })
  process.env.TZ = draft.zone
  const f = fixture(t)
  const late = { ...draft, start: '2026-03-08T23:00', end: '2026-03-09T00:00' }
  assert.ok(f.go('create', { calendarUrl, draft: late }).ok)
  f.data = f.calls.at(-1).body
  assert.deepEqual(f.go().events[0].dates, ['2026-03-08'])
  process.env.TZ = 'UTC'
  assert.deepEqual(f.go().events[0].dates, ['2026-03-09'])
})
test('sync retains resource through cache; fresh GET and surgical update bust cache', t => {
  const f = fixture(t)
  for (let i = 0; i < 2; i++) {
    const r = f.go()
    assert.deepEqual(r.events[0].resource, resource)
    assert.equal(r.calendars[0].rights.create, true)
  }
  assert.equal(f.calls.filter(c => c.method === 'REPORT').length, 1)
  const r = f.go('load')
  assert.equal(r.draft.description, '')
  assert.equal(r.draft.zone, 'UTC')
  const changed = { ...r.draft, title: '😀'.repeat(60), description: draft.description, location: draft.location }
  assert.equal(f.go('update', { draft: changed }).ok, true)
  const put = f.calls.at(-1)
  assert.equal(f.calls.at(-2).method, 'GET')
  assert.equal(put.url, href)
  assert.equal(put.condition, 'If-Match: "1"')
  assert.ok(put.body.includes(calendar.slice(calendar.indexOf('X-TEST:'), calendar.indexOf('END:VEVENT'))))
  assert.ok(put.body.split('\r\n').every(s => Buffer.byteLength(s) <= 75))
  assert.equal(fs.existsSync(f.cacheFile), false)
  f.data = put.body
  assert.deepEqual(f.go('load').draft, changed)
})
test('create converts civil times across DST, uses exclusive dates and unique conditional PUT', t => {
  const f = fixture(t)
  assert.equal(f.go('create', { calendarUrl }).ok, true)
  const put = f.calls.at(-1)
  assert.equal(put.method, 'PUT')
  assert.equal(put.condition, 'If-None-Match: *')
  assert.match(put.body, /DTSTART:20260307T180000Z\r\nDTEND:20260308T170000Z/)
  assert.ok(put.url.startsWith(calendarUrl) && put.url !== href)
  for (const start of ['2026-03-08T02:30','2026-11-01T01:30','2026-02-30T12:00']) {
    assert.equal(f.go('create', { calendarUrl, draft: { ...draft, start, end: '2026-11-02T12:00' } }).ok, false)
  }
  assert.equal(f.go('create', { calendarUrl, draft: { ...draft, allDay: true, start: '2026-03-07', end: '2026-03-09' } }).ok, true)
  assert.match(f.calls.at(-1).body, /DTEND;VALUE=DATE:20260309/)
})
test('no writes on stale, unsupported, weak, read-only or unconfirmed delete', t => {
  const f = fixture(t)
  for (const line of ['RRULE:FREQ=DAILY','ATTENDEE:a','ORGANIZER:x','RDATE:20260310','RECURRENCE-ID:x','DURATION:P1D','UID:other','BEGIN:VEVENT','METHOD:REQUEST']) {
    f.data = calendar.replace('SUMMARY:Lunch', line)
    assert.equal(f.go('delete', { confirmed: true }).ok, false, line)
  }
  f.data = calendar
  assert.equal(f.go('delete').ok, false)
  f.tag = 'W/"1"'
  assert.equal(f.go('update').ok, false)
  f.tag = '"2"'
  assert.equal(f.go('delete', { confirmed: true }).code, 'conflict')
  f.tag = resource.etag
  f.rights = {}
  assert.equal(f.go('create', { calendarUrl }).ok, false)
  assert.equal(f.go('delete', { confirmed: true }).ok, false)
  assert.ok(f.calls.every(c => ['PROPFIND','GET'].includes(c.method)))
  f.rights.delete = true
  f.error = 'http 412'
  assert.equal(f.go('delete', { confirmed: true }).code, 'conflict')
  assert.equal(f.calls.at(-1).condition, 'If-Match: "1"')
  f.error = ''
  assert.equal(f.go('delete', { confirmed: true }).ok, true)
  assert.equal(f.calls.at(-1).method, 'DELETE')
})
test('editor rejects text that single line controls cannot round-trip', t => {
  const f = fixture(t)
  for (const value of ['SUMMARY:One\\ntwo', 'LOCATION:Hall\\N2', 'SUMMARY:Bad\\qEscape']) {
    f.data = calendar.replace('SUMMARY:Lunch', value)
    assert.equal(f.go('load').code, 'unsupported')
    assert.equal(f.go('delete', { confirmed: true }).code, 'unsupported')
  }
  assert.ok(f.calls.every(c => ['PROPFIND','GET'].includes(c.method)))
})

test('reject out of collection before transport', t => {
  const f = fixture(t)
  for (const h of ['https://other.org/x', calendarUrl+'../b',calendarUrl+'%252f',calendarUrl+'x/y',calendarUrl+'a%5Cb',calendarUrl+'%2e%2e/x',calendarUrl+'a?x']) {
    assert.equal(f.go('load', { resource: { ...resource, href: h } }).ok, false)
  }
  assert.equal(f.calls.length, 0)
})
test('only successful privilege propstats grant rights', () => {
  const xml = status => `<multistatus><response><href>/a/</href><propstat><prop><current-user-privilege-set><privilege><bind/></privilege></current-user-privilege-set></prop><status>HTTP/1.1 ${status}</status></propstat><propstat><prop/><status>HTTP/1.1 200 OK</status></propstat></response></multistatus>`
  assert.deepEqual(dav.parseMultistatus(xml(200)).entries[0].rights, { create: true, update: false, delete: false })
  assert.equal(dav.parseMultistatus(xml(403)).entries[0].rights.create, false)
})
test('TZID edits preserve wall time and alarm, invalid drafts cannot write', t => {
  const f = fixture(t)
  f.data = calendar.replace('DTSTART:20260307T180000Z','DTSTART;TZID=America/New_York:20260307T130000').replace('DTEND:20260308T170000Z','DTEND;TZID=America/New_York:20260308T130000')
  const loaded = f.go('load')
  assert.equal(loaded.draft.zone, draft.zone)
  for (const change of [{ title: 'a\r\nATTENDEE:x' }, { zone: 'UTC' }, { end: draft.start }, { start: '2026-03-08T02:30' }]) {
    assert.equal(f.go('update', { draft: { ...draft, ...change } }).ok, false)
  }
  assert.equal(f.calls.some(c => c.method === 'PUT'), false)
  assert.equal(f.go('update').ok, true)
  assert.match(f.calls.at(-1).body, /DTEND;TZID=America\/New_York:20260308T130000/)
})
test('worker stdin through mock curl: auth challenge, strong ETag, redirects and privacy', t => {
  const path = require('node:path')
  const { spawnSync } = require('node:child_process')
  const home = fs.mkdtempSync(os.tmpdir() + '/caldav-worker-test-')
  t.after(() => fs.rmSync(home, { recursive: true, force: true }))
  const dir = path.join(home, '.config/omarchy/omarchy-caldav-clock')
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(path.join(dir, 'caldav.json'), JSON.stringify({ origin: 'https://example.org', username: 'mock', password: 'synthetic' }), { mode: 0o600 })
  fs.writeFileSync(path.join(home, 'curl'), `#!${process.execPath}
const fs = require('node:fs'), args = process.argv.slice(2), input = fs.readFileSync(0, 'utf8')
const arg = name => args[args.indexOf(name)+1]
if (args[0] !== '-q' || args.includes('-L') || args.includes('--location') || /synthetic|item.ics|Lunch|example.org/.test(args.join(' ')) || !input.includes('synthetic')) process.exit(1)
switch (arg('-X')) {
case 'PROPFIND':
  fs.writeFileSync(arg('--output'), '<multistatus><response><href>/books/a/</href><propstat><prop><current-user-privilege-set><privilege><write/></privilege></current-user-privilege-set></prop><status>HTTP/1.1 200 OK</status></propstat></response></multistatus>')
  process.stdout.write('207'); break
case 'GET':
  fs.writeFileSync(arg('--output'), ${JSON.stringify(calendar)})
  fs.writeFileSync(arg('--dump-header'), 'HTTP/1.1 401 Unauthorized\\r\\nETag: "0"\\r\\n\\r\\nHTTP/2 200\\r\\nETag: "1"\\r\\n\\r\\n')
  process.stdout.write('200'); break
case 'PUT':
  if (!input.includes('If-Match: '+JSON.stringify('"1"').slice(1,-1)) || !input.includes('item.ics') || !fs.readFileSync(arg('--data-binary').slice(1),'utf8').includes('SUMMARY:Lunch')) process.exit(1)
  process.stdout.write(process.env.MOCK_STATUS); break
default: process.exit(1)
}`, { mode: 0o700 })
  for (const status of ['204','302','412']) {
    const child = spawnSync(process.execPath, ['caldav-transport.js','--stdin'], {
      input: JSON.stringify({ action: 'update', caldavCalendarUrls: [calendarUrl], resource, draft: { ...draft, zone: 'UTC' } }) + '\n',
      env: { HOME: home, PATH: home, XDG_RUNTIME_DIR: home, TMPDIR: home, MOCK_STATUS: status }, encoding: 'utf8' })
    assert.doesNotMatch(child.stderr + child.stdout, /synthetic|item.ics|Lunch/)
    const result = JSON.parse(child.stdout)
    assert.equal(result.ok, status === '204', result.error)
    if (status === '412') assert.equal(result.code, 'conflict')
  }
})

test('malformed and cross-origin resource hrefs report invalid-resource, not transport', t => {
  const f = fixture(t)
  for (const h of [calendarUrl + 'a%zz.ics', 'https://evil.example/x.ics']) {
    assert.equal(f.go('load', { resource: { ...resource, href: h } }).code, 'invalid-resource')
  }
  assert.equal(f.calls.length, 0)
})
test('a BOM-prefixed resource syncs to the grid and loads in the editor', t => {
  const f = fixture(t)
  f.data = '\ufeff' + calendar
  const result = f.go()
  assert.equal(result.code, '')
  assert.equal(result.events[0].title, f.go('load').draft.title)
  assert.ok(result.events[0].dates.includes('2026-03-08'))
})
test('an implicit one-day DATE loads, updates and deletes with the original ETag', t => {
  const f = fixture(t)
  f.data = calendar.replace(/DTSTART:.*\r\nDTEND:.*/, 'DTSTART;VALUE=DATE:20260315')
  assert.deepEqual(f.go().events[0].dates, ['2026-03-15'])
  const loaded = f.go('load')
  assert.ok(loaded.ok && loaded.canUpdate && loaded.canDelete, loaded.code)
  assert.equal(loaded.draft.start, '2026-03-15')
  assert.equal(loaded.draft.end, '2026-03-16')
  assert.ok(f.go('update', {draft:{...loaded.draft, title:'Moved title'}}).ok)
  const put = f.calls.at(-1)
  assert.equal(put.condition, 'If-Match: "1"')
  assert.match(put.body, /DTEND;VALUE=DATE:20260316\r\n/)
  assert.match(put.body, /BEGIN:VALARM/)
  assert.ok(f.go('delete', {confirmed:true}).ok)
  assert.equal(f.calls.at(-1).method, 'DELETE')
  assert.equal(f.calls.at(-1).condition, 'If-Match: "1"')
  f.data = calendar.replace(/DTEND:.*\r\n/, '')
  assert.equal(f.go('load').code, 'unsupported')
})
test('a BOM or a trailing blank line does not make an event view-only', t => {
  const f = fixture(t)
  for (const data of ['\ufeff' + calendar, calendar + '\r\n', calendar.replace(/\r\n$/, '\r\n\r\n')]) {
    f.data = data
    const loaded = f.go('load')
    assert.equal(loaded.ok, true, loaded.code)
    assert.equal(loaded.draft.title, 'Lunch')
  }
})
test('a VALARM email alarm leaves the event editable and survives the rewrite', t => {
  const f = fixture(t)
  f.data = calendar.replace('ACTION:DISPLAY', 'ACTION:EMAIL\r\nATTENDEE:mailto:a@b.c\r\nSUMMARY:alarm')
  const loaded = f.go('load')
  assert.equal(loaded.ok, true, loaded.code)
  const updated = f.go('update', { draft: { ...loaded.draft, title: 'Edited' } })
  assert.equal(updated.ok, true, updated.code)
  const put = f.calls.filter(c => c.method === 'PUT').pop()
  assert.match(put.body, /ACTION:EMAIL/)
  assert.match(put.body, /ATTENDEE:mailto:a@b\.c/)
})

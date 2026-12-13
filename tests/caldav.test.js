const { test } = require('node:test')
const assert = require('node:assert/strict')
const dav = require('../caldav.js')
const fs = require('node:fs')
const path = require('node:path')
const { performance } = require('node:perf_hooks')
test('unclosed response openers below the HTTP cap fail within a CPU budget', () => {
  const unit = '<d:response><d:propstat><d:prop>'
  const n = Math.floor((1990000 - 40) / unit.length)
  const xml = '<d:multistatus>' + unit.repeat(n) + '</d:multistatus>'
  assert.equal(xml.length, 1989983)
  const start = performance.now()
  const parsed = dav.parseMultistatus(xml)
  const elapsed = performance.now() - start
  assert.equal(parsed.ok, false)
  assert.deepEqual(parsed.entries, [])
  assert.ok(elapsed < 250, `adversarial parse took ${elapsed.toFixed(1)} ms`)
})
test('REPORT is balanced XML with namespaces and exact window', () => {
  const body = dav.reportBody('2026-01-01T00:00:00Z', '2026-01-08T00:00:00Z')
  for (const ns of ['xmlns:d="DAV:"', 'xmlns:c="urn:ietf:params:xml:ns:caldav"', '<?xml version="1.0"']) assert.ok(body.includes(ns))
  assert.match(body, /<c:time-range start="20260101T000000Z" end="20260108T000000Z"\/>/)
  assert.ok(body.endsWith('</c:comp-filter></c:comp-filter></c:filter></c:calendar-query>'))
  const stack = []
  const tokens = body.match(/<[^>]+>/g)
  assert.equal(tokens.join(''), body)
  for (const token of tokens) {
    if (/^<\?/.test(token) || /\/>$/.test(token)) continue
    if (/^<\//.test(token)) assert.equal(stack.pop(), token.slice(2, -1))
    else stack.push(token.slice(1).split(/[\s>]/)[0])
  }
  assert.deepEqual(stack, [])
})
test('sanitized empty Nextcloud multistatus is a successful empty response', () => {
  const xml = fs.readFileSync(path.join(__dirname, 'fixtures/sanitized-props-empty.xml'), 'utf8')
  assert.deepEqual(dav.parseMultistatus(xml), { ok: true, error: '', entries: [] })
  assert.equal(dav.parseMultistatus('').ok, false)
  assert.equal(dav.parseMultistatus(xml + '<broken>').ok, false)
})
test('Nextcloud multistatus extracts calendar metadata and event data', () => { const xml = '<?xml version="1.0"?><d:multistatus xmlns:d="DAV:" xmlns:cal="urn:ietf:params:xml:ns:caldav"><d:response><d:href>/remote.php/dav/calendars/user/personal/</d:href><d:propstat><d:prop><d:displayname>Personal &amp; Family</d:displayname><cal:calendar-color>#ff00ccff</cal:calendar-color><cal:supported-calendar-component-set><cal:comp name="VEVENT"/></cal:supported-calendar-component-set><d:getctag>12</d:getctag></d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response><d:response><d:href>/event.ics</d:href><d:propstat><d:prop><d:getetag>"abc"</d:getetag><cal:calendar-data>BEGIN:VCALENDAR\nEND:VCALENDAR</cal:calendar-data></d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response></d:multistatus>'; const r = dav.parseMultistatus(xml); assert.equal(r.ok, true); assert.equal(r.entries.length, 2); assert.equal(r.entries[0].displayName, 'Personal & Family'); assert.equal(r.entries[0].calendarColor, '#ff00cc'); assert.equal(r.entries[0].supportsEvents, true); assert.equal(r.entries[1].calendarData, 'BEGIN:VCALENDAR\nEND:VCALENDAR') })
test('rejects external entities and malformed response', () => { assert.equal(dav.parseMultistatus('<!DOCTYPE x [<!ENTITY x SYSTEM "file:///etc/passwd">]>').ok, false); assert.equal(dav.parseMultistatus('<html/>').ok, false) })
test('REPORT window and curl argv are bounded and credential-free', () => { const body = dav.reportBody('2026-01-01T00:00:00Z', '2026-01-08T00:00:00Z'); assert.match(body, /20260101T000000Z/); const args = dav.curlArgs('https://cloud.example.com/remote.php/dav/calendars/user/personal/', '/example/secret.conf', '/example/body.xml', 'REPORT'); assert.deepEqual(args.slice(0, 7), ['--fail', '--silent', '--show-error', '--anyauth', '--max-time', '15', '--config']); assert.ok(args.includes('@' + '/example/body.xml')); assert.ok(!args.includes('user:pass')); assert.equal(dav.curlConfig('you@example.com', 'p:a"ss'), 'user = "you@example.com:p:a\\"ss"\n'); assert.throws(() => dav.curlConfig('you@example.com', 'bad\noption')); assert.throws(() => dav.curlArgs('http://cloud.example.com/dav', '/a', '/b', 'REPORT')); assert.throws(() => dav.reportBody('2026-01-01', '2026-12-01')) })

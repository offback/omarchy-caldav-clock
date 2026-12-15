const test = require('node:test')
const assert = require('node:assert/strict')
const dav = require('../caldav.js')
const transport = require('../caldav-transport.js')
const url = 'https://example.org/alice/team+ops@(home)/'
const options = { caldavCalendarUrls: [url], from: '2026-12-01T00:00:00Z', to: '2026-12-31T00:00:00Z', resetCache: true }
const event = 'BEGIN:VCALENDAR\nBEGIN:VEVENT\nUID:interop\nDTSTART;VALUE=DATE:20261213\nSUMMARY:Interop\nEND:VEVENT\nEND:VCALENDAR'
function xml(props) { return `<d:multistatus xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav"><d:response><d:href>/alice/team+ops@(home)/</d:href><d:propstat><d:prop>${props}</d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response></d:multistatus>` }
function run(request) { return transport.run(options, { credentials: { origin: 'https://example.org', config: 'user = "alice:secret"' }, request }) }
test('invalid circle preferences do not prevent sync or change request targets', () => {
  for (const include of [false, true]) {
    const pref = ['not a url', null, 'https://other.example.org/']
    if (include) pref.push(url.replace('example.org', 'EXAMPLE.org'))
    const targets = []
    const result = transport.run({...options, caldavCircledCalendars:pref}, {
      credentials:{origin:'https://example.org', config:'mock'},
      request(target, method) {
        targets.push(target)
        return method === 'PROPFIND' ? [{href:url}] : [{href:url+'one.ics', calendarData:event}]
      }
    })
    assert.deepEqual(targets, [url, url])
    assert.equal(result.code, '')
    assert.equal(result.events[0].circled, include)
  }
})
test('absent component-set assumes VEVENT and fetches REPORT without ctag', () => {
  const metadata = dav.parseMultistatus(xml('<d:displayname>Team</d:displayname>')).entries
  assert.equal(metadata[0].supportsEvents, true)
  const calls = []
  const result = run((target, method) => { calls.push(method); return method === 'PROPFIND' ? metadata : [{ href: '/alice/team+ops@(home)/event.ics', calendarData: event }] })
  assert.deepEqual(calls, ['PROPFIND', 'REPORT'])
  assert.equal(result.events.length, 1)
  assert.equal(result.events[0].calendarName, 'Team')
})
test('explicit component-set without VEVENT skips REPORT', () => {
  const metadata = dav.parseMultistatus(xml('<c:supported-calendar-component-set><c:comp name="VTODO"/></c:supported-calendar-component-set>')).entries
  assert.equal(metadata[0].supportsEvents, false)
  const calls = []
  const result = run((target, method) => { calls.push(method); return metadata })
  assert.deepEqual(calls, ['PROPFIND'])
  assert.deepEqual(result.events, [])
})
test('collection metadata never enumerates members; only the windowed REPORT uses Depth 1', () => {
  const depths = []
  const result = run((target, method, body, config, depth = 1) => {
    depths.push([method, depth])
    if (method === 'REPORT') return [{ href: '/alice/team+ops@(home)/event.ics', calendarData: event }]
    return depth === 1 ? [{ href: '/alice/team+ops@(home)/child.ics' }] : dav.parseMultistatus(xml('<d:displayname>Fallback</d:displayname>')).entries
  })
  assert.deepEqual(depths, [['PROPFIND', 0], ['REPORT', 1]])
  assert.equal(result.events[0].calendarName, 'Fallback')
  assert.ok(dav.curlArgs(url, '-', '/safe/body', 'PROPFIND', '/safe/out', 0).includes('Depth: 0'))
})
test('missing self even at Depth 0 still fetches with empty metadata', () => {
  const result = run((target, method) => method === 'PROPFIND' ? [] : [{ href: '/alice/team+ops@(home)/event.ics', calendarData: event }])
  assert.equal(result.events.length, 1)
  assert.equal(result.events[0].calendarColor, '')
})
test('RFC 3986 pchar paths accepted; traversal, query, fragment, option and controls refused', () => {
  for (const value of [url, 'https://example.org/a:b+c,d;e=f!$\'()*@/']) {
    assert.equal(transport.validUrl(value), value)
    assert.ok(dav.curlArgs(value, '-', '/safe/body', 'REPORT', '/safe/out').includes(value))
  }
  for (const value of ['https://example.org/a/../b', 'https://example.org/a/%2e%2e/b', 'https://example.org/a?', 'https://example.org/a#', '-https://example.org/a', 'https://example.org/a\n']) {
    assert.throws(() => transport.validUrl(value), undefined, value)
    assert.throws(() => dav.curlArgs(value, '-', '/safe/body', 'REPORT', '/safe/out'), undefined, value)
  }
  for (const value of ['https://example.org?x', 'https://example.org#x', '-https://example.org', 'https://example.org\n']) assert.throws(() => transport.pinnedOrigin(value))
  assert.equal(transport.pinnedOrigin('https://example.org'), 'https://example.org:443')
})

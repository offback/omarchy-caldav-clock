const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const transport = require('../caldav-transport.js')
const url = 'https://example.org/dav/calendar/'
const opts = { caldavCalendarUrls: [url], from: '2026-12-01T00:00:00Z', to: '2026-12-31T00:00:00Z', caldavCircledCategories: ['Important'] }
test('PROPFIND ctag and REPORT parse events; unchanged ctag skips REPORT', () => {
  const calls = []
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dav-snapshot-test-'))
  const cacheFile = path.join(dir, 'snapshot.json')
  const request = (target, method, body) => {
    if (method === 'PROPFIND') {
      assert.match(body, /xmlns:a="http:\/\/apple.com\/ns\/ical\/"/)
      assert.match(body, /<a:calendar-color\/>/)
      assert.doesNotMatch(body, /<c:calendar-color\/>/)
    }
    calls.push(method)
    return method === 'PROPFIND' ? [{ href: '/dav/calendar/', ctag: 'v1', supportsEvents: true, displayName: 'Home', calendarColor: '#aabbcc' }] : [{ href: '/dav/calendar/one.ics', calendarData: 'BEGIN:VCALENDAR\nBEGIN:VEVENT\nUID:one\nDTSTART;VALUE=DATE:20261213\nSUMMARY:Test\nCATEGORIES:Important\nEND:VEVENT\nEND:VCALENDAR' }]
  }
  try {
    const first = transport.run(opts, { credentials: { origin: 'https://example.org', config: 'x' }, request, cacheFile })
    assert.deepEqual(calls, ['PROPFIND', 'REPORT'])
    assert.equal(first.events[0].circled, true)
    assert.equal(first.events[0].calendarColor, '#aabbcc')
    assert.equal(fs.statSync(cacheFile).mode & 0o777, 0o600)
    calls.length = 0
    const again = transport.run(opts, { credentials: { origin: 'https://example.org', config: 'x' }, request, cacheFile })
    assert.deepEqual(calls, ['PROPFIND'])
    assert.deepEqual(again.events, first.events)
  } finally { fs.rmSync(dir, { recursive: true, force: true }) }
})
test('sanitized Nextcloud apple calendar colors are extracted, absent color stays empty', () => {
  const dav = require('../caldav.js')
  const xml = fs.readFileSync(path.join(__dirname, 'fixtures/sanitized-props.xml'), 'utf8')
  const parsed = dav.parseMultistatus(xml)
  assert.equal(parsed.ok, true, parsed.error)
  assert.equal(parsed.entries.find(x => x.href.endsWith('/workdays/')).calendarColor, '#D0746D')
  assert.equal(parsed.entries.find(x => x.href.endsWith('/personal/')).calendarColor, '')
})

test('cache rejects world-readable or oversized files', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dav-cache-test-'))
  const file = path.join(dir, 'snap.json')
  try {
    transport.writeCache({ events: ['ok'] }, file)
    assert.deepEqual(transport.readCache(file), { events: ['ok'] })
    fs.chmodSync(file, 0o644)
    assert.deepEqual(transport.readCache(file), {})
    fs.writeFileSync(file, ' '.repeat(4 * 1024 * 1024 + 1))
    assert.deepEqual(transport.readCache(file), {})
  } finally { fs.rmSync(dir, { recursive: true, force: true }) }
})

test('bad event in one calendar preserves the good calendar', () => {
  const good = 'https://example.org/dav/good/'
  const bad = 'https://example.org/dav/bad/'
  const result = transport.run({ ...opts, caldavCalendarUrls: [bad, good] }, { credentials: { origin: 'https://example.org', config: 'x' }, request(target, method) {
    if (method === 'PROPFIND') return [{ href: new URL(target).pathname, ctag: 'v1', supportsEvents: true }]
    return [{ href: new URL(target).pathname + 'one.ics', calendarData: target === bad ? 'not an ICS' : 'BEGIN:VCALENDAR\nBEGIN:VEVENT\nUID:good\nDTSTART;VALUE=DATE:20261213\nEND:VEVENT\nEND:VCALENDAR' }]
  } })
  assert.deepEqual(result.events.map(e => e.id), ['good'])
  assert.deepEqual(result.errors, [{ url: bad, reason: 'calendar failure' }])
})
test('curl transport uses private temp files and cleans them after exit', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dav-curl-test-'))
  const curl = path.join(dir, 'curl')
  const oldPath = process.env.PATH
  try {
    fs.writeFileSync(curl, '#!/usr/bin/env node\nconst fs=require("fs");const a=process.argv;const c=a[a.indexOf("--config")+1];const b=a[a.indexOf("--data-binary")+1].slice(1);if((fs.statSync(c).mode & 0o777)!==0o600||(fs.statSync(b).mode & 0o777)!==0o600) process.exit(7);fs.writeFileSync(a[a.indexOf("--output")+1],"<d:multistatus xmlns:d=\\"DAV:\\"></d:multistatus>");process.stdout.write("207");', { mode: 0o700 })
    process.env.PATH = dir + ':' + oldPath
    assert.deepEqual(transport.request(url, 'REPORT', '<body/>', 'user = "user:secret"'), [])
    assert.deepEqual(fs.readdirSync(dir), ['curl'])
  } finally { process.env.PATH = oldPath; fs.unlinkSync(curl); fs.rmdirSync(dir) }
})

test('curl failures report HTTP status, timeout and bad XML without leaking body', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dav-failure-test-'))
  const curl = path.join(dir, 'curl')
  const oldPath = process.env.PATH
  try {
    fs.writeFileSync(curl, `#!/usr/bin/env node
const fs=require('fs');const a=process.argv;const out=a[a.indexOf('--output')+1];
fs.writeFileSync(out,'private response body');
if(process.env.DAV_TEST_CASE==='http') {process.stdout.write('500');process.exit(22)}
if(process.env.DAV_TEST_CASE==='timeout') {process.stdout.write('000');process.exit(28)}
process.stdout.write('207');
`, { mode: 0o700 })
    process.env.PATH = dir + ':' + oldPath
    for (const [scenario, reason] of [['http', 'http 500'], ['timeout', 'timeout'], ['xml', 'bad xml']]) {
      process.env.DAV_TEST_CASE = scenario
      assert.throws(() => transport.request(url, 'REPORT', '<body/>', 'user = "user:secret"'), e => e.message === reason)
      assert.deepEqual(fs.readdirSync(dir), ['curl'])
    }
  } finally { delete process.env.DAV_TEST_CASE; process.env.PATH = oldPath; fs.rmSync(dir, { recursive: true, force: true }) }
})
test('rejects cross-origin href and embedded credentials', () => {
  assert.throws(() => transport.validUrl('https://user:pass@example.org/dav/'))
  assert.throws(() => transport.safeHref(url, 'https://evil.example/dav/'))
})
test('requires private credentials file; passwordCommand uses argument array', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dav-test-'))
  const file = path.join(dir, 'auth.json')
  try {
    fs.writeFileSync(file, JSON.stringify({ origin: 'https://example.org', username: 'user', passwordCommand: ['/bin/echo', 'secret'] }), { mode: 0o600 })
    assert.match(transport.readCredentials(file).config, /user:secret/)
    fs.chmodSync(file, 0o644)
    assert.throws(() => transport.readCredentials(file), /0600/)
  } finally { fs.unlinkSync(file); fs.rmdirSync(dir) }
})

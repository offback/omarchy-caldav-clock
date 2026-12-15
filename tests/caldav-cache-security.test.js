const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const transport = require('../caldav-transport.js')
const model = require('../EventsModel.js')
const url = 'https://example.org/dav/calendar/'
const opts = { caldavCalendarUrls: [url], from: '2026-12-01T00:00:00Z', to: '2026-12-31T00:00:00Z' }
const auth = { username: 'first', origin: 'https://example.org', config: 'test' }
const raw = 'BEGIN:VCALENDAR\nBEGIN:VEVENT\nUID:real\nDTSTART;VALUE=DATE:20261213\nSUMMARY:Real\nEND:VEVENT\nEND:VCALENDAR'
function request(calls) {
  return (target, method) => {
    calls.push(method)
    return method === 'PROPFIND' ? [{ href: '/dav/calendar/', ctag: 'v1', supportsEvents: true }] : [{ href: '/dav/calendar/one.ics', calendarData: raw }]
  }
}
function snapshot(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dav-account-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const cacheFile = path.join(dir, 'snapshot.json')
  const sync = (credentials, fetch) => transport.run(opts, { credentials, request: fetch, cacheFile })
  assert.equal(sync(auth, request([])).events.length, 1)
  return sync
}
test('a different account with the same collection and ctag must fetch its own events', t => {
  const sync = snapshot(t), calls = []
  const result = sync({ ...auth, username: 'second', config: 'second' }, (target, method) => {
    const entries = request(calls)(target, method)
    return method === 'REPORT' ? [] : entries
  })
  assert.deepEqual(calls, ['PROPFIND', 'REPORT'])
  assert.deepEqual(result.events, [])
})
for (const status of [401, 403]) test(`HTTP ${status} evicts the denied snapshot even on later timeout`, t => {
  const sync = snapshot(t)
  const timeout = () => { throw Error('timeout') }
  assert.equal(sync(auth, timeout).events.length, 1)
  const result = sync(auth, () => { throw Error('http ' + status) })
  assert.equal(result.code, 'http-error')
  assert.equal(result.events.length, 0)
  assert.equal(sync(auth, timeout).events.length, 0)
})
test('a failed cache replacement cannot revive a denied calendar on timeout', t => {
  const sync = snapshot(t)
  const rename = t.mock.method(fs, 'renameSync', () => { throw Error('disk full') })
  assert.equal(sync(auth, () => { throw Error('http 403') }).events.length, 0)
  rename.mock.restore()
  assert.equal(sync(auth, () => { throw Error('timeout') }).events.length, 0)
})
test('credentials without a known account cannot reuse a snapshot', t => {
  const sync = snapshot(t)
  const anonymous = { origin: auth.origin, config: 'mock' }
  assert.equal(sync(anonymous, request([])).events.length, 1)
  assert.equal(sync(anonymous, () => { throw Error('timeout') }).events.length, 0)
})
test('cache validation is atomic, including URL origin, event shape and window', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dav-poison-'))
  const file = path.join(dir, 'cache.json')
  try {
    const cleanCalls = []
    const clean = transport.run({ ...opts, resetCache: true }, { credentials: auth, request: request(cleanCalls), cacheFile: file })
    assert.deepEqual(cleanCalls, ['PROPFIND', 'REPORT'])
    const baseline = JSON.parse(fs.readFileSync(file, 'utf8'))
    const cachedCalls = []
    assert.deepEqual(transport.run(opts, { credentials: auth, request: request(cachedCalls), cacheFile: file }).events, clean.events)
    assert.deepEqual(cachedCalls, ['PROPFIND']) // unchanged collection does not need REPORT
    const cases = {
      prototype: c => { c.snapshots[url][0].key = '__proto__' },
      invalidDate: c => { c.snapshots[url][0].dates = ['2026-02-30'] },
      hugeTitle: c => { c.snapshots[url][0].title = 'x'.repeat(10000) },
      foreignOrigin: c => { c.snapshots['https://evil.example/dav/'] = [] },
      wrongType: c => { c.tags[url] = 5 },
      outOfWindow: c => { c.snapshots[url][0].startsAt = '2027-01-01T00:00:00Z'; c.snapshots[url][0].endsAt = '2027-01-02T00:00:00Z' },
      missingField: c => { delete c.snapshots[url][0].circled },
      unknownField: c => { c.snapshots[url][0].injected = true },
      foreignTag: c => { c.tags['https://evil.example/dav/'] = 'v1' },
      missingSnapshot: c => { delete c.snapshots[url] },
      tooManyEvents: c => { c.snapshots[url] = Array(501).fill(c.snapshots[url][0]) }
    }
    for (const [name, poison] of Object.entries(cases)) {
      const cache = structuredClone(baseline)
      poison(cache)
      fs.writeFileSync(file, JSON.stringify(cache), { mode: 0o600 })
      const calls = []
      const result = transport.run(opts, { credentials: auth, request: request(calls), cacheFile: file })
      assert.deepEqual(calls, ['PROPFIND', 'REPORT'], name)
      assert.deepEqual(result.events, clean.events, name)
      assert.equal(result.events[0].title, 'Real', name)
    }
    // A schema-valid stale snapshot must also be superseded by the fresh REPORT.
    const stale = structuredClone(baseline)
    stale.snapshots[url][0].title = 'Poison'
    stale.tags[url] = 'old-ctag'
    fs.writeFileSync(file, JSON.stringify(stale), { mode: 0o600 })
    const calls = []
    assert.deepEqual(transport.run(opts, { credentials: auth, request: request(calls), cacheFile: file }).events, clean.events)
    assert.deepEqual(calls, ['PROPFIND', 'REPORT'])
  } finally { fs.rmSync(dir, { recursive: true, force: true }) }
})
test('prototype-shaped event keys remain distinct in shared event merge', () => {
  const events = [{ key: '__proto__', id: 'a', title: 'A', startsAt: '2026-12-13T00:00:00Z', startsMs: 0, dates: ['2026-12-13'] }, { key: 'constructor', id: 'b', title: 'B', startsAt: '2026-12-13T00:00:00Z', startsMs: 0, dates: ['2026-12-13'] }]
  const map = model.buildDateEventMap([events, events])
  assert.equal(Object.getPrototypeOf(map), null)
  assert.deepEqual(map['2026-12-13'], events)
})

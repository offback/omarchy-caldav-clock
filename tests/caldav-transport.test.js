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
  const request = (target, method) => {
    calls.push(method)
    return method === 'PROPFIND' ? [{ href: '/dav/calendar/', ctag: 'v1', supportsEvents: true, displayName: 'Home', calendarColor: '#aabbcc' }] : [{ href: '/dav/calendar/one.ics', calendarData: 'BEGIN:VCALENDAR\nBEGIN:VEVENT\nUID:one\nDTSTART;VALUE=DATE:20261213\nSUMMARY:Test\nCATEGORIES:Important\nEND:VEVENT\nEND:VCALENDAR' }]
  }
  const first = transport.run(opts, { config: 'user = "test:secret"', request })
  assert.deepEqual(calls, ['PROPFIND', 'REPORT'])
  assert.equal(first.events[0].circled, true)
  assert.equal(first.events[0].calendarColor, '#aabbcc')
  calls.length = 0
  const again = transport.run({ ...opts, previous: first.tags, snapshots: first.snapshots }, { config: 'x', request })
  assert.deepEqual(calls, ['PROPFIND'])
  assert.deepEqual(again.events, first.events)
})
test('bad event in one calendar preserves the good calendar', () => {
  const good = 'https://example.org/dav/good/'
  const bad = 'https://example.org/dav/bad/'
  const result = transport.run({ ...opts, caldavCalendarUrls: [bad, good] }, { config: 'x', request(target, method) {
    if (method === 'PROPFIND') return [{ href: new URL(target).pathname, ctag: 'v1', supportsEvents: true }]
    return [{ href: new URL(target).pathname + 'one.ics', calendarData: target === bad ? 'not an ICS' : 'BEGIN:VCALENDAR\nBEGIN:VEVENT\nUID:good\nDTSTART;VALUE=DATE:20261213\nEND:VEVENT\nEND:VCALENDAR' }]
  } })
  assert.deepEqual(result.events.map(e => e.id), ['good'])
  assert.deepEqual(result.errors, [bad])
})
test('curl transport uses private temp files and cleans them after exit', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dav-curl-test-'))
  const curl = path.join(dir, 'curl')
  const oldPath = process.env.PATH
  try {
    fs.writeFileSync(curl, '#!/usr/bin/env node\nconst fs=require("fs");const a=process.argv;const c=a[a.indexOf("--config")+1];const b=a[a.indexOf("--data-binary")+1].slice(1);if((fs.statSync(c).mode & 0o777)!==0o600||(fs.statSync(b).mode & 0o777)!==0o600) process.exit(7);process.stdout.write("<d:multistatus xmlns:d=\\"DAV:\\"></d:multistatus>");', { mode: 0o700 })
    process.env.PATH = dir + ':' + oldPath
    assert.deepEqual(transport.request(url, 'REPORT', '<body/>', 'user = "user:secret"'), [])
    assert.deepEqual(fs.readdirSync(dir), ['curl'])
  } finally { process.env.PATH = oldPath; fs.unlinkSync(curl); fs.rmdirSync(dir) }
})

test('rejects cross-origin href and embedded credentials', () => {
  assert.throws(() => transport.validUrl('https://user:pass@example.org/dav/'))
  assert.throws(() => transport.safeHref(url, 'https://evil.example/dav/'))
})
test('requires private credentials file; passwordCommand uses argument array', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dav-test-'))
  const file = path.join(dir, 'auth.json')
  try {
    fs.writeFileSync(file, JSON.stringify({ username: 'user', passwordCommand: ['node', '-e', 'process.stdout.write("secret\\n")'] }), { mode: 0o600 })
    assert.match(transport.readCredentials(file), /user:secret/)
    fs.chmodSync(file, 0o644)
    assert.throws(() => transport.readCredentials(file), /0600/)
  } finally { fs.unlinkSync(file); fs.rmdirSync(dir) }
})

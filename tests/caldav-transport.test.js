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
    const credentials = { origin: 'https://example.org', username: 'tester', config: 'x' }
    const first = transport.run(opts, { credentials, request, cacheFile })
    assert.deepEqual(calls, ['PROPFIND', 'REPORT'])
    assert.equal(first.events[0].circled, true)
    assert.equal(first.events[0].calendarColor, '#aabbcc')
    assert.equal(fs.statSync(cacheFile).mode & 0o777, 0o600)
    calls.length = 0
    const again = transport.run(opts, { credentials, request, cacheFile })
    assert.deepEqual(calls, ['PROPFIND'])
    assert.deepEqual(again.events, first.events)
  } finally { fs.rmSync(dir, { recursive: true, force: true }) }
})
test('sanitized Nextcloud apple calendar colors are extracted, absent color stays empty', () => {
  const dav = require('../caldav.js')
  const xml = fs.readFileSync(path.join(__dirname, 'fixtures/sanitized-props.xml'), 'utf8')
  const parsed = dav.parseMultistatus(xml)
  assert.equal(parsed.ok, true, parsed.error)
  assert.equal(parsed.entries.find(x => x.href.endsWith('/work/')).calendarColor, '#D0746D')
  assert.equal(parsed.entries.find(x => x.href.endsWith('/home/')).calendarColor, '')
})

test('cache rejects world-readable or oversized files', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dav-cache-test-'))
  const file = path.join(dir, 'snap.json')
  try {
    transport.writeCache({ key: 'ok', tags: {}, snapshots: {} }, file)
    assert.equal(transport.readCache(file, 'https://example.org:443', Date.parse(opts.from), Date.parse(opts.to)).key, 'ok')
    fs.chmodSync(file, 0o644)
    assert.equal(transport.readCache(file), null)
    fs.writeFileSync(file, ' '.repeat(4 * 1024 * 1024 + 1))
    assert.equal(transport.readCache(file), null)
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
  assert.deepEqual(result.errors, [{ url: bad, href: bad + 'one.ics', reason: 'calendar failure' }])
})
test('worker reports timezone cap code and keeps sibling resources', () => {
  const zone = 'BEGIN:VTIMEZONE\nTZID:X\n' + 'BEGIN:STANDARD\nDTSTART:20200101T000000\nTZOFFSETFROM:+0000\nTZOFFSETTO:+0100\nEND:STANDARD\n'.repeat(65) + 'END:VTIMEZONE'
  const raw = `BEGIN:VCALENDAR\n${zone}\nBEGIN:VEVENT\nUID:one\nDTSTART;TZID=X:20261213T090000\nEND:VEVENT\nEND:VCALENDAR`
  const result = transport.run({ ...opts, resetCache: true }, { credentials: { origin: 'https://example.org', config: 'x' }, request(target, method) {
    return method === 'PROPFIND' ? [{ href: new URL(target).pathname, supportsEvents: true }] : [{ href: 'cap.ics', calendarData: raw }, validEntry]
  } })
  assert.equal(result.code, 'timezone-cap-exceeded')
  assert.deepEqual(result.errors, [{ url, href: url + 'cap.ics', reason: 'timezone-cap-exceeded' }])
  assert.deepEqual(result.events.map(e => e.id), ['one'])
})
test('501st REPORT member keeps the first 500 visible without caching a complete ctag', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dav-limit-'))
  const oldPath = process.env.PATH
  t.after(() => { process.env.PATH = oldPath; fs.rmSync(dir, { recursive: true, force: true }) })
  const xml = n => '<multistatus>' + Array.from({length:n}, (_, j) =>
    `<response><href>/dav/calendar/${j}.ics</href><calendar-data>BEGIN:VCALENDAR\nBEGIN:VEVENT\nUID:id${j}\nDTSTART:20261213T090000Z\nEND:VEVENT\nEND:VCALENDAR</calendar-data></response>`).join('') + '</multistatus>'
  fs.writeFileSync(path.join(dir, 'curl'), `#!/usr/bin/env node
const fs = require('fs'), args = process.argv
fs.copyFileSync(__dirname + '/report', args[args.indexOf('--output') + 1])
process.stdout.write('207')`, { mode: 0o700 })
  process.env.PATH = dir + ':' + oldPath
  const deps = { credentials: {origin:'https://example.org', username:'tester', config:'mock'},
    cacheFile: path.join(dir, 'snapshot'), request(target, method, ...args) {
      if (method === 'PROPFIND') return [{href:url, ctag:'stable'}]
      return transport.request(target, method, ...args)
    } }
  fs.writeFileSync(path.join(dir, 'report'), xml(501))
  const partial = transport.run(opts, deps)
  assert.equal(partial.events.length, 500)
  assert.equal(partial.events[499].id, 'id499')
  assert.equal(partial.code, 'response-cap-exceeded')
  assert.equal(JSON.parse(fs.readFileSync(deps.cacheFile)).tags[url], undefined)
  fs.writeFileSync(path.join(dir, 'report'), xml(500))
  const complete = transport.run(opts, deps)
  assert.equal(complete.code, '')
  assert.equal(complete.events.length, 500)
  assert.equal(JSON.parse(fs.readFileSync(deps.cacheFile)).tags[url], 'stable')
})
test('curl transport uses private temp files and cleans them after exit', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dav-curl-test-'))
  const curl = path.join(dir, 'curl')
  const oldPath = process.env.PATH
  try {
    fs.writeFileSync(curl, `#!/usr/bin/env node
const fs=require('fs'),a=process.argv,c=a[a.indexOf('--config')+1],b=a[a.indexOf('--data-binary')+1].slice(1),out=a[a.indexOf('--output')+1],d=require('path').dirname(b);
if(c!=='-' || a.some(x=>x.includes('secret')) || fs.readdirSync(d).some(f=>fs.readFileSync(d+'/'+f,'utf8').includes('secret')) || (fs.statSync(b).mode & 0o777)!==0o600 || (fs.statSync(d).mode & 0o777)!==0o700) process.exit(7);
if(!fs.readFileSync(0,'utf8').includes('user:secret')) process.exit(8);
fs.writeFileSync(process.env.DAV_PROBE,b);fs.writeFileSync(out,'<d:multistatus xmlns:d="DAV:"></d:multistatus>');process.stdout.write('207');`, { mode: 0o700 })
    process.env.PATH = dir + ':' + oldPath
    process.env.DAV_PROBE = path.join(dir, 'probe')
    assert.deepEqual(transport.request(url, 'REPORT', '<body/>', 'user = "user:secret"'), [])
    assert.equal(fs.existsSync(fs.readFileSync(process.env.DAV_PROBE, 'utf8')), false)
    assert.deepEqual(fs.readdirSync(dir).sort(), ['curl', 'probe'])
  } finally { delete process.env.DAV_PROBE; process.env.PATH = oldPath; fs.rmSync(dir, { recursive: true, force: true }) }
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
test('startup scavenger only removes aged matching directories', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dav-scavenge-test-'))
  const oldRuntime = process.env.XDG_RUNTIME_DIR
  try {
    process.env.XDG_RUNTIME_DIR = root
    const aged = path.join(root, 'caldav-clock-dav-ABC123'), fresh = path.join(root, 'caldav-clock-dav-DEF456'), unrelated = path.join(root, 'caldav-clock-dav-unrelated')
    for (const d of [aged, fresh, unrelated]) fs.mkdirSync(d)
    const past = new Date(Date.now() - 700000)
    for (const d of [aged, unrelated]) fs.utimesSync(d, past, past)
    transport.scavenge()
    assert.equal(fs.existsSync(aged), false)
    assert.equal(fs.existsSync(fresh), true)
    assert.equal(fs.existsSync(unrelated), true)
  } finally { if (oldRuntime === undefined) delete process.env.XDG_RUNTIME_DIR; else process.env.XDG_RUNTIME_DIR = oldRuntime; fs.rmSync(root, { recursive: true, force: true }) }
})
test('runtime directory holds body and legacy curl fallback is explicit and reused', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dav-legacy-test-'))
  const curl = path.join(root, 'curl'), log = path.join(root, 'calls')
  const source = `#!/usr/bin/env node
const fs=require('fs'),a=process.argv,c=a[a.indexOf('--config')+1],b=a[a.indexOf('--data-binary')+1].slice(1);
fs.appendFileSync(process.env.DAV_CALLS,JSON.stringify({c,argv:a,stdin:c==='-'?fs.readFileSync(0,'utf8'):'',body:fs.existsSync(b),mode:fs.statSync(b).mode & 0o777,auth:c==='-'?false:fs.readFileSync(c,'utf8').includes('user:secret')})+'\\n');
if(c==='-') {process.stderr.write('curl: option -K: failed to open config file - from stdin\\n');process.exit(2)}
fs.writeFileSync(a[a.indexOf('--output')+1],'<multistatus></multistatus>');process.stdout.write('207');`
  const { spawnSync } = require('node:child_process')
  try {
    fs.writeFileSync(curl, source, { mode: 0o700 })
    const script = `const t=require(${JSON.stringify(path.resolve(__dirname, '../caldav-transport.js'))}); for(let i=0;i<2;i++) t.request(${JSON.stringify(url)},'REPORT','<body/>','user = "user:secret"')`
    const child = spawnSync(process.execPath, ['-e', script], { encoding: 'utf8', env: { ...process.env, PATH: root + ':' + process.env.PATH, XDG_RUNTIME_DIR: root, DAV_CALLS: log } })
    assert.equal(child.status, 0, child.stderr)
    assert.match(child.stderr, /fallback/)
    const calls = fs.readFileSync(log, 'utf8').trim().split('\n').map(JSON.parse)
    assert.deepEqual(calls.map(c => c.c === '-'), [true, false, false])
    assert.match(calls[0].stdin, /user:secret/)
    assert.ok(calls.every(c => c.body && c.mode === 0o600 && c.argv.every(a => !a.includes('secret'))))
    assert.ok(calls.slice(1).every(c => c.auth))
    assert.deepEqual(fs.readdirSync(root).sort(), ['calls', 'curl'])
  } finally { fs.rmSync(root, { recursive: true, force: true }) }
})
test('rejects cross-origin href and embedded credentials', () => {
  assert.throws(() => transport.validUrl('https://user:pass@example.org/dav/'))
  assert.throws(() => transport.safeHref(url, 'https://evil.example/dav/'))
})
test('credential file failures are actionable and never issue requests or expose paths', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dav-credential-fail-'))
  const file = path.join(dir, 'auth.json')
  try {
    for (const [prepare, code] of [
      [() => {}, 'credential-missing'],
      [() => fs.writeFileSync(file, '{}', { mode: 0o644 }), 'credential-mode'],
      [() => { fs.chmodSync(file, 0o600); fs.writeFileSync(file, '{broken') }, 'credential-unreadable']
    ]) {
      prepare()
      let calls = 0
      // Redirect only credential path; leave the normal request boundary observable.
      const original = fs.lstatSync
      const originalRead = fs.readFileSync
      fs.lstatSync = function (name, ...args) { return name === path.join(os.homedir(), '.config/omarchy/omarchy-caldav-clock/caldav.json') ? original.call(this, file, ...args) : original.call(this, name, ...args) }
      fs.readFileSync = function (name, ...args) { return name === path.join(os.homedir(), '.config/omarchy/omarchy-caldav-clock/caldav.json') ? originalRead.call(this, file, ...args) : originalRead.call(this, name, ...args) }
      try {
        const result = transport.run(opts, { request() { calls++; return [] } })
        assert.equal(result.code, code)
        assert.equal(result.ok, false)
        assert.equal(calls, 0)
        assert.doesNotMatch(result.error, /ENOENT|EACCES|\/home\/|dav-credential-fail-/)
      } finally { fs.lstatSync = original; fs.readFileSync = originalRead }
    }
  } finally { fs.rmSync(dir, { recursive: true, force: true }) }
})

test('requires private credentials file; passwordCommand uses argument array', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dav-test-'))
  const file = path.join(dir, 'auth.json')
  try {
    fs.writeFileSync(file, JSON.stringify({ origin: 'https://example.org', username: 'user', passwordCommand: ['/bin/echo', 'secret'] }), { mode: 0o600 })
    assert.match(transport.readCredentials(file).config, /user:secret/)
    fs.chmodSync(file, 0o644)
    assert.throws(() => transport.readCredentials(file), e => e.code === 'credential-mode' && /0600/.test(e.message))
  } finally { fs.unlinkSync(file); fs.rmdirSync(dir) }
})

const credentials = { origin: 'https://example.org', config: 'x' }
const calendarData = 'BEGIN:VCALENDAR\nVERSION:2.0\nBEGIN:VEVENT\nUID:one\nDTSTART;VALUE=DATE:20261213\nDTEND;VALUE=DATE:20261214\nSUMMARY:Test\nEND:VEVENT\nEND:VCALENDAR'
const validEntry = { href: 'one.ics', calendarData, etag: '"v1"' }
const unsafe = ['https://other.example/a', '../escape.ics', 'https://user:secret@example.org/dav/calendar/file', 'file?secret', '%2F.ics', 'https://[']

test('unsafe REPORT members are display-only beside an editable event', () => {
  const calls = []
  const result = transport.run(opts, { credentials, request(target, method) {
    calls.push([target, method])
    return method === 'PROPFIND' ? [] : [...unsafe.map((href, i) => ({ href, calendarData: calendarData.replace('UID:one', 'UID:' + i) })), validEntry]
  } })
  assert.deepEqual(result.errors, [])
  assert.deepEqual(result.events.map(e => e.resource?.href ?? null), [...unsafe.map(() => null), url + 'one.ics'])
  assert.deepEqual(calls, [[url, 'PROPFIND'], [url, 'REPORT']])
  assert.doesNotMatch(JSON.stringify(result), /secret/)
})

test('sync and edit ignore unrelated malformed PROPFIND members', () => {
  const calls = []
  const request = (target, method) => {
    calls.push([target, method])
    if (method === 'PROPFIND') return [...unsafe.map(href => ({ href })), { href: url, displayName: 'Home', rights: { update: true } }]
    if (method === 'REPORT') return [validEntry]
    return { body: calendarData, etag: validEntry.etag }
  }
  const result = transport.run(opts, { credentials, request })
  const load = transport.run({ ...opts, action: 'load', resource: { href: url + 'one.ics', calendarUrl: url, uid: 'one' } }, { credentials, request })
  assert.deepEqual(calls, [[url, 'PROPFIND'], [url, 'REPORT'], [url, 'PROPFIND'], [url + 'one.ics', 'GET']])
  assert.equal(result.events[0].calendarName, 'Home')
  assert.equal(load.canUpdate, true)
})

test('partial REPORT identifies only safe failed members and retries unchanged ctag', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dav-partial-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  let reports = 0
  const deps = { credentials: { ...credentials, username: 'tester' }, cacheFile: path.join(dir, 'cache'), request(target, method) {
    if (method === 'PROPFIND') return [{ href: url, ctag: 'v1' }]
    if (++reports > 1) return [validEntry]
    return [{ href: 'bad.ics', calendarData: 'broken' }, validEntry,
      { href: 'https://user:secret@example.org/a?token', calendarData: 'broken' }]
  } }
  const partial = transport.run(opts, deps)
  assert.deepEqual(partial.events.map(e => e.id), ['one'])
  assert.equal(partial.code, 'calendar-failure')
  assert.deepEqual(partial.errors, [{ url, href: url + 'bad.ics', reason: 'calendar failure' }, { url, reason: 'calendar failure' }])
  assert.deepEqual(transport.run(opts, deps).errors, [])
  assert.equal(reports, 2)
})

test('one 30s wall budget across calendars keeps completed events and stops requests', () => {
  const slow = url + 'slow/', skipped = url + 'skipped/'
  let time = 0
  const calls = []
  const result = transport.run({ ...opts, caldavCalendarUrls: [url, slow, skipped] }, {
    credentials, now: () => time, request(target, method) {
      calls.push([target, method])
      time += 10000
      return method === 'REPORT' ? [validEntry] : [{ href: target }]
    }
  })
  assert.deepEqual(calls, [[url, 'PROPFIND'], [url, 'REPORT'], [slow, 'PROPFIND']])
  assert.deepEqual(result.events.map(e => e.id), ['one'])
  assert.equal(result.code, 'timeout')
  assert.deepEqual(result.errors, [{ url: slow, reason: 'timeout' }, { url: skipped, reason: 'timeout' }])
})

test('remaining wall time limits both curl max-time and the child even if it ignores curl flags', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dav-deadline-'))
  const oldPath = process.env.PATH
  try {
    fs.writeFileSync(path.join(dir, 'curl'), `#!/bin/sh
while [ "$1" != --max-time ]; do shift; done
printf %s "$2" > "$(dirname "$0")/limit"
exec sleep 2
`, { mode: 0o700 })
    process.env.PATH = dir + ':' + oldPath
    const start = performance.now()
    assert.throws(() => transport.request(url, 'REPORT', '<body/>', 'x', 1, undefined, start + 300), /^Error: timeout$/)
    assert.ok(performance.now() - start < 1500)
    const limit = Number(fs.readFileSync(path.join(dir, 'limit'), 'utf8'))
    assert.ok(limit > 0 && limit <= 0.3)
  } finally { process.env.PATH = oldPath; fs.rmSync(dir, { recursive: true, force: true }) }
})

test('accountKey depends only on pinned origin and username; disk key excludes pre-v2 snapshots', t => {
  const hash = values => require('node:crypto').createHash('sha256').update(JSON.stringify(values)).digest('hex')
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dav-key-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const cacheFile = path.join(dir, 'cache')
  const sync = (overrides, options = opts) => transport.run(options, {
    credentials: { ...credentials, username: 'tester', ...overrides }, cacheFile, request: () => []
  })
  const first = sync({})
  const account = ['https://example.org:443', 'tester']
  assert.equal(first.accountKey, hash(account))
  assert.equal(JSON.parse(fs.readFileSync(cacheFile)).key, hash(['v2', ...account, opts.from, opts.to, [url], ['Important'], [], first.zone]))
  assert.equal(sync({ config: 'rotated' }, { ...opts, to: '2026-12-29T00:00:00Z' }).accountKey, first.accountKey)
  assert.notEqual(sync({ username: 'other' }).accountKey, first.accountKey)
  assert.notEqual(sync({ origin: 'https://other.example.org' }).accountKey, first.accountKey)
})

test('a failed retry after a partial REPORT cannot mark an older snapshot current', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dav-retry-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const cacheFile = path.join(dir, 'cache')
  let reports = 0
  const sync = () => transport.run(opts, { cacheFile, credentials: { ...credentials, username: 'tester' }, request(target, method) {
    if (method === 'PROPFIND') return [{ href: url, ctag: reports ? 'new' : 'old' }]
    if (++reports === 1) return [validEntry]
    if (reports === 2) return [validEntry, { href: 'bad.ics', calendarData: 'broken' }]
    if (reports === 3) throw Error('timeout')
    return []
  } })
  assert.equal(sync().events.length, 1)
  assert.equal(sync().code, 'calendar-failure')
  assert.equal(sync().code, 'timeout')
  assert.deepEqual(sync().events, [])
  assert.equal(reports, 4)
})

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const transport = require('../caldav-transport.js')
const url = 'https://example.org/dav/'
const opts = { caldavCalendarUrls: [url], from: '2026-12-01T00:00:00Z', to: '2026-12-31T00:00:00Z' }

test('foreign URL is never fetched', () => {
  const foreign = 'https://other.example/dav/'
  const calls = []
  const result = transport.run({ ...opts, caldavCalendarUrls: [url, foreign] }, { credentials: { origin: 'https://example.org', config: 'secret' }, request(target) { calls.push(target); return [] } })
  assert.deepEqual(calls, [url, url, url])
  assert.deepEqual(result.errors, [{ url: foreign, reason: 'origin mismatch' }])
  assert.equal(result.code, 'origin-mismatch')
})

test('missing and malformed pinned origins fail without requests', () => {
  for (const [origin, code] of [[undefined, 'credential-origin-missing'], ['http://example.org', 'credential-origin-invalid'], ['https://user:pass@example.org', 'credential-origin-invalid'], ['https://example.org/path', 'credential-origin-invalid'], ['https://example.org?x=1', 'credential-origin-invalid'], ['https://example.org#x', 'credential-origin-invalid']]) {
    let calls = 0
    const result = transport.run(opts, { credentials: { origin, config: 'secret' }, request() { calls++; return [] } })
    assert.equal(result.ok, false, String(origin))
    assert.equal(result.code, code)
    assert.equal(calls, 0)
  }
})

test('case and default port match; different port and trailing dot do not', () => {
  const calls = []
  const urls = ['https://EXAMPLE.ORG:443/dav/', 'https://example.org:8443/dav/', 'https://example.org./dav/']
  const result = transport.run({ ...opts, caldavCalendarUrls: urls }, { credentials: { origin: 'https://EXAMPLE.org', config: 'secret' }, request(target) { calls.push(target); return [] } })
  assert.deepEqual(calls, ['https://example.org/dav/', 'https://example.org/dav/', 'https://example.org/dav/'])
  assert.deepEqual(result.errors.map(e => e.url), ['https://example.org:8443/dav/', 'https://example.org./dav/'])
})

// These private and loopback addresses are negative test data: no request may reach them.
test('private and non-DNS origins are refused without requests; public host allowed', () => {
  for (const origin of ['https://127.1', 'https://10.1.2.3', 'https://172.16.0.1', 'https://192.168.1.1', 'https://169.254.1.1', 'https://0.0.0.0', 'https://[::1]', 'https://[::]', 'https://[fe80::1]', 'https://[fc00::1]', 'https://localhost', 'https://printer.local', 'https://host.internal', 'https://example.org.']) {
    let calls = 0
    const result = transport.run(opts, { credentials: { origin, config: 'secret' }, request() { calls++; return [] } })
    assert.equal(result.code, 'credential-origin-not-allowed', origin)
    assert.equal(calls, 0, origin)
  }
  assert.equal(transport.pinnedOrigin('https://example.org'), 'https://example.org:443')
  assert.equal(transport.pinnedOrigin('https://[2606:4700::1111]'), 'https://[2606:4700::1111]:443')
  assert.equal(transport.pinnedOrigin('https://example.org/'), 'https://example.org:443')
})

test('credential file enforces origin on read', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dav-origin-file-'))
  const file = path.join(dir, 'auth.json')
  try {
    for (const [origin, code] of [[undefined, 'credential-origin-missing'], ['http://example.org', 'credential-origin-invalid'], ['https://user@example.org', 'credential-origin-invalid'], ['https://example.org/path', 'credential-origin-invalid'], ['https://localhost', 'credential-origin-not-allowed'], ['https://192.168.100.98/', 'credential-origin-not-allowed'], ['https://10.0.0.5:8443/', 'credential-origin-not-allowed']]) {
      fs.writeFileSync(file, JSON.stringify({ origin, username: 'user', password: 'secret' }), { mode: 0o600 })
      assert.throws(() => transport.readCredentials(file), e => e.code === code)
    }
    fs.writeFileSync(file, JSON.stringify({ origin: 'https://example.org', username: 'user', password: 'secret' }), { mode: 0o600 })
    assert.equal(transport.readCredentials(file).origin, 'https://example.org:443')
  } finally { fs.rmSync(dir, { recursive: true, force: true }) }
})

test('passwordCommand needs executable outside temporary locations', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dav-command-test-'))
  const file = path.join(dir, 'auth.json')
  const helper = path.join(dir, 'helper')
  fs.writeFileSync(helper, '#!/bin/sh\necho secret\n', { mode: 0o700 })
  const oldRuntime = process.env.XDG_RUNTIME_DIR
  process.env.XDG_RUNTIME_DIR = dir
  try {
    for (const command of [['echo', 'secret'], [helper], ['/does/not/exist']]) {
      fs.writeFileSync(file, JSON.stringify({ origin: 'https://example.org', username: 'user', passwordCommand: command }), { mode: 0o600 })
      assert.throws(() => transport.readCredentials(file), e => e.code === 'password-command-invalid')
    }
    fs.writeFileSync(file, JSON.stringify({ origin: 'https://example.org', username: 'user', passwordCommand: ['/bin/echo', 'secret'] }), { mode: 0o600 })
    assert.match(transport.readCredentials(file).config, /user:secret/)
  } finally { if (oldRuntime === undefined) delete process.env.XDG_RUNTIME_DIR; else process.env.XDG_RUNTIME_DIR = oldRuntime; fs.rmSync(dir, { recursive: true, force: true }) }
})

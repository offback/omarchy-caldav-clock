const test = require('node:test')
const assert = require('node:assert/strict')
const vm = require('node:vm')
const panel = require('node:fs').readFileSync(require.resolve('../Panel.qml'), 'utf8')

// Exercise the panel's real handler; capture desktop calls instead of opening windows.
function click(openAction, template, date = '2026-12-13', right = false) {
  const calls = []
  const scope = { service: {}, openAction, setting: () => template, previewCircledDates: null,
    editor: { show: key => calls.push('native:' + key) },
    Qt: { openUrlExternally: url => calls.push(url) } }
  // QML imports are file-local. Don't let the mock hide a missing panel import.
  if (/^import Quickshell[ \t]*$/m.test(panel)) {
    scope.Quickshell = { execDetached: args => calls.push(Array.from(args)) }
  }
  vm.runInNewContext(panel.slice(panel.indexOf('function openDay'), panel.indexOf('function tooltipForDay')), scope)
  scope.root = scope
  scope.modelData = { key: date }
  const enabled = vm.runInNewContext(panel.match(/property bool clickable: (.*)/)[1], scope)
  scope.openDay(date, right)
  assert.equal(enabled, calls.length > 0, 'pointer must match launch availability')
  return calls
}

test('native is default and does not require a web template', () => {
  assert.deepEqual(click('native', ''), ['native:2026-12-13'])
  assert.deepEqual(click('native', 'https://host/{date}', undefined, true), ['https://host/2026-12-13'])
  assert.deepEqual(click('native', 'https://host/{date}'), ['native:2026-12-13'])
  assert.match(panel, /setting\("openAction", "native"\)/)
})

test('disabled and invalid links never advertise or launch', () => {
  const url = 'https://calendar.example.org/{date}'
  assert.deepEqual(click('none', url), [])
  assert.deepEqual(click('app', url, 'invalid'), [])
  for (const bad of ['', 'https://host/day', 'http://host/{date}', 'https://user@host/{date}',
    'https://host/{date}/{date}', 'https://host:bad/{date}']) {
    assert.deepEqual(click('browser', bad), [])
  }
})

test('bracketed day links require a valid IPv6 address', () => {
  for (const host of ['::1', '2001:db8::', '2001:db8::1', '2001:db8:0:0:0:0:0:1']) {
    assert.deepEqual(click('browser', `https://[${host}]:8443/{date}`), [`https://[${host}]:8443/2026-12-13`])
  }
  for (const host of ['deadbeef', '1:2', '1::2::3', '12345::', '1:2:3:4:5:6:7::8']) {
    assert.deepEqual(click('browser', `https://[${host}]/{date}`), [])
  }
})

test('empty dates open in either launcher without a DAV-specific path', () => {
  const template = 'https://web.example.org/calendar?day={date}'
  const url = 'https://web.example.org/calendar?day=2026-12-13'
  assert.deepEqual(click('browser', template), [url])
  assert.deepEqual(click('app', template), [['omarchy-launch-webapp', url]])
})

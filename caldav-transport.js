#!/usr/bin/env node
'use strict'
// One-shot, bounded CalDAV worker. Only non-secret preferences arrive on argv.
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { spawnSync } = require('node:child_process')
const dav = require('./caldav.js')
const ical = require('./ical.js')
const MAX = 2 * 1024 * 1024
function validUrl(value) {
  const u = new URL(value)
  if (u.protocol !== 'https:' || u.username || u.password || u.hash || u.search || !/^\/[\w%./~-]+$/.test(u.pathname)) throw Error('Invalid CalDAV URL')
  return u.href
}
function safeHref(base, href) {
  const u = new URL(href, base)
  if (u.origin !== new URL(base).origin) throw Error('Cross-origin DAV href')
  return validUrl(u.href)
}
function readCredentials(file) {
  const st = fs.lstatSync(file)
  if (!st.isFile() || (st.mode & 0o077) !== 0 || st.size > 8192) throw Error('Credentials file must be a 0600 regular file')
  const data = JSON.parse(fs.readFileSync(file, 'utf8'))
  if (typeof data.username !== 'string' || !data.username || /[\r\n\x00-\x1f]/.test(data.username)) throw Error('Invalid username')
  let password = data.password
  if (password === undefined) {
    if (!Array.isArray(data.passwordCommand) || !data.passwordCommand.length || data.passwordCommand.length > 8 || !data.passwordCommand.every(x => typeof x === 'string' && x.length > 0 && x.length < 512 && !/[\x00-\x1f]/.test(x))) throw Error('Invalid passwordCommand')
    const result = spawnSync(data.passwordCommand[0], data.passwordCommand.slice(1), { encoding: 'utf8', timeout: 5000, maxBuffer: 8192 })
    if (result.error || result.status !== 0) throw Error('Password command failed')
    password = result.stdout.replace(/\r?\n$/, '')
  }
  if (typeof password !== 'string' || !password || /[\x00-\x1f]/.test(password)) throw Error('Invalid password')
  return dav.curlConfig(data.username, password)
}
function request(url, method, body, config) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hey-clock-dav-'))
  let configPath = path.join(dir, 'auth'), bodyPath = path.join(dir, 'body')
  try {
    fs.writeFileSync(configPath, config, { mode: 0o600, flag: 'wx' })
    fs.writeFileSync(bodyPath, body, { mode: 0o600, flag: 'wx' })
    const result = spawnSync('curl', dav.curlArgs(url, configPath, bodyPath, method), { encoding: 'utf8', timeout: 18000, maxBuffer: MAX })
    if (result.error || result.status !== 0) throw Error('CalDAV request failed')
    if (Buffer.byteLength(result.stdout) > MAX) throw Error('Oversized DAV response')
    const parsed = dav.parseMultistatus(result.stdout)
    if (!parsed.ok) throw Error(parsed.error)
    return parsed.entries
  } finally {
    try { fs.unlinkSync(bodyPath) } catch (_) {}
    try { fs.unlinkSync(configPath) } catch (_) {}
    try { fs.rmdirSync(dir) } catch (_) {}
  }
}
function systemZone() {
  try { return process.env.TZ || fs.realpathSync('/etc/localtime').split('/zoneinfo/')[1] || '' } catch (_) { return process.env.TZ || '' }
}
function run(options, dependencies) {
  const fetch = dependencies && dependencies.request || request
  const urls = options.caldavCalendarUrls
  if (!Array.isArray(urls) || !urls.length || urls.length > 16) throw Error('Configure up to 16 CalDAV calendar URLs')
  const calendars = [...new Set(urls.map(validUrl))]
  const from = options.from, to = options.to
  const body = dav.reportBody(from, to)
  const config = dependencies && dependencies.config !== undefined ? dependencies.config : readCredentials(path.join(os.homedir(), '.config/omarchy/omarchy-hey-clock/caldav.json'))
  const categories = Array.isArray(options.caldavCircledCategories) ? options.caldavCircledCategories.filter(x => typeof x === 'string' && x.length < 100).slice(0, 32) : []
  const circled = Array.isArray(options.caldavCircledCalendars) ? options.caldavCircledCalendars.map(validUrl) : []
  const all = [], tags = {}, errors = [], previous = options.previous || {}, snapshots = options.snapshots || {}
  for (const url of calendars) {
    try {
    const listing = fetch(url, 'PROPFIND', '<?xml version="1.0"?><d:propfind xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav" xmlns:cs="http://calendarserver.org/ns/"><d:prop><d:displayname/><cs:getctag/><c:calendar-color/><c:supported-calendar-component-set/></d:prop></d:propfind>', config)
    const metadata = listing.find(e => safeHref(url, e.href) === url)
    if (!metadata || !metadata.supportsEvents) continue
    const tag = metadata.ctag || ''
    tags[url] = tag
    if (tag && previous[url] === tag && Array.isArray(snapshots[url])) { all.push(...snapshots[url]); continue }
    const entries = fetch(url, 'REPORT', body, config)
    const events = []
    for (const entry of entries) {
      safeHref(url, entry.href)
      if (!entry.calendarData) continue
      const parsed = ical.parse(entry.calendarData, { from, to, systemZone: systemZone(), zoneOffsets: options.zoneOffsets || {}, calendarUrl: url, calendarName: metadata.displayName, calendarColor: metadata.calendarColor, circledCategories: categories, circledCalendars: circled })
      if (!parsed.ok) throw Error('Invalid calendar event data: ' + parsed.error)
      events.push(...parsed.events)
      if (events.length > 500) throw Error('Event cap exceeded')
    }
    snapshots[url] = events
    all.push(...events)
    } catch (_) {
      errors.push(url)
      if (Array.isArray(snapshots[url])) all.push(...snapshots[url])
      if (previous[url]) tags[url] = previous[url]
    }
  }
  return { events: all, tags, snapshots, errors }
}
if (require.main === module) {
  try {
    const opts = JSON.parse(process.argv[2] || '{}')
    if (Buffer.byteLength(process.argv[2] || '') > MAX) throw Error('Oversized options')
    process.stdout.write(JSON.stringify({ ok: true, ...run(opts) }))
  } catch (e) {
    // Never echo errors from curl, credential commands, or user-supplied values.
    process.stdout.write(JSON.stringify({ ok: false, error: /Credentials file|Configure|Invalid CalDAV URL/.test(e.message) ? e.message : 'CalDAV sync failed' }))
    process.exitCode = 1
  }
}
module.exports = { run, validUrl, safeHref, readCredentials, request }

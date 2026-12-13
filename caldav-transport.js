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
const CACHE_MAX = 4 * 1024 * 1024
const cachePath = () => path.join(os.homedir(), '.cache/omarchy-hey-clock/caldav-snapshots.json')
function readCache(file = cachePath()) {
  try {
    const stat = fs.lstatSync(file)
    if (!stat.isFile() || (stat.mode & 0o077) || stat.size > CACHE_MAX) return {}
    return JSON.parse(fs.readFileSync(file, 'utf8'))
  } catch (_) { return {} }
}
function writeCache(value, file = cachePath()) {
  const data = JSON.stringify(value)
  if (Buffer.byteLength(data) > CACHE_MAX) return
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 })
  const temp = path.join(path.dirname(file), '.caldav-' + process.pid + '-' + Math.random().toString(36).slice(2))
  try {
    fs.writeFileSync(temp, data, { mode: 0o600, flag: 'wx' })
    fs.renameSync(temp, file)
  } finally { try { fs.unlinkSync(temp) } catch (_) {} }
}
function intlOffset(zone, civil) {
  if (typeof Intl === 'undefined' || !Intl.DateTimeFormat) return null
  try {
    const formatter = new Intl.DateTimeFormat('en-US', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' })
    const naive = Date.UTC(+civil.slice(0, 4), +civil.slice(4, 6) - 1, +civil.slice(6, 8), +civil.slice(9, 11), +civil.slice(11, 13), +civil.slice(13, 15))
    function offset(instant) {
      const p = Object.fromEntries(formatter.formatToParts(new Date(instant)).map(x => [x.type, x.value]))
      return Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second) - instant
    }
    let result = offset(naive)
    result = offset(naive - result)
    return result
  } catch (_) { return null }
}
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
  let configPath = path.join(dir, 'auth'), bodyPath = path.join(dir, 'body'), outputPath = path.join(dir, 'response')
  try {
    fs.writeFileSync(configPath, config, { mode: 0o600, flag: 'wx' })
    fs.writeFileSync(bodyPath, body, { mode: 0o600, flag: 'wx' })
    const result = spawnSync('curl', dav.curlArgs(url, configPath, bodyPath, method, outputPath), { encoding: 'utf8', timeout: 18000, maxBuffer: 64 })
    const statusPath = path.join(dir, 'status')
    fs.writeFileSync(statusPath, result.stdout || '', { mode: 0o600, flag: 'wx' })
    const status = fs.readFileSync(statusPath, 'utf8').trim()
    if (result.error?.code === 'ETIMEDOUT' || result.status === 28) throw Error('timeout')
    if (/^[45]\d\d$/.test(status)) throw Error('http ' + status)
    if (result.error || result.status !== 0) throw Error('transport failure')
    if (fs.statSync(outputPath).size > MAX) throw Error('response too large')
    const parsed = dav.parseMultistatus(fs.readFileSync(outputPath, 'utf8'))
    if (!parsed.ok) throw Error('bad xml')
    return parsed.entries
  } finally {
    try { fs.unlinkSync(path.join(dir, 'status')) } catch (_) {}
    try { fs.unlinkSync(outputPath) } catch (_) {}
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
  const key = JSON.stringify([from, to, calendars, categories, circled])
  const cache = options.resetCache ? {} : readCache(dependencies && dependencies.cacheFile)
  const previous = cache.key === key ? cache.tags || {} : {}
  const snapshots = cache.key === key ? cache.snapshots || {} : {}
  const all = [], tags = {}, errors = []
  for (const url of calendars) {
    try {
    const listing = fetch(url, 'PROPFIND', '<?xml version="1.0"?><d:propfind xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav" xmlns:cs="http://calendarserver.org/ns/" xmlns:a="http://apple.com/ns/ical/"><d:prop><d:displayname/><cs:getctag/><a:calendar-color/><c:supported-calendar-component-set/></d:prop></d:propfind>', config)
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
      const parsed = ical.parse(entry.calendarData, { from, to, systemZone: systemZone(), resolveZoneOffset: intlOffset, calendarUrl: url, calendarName: metadata.displayName, calendarColor: metadata.calendarColor, circledCategories: categories, circledCalendars: circled })
      if (!parsed.ok) throw Error('Invalid calendar event data: ' + parsed.error)
      events.push(...parsed.events)
      if (events.length > 500) throw Error('Event cap exceeded')
    }
    snapshots[url] = events
    all.push(...events)
    } catch (e) {
      errors.push({ url, reason: /^(?:http [45]\d\d|timeout|bad xml|response too large)$/.test(e.message) ? e.message : 'calendar failure' })
      if (Array.isArray(snapshots[url])) all.push(...snapshots[url])
      if (previous[url]) tags[url] = previous[url]
    }
  }
  try { writeCache({ key, tags, snapshots }, dependencies && dependencies.cacheFile) } catch (_) { /* cache is optional */ }
  return { events: all, errors }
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
module.exports = { run, validUrl, safeHref, readCredentials, request, readCache, writeCache, intlOffset }

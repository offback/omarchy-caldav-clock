#!/usr/bin/env node
'use strict'
// One-shot, bounded CalDAV worker. Only non-secret preferences arrive on argv.
const fs = require('node:fs')
const { createHash } = require('node:crypto')
const os = require('node:os')
const path = require('node:path')
const net = require('node:net')
const { performance } = require('node:perf_hooks')
const { spawnSync } = require('node:child_process')
const dav = require('./caldav.js')
const ical = require('./ical.js')
const editor = require('./event-editor.js')
const { fail } = editor
const properties = '<?xml version="1.0"?><d:propfind xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav" xmlns:cs="http://calendarserver.org/ns/" xmlns:a="http://apple.com/ns/ical/"><d:prop><d:displayname/><cs:getctag/><a:calendar-color/><c:supported-calendar-component-set/><d:current-user-privilege-set/></d:prop></d:propfind>'
const MAX = 2 * 1024 * 1024
const CACHE_MAX = 4 * 1024 * 1024
const cachePath = () => path.join(os.homedir(), '.cache/omarchy-caldav-clock/caldav-snapshots.json')
const record = value => value !== null && typeof value === 'object' && !Array.isArray(value)
const exact = (value, fields) => record(value) && Object.keys(value).length === fields.length && fields.every(field => Object.hasOwn(value, field))
function dateKey(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false
  const ms = Date.parse(value + 'T00:00:00Z')
  return Number.isFinite(ms) && new Date(ms).toISOString().slice(0, 10) === value
}
function validEvent(event, from, to, url) {
  if (!exact(event, ['key', 'id', 'title', 'circled', 'allDay', 'zoneUnresolved', 'startsAt', 'endsAt', 'startsMs', 'calendarName', 'calendarColor', 'dates', 'resource'])) return false
  const r = event.resource
  if (r !== null && (!exact(r, ['calendarUrl','href','uid','etag']) || r.calendarUrl !== url || r.uid !== event.id || member(url, r.href) !== r.href || (r.etag !== '' && !strong(r.etag)))) return false
  const bounded = (v, limit) => typeof v === 'string' && v.length <= limit
  if (!bounded(event.key, 512) || ['__proto__', 'constructor', 'prototype'].includes(event.key) || !bounded(event.id, 512) || !bounded(event.title, 140) || !bounded(event.calendarName, 80) ||
      !bounded(event.calendarColor, 7) || !/^(?:|#[0-9a-f]{6})$/.test(event.calendarColor) ||
      typeof event.circled !== 'boolean' || typeof event.allDay !== 'boolean' || typeof event.zoneUnresolved !== 'boolean' ||
      typeof event.startsMs !== 'number' || !Number.isFinite(event.startsMs) ||
      typeof event.startsAt !== 'string' || typeof event.endsAt !== 'string' ||
      !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/.test(event.startsAt) ||
      !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/.test(event.endsAt)) return false
  const start = Date.parse(event.startsAt), end = Date.parse(event.endsAt)
  const exclusiveEnd = event.allDay ? end + 86400000 : end
  if (!Number.isFinite(start) || !Number.isFinite(end) || start >= exclusiveEnd || exclusiveEnd <= from || start >= to ||
      (!event.allDay && event.startsMs !== start) || (event.allDay && event.startsMs !== 0)) return false
  return Array.isArray(event.dates) && event.dates.length >= 1 && event.dates.length <= 63 && event.dates.every(dateKey)
}
function readCache(file = cachePath(), origin, from, to) {
  try {
    const stat = fs.lstatSync(file)
    if (!stat.isFile() || (stat.mode & 0o077) || stat.size > CACHE_MAX) return null
    const cache = JSON.parse(fs.readFileSync(file, 'utf8'))
    if (!exact(cache, ['key', 'tags', 'snapshots']) || typeof cache.key !== 'string' || cache.key.length > 512 ||
        !record(cache.tags) || !record(cache.snapshots) || !Number.isFinite(from) || !Number.isFinite(to) || to <= from) return null
    const tags = Object.create(null), snapshots = Object.create(null)
    for (const [url, tag] of Object.entries(cache.tags)) {
      if (validUrl(url) !== url || originKey(url) !== origin || typeof tag !== 'string') return null
      tags[url] = tag
    }
    for (const [url, events] of Object.entries(cache.snapshots)) {
      if (validUrl(url) !== url || originKey(url) !== origin || !Array.isArray(events) || events.length > 500 ||
          !events.every(event => validEvent(event, from, to, url))) return null
      snapshots[url] = events
    }
    return { key: cache.key, tags, snapshots }
  } catch (_) { return null }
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
function validUrl(value) { return dav.validUrl(value) }
function safeHref(base, href) {
  if (typeof href !== 'string' || /[\x00-\x1f\x7f?#]/.test(href) || href.split('/').some(s => /^(?:\.|%2e){1,2}$/i.test(s))) throw Error('Invalid DAV href')
  const u = new URL(href, base)
  if (u.origin !== new URL(base).origin) throw Error('Cross-origin DAV href')
  return validUrl(u.href)
}
function failure(code, message) { return Object.assign(new Error(message), { code }) }
function originKey(url) {
  const u = new URL(url)
  return `${u.protocol}//${u.hostname.toLowerCase()}:${u.port || '443'}`
}
function pinnedOrigin(value) {
  if (value === undefined) throw failure('credential-origin-missing', 'Add "origin" to ~/.config/omarchy/omarchy-caldav-clock/caldav.json (for example "https://cloud.example.com")')
  if (typeof value !== 'string' || /[\x00-\x1f\x7f]/.test(value)) throw failure('credential-origin-invalid', 'Invalid credential origin')
  if (value.endsWith('/') && !value.endsWith('//')) value = value.slice(0, -1)
  if (typeof value !== 'string' || !/^https:\/\/[^/?#]+$/i.test(value)) throw failure('credential-origin-invalid', 'Invalid credential origin: use an HTTPS host with no path, query, fragment or userinfo')
  let u
  try { u = new URL(value) } catch (_) { throw failure('credential-origin-invalid', 'Invalid credential origin') }
  if (u.protocol !== 'https:' || u.username || u.password || u.pathname !== '/' || u.search || u.hash || !u.hostname) throw failure('credential-origin-invalid', 'Invalid credential origin')
  const host = u.hostname.toLowerCase()
  const ip = net.isIP(host.replace(/^\[|\]$/g, ''))
  if (ip === 4) {
    const parts = host.split('.').map(Number)
    if (parts[0] === 0 || parts[0] === 10 || parts[0] === 127 || parts[0] === 169 && parts[1] === 254 || parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31 || parts[0] === 192 && (parts[1] === 168 || parts[1] === 0) || parts[0] >= 224 || parts[0] === 100 && parts[1] >= 64 && parts[1] <= 127 || parts[0] === 198 && (parts[1] === 18 || parts[1] === 19) || parts[0] === 192 && parts[1] === 0 && parts[2] === 2 || parts[0] === 198 && parts[1] === 51 && parts[2] === 100 || parts[0] === 203 && parts[1] === 0 && parts[2] === 113) throw failure('credential-origin-not-allowed', 'Credential origin is not a global destination')
  } else if (ip === 6) {
    const address = host.slice(1, -1).toLowerCase()
    // Permit only ordinary global unicast; exclude mapped, unique-local and link-local ranges.
    if (!/^[23][0-9a-f]{3}:/.test(address) || address.includes('.') || address.startsWith('2001:db8:')) throw failure('credential-origin-not-allowed', 'Credential origin is not a global destination')
  } else if (host === 'localhost' || host.endsWith('.local') || host.endsWith('.internal') || host.endsWith('.') || !/^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z](?:[a-z0-9-]{0,61}[a-z0-9])$/.test(host)) {
    throw failure('credential-origin-not-allowed', 'Credential origin is not a public DNS name')
  }
  return originKey(value)
}
function readCredentials(file) {
  let st
  try { st = fs.lstatSync(file) } catch (e) {
    if (e.code === 'ENOENT') throw failure('credential-missing', 'Create ~/.config/omarchy/omarchy-caldav-clock/caldav.json (0600) with "origin", "username" and "password" or "passwordCommand"')
    throw failure('credential-unreadable', 'Make ~/.config/omarchy/omarchy-caldav-clock/caldav.json readable by your user')
  }
  if (!st.isFile() || (st.mode & 0o077) !== 0 || st.size > 8192) throw failure('credential-mode', 'Use a 0600 regular credential file (maximum 8192 bytes) at ~/.config/omarchy/omarchy-caldav-clock/caldav.json')
  let data
  try { data = JSON.parse(fs.readFileSync(file, 'utf8')) } catch (_) {
    throw failure('credential-unreadable', 'Make ~/.config/omarchy/omarchy-caldav-clock/caldav.json readable and valid JSON')
  }
  if (!record(data)) throw failure('credential-unreadable', 'Make ~/.config/omarchy/omarchy-caldav-clock/caldav.json a valid JSON object')
  const origin = pinnedOrigin(data.origin)
  if (typeof data.username !== 'string' || !data.username || /[\r\n\x00-\x1f]/.test(data.username)) throw Error('Invalid username')
  let password = data.password
  if (password === undefined) {
    if (!Array.isArray(data.passwordCommand) || !data.passwordCommand.length || data.passwordCommand.length > 8 || !data.passwordCommand.every(x => typeof x === 'string' && x.length > 0 && x.length < 512 && !/[\x00-\x1f]/.test(x))) throw Error('Invalid passwordCommand')
    const executable = data.passwordCommand[0]
    if (!path.isAbsolute(executable)) throw failure('password-command-invalid', 'passwordCommand requires an absolute executable path')
    let resolved
    try {
      resolved = fs.realpathSync(executable)
      fs.accessSync(executable, fs.constants.X_OK)
      if (!fs.statSync(executable).isFile()) throw Error('Not a regular file')
    } catch (_) { throw failure('password-command-invalid', 'passwordCommand executable does not exist or is not executable') }
    const forbidden = ['/tmp', '/var/tmp', process.env.XDG_RUNTIME_DIR].filter(Boolean).map(p => path.resolve(p))
    if (forbidden.some(p => resolved === p || resolved.startsWith(p + path.sep))) throw failure('password-command-invalid', 'passwordCommand executable cannot live in a temporary directory')
    const result = spawnSync(executable, data.passwordCommand.slice(1), { encoding: 'utf8', timeout: 5000, maxBuffer: 8192 })
    if (result.error || result.status !== 0) throw Error('Password command failed')
    password = result.stdout.replace(/\r?\n$/, '')
  }
  if (typeof password !== 'string' || !password || /[\x00-\x1f]/.test(password)) throw Error('Invalid password')
  return { origin, username: data.username, config: dav.curlConfig(data.username, password) }
}
const tempPrefix = 'caldav-clock-dav-'
const tempName = /^caldav-clock-dav-[A-Za-z0-9]{6}$/
const tempRoots = () => [...new Set([process.env.XDG_RUNTIME_DIR, os.tmpdir()].filter(Boolean))]
function scavenge() {
  for (const root of tempRoots()) {
    let names
    try { names = fs.readdirSync(root) } catch (_) { continue }
    for (const name of names) {
      if (!tempName.test(name)) continue
      const dir = path.join(root, name)
      try {
        const st = fs.lstatSync(dir)
        if (!st.isDirectory() || st.uid !== process.getuid() || Date.now() - st.mtimeMs <= 600000) continue
        fs.rmSync(dir, { recursive: true, force: true })
      } catch (_) { /* best effort cleanup */ }
    }
  }
}
if (require.main === module) scavenge()
let stdinConfigSupported // determined once per process
function request(url, method, body, config, depth = 1, condition, wallDeadline = Infinity) {
  const resource = ['GET','PUT','DELETE'].includes(method)
  url = validUrl(url)
  // Keep URLs and validators out of the process list, including on reads.
  config += '\nurl = "' + url.replace(/["\\]/g, '\\$&') + '"\n'
  if (method === 'PUT' || method === 'DELETE') {
    if (!(method === 'PUT' && condition === 'If-None-Match: *') &&
        !(condition?.startsWith('If-Match: ') && strong(condition.slice(10)))) fail('weak-etag')
    config += 'header = "' + condition.replace(/["\\]/g, '\\$&') + '"\n'
  }
  const dir = fs.mkdtempSync(path.join(tempRoots()[0], tempPrefix))
  const bodyPath = path.join(dir, 'body'), outputPath = path.join(dir, 'response'), configPath = path.join(dir, 'auth')
  try {
    fs.writeFileSync(bodyPath, body, { mode: 0o600, flag: 'wx' })
    function invoke(configArg) {
      const args = resource ? ['--silent','--show-error','--anyauth','--max-time','15','--config',configArg,'-X',method,'--dump-header',path.join(dir,'headers'),'--output',outputPath,'--write-out','%{http_code}'] : dav.curlArgs(url, configArg, bodyPath, method, outputPath, depth).slice(0, -1)
      if (method === 'PUT') args.push('-H','Content-Type: text/calendar; charset=utf-8','--data-binary','@' + bodyPath)
      const timeout = Math.min(18000, Math.floor(wallDeadline - performance.now()))
      if (timeout < 1) throw Error('timeout')
      args[args.indexOf('--max-time') + 1] = String(Math.min(15, timeout / 1000))
      return spawnSync('curl', ['-q','--globoff','--proto','=https','--max-filesize',String(MAX),...args], { input: configArg === '-' ? config : undefined, encoding: 'utf8', timeout, killSignal: 'SIGKILL', maxBuffer: 4096 })
    }
    let result
    if (stdinConfigSupported === false) {
      fs.writeFileSync(configPath, config, { mode: 0o600, flag: 'wx' })
      result = invoke(configPath)
    } else {
      result = invoke('-')
      // Only a recognizable stdin/config rejection enables the legacy fallback.
      if (result.status !== 0 && /(?:option -K|config file -|configuration file -|cannot read.*stdin|failed to open.*stdin)/i.test(result.stderr || '')) {
        stdinConfigSupported = false
        process.stderr.write('CalDAV: curl rejected -K -; using private temporary credential file fallback\n')
        fs.writeFileSync(configPath, config, { mode: 0o600, flag: 'wx' })
        result = invoke(configPath)
      } else if (result.status === 0) stdinConfigSupported = true
    }
    const status = (result.stdout || '').trim()
    if (result.error?.code === 'ETIMEDOUT' || result.status === 28) throw Error('timeout')
    if (/^[345]\d\d$/.test(status)) throw Error('http ' + status)
    if (result.error || result.status !== 0) throw Error('transport failure')
    if (method === 'PUT' || method === 'DELETE') {
      if (!['200','204'].includes(status) && !(method === 'PUT' && status === '201')) throw Error('transport failure')
      return { status }
    }
    if (fs.statSync(outputPath).size > MAX) throw Error('response too large')
    if (method === 'GET') {
      if (status !== '200') throw Error('transport failure')
      const headers = fs.readFileSync(path.join(dir, 'headers'), 'latin1').trim().split(/\r?\n\r?\n/).pop()
      const tags = headers.split(/\r?\n/).filter(s => /^etag:/i.test(s))
      return { etag: tags.length === 1 ? tags[0].slice(5).trim() : '', body: fs.readFileSync(outputPath, 'utf8') }
    }
    if (status !== '207') throw Error('bad xml')
    const parsed = dav.parseMultistatus(fs.readFileSync(outputPath, 'utf8'))
    if (!parsed.ok || (parsed.truncated && method !== 'REPORT')) throw Error('bad xml')
    if (parsed.truncated) parsed.entries.truncated = true
    return parsed.entries
  } finally { fs.rmSync(dir, { recursive: true, force: true }) }
}
function systemZone() {
  try { return process.env.TZ || fs.realpathSync('/etc/localtime').split('/zoneinfo/')[1] || '' } catch (_) { return process.env.TZ || '' }
}
function strong(tag) {
  return typeof tag === 'string' && /^"[\x21\x23-\x7e]{0,510}"$/.test(tag)
}
function member(url, href) {
  const base = url.endsWith('/') ? url : url + '/'
  if (typeof href !== 'string' || !href || href.length > 2048 || /\\/.test(href)) fail('invalid-resource')
  let resolved
  try { resolved = safeHref(base, href) } catch (_) { fail('invalid-resource') }
  if (!resolved.startsWith(base) || resolved.length > 2048 || !/^[^/]+$/.test(resolved.slice(base.length))) fail('invalid-resource')
  for (const segment of new URL(resolved).pathname.split('/')) {
    let decoded
    try { decoded = decodeURIComponent(segment) } catch (_) { fail('invalid-resource') }
    if (/[\x00-\x1f\x7f%/\\?#;]/.test(decoded)) fail('invalid-resource')
  }
  return resolved
}
function collectionMetadata(url, listing) {
  return listing.find(entry => {
    try { return !!entry.href && safeHref(url, entry.href) === url } catch (_) { return false }
  })
}
const messages = {
  'invalid-resource': 'Select an event in a configured calendar and refresh.',
  'read-only': 'Write access unavailable. Choose another calendar or use the web calendar.',
  unsupported: 'This event cannot be edited safely. Use the web calendar.',
  'weak-etag': 'No strong version tag. Edit in the web calendar instead.',
  conflict: 'Event changed or disappeared. Keep your draft and reload before merging changes.',
  'invalid-text': 'Check title, location and description for missing, oversized or invalid text.',
  'invalid-date': 'Check the date and time format.',
  'invalid-range': 'End must be after start and within 62 days.',
  'invalid-zone': 'Use a supported time zone and keep the original event zone.',
  'ambiguous-time': 'Time skipped or repeated by daylight saving. Choose another time.',
  confirmation: 'Confirm deletion first.',
  authorization: 'Check CalDAV sign-in and permissions.',
  transport: 'Could not verify the result. Refresh before retrying; keep your draft.'
}
function edit(options, calendars, credentials, fetch, cacheFile = cachePath()) {
  const { action, resource, draft } = options
  const creating = action === 'create'
  const url = creating ? options.calendarUrl : resource?.calendarUrl
  const { config, origin } = credentials
  try {
    if (!['create','load','update','delete'].includes(action) || !calendars.includes(url) || originKey(url) !== origin ||
        (!creating && options.calendarUrl !== undefined && options.calendarUrl !== url)) fail('invalid-resource')
    if (action === 'delete' && options.confirmed !== true) fail('confirmation')
    const uid = creating ? editor.randomUUID() : resource.uid
    const href = member(url, creating ? uid + '.ics' : resource.href)
    if (!creating && (href !== resource.href || typeof uid !== 'string' || !uid || uid.length > 512)) fail('invalid-resource')
    const metadata = collectionMetadata(url, fetch(url, 'PROPFIND', properties, config, 0))
    const rights = metadata?.supportsEvents === false ? {} : metadata?.rights || {}
    if (action !== 'load' && rights[action] !== true) fail('read-only')
    let original, condition = 'If-None-Match: *'
    if (!creating) {
      const fresh = fetch(href, 'GET', '', config, 0)
      if (action !== 'load') {
        if (!strong(fresh.etag) || !strong(resource.etag)) fail('weak-etag')
        if (resource.etag !== fresh.etag) fail('conflict')
      }
      original = editor.inspect(fresh.body, uid)
      if (action === 'load') {
        const etag = strong(fresh.etag) ? fresh.etag : ''
        return { ok: true, resource: { calendarUrl: url, href, uid, etag }, draft: original.draft,
          canUpdate: !!etag && rights.update === true, canDelete: !!etag && rights.delete === true }
      }
      condition = 'If-Match: ' + fresh.etag
    }
    const body = action === 'delete' ? '' : editor.serialize(draft, original, uid)
    if (Buffer.byteLength(body) > MAX) fail('invalid-text')
    fetch(href, action === 'delete' ? 'DELETE' : 'PUT', body, config, 0, condition)
    try { fs.unlinkSync(cacheFile) } catch (_) { /* force refresh even if removal fails */ }
    return { ok: true, resetCache: true }
  } catch (e) {
    const code = e.editorCode || (/^http (404|409|410|412)$/.test(e.message) ? 'conflict' : /^http (401|403)$/.test(e.message) ? 'authorization' : 'transport')
    return { ok: false, code, error: messages[code] }
  }
}
function run(options, dependencies) {
  const now = dependencies?.now || (() => performance.now())
  const wallDeadline = now() + 30000
  const fetch = dependencies && dependencies.request || request
  const urls = options.caldavCalendarUrls
  if (!Array.isArray(urls) || !urls.length || urls.length > 16) throw Error('Configure up to 16 CalDAV calendar URLs')
  const calendars = [...new Set(urls.map(validUrl))]
  const from = options.from, to = options.to
  const body = options.action === undefined ? dav.reportBody(from, to) : null
  let credentials
  try {
    credentials = dependencies && dependencies.credentials !== undefined ? { origin: pinnedOrigin(dependencies.credentials.origin), username: dependencies.credentials.username, config: dependencies.credentials.config } : readCredentials(path.join(os.homedir(), '.config/omarchy/omarchy-caldav-clock/caldav.json'))
  } catch (e) {
    if (e.code) return { ok: false, code: e.code, error: e.message, events: [], errors: [] }
    throw e
  }
  const { origin, config } = credentials
  if (options.action !== undefined) return edit(options, calendars, credentials, fetch, dependencies?.cacheFile)
  const categories = Array.isArray(options.caldavCircledCategories) ? options.caldavCircledCategories.filter(x => typeof x === 'string' && x.length < 100).slice(0, 32) : []
  // Circle preferences only decorate configured calendars, never select fetch targets.
  const selected = new Set()
  if (Array.isArray(options.caldavCircledCalendars)) {
    for (const value of options.caldavCircledCalendars) {
      try { selected.add(validUrl(value)) } catch (_) { /* ignore invalid decoration */ }
    }
  }
  const circled = calendars.filter(url => selected.has(url))
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone
  // Scope snapshots to the account without persisting login names or password material.
  const accountKey = createHash('sha256').update(JSON.stringify([origin, credentials.username])).digest('hex')
  const key = createHash('sha256').update(JSON.stringify([
    'v2', origin, credentials.username, from, to, calendars, categories, circled, zone
  ])).digest('hex')
  const cache = options.resetCache || !credentials.username ? null : readCache(dependencies && dependencies.cacheFile, origin, Date.parse(from), Date.parse(to))
  const previous = cache && cache.key === key ? cache.tags : Object.create(null)
  const snapshots = cache && cache.key === key ? cache.snapshots : Object.create(null)
  const all = [], tags = Object.create(null), errors = [], sources = []
  // Only the parsing budget pauses for network time.
  let deadline = now() + 2500
  function timedFetch(url, method, payload, depth = 1) {
    const start = now()
    if (start >= wallDeadline) throw Error('timeout')
    if (start >= deadline) throw failure('parse-budget-exceeded', 'parse-budget-exceeded')
    try {
      const result = fetch(url, method, payload, config, depth, undefined, wallDeadline)
      if (now() >= wallDeadline) throw Error('timeout')
      return result
    } finally { deadline += now() - start }
  }
  for (const url of calendars) {
    if (originKey(url) !== origin) {
      errors.push({ url, reason: 'origin mismatch' })
      continue
    }
    try {
    const listing = timedFetch(url, 'PROPFIND', properties, 0)
    let metadata = collectionMetadata(url, listing)
    metadata ||= { displayName: '', calendarColor: '', ctag: '', supportsEvents: true }
    if (metadata.supportsEvents === false) continue
    sources.push({ calendarUrl: url, name: String(metadata.displayName || '').slice(0, 80), rights: metadata.rights || { create: false, update: false, delete: false } })
    const tag = metadata.ctag || ''
    if (tag && previous[url] === tag && Array.isArray(snapshots[url])) {
      tags[url] = tag
      all.push(...snapshots[url])
      continue
    }
    const entries = timedFetch(url, 'REPORT', body)
    const events = []
    const before = errors.length
    if (entries.truncated) errors.push({ url, reason: 'response-cap-exceeded' })
    for (const entry of entries) {
      if (!entry.calendarData) continue
      let href
      try { href = member(url, entry.href) } catch (_) { /* display only */ }
      function reject(reason) {
        errors.push(href ? { url, href, reason } : { url, reason })
      }
      if (now() >= wallDeadline) { reject('timeout'); break }
      if (now() >= deadline) { reject('parse-budget-exceeded'); break }
      const parsed = ical.parse(entry.calendarData, { from, to, localDays: true, systemZone: systemZone(), resolveZoneOffset: intlOffset, calendarUrl: url, calendarName: metadata.displayName, calendarColor: metadata.calendarColor, circledCategories: categories, circledCalendars: circled, now, deadline: Math.min(deadline, wallDeadline) })
      if (now() >= wallDeadline) { reject('timeout'); break }
      if (!parsed.ok) {
        reject(['parse-budget-exceeded', 'timezone-cap-exceeded'].includes(parsed.error) ? parsed.error : 'calendar failure')
        continue
      }
      if (events.length + parsed.events.length > 500) { reject('calendar failure'); break }
      for (const event of parsed.events) {
        event.resource = href ? { calendarUrl: url, href, uid: event.id, etag: strong(entry.etag) ? entry.etag : '' } : null
        events.push(event)
      }
    }
    // Never pair the new ctag with incomplete results or an old snapshot.
    if (errors.length === before) {
      snapshots[url] = events
      tags[url] = tag
    }
    all.push(...events)
    } catch (e) {
      errors.push({ url, reason: ['parse-budget-exceeded', 'timezone-cap-exceeded'].includes(e.code) ? e.code : /^(?:http [45]\d\d|timeout|bad xml|response too large|transport failure)$/.test(e.message) ? e.message : 'calendar failure' })
      if (/^http (401|403)$/.test(e.message)) {
        // Revoke the disk copy first: the replacement may exceed CACHE_MAX or fail.
        try { fs.unlinkSync(dependencies?.cacheFile ?? cachePath()) } catch (_) { /* still attempt replacement */ }
        delete snapshots[url]
        delete tags[url]
        continue
      }
      if (Array.isArray(snapshots[url])) all.push(...snapshots[url])
      if (previous[url]) tags[url] = previous[url]
    }
  }
  try { if (credentials.username) writeCache({ key, tags, snapshots }, dependencies && dependencies.cacheFile) } catch (_) { /* cache is optional */ }
  const reasonCodes = { 'response-cap-exceeded': 'response-cap-exceeded', 'origin mismatch': 'origin-mismatch', 'timeout': 'timeout', 'bad xml': 'bad-xml', 'response too large': 'response-too-large', 'transport failure': 'transport-failure', 'parse-budget-exceeded': 'parse-budget-exceeded', 'timezone-cap-exceeded': 'timezone-cap-exceeded' }
  const code = errors.some(e => e.reason === 'origin mismatch') ? 'origin-mismatch' : errors.length ? (reasonCodes[errors[0].reason] || (/^http [45]\d\d$/.test(errors[0].reason) ? 'http-error' : 'calendar-failure')) : ''
  return { ok: true, events: all, errors, code, calendars: sources, zone, accountKey }
}
function stdinOptions() {
  const chunk = Buffer.alloc(8192), parts = []
  let size = 0
  while (size <= MAX) {
    const n = fs.readSync(0, chunk, 0, chunk.length)
    const end = chunk.subarray(0, n).indexOf(10)
    parts.push(Buffer.from(chunk.subarray(0, end < 0 ? n : end)))
    size += parts.at(-1).length
    if (!n || end >= 0) break
  }
  if (size > MAX) throw Error('Oversized options')
  return JSON.parse(Buffer.concat(parts).toString('utf8'))
}
if (require.main === module) {
  try {
    const stdin = process.argv[2] === '--stdin'
    const opts = stdin ? stdinOptions() : JSON.parse(process.argv[2] || '{}')
    if (!stdin && opts.action !== undefined) throw Error('Use stdin')
    if (Buffer.byteLength(process.argv[2] || '') > MAX) throw Error('Oversized options')
    const result = run(opts)
    process.stdout.write(JSON.stringify(result))
    if (!result.ok) process.exitCode = 1
  } catch (e) {
    // Never echo errors from curl, credential commands, or user-supplied values.
    process.stdout.write(JSON.stringify({ ok: false, code: e.code || 'configuration-failure', error: /Credentials file|Configure|Invalid CalDAV URL/.test(e.message) ? e.message : 'CalDAV sync failed', errors: [] }))
    process.exitCode = 1
  }
}
module.exports = { run, validUrl, safeHref, readCredentials, pinnedOrigin, request, readCache, writeCache, intlOffset, scavenge }

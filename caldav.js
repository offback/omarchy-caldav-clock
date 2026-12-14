// Pure, bounded DAV XML extraction and curl argument construction. No network access.
var MAX_XML_BYTES = 2 * 1024 * 1024
function decode(s) { return s.replace(/&#(x[0-9a-fA-F]+|\d+);|&(amp|lt|gt|quot|apos);/g, function (_, num, named) { if (num) { var n = num[0] === 'x' ? parseInt(num.slice(1), 16) : +num; return n > 0 && n <= 0x10ffff && !(n >= 0xd800 && n <= 0xdfff) ? String.fromCodePoint(n) : '' } return { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" }[named] }) }
function extract(xml, name) {
  var re = new RegExp('<(?:[A-Za-z_][\\w.-]*:)?' + name + '(?:\\s[^<>]*?)?\\s*>([\\s\\S]*?)<\\/(?:[A-Za-z_][\\w.-]*:)?' + name + '\\s*>', 'i')
  var m = re.exec(xml); return m ? decode(m[1].replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')).trim() : ''
}
function privileges(part) {
  var rights = { create: false, update: false, delete: false }
  var blocks = part.match(/<(?:[\w.-]+:)?propstat\b[^>]*>[\s\S]*?<\/(?:[\w.-]+:)?propstat\s*>/gi) || []
  for (var block of blocks) {
    if (!/^HTTP\/\S+\s+200\b/.test(extract(block, 'status'))) continue
    var set = /<(?:[\w.-]+:)?current-user-privilege-set(?:\s[^<>]*)?>([\s\S]*?)<\/(?:[\w.-]+:)?current-user-privilege-set\s*>/i.exec(block)
    if (!set || /<!/.test(set[1])) continue
    var grants = set[1].matchAll(/<(?:[\w.-]+:)?privilege\s*>\s*<(?:[\w.-]+:)?(all|write|bind|unbind|write-content)\s*\/?>/gi)
    for (var grant of grants) {
      var name = grant[1].toLowerCase(), write = name === 'all' || name === 'write'
      if (write || name === 'bind') rights.create = true
      if (write || name === 'unbind') rights.delete = true
      if (write || name === 'write-content') rights.update = true
    }
  }
  return rights
}
function parseMultistatus(xml) {
  if (typeof xml !== 'string' || xml.length > MAX_XML_BYTES || /<!DOCTYPE|<!ENTITY/i.test(xml)) return { ok: false, error: 'Invalid or oversized XML', entries: [] }
  if (/^\s*(?:<\?xml\s[^<>]*\?>\s*)?<(?:[\w.-]+:)?multistatus\b[^<>]*\/\s*>\s*$/i.test(xml)) return { ok: true, error: '', entries: [] }
  if (!/<(?:\w+:)?multistatus\b/i.test(xml) || !/<\/(?:\w+:)?multistatus\s*>/i.test(xml)) return { ok: false, error: 'Not a DAV multistatus', entries: [] }
  // Scan forward once: a missing closing response must not retry every opener.
  var entries = [], opener = /<(?:[\w.-]+:)?response\b[^>]*>/gi, closer = /<\/(?:[\w.-]+:)?response\s*>/gi, m, end
  while ((m = opener.exec(xml))) {
    closer.lastIndex = opener.lastIndex
    end = closer.exec(xml)
    if (!end) return { ok: false, error: 'Malformed DAV response', entries: [] }
    var start = opener.lastIndex, next = opener.exec(xml)
    if (next && next.index < end.index) return { ok: false, error: 'Malformed DAV response', entries: [] }
    var part = xml.slice(start, end.index), success = /<(?:[\w.-]+:)?status\s*>\s*HTTP\/\S+\s+2\d\d\b/i.test(part)
    opener.lastIndex = closer.lastIndex
    if (entries.length >= 500) return { ok: false, error: 'Response cap exceeded', entries: [] }
    if (/<(?:[\w.-]+:)?propstat\b/i.test(part) && !/<(?:[\w.-]+:)?propstat\b[\s\S]*?<(?:[\w.-]+:)?status\s*>\s*HTTP\/\S+\s+2\d\d\b/i.test(part)) continue
    if (!success && /<(?:[\w.-]+:)?status\s*>/i.test(part)) continue
    var href = extract(part, 'href'); if (!href) continue
    part = part.replace(/<(?:[\w.-]+:)?propstat\b[^>]*>[\s\S]*?<\/(?:[\w.-]+:)?propstat\s*>/gi, function (block) {
      return /^HTTP\/\S+\s+2\d\d\b/.test(extract(block, 'status')) ? block : ''
    })
    var color = extract(part, 'calendar-color')
    var componentSet = /<(?:[\w.-]+:)?supported-calendar-component-set\b/i.test(part)
    entries.push({ href: href, etag: extract(part, 'getetag'), ctag: extract(part, 'getctag'), displayName: extract(part, 'displayname').replace(/<[^>]*>/g, ''), calendarColor: /^#[0-9a-fA-F]{6}(?:[0-9a-fA-F]{2})?$/.test(color) ? color.slice(0, 7) : '', supportsEvents: !componentSet || /<(?:[\w.-]+:)?comp\b[^>]*\bname\s*=\s*["']VEVENT["']/i.test(part), calendarData: extract(part, 'calendar-data') })
    entries[entries.length - 1].rights = privileges(part)
  }
  return { ok: true, error: '', entries: entries }
}
function reportBody(from, to) {
  function stamp(s) { var d = new Date(s); if (!isFinite(d.getTime())) throw Error('Invalid report window'); return d.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z') }
  if (Date.parse(to) <= Date.parse(from) || Date.parse(to) - Date.parse(from) > 62 * 86400000) throw Error('Invalid report window')
  return '<?xml version="1.0" encoding="utf-8"?><c:calendar-query xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav"><d:prop><d:getetag/><c:calendar-data/></d:prop><c:filter><c:comp-filter name="VCALENDAR"><c:comp-filter name="VEVENT"><c:time-range start="' + stamp(from) + '" end="' + stamp(to) + '"/></c:comp-filter></c:comp-filter></c:filter></c:calendar-query>'
}
// Passed via stdin, or an exclusive 0600 file on legacy curl; never argv.
function curlConfig(username, password) {
  function quoted(v) {
    if (typeof v !== 'string' || !v || /[\r\n\x00-\x1f]/.test(v)) throw Error('Invalid credential')
    return '"' + v.replace(/\\/g, '\\\\').replace(/"/g, '\\"') + '"'
  }
  return 'user = ' + quoted(username + ':' + password) + '\n'
}
function validUrl(value) {
  if (typeof value !== 'string' || /[\x00-\x1f\x7f]/.test(value) || /[?#]/.test(value) || !/^https:\/\//i.test(value)) throw Error('Invalid CalDAV URL')
  var rawPath = value.slice(value.indexOf('/', 8))
  if (rawPath.startsWith('-') || rawPath.split('/').some(segment => /^(?:\.|%2e){2}$/i.test(segment) || /^(?:\.|%2e)$/i.test(segment))) throw Error('Invalid CalDAV URL')
  var u = new URL(value)
  if (u.protocol !== 'https:' || u.username || u.password || !u.hostname || u.search || u.hash) throw Error('Invalid CalDAV URL')
  return u.href
}
function curlArgs(url, configPath, bodyPath, method, outputPath, depth) {
  validUrl(url)
  if (![configPath === '-' ? null : configPath, bodyPath, outputPath].filter(Boolean).every(p => /^\/[\w%./~-]+$/.test(p))) throw Error('Unsafe temporary path')
  if (method !== 'REPORT' && method !== 'PROPFIND') throw Error('Invalid DAV method')
  var args = ['--fail', '--silent', '--show-error', '--anyauth', '--max-time', '15', '--config', configPath, '-X', method, '-H', 'Depth: ' + (depth === 0 ? '0' : '1'), '-H', 'Content-Type: application/xml; charset=utf-8']
  if (bodyPath) args.push('--data-binary', '@' + bodyPath)
  args.push('--output', outputPath || '-', '--write-out', '%{http_code}', url)
  return args
}
if (typeof module !== 'undefined') module.exports = { parseMultistatus: parseMultistatus, reportBody: reportBody, validUrl: validUrl, curlArgs: curlArgs, curlConfig: curlConfig }

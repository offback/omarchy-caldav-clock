# CalDAV provider design (offline core first)

HEY remains the default. The optional CalDAV provider runs as a separate worker and does not alter the HEY watch or its cache.

## Integration map

- Service.qml: add a parallel CalDAV provider with its own probe, cache and poll timer; preserve the existing HEY Process pool and watch stream without changing their commands. `sources` defaults to `["hey"]`; accept `["caldav"]` or `["hey","caldav"]`. Merge normalized events using `HeyModel.buildDateEventMap` after namespacing CalDAV keys by calendar URL + UID + recurrence instant. Bound response bytes and calendar count before parsing. Failed refreshes retain last good snapshot and expose provider-specific errors. Poll PROPFIND ctag/etag at `refreshIntervalMs` (15 minutes); REPORT only changed calendars. There is no websocket equivalent. Use explicit calendar URLs; do not trust Nextcloud's broken HTTP well-known redirect. Never interpolate response values into shell commands.
- manifest.json: add `sources` (array, default `["hey"]`), `caldavCalendarUrls` (explicit URL list), `caldavCircledCategories` (token list), `caldavCircledCalendars` (calendar URL allowlist), and `caldavDayUrlTemplate` (optional HTTPS URL with a date placeholder). Do not put credentials in shell.json or manifest settings. Validate origin/scheme for URLs.
- i18n/en.json: provider-specific missing credentials, unreachable server, invalid response, and stale data keys. Panel.qml status notice at lines 69-73 currently assumes `service.installed/authenticated` and `hey.notInstalled`/`hey.notSignedIn`; switch to provider status list only when CalDAV enabled. `openDayInHey` becomes provider-aware: HEY events still open HEY, CalDAV only opens a configured validated HTTPS day URL, otherwise no-op. Panel's `circleColorFor` at line 127 should accept validated hex `#RGB`/`#RRGGBB` from CalDAV in addition to the existing HEY palette. Text sinks remain PlainText/safeDisplayText, never RichText.
- Transport: invoke curl using a generated 0600 temporary config file (`--config`) containing Basic credentials and explicit URL, not `-u` in argv. The body lives in a separate 0600 temporary file and is sent with `--data-binary @...`. Use `--fail --silent --show-error --max-time 15`, `-X REPORT`, Depth: 1 and XML content type. A 0600 `~/.config/omarchy/omarchy-hey-clock/caldav.json` can contain username/password, or a `passwordCommand` can retrieve the secret; never log either or put the secret into shell.json. Reject unsafe commands/URLs and avoid shell-string interpolation. Prefer a fixed helper with argument arrays to execute passwordCommand rather than a shell command assembled from untrusted data. No new runtime dependency beyond curl. Do not log curl config content. Curl output/error sizes must be capped; clean temp files on all outcomes.

## Product decisions to confirm

Recommend both category tokens and calendar allowlist for `circled`, with opt-in matching and no circles by default. The offline parser accepts `circledCategories` and `circledCalendars`. Recommend merging providers only when explicitly selected; dedupe within a source by calendar URL + UID + original recurrence instant, not across HEY and CalDAV (HEY IDs have no proven shared identity). Recommend passwordCommand/keyring as first-choice credential UX, 0600 JSON as fallback; 1Password CLI is optional, not a dependency.

## Cost boundary

A bounded RFC5545 subset is feasible offline; full timezone definitions, BYSETPOS, BYWEEKNO, BYYEARDAY, complex BYDAY/BYMONTHDAY intersections, DST ambiguity policies, and arbitrarily large recurrence histories need a calendar engine/library. Unsupported recurrence parts must fail explicitly, not silently produce wrong dates.

## Timezones

The QML parser does not use Intl. Recurrences expand in civil time. The worker reads the host IANA zone from TZ or /etc/localtime and accepts optional `caldavZoneOffsets` in non-secret settings: TZID to milliseconds east of UTC, a date-keyed map, or `{ "transition": "YYYYMMDDTHHMMSS", "before": ms, "after": ms }`. Unknown TZIDs fall back to host-local time and carry `zoneUnresolved: true`; they are not guaranteed to show the right clock time. Custom VTIMEZONE rules and complex RRULE parts remain unsupported. No push transport is implemented; CalDAV polls every 15 minutes.

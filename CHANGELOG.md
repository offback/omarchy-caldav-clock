# Changelog

## 1.1.3 — 2026-12-15

- Scope snapshots to the configured account, revoke cached events on HTTP 401/403 and fetch collection metadata without enumerating members.
- Separate recurrence history from the output limit. Match UTC overrides and exclusions by instant, and show moved all-day events on their actual dates.
- Restore app-mode day clicks. Keep separate month snapshots for panels on different monitors, retry failed months on reopen, and only open the create form automatically for a known empty day.
- Keep valid events visible when a resource cannot be parsed. Treat unsafe event links as display-only. Bound the time spent waiting on calendar servers.
- Resolve event start and end zones independently. Preserve the first 500 entries of larger calendar reports and flag the result as incomplete.
- Accept UTF-8 BOMs during sync and let the editor open one-day DATE events that omit DTEND.
- Mark unresolved time zones in the grid, tooltips and day view. Ignore malformed circle preferences without changing which calendars sync.
- Quote server-provided calendar names and URLs in setup so control characters cannot create extra prompt lines.
- Setup preserves case in pasted day links, previews changes before saving and respects the configured ring colour.

## 1.1.2 — 2026-12-14

Setup asks what a date click does before it asks for anything else.

- The click mode is now its own question: `native` (the editor in the popup), `web`, or `none`. Before, the choice was buried in the web-link prompt, where only the literal word `native` selected the editor and anyone without a web calendar saw no way to reach it.
- Choosing `web` asks for `app` or `browser` and then for the day URL. Enter at the URL prompt keeps the configured link and changes only the mode; `-` still clears it and disables clicks.
- A pasted day URL at the first question is still accepted and means the web calendar in an app.
- `--links-only` help text names the three modes.

## 1.1.1 — 2026-12-14

Fixes found by an independent review of 1.1.0.

- Escape dismisses the clock popup again. Opening the day view had blocked every key in the panel; only a focused text field blocks keys now, and the day view itself keeps month shortcuts, settings writes and sync triggers inert.
- Setup no longer corrupts non-ASCII usernames or app passwords: the curl credential line is quoted and backslash-escaped the same way the worker does it, instead of being JSON-escaped.
- Setup reports a 3xx from discovery as a redirect with its target, rather than blaming the password. A symlinked `shell.json` is refused before any credentials are sent, and a failed settings write restores the previous credential file instead of leaving new secrets behind.
- Malformed or cross-origin event hrefs report `invalid-resource` instead of the misleading `transport`, with no request issued.
- A literal `%` in the plugin path can no longer latch the sync spinner and wedge refresh.
- Events carrying a UTF-8 BOM, a trailing blank line, or an e-mail alarm (`ACTION:EMAIL`, which legally has `ATTENDEE` and `DURATION` inside `VALARM`) are editable again instead of silently view-only.
- `weekStartDay`, `birthYear` and `lifeExpectancy` are declared in the manifest schema.
- Tests: the smoke harness honours the worker's exit status and no longer runs the mock through `env node` recursion; node suites use the system temp dir; new coverage for href classification, BOM/blank-line and e-mail alarms, the focus gate, credential quoting, redirect messaging, symlink refusal and credential rollback.

## 1.1.0 — 2026-12-14

Native day view and event editor in the clock popup.

- Left-click a date to see its events, start a new event, or select an event to edit it. Delete asks for confirmation first; right-click keeps the configured web day link.
- New `openAction` value `native`, which is now the default for new installs. Existing `app`, `browser` and `none` settings keep working, and an entry with no `openAction` takes the new default.
- The CalDAV worker accepts `load`, `create`, `update` and `delete` actions over stdin, next to the existing sync. Creation uses `If-None-Match: *`; edits and deletes re-read the resource and check its strong ETag before a conditional request. Unknown properties and existing alarms are preserved.
- Only calendars that report write privileges are offered for new events; missing privilege metadata is treated as read-only. Series, invitations, floating times, embedded `VTIMEZONE` definitions and other unrepresentable events stay view-only.
- Sync results now carry the system zone, per-calendar `rights` and, for each event, its `resource` (calendar URL, href, UID, ETag) so the editor can address it. Cached snapshots are keyed by zone.
- Fixed: a late-evening local event no longer jumps to the following day in the day view. Fixed: stale empty-day auto-add during sync, and query boundaries now pad the UTC window.
- `python3 setup.py` now defaults the click mode to `native` and accepts `native` at the URL prompt to keep an existing web link for right-click.
- Tests: an offscreen smoke harness (`tests/smoke/run.sh`) drives sync, a native create and the cache reset against a mock worker.
- Development: README lists the Node, Python and QML suites and warns to keep isolated `HOME`/`XDG`/`TMPDIR` paths outside the plugin folder.

## 1.0.1 — 2026-12-13

- Fixed calendar date clicks.
- Added provider-neutral web-link setup (`python3 setup.py --links-only`) that never touches credentials.
- Documented installation from the published GitHub repository.

## 1.0.0 — 2026-12-13

First CalDAV release. Replaces the HEY Calendar integration in omarchy-hey-clock with a CalDAV client: interactive setup, origin-pinned credentials in a private file, parallel PROPFIND/REPORT sync with a validated snapshot cache, offline iCalendar and recurrence expansion, ringed calendars and quiet dots in the popup, and click-through to a configured day URL.

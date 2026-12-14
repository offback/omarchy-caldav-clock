# Changelog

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

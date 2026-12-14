# Architecture

CalDAV is the sole event provider. `BarWidget.qml` displays the clock and opens `Panel.qml`; the shell creates one shared `Service.qml` across widgets. The service probes Node, computes the visible grid window, and invokes `caldav-transport.js` in a separate worker. A 15-minute timer polls; panel navigation changes the requested window. Failed refreshes keep the previous event map and expose a status notice.

The worker reads the private credential file at `~/.config/omarchy/omarchy-caldav-clock/caldav.json`. It validates the pinned HTTPS origin before requesting explicitly configured collections. `caldav.js` handles bounded DAV XML and PROPFIND/REPORT request formats. `ical.js` expands bounded recurrence data and returns normalized events; unsupported recurrence shapes fail rather than silently truncate. The worker reuses a validated snapshot in `~/.cache/omarchy-caldav-clock/` when ctags and window/settings match. There is no push transport.

`EventsModel.js` groups events by civil date, deduplicates occurrences, sorts circled/all-day/timed events, and sanitizes tooltip text. `Panel.qml` displays rings for allowlisted calendars or category-tagged events and dots for other event dates. Calendar colours must be valid hex; otherwise the theme accent is used. `caldavDayUrlTemplate` controls date click-through, independent of event URLs. The host timezone and server-provided VTIMEZONE data inform recurrence expansion; unknown TZIDs are flagged as unresolved.

Credentials never belong in `shell.json`. See [security review](security-review.md) for origin pinning, cache trust limits, parser boundaries and remaining threats.

## Native day view and editor

`openAction: native` (the default) routes a date click to `EventSession.qml`, which lives outside the popup's `Loader` so closing the popup does not discard a draft. `EventView.qml` renders the day list and the form; `Panel.qml` only dispatches the click and the right-click web link.

The same worker handles both directions. A sync request has no `action`; an edit request carries `action` (`load`, `create`, `update` or `delete`) and is passed over stdin only — never in argv, so drafts and identifiers stay out of the process list. `Service.qml` runs one worker at a time: a sync asked for while one is running is deferred (`_caldavPending`), and an edit asked for while one is running is refused rather than queued, so a snapshot write cannot race an edit's cache invalidation.

### Worker contract for an edit

- The request repeats `caldavCalendarUrls` from trusted settings; the worker refuses any `resource.calendarUrl` outside that list, and refuses a `calendarUrl` that disagrees with the resource.
- `uid` and `href` are re-checked against the configured collection, and every path segment is refused if it contains control characters, `%`, `/`, `\`, `?`, `#` or `;`.
- Rights come from a live PROPFIND on the collection. A calendar that does not advertise `create`/`update`/`delete` (or advertises nothing) is read-only; `load` is the only action allowed there.
- `delete` requires `confirmed: true`, which the UI sets only after its own confirmation step.
- `update` and `delete` GET the resource first, require a strong ETag on both sides, and then send `If-Match` with the fresh ETag. `create` sends `If-None-Match: *`. A GET/PUT window that a concurrent edit races is caught by the conditional request and reported as `conflict`.
- On success the worker deletes the snapshot file and returns `{ok: true, resetCache: true}`; the service then forces a full sync. On failure it returns `{ok: false, code, error}` and `EventSession` keeps the draft. `conflict`, `transport` and `weak-etag` also lock the form so a stale draft cannot be retried blindly; the UI offers no automatic retry.

`load` returns the draft, the fresh resource (with the current ETag) and `canUpdate`/`canDelete`, so the form only offers what the server actually allows. Sync results carry the system zone, per-calendar `rights` and, per event, `resource: {calendarUrl, href, uid, etag}`; an event without a resource is display-only.

### Draft and serialization

`event-editor.js` edits only the direct properties of one unambiguous `VEVENT` and keeps every other physical line, including folded extension properties and existing `VALARM` blocks. A file with `METHOD`, `ATTENDEE`, `ORGANIZER`, `RECURRENCE-ID`, `RRULE`/`RDATE`/`EXDATE`, `DURATION`, a cancelled status, duplicate properties, a mismatched `UID`, an over-long `SEQUENCE`, or `DTSTART`/`DTEND` disagreeing on zone or all-day-ness is refused as `unsupported` and left view-only. Updates reuse the event's original zone and increment `SEQUENCE`/`LAST-MODIFIED` when the file carries them.

A draft holds `title`, `location`, `description`, `allDay`, `start`, `end` and `zone`. Dates are `YYYY-MM-DD` or `YYYY-MM-DDTHH:mm[:ss]`; the UI converts its inclusive all-day end to the exclusive end the format requires. Ranges must be positive and at most 62 days. A local wall-clock time that a DST gap or fold makes ambiguous, or a zone that `Intl` cannot resolve, is refused rather than guessed. Titles are required; text fields reject control characters and per-field length caps (1024, or 32768 for a description).

Every UI string is plain text through `PlainText.qml`; no server-supplied value is interpreted as rich text or passed to a command.

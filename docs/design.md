# Architecture

CalDAV is the sole event provider. `BarWidget.qml` displays the clock and opens `Panel.qml`; the shell creates one shared `Service.qml` across widgets. The service probes Node, computes the visible grid window, and invokes `caldav-transport.js` in a separate worker. A 15-minute timer polls; panel navigation changes the requested window. Failed refreshes keep the previous event map and expose a status notice.

The worker reads the private credential file at `~/.config/omarchy/omarchy-caldav-clock/caldav.json`. It validates the pinned HTTPS origin before requesting explicitly configured collections. `caldav.js` handles bounded DAV XML and PROPFIND/REPORT request formats. `ical.js` expands bounded recurrence data and returns normalized events; unsupported recurrence shapes fail rather than silently truncate. The worker reuses a validated snapshot in `~/.cache/omarchy-caldav-clock/` when ctags and window/settings match. There is no push transport.

`EventsModel.js` groups events by civil date, deduplicates occurrences, sorts circled/all-day/timed events, and sanitizes tooltip text. `Panel.qml` displays rings for allowlisted calendars or category-tagged events and dots for other event dates. Calendar colours must be valid hex; otherwise the theme accent is used. `caldavDayUrlTemplate` controls date click-through, independent of event URLs. The host timezone and server-provided VTIMEZONE data inform recurrence expansion; unknown TZIDs are flagged as unresolved.

Credentials never belong in `shell.json`. See [security review](security-review.md) for origin pinning, cache trust limits, parser boundaries and remaining threats.

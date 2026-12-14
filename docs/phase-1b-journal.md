# Offline verification after 5fae833

Reviewed cc117ec delta and prior scratch fixture; left `.local-check/` unchanged. Reproduced late local UTC events moving to tomorrow, setup defaulting to app with a link, and stale empty-day auto-add during sync. Fixed local timed grouping, zone-keyed snapshots, padded UTC query boundaries, setup and loading/error guard. Red then green. Isolated `.verify-1b/` HOME/TMPDIR/runtime (untracked, exclude both scratch directories): 70 Node, 12 Python, qmlformat parse, 5 QtTest passes including setup/cleanup, offscreen Quickshell mock sync/create/reset passed. No tenant or deployed panel testing. Verify host theme, focus and sizing before release. Local journal only per no-push constraint.

# Phase 1B backend handoff — local journal

Based on cc117ec in feature/native-event-editor. Local only: the shared journal helper pushes, so this entry stays with the worktree. No UI or deployment changes. RED: five initial editor tests failed on the baseline. GREEN after implementation/review: 67 Node and 11 Python tests, qmlformat parse on all six QML files, offscreen PlainText.qml only. Synthetic worker subprocess with mock curl; no server testing. Isolate HOME, TMPDIR and XDG_RUNTIME_DIR inside the worktree for repeat tests (some older sync tests use the default snapshot path).

## Worker contract for UI

Run `node caldav-transport.js --stdin` once per request. Send one compact UTF-8 JSON line terminated by LF (2 MiB max), read stdout JSON even on nonzero exit. Never log payloads or put drafts, identifiers or credentials in argv. Always include `caldavCalendarUrls` from trusted shell settings, not the selected event. Omit action for existing sync (same from/to and options; legacy argv still works for sync). Serialize sync and edits to avoid racing snapshots.

Sync adds `zone` (system IANA), `calendars[]` with `calendarUrl,name,rights:{create,update,delete}`, and event `resource:{calendarUrl,href,uid,etag}` or null (display only). Keep resource through UI mapping. Use plain text for server strings. Offer only rights.create calendars for Add. Missing privilege metadata defaults to read-only.

- `action:load` + resource → `{ok:true,resource,draft,canUpdate,canDelete}`. Use returned fresh resource, not sync ETag. Unsupported events: retain sync details and offer web fallback.
- `action:create` + calendarUrl + draft. Generated UUID and conditional PUT. Timed creates stored UTC.
- `action:update` + loaded resource + full draft. No moves. Keep existing timed zone and seconds. Fresh GET, UID and strong ETag checks, conditional PUT. Untouched extension and alarm lines retained.
- `action:delete` + loaded resource + `confirmed:true` only after visible confirmation. Fresh GET and conditional DELETE.

Draft: string title (required), location and description (empty allowed), boolean allDay, start and exclusive end as YYYY-MM-DD or YYYY-MM-DDTHH:mm[:ss], zone as IANA or UTC (ignored for dates). For inclusive UI all-day end add one civil day before saving; do not derive from sync timestamps. Max 62 days. Reject DST gaps/folds. Series, invitations, embedded VTIMEZONE, floating times, missing DTEND, DURATION and ambiguous property layouts are not editable.

Mutation success `{ok:true,resetCache:true}`: clear in-memory week data and force sync with resetCache:true. On `{ok:false,code,error}`, timeout or malformed output keep draft and original validator. Show safe error; conflict requires explicit reload/merge, uncertain writes require refresh before retry. Never auto-retry. UI, draft retention, refresh wiring and click-mode defaults remain for next pass.

## Editor stage after e8a6e51

Untracked `.local-check/` contains isolated test caches and mock worker; unattended recursive cleanup was denied. Exclude from packaging and review for cleanup with Phil.

Phil requested local-only native editor; shared journal pushes so recorded here only. Added EventSession outside popup loader, EventView, day dispatch, stdin-only serialized service calls and cache reset, manifest/setup, English strings and README. Reject unrepresentable single-line text and malformed escapes at load. Sync end dates are inclusive for display; fresh iCalendar ends are exclusive. Conflict/unknown result retains draft and locks resubmission; copy and reopen manually.

Red first on routing, missing components, native setup, date summary and unsafe text. Green: 69 Node, 12 Python; qmlformat parsed plugin and test files. Offscreen qmltestrunner tests/tst_editor.qml exercised keyboard, clicks, leap date, mock create/load/update/conflict/delete. Separate isolated offscreen qs with copied Service/EventSession and synthetic stdin worker passed sync/create/reset refresh. No deployment, tenant, real account or full Omarchy panel test. Check keyboard routing, sizing and theme in host before release. Test HOME/TMPDIR/XDG paths isolated inside worktree; no shared journal, push or install.

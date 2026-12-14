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

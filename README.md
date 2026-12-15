# CalDAV Clock

An Omarchy clock whose popup speaks CalDAV—the standard behind Nextcloud, Radicale, Baikal, Fastmail, iCloud and any SabreDAV server—without storing credentials in shell settings.

![Calendar popup with rings on circled calendars and quiet dots on the rest](calendar.png)

![Calendar popup with the native event editor](preview.png)

## Features

Rings on chosen calendars, quiet dots for everything else, hover details with localized times, click-through to a configured day URL, month/year navigation, and theme/language awareness.

## Requirements

Omarchy with the shell plugin system, Node.js 18+ (`node`) and `curl` (install `nodejs` and `curl` if missing), and a CalDAV server.

## Install

```sh
omarchy plugin add https://github.com/offback/omarchy-caldav-clock --enable
```

Install from this repository URL, or install a local checkout with `omarchy plugin add /path/to/omarchy-caldav-clock --enable`. The widget lands in the center bar section; click the clock to confirm the calendar panel loads.

## Interactive setup

After installing and enabling the plugin, run `python3 setup.py` from this repository (or its installed plugin directory). Enter the full HTTPS CalDAV URL: a server root if it supports discovery, or the provider's DAV endpoint (including its path). The setup derives the origin for credential pinning; the account/app password is hidden and passed to curl on stdin, not on a command line. The utility discovers the principal, calendar home, and event calendars (trying Nextcloud's `/remote.php/dav/` only if the server root rejects PROPFIND with 405), then lets you choose which to sync and which to circle. It then asks what a date click should do: the native editor, a page in your web calendar, or nothing. It shows the changes and asks before writing. It updates only the plugin entry in `~/.config/omarchy/shell.json`, stores credentials separately in a mode-0600 file, and prints the shell restart command. Use an app password where your server supports one. Discovery requires a public HTTPS server accepted by the clock's origin policy; it does not follow cross-origin redirects. Python 3 is required for setup.

For manual setup or troubleshooting, follow the steps below.

## Native day view and editor

New installations use `native`. Left-click an empty date to start an event, or select a populated day to see events and Add. Choose a writable calendar for a new event. Select an event for fresh details; Save updates it in place. Delete requires confirmation. Right-click a date or choose Web for the configured day link. Existing explicit `app`, `browser` and `none` choices still apply.

Use YYYY-MM-DD and 24-hour times in the zone shown. New timed events use the system zone and are stored as UTC. Existing timed events use their stored zone. Skipped and repeated local times are rejected. For all-day events enter the **last included day**; the worker stores the following date as the exclusive end. Maximum duration: 62 days.

A `!` on a date means an event has an unknown time zone. Check the tooltip or day view before relying on the displayed time: the clock used the local zone for an unresolved value. An all-day event without an end date lasts one day. Saving it adds the exclusive end date.

The server must report write privileges. Updates and deletes also require a strong ETag. The worker reads the resource again and checks its version before a conditional request; creation uses `If-None-Match: *`. Existing alarms and unrelated properties are preserved. Series, invitations, floating times, embedded VTIMEZONE definitions and other unsupported layouts are view-only. Use your web calendar for these, moves or reminder changes.

Drafts stay in memory across popup closes, not shell restarts. On conflict, copy your changes, discard the draft, refresh and reopen to merge manually. If the outcome is unknown, check the server before entering the event again. Writes are never queued offline. Successful changes clear the snapshot and trigger a refresh.

## Where a date click goes

Setup asks this first, and `python3 setup.py --links-only` changes it later without running discovery or touching credentials. Run `omarchy restart shell` after saving.

1. Answer `native` to edit events in the popup, `web` to open a page in your web calendar, or `none` to disable clicks. Enter keeps the current settings. `native` is the default for new installs, and an existing web link stays available on right-click.
2. For `web`, choose `app` (Omarchy web app, requires a supported Chromium-based browser) or `browser` (default browser), then paste the day URL. Open a day in your web calendar, copy the HTTPS URL and replace the `YYYY-MM-DD` date with `{date}`. For example: `https://calendar.example.org/day?date={date}`. Use exactly one placeholder. Do not include passwords, tokens or private share links: this URL is stored in shell settings. If your CalDAV path contains `/remote.php/dav/`, setup offers a `nextcloud` shortcut (e.g. `https://cloud.example.org/index.php/apps/calendar/timeGridDay/{date}`); check it against your installation or paste your own template. No provider is selected automatically.
3. At the URL prompt, Enter keeps the configured link, and `-` clears it and disables clicks. Pasting a URL at the first question is still accepted and means the web calendar in an app.

## Quick start

1. Discover calendar collection URLs (not `.ics` event URLs). Replace `<host>` and `<user>`; curl prompts for the password. First ask the server root (or `https://<host>/.well-known/caldav`) for `current-user-principal`; then ask that principal for `calendar-home-set`. Use the returned hrefs as the next URL (prepend `https://<host>` to a path-only href):

   ```sh
   curl -sS --fail --anyauth --user '<user>' -X PROPFIND -H 'Depth: 0' -H 'Content-Type: application/xml' --data '<d:propfind xmlns:d="DAV:"><d:prop><d:current-user-principal/></d:prop></d:propfind>' 'https://<host>/' | grep -o '<[^>]*href[^>]*>[^<]*</[^>]*href>'
   curl -sS --fail --anyauth --user '<user>' -X PROPFIND -H 'Depth: 0' -H 'Content-Type: application/xml' --data '<d:propfind xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav"><d:prop><c:calendar-home-set/></d:prop></d:propfind>' 'https://<host>/<principal-path>' | grep -o '<[^>]*href[^>]*>[^<]*</[^>]*href>'
   curl -sS --fail --anyauth --user '<user>' -X PROPFIND -H 'Depth: 1' -H 'Content-Type: application/xml' --data '<d:propfind xmlns:d="DAV:"><d:prop><d:resourcetype/></d:prop></d:propfind>' 'https://<host>/<calendar-home-path>' | grep -o '<[^>]*href[^>]*>[^<]*</[^>]*href>'
   ```

   Replace `<principal-path>` and `<calendar-home-path>` with the returned paths without their initial `/`; if an href is already absolute, use it as the full URL instead. Inspect the response without `grep` if needed to distinguish calendar collections (`<calendar/>` in `resourcetype`) from the home and other children; XML prefixes and escaped hrefs vary. `jq` can help parse a transformed response but is not required. Nextcloud's `/.well-known/caldav` may 301 to an `http://` URL: use `-L` only knowingly, or start at `https://<host>/remote.php/dav/` instead.

   Common starting points — trust the discovery output over this table (paths vary by version):

   | Server | Starting point | Auth note |
   | --- | --- | --- |
   | Nextcloud / ownCloud | `https://<host>/remote.php/dav/calendars/<user>/` | Often app password |
   | SabreDAV (Baikal etc.) | `https://<host>/dav.php/calendars/<user>/` (or `/remote.php/dav/`) | Server-specific |
   | Radicale | `https://<host>/<user>/` | Server-specific |
   | Fastmail | `https://caldav.fastmail.com/dav/calendars/user/<email>/` | App password |
   | iCloud | `https://caldav.icloud.com/` | App-specific password; DSID in hrefs |

   The configuration below is one fully worked Nextcloud example; substitute your own discovered collection URLs and origin for another server. A Nextcloud collection URL looks like `https://cloud.example.com/remote.php/dav/calendars/<user>/<calendar>/`.

2. After installation, edit the clock entry in `~/.config/omarchy/shell.json` under `bar.layout.center` (preserve other entries and sections). The shell's plugin installer supplies the `id`; merge these fields into that existing entry:

   ```json
   {
     "id": "offback.caldav-clock",
     "caldavCalendarUrls": ["https://cloud.example.com/remote.php/dav/calendars/<user>/<calendar>/"],
     "caldavCircledCalendars": ["https://cloud.example.com/remote.php/dav/calendars/<user>/<calendar>/"],
     "circleColor": "calendar"
   }
   ```

3. Create the credential file with your real origin, username, and app password. Create it with a private editor to avoid recording a password in shell history; this placeholder command illustrates the format:

   ```sh
   install -d -m 700 "$HOME/.config/omarchy/omarchy-caldav-clock"
   printf '%s\n' '{"origin":"https://cloud.example.com","username":"you@example.com","password":"<app-password>"}' > "$HOME/.config/omarchy/omarchy-caldav-clock/caldav.json"
   chmod 600 "$HOME/.config/omarchy/omarchy-caldav-clock/caldav.json"
   ```

4. `omarchy restart shell`, then open the clock panel.

## Configuration reference

Settings are fields on the `id: "offback.caldav-clock"` entry in `~/.config/omarchy/shell.json` under `bar.layout` (normally `center`).

| Setting | Type | Default | Meaning |
| --- | --- | --- | --- |
| `circleStyle` | `handdrawn` / `ring` | `handdrawn` | Hand-drawn loop or geometric ring. |
| `circleColor` | `accent` / `calendar` | `accent` | Theme accent or calendar colour with accent fallback. |
| `openAction` | `native` / `app` / `browser` / `none` | `native` | Edit locally, open a web app/browser, or disable clicks. |
| `weekStartDay` | weekday name or `null` | `null` | Week start; null follows locale. |
| `birthYear` | integer | `0` | Optional life-progress display. |
| `lifeExpectancy` | integer | `0` | Optional life-progress span. |
| `caldavCalendarUrls` | HTTPS URL array | `[]` | Calendar collection URLs to sync. |
| `caldavCircledCalendars` | HTTPS URL array | `[]` | Collections whose events get rings. |
| `caldavCircledCategories` | string array | `[]` | iCalendar categories whose events get rings. |
| `caldavDayUrlTemplate` | HTTPS URL string | `""` | Click target containing `{date}`. Blank disables web links; the native editor stays available. |

### Credential file

`~/.config/omarchy/omarchy-caldav-clock/caldav.json` must be mode `0600` in a private directory. Supply `origin`, `username`, and either `password` or `passwordCommand`, e.g. `{"origin":"https://cloud.example.com","username":"you@example.com","passwordCommand":["/usr/bin/secret-tool","lookup","service","caldav"]}`. The command needs a trusted absolute executable; its stdout supplies the secret, never argv. Mandatory HTTPS `origin` pinning prevents an accidental foreign collection URL from receiving credentials. One account/origin is supported per instance. Never store passwords in settings.

## What gets circled

Importance is a per-calendar allowlist: `caldavCircledCalendars` rings selected calendars; everything else gets a quiet dot. `caldavCircledCategories` additionally rings tagged events. `circleColor: "calendar"` uses the calendar colour, falling back to the theme accent.

## How sync works

The shell polls every 15 minutes; unchanged ctags short-circuit event downloads. A bounded snapshot is stored at `~/.cache/omarchy-caldav-clock/caldav-snapshots.json`. Snapshots are scoped to the configured origin and username. Each active month has its own in-memory snapshot. Reopen a failed month to retry immediately. A transient failure may leave old events visible. If an event cannot be parsed, the clock keeps other events and reports the first affected filename when available. Events with unsafe resource URLs are display-only. A REPORT with more than 500 entries shows events from the first 500 and an incomplete-sync warning. The clock retries rather than treating a partial result as current. HTTP 401 or 403 discards the affected calendar’s snapshot. The validated cache is only a freshness hint. Servers without the optional Apple-namespaced `calendar-color` use the theme accent; without optional `getctag`, every refresh performs a REPORT. Curl negotiates Basic or Digest authentication from the same `user =` config, so Digest needs no extra plugin setting. There is no push support on any server.

## Security

- Credentials never enter shell settings or process argv; curl config normally arrives on stdin (legacy curl may need a private temporary file).
- HTTPS origin pinning rejects mismatched and private/internal destinations.
- Cache schema, event bounds, windows and URLs are validated; protect its directory from other writers.
- Parser input and output are bounded; event titles are neutralized for display.
- See [security review](docs/security-review.md) for limitations.

## Troubleshooting

- Missing `node`: install Node.js 18+ and restart the shell.
- `credential-missing`: create `~/.config/omarchy/omarchy-caldav-clock/caldav.json` (0600) with `origin`, `username`, and `password` or `passwordCommand`.
- `credential-unreadable`: make the credential file readable by your user and valid JSON; `credential-mode`: use a 0600 regular file (maximum 8192 bytes).
- Missing or mismatched `origin`: use the exact HTTPS origin of every calendar URL, without a path or trailing slash.
- Empty panel: verify collection URLs, app password, DAV paths and event windows; empty URL lists show nothing.
- “Sync paused”: check connectivity, credentials and origin; previous events remain visible.
- Settings hot-reload; editing `Service.qml` needs `omarchy restart shell`.

## Credits and provenance

Based on omarchy-hey-clock by IronsideXXVI (https://github.com/IronsideXXVI/omarchy-hey-clock), MIT licensed. This fork removes the HEY Calendar integration and replaces it with a CalDAV client.

The manifest retains `omarchy.clonedFrom: omarchy.clock`. See [LICENSE](LICENSE).

## Development

`BarWidget.qml` draws the bar clock; `Panel.qml` renders the popup and dispatches date clicks; `Service.qml` polls and serializes worker requests; `EventSession.qml` and `EventView.qml` hold the day view and editor; `EventsModel.js` groups events; `caldav-transport.js` manages transport/cache/credentials and conditional writes; `event-editor.js` validates and serializes single events; `caldav.js` parses DAV; `ical.js` parses events. See [design](docs/design.md).

```sh
node --test tests/*.test.js
/usr/bin/python3 -m unittest discover -s tests -p 'test_*.py'
QT_QPA_PLATFORM=offscreen /usr/lib/qt6/bin/qmltestrunner -input tests/tst_editor.qml
tests/smoke/run.sh
omarchy plugin validate .
omarchy agent look plugin .
```

Run the suites with `HOME`, `XDG_RUNTIME_DIR`, `XDG_CACHE_HOME` and `TMPDIR` pointing outside this folder; test code writes snapshots and caches, and stray scratch that contains a symlink makes `omarchy plugin validate` fail. `tests/smoke/run.sh` drives multi-panel sync, failed-month retry, a native create, cache reset and partial-sync reporting against a mock worker in a temp config directory, and prints `smoke: passed`. `tests/real-write-check.py` exercises the write path against a real server; it needs a writable and a read-only collection and `--yes`, because it creates and deletes a live event.

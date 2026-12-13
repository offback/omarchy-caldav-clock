# CalDAV Clock

An Omarchy clock whose calendar popup shows your CalDAV calendars, including Nextcloud and Radicale, without storing credentials in shell settings.

![Calendar popup preview](preview.png)

## Features

Rings on chosen calendars, quiet dots for everything else, hover details with localized times, click-through to a configured day URL, month/year navigation, and theme/language awareness.

## Requirements

Omarchy with the shell plugin system, Node.js 18+ (`node`) and `curl` (both ship with Omarchy), and a CalDAV server. The discovery example also uses `jq`.

## Install

```sh
omarchy plugin add https://github.com/offback/omarchy-caldav-clock --enable
```

This is the intended repository URL once published; for now install your local checkout. The widget lands in the center bar section; click the clock to confirm the calendar panel loads.

## Quick start

1. Discover calendar collection URLs. Replace `<host>` and `<user>`; enter your app password when curl prompts. Nextcloud uses this path; for Radicale substitute its collection home. Copy calendar collection URLs (not individual `.ics` files). The `jq` expression extracts hrefs from a simple DAV XML response; inspect the XML directly if your server uses prefixed tags or escaped hrefs.

   ```sh
   curl --fail --silent --show-error --user '<user>' -X PROPFIND -H 'Depth: 1' -H 'Content-Type: application/xml' --data '<d:propfind xmlns:d="DAV:"><d:prop><d:resourcetype/></d:prop></d:propfind>' 'https://<host>/remote.php/dav/calendars/<user>/' | jq -R -s '[match("<([[:alnum:]_]+:)?href[^>]*>([^<]+)</([[:alnum:]_]+:)?href>"; "g").captures[1].string | if startswith("/") then "https://<host>" + . else . end]'
   ```

   A collection URL looks like `https://cloud.example.com/remote.php/dav/calendars/<user>/<calendar>/`.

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
| `openAction` | `app` / `browser` / `none` | `app` | Open configured day URL in a web app/browser or disable. |
| `weekStartDay` | weekday name or `null` | `null` | Week start; null follows locale. |
| `birthYear` | integer | `0` | Optional life-progress display. |
| `lifeExpectancy` | integer | `0` | Optional life-progress span. |
| `caldavCalendarUrls` | HTTPS URL array | `[]` | Calendar collection URLs to sync. |
| `caldavCircledCalendars` | HTTPS URL array | `[]` | Collections whose events get rings. |
| `caldavCircledCategories` | string array | `[]` | iCalendar categories whose events get rings. |
| `caldavDayUrlTemplate` | HTTPS URL string | `""` | Click target containing `{date}`; blank disables click-through. |

### Credential file

`~/.config/omarchy/omarchy-caldav-clock/caldav.json` must be mode `0600` in a private directory. Supply `origin`, `username`, and either `password` or `passwordCommand`, e.g. `{"origin":"https://cloud.example.com","username":"you@example.com","passwordCommand":["/usr/bin/secret-tool","lookup","service","caldav"]}`. The command needs a trusted absolute executable; its stdout supplies the secret, never argv. Mandatory HTTPS `origin` pinning prevents an accidental foreign collection URL from receiving credentials. One account/origin is supported per instance. Never store passwords in settings.

## What gets circled

Importance is a per-calendar allowlist: `caldavCircledCalendars` rings selected calendars; everything else gets a quiet dot. `caldavCircledCategories` additionally rings tagged events. `circleColor: "calendar"` uses the calendar colour, falling back to the theme accent.

## How sync works

The shell polls every 15 minutes; unchanged ctags short-circuit event downloads. A bounded snapshot is stored at `~/.cache/omarchy-caldav-clock/caldav-snapshots.json`. On refresh failure the previous events remain visible and a sync-paused notice appears. The validated cache is only a freshness hint. There is no websocket push.

## Security

- Credentials never enter shell settings or process argv; curl config normally arrives on stdin (legacy curl may need a private temporary file).
- HTTPS origin pinning rejects mismatched and private/internal destinations.
- Cache schema, event bounds, windows and URLs are validated; protect its directory from other writers.
- Parser input and output are bounded; event titles are neutralized for display.
- See [security review](docs/security-review.md) for limitations.

## Troubleshooting

- Missing `node`: install Node.js 18+ and restart the shell.
- Missing or mismatched `origin`: use the exact HTTPS origin of every calendar URL, without a path or trailing slash.
- Empty panel: verify collection URLs, app password, DAV paths and event windows; empty URL lists show nothing.
- “Sync paused”: check connectivity, credentials and origin; previous events remain visible.
- Settings hot-reload; editing `Service.qml` needs `omarchy restart shell`.

## Credits and provenance

Based on omarchy-hey-clock by IronsideXXVI (https://github.com/IronsideXXVI/omarchy-hey-clock), MIT licensed. This fork removes the HEY Calendar integration and replaces it with a CalDAV client.

The manifest retains `omarchy.clonedFrom: omarchy.clock`. See [LICENSE](LICENSE).

## Development

`BarWidget.qml` draws the bar clock; `Panel.qml` renders the popup; `Service.qml` polls; `EventsModel.js` groups events; `caldav-transport.js` manages transport/cache/credentials; `caldav.js` parses DAV; `ical.js` parses events. See [design](docs/design.md).

```sh
node --test tests/*.test.js
omarchy plugin validate .
omarchy agent look plugin .
```

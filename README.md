# Omarchy HEY Clock (`ironsidexxvi.hey-clock`)

An Omarchy shell plugin (`clonedFrom: omarchy.clock`) that circles dates on Omarchy's menu-bar clock calendar whenever you have an event **Circled** (`highlighted: true`) on your HEY Calendar, and marks regular event days with subtle dots and hover previews.

![Omarchy HEY Clock preview](preview.png)

## Features

- **Drop-in replacement for `omarchy.clock`**: Keeps every built-in Omarchy clock feature (bar format cycling, timezone picker, week-start toggle, ISO week numbers, year progress, Memento Mori, keyboard navigation, and `omarchy.clock` IPC shortcuts). Disabling this plugin cleanly restores the built-in clock.
- **Crossed-`X` circle for Circled events**: Draws a crisp round circle with symmetric crossed `X` tips at the top (or a plain geometric ring) around any date with a Circled HEY event.
- **Subtle dot for regular events**: Marks days with non-circled HEY events using a quiet dot beneath the date numeral so regular events never compete with circled dates.
- **Live sync via `hey watch`**: Automatically updates indicators when events change in HEY, with a shared per-shell service, week-level caching across monitors, and background revalidation for async external calendar subscriptions.
- **Hover details & quick open**: Hover any day with events to see localized start times and titles (with Circled events listed first and marked with `◎`); click any date to open that day in HEY Calendar.
- **Theme & language aware**: Follows your Omarchy theme accent and language live.

## Requirements

- [HEY CLI](https://hey.com) (`hey`) installed and signed in (`hey auth login`). If `hey` is not installed or signed out, the plugin falls back gracefully to the normal Omarchy clock.

## Install

```bash
omarchy plugin add https://github.com/IronsideXXVI/omarchy-hey-clock --enable
```

## Remove

```bash
omarchy plugin remove ironsidexxvi.hey-clock
```

Or disable it without removing it:

```bash
omarchy plugin disable ironsidexxvi.hey-clock
```

Disabling or removing the plugin automatically restores Omarchy's built-in `omarchy.clock` to its original slot in the bar.

## Settings

Configured in `~/.config/omarchy/shell.json` under the `ironsidexxvi.hey-clock` entry (or via Omarchy bar settings):

| Key | Options | Default | Description |
| --- | --- | --- | --- |
| `circleStyle` | `"handdrawn"`, `"ring"` | `"handdrawn"` | Hand-drawn pen loop or crisp geometric ring |
| `circleColor` | `"accent"`, `"hey-red"`, `"calendar"` | `"accent"` | Omarchy theme accent, HEY marker red, or event's HEY calendar color |
| `openAction` | `"app"`, `"browser"`, `"none"` | `"app"` | What happens when clicking any date |
| `liveUpdates` | `true`, `false` | `true` | Stay subscribed to HEY calendar changes via `hey watch` |
| `sources` | `["hey"]`, `["caldav"]`, or both | `["hey"]` | Enabled calendar providers |
| `caldavCalendarUrls` | HTTPS calendar collection URLs | `[]` | Explicit CalDAV collections; no discovery redirects |
| `caldavCircledCategories` | iCalendar category strings | `[]` | Mark matching events as circled |
| `caldavCircledCalendars` | Calendar collection URLs | `[]` | Circle every event in these calendars |
| `caldavDayUrlTemplate` | HTTPS URL containing `{date}` | `""` | Optional date click target when HEY is disabled |

CalDAV requires Node.js 18 or newer and curl. Put credentials **only** in `~/.config/omarchy/omarchy-hey-clock/caldav.json`, mode `0600` (and keep its directory private). The `origin` field is mandatory: existing installations must add this exact line inside the JSON object for the deployed Nextcloud host:

    "origin":"https://cloud.example.com",

For example: `{"origin":"https://cloud.example.com","username":"user","password":"app-password"}`. All calendar URLs must use that same HTTPS host and effective port; a missing origin disables network sync, and private/internal origins are refused. Alternatively use `"passwordCommand":["/usr/bin/secret-tool","lookup","service","caldav"]` in place of `password`; the executable must be an absolute executable path outside temporary directories. Helper arguments are visible in `ps`, so the secret belongs on stdout, never in argv. Do not put credentials in shell settings. The worker pipes the curl credential config through stdin (`-K -`), never argv or a temporary file on supported curl. It writes only the non-secret request body to an exclusive 0600 file in a private 0700 `hey-clock-dav-*` directory under `$XDG_RUNTIME_DIR` (or `os.tmpdir()` if unset), removes it after the request, and scavenges owned directories older than ten minutes on startup. If curl rejects stdin config, the worker warns and uses a private 0600 temporary config file for the rest of that worker process; upgrade curl to avoid this fallback. Polling runs every 15 minutes; unchanged ctags reuse a bounded 0600 snapshot at `~/.cache/omarchy-hey-clock/caldav-snapshots.json` for the same window and settings. The cache is a freshness hint, not a trusted store: its entire schema, event bounds, window, and pinned-origin URLs are validated before reuse; invalid caches cause a refetch. A local writer able to forge a fully valid snapshot and matching ctag can still influence an unchanged collection, so protect the cache directory from other writers. Events remain visible if a refresh fails.

## Keyboard Shortcuts (Calendar Open)

All standard `omarchy.clock` shortcuts apply (`Left`/`Right` or `[`/`]` for months, `Up`/`Down` or `{`/`}` for years, `t`/`Enter` for today, `w` for week start), plus:

- `r`: Force-refresh HEY Calendar circles.

## Development

Quickshell may log "Local plugin changed" without re-evaluating an edited `Service.qml`. Run `omarchy restart shell` after changing it before diagnosing the running plugin.

## Tests

```bash
node --test tests/hey-model.test.js
omarchy plugin validate .
```

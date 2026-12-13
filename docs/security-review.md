# CalDAV Clock security review

The shell starts a separate Node worker for CalDAV transport and parsing. This document describes current protections and residual risks; it is not an audit of the server, DNS, external launcher, or installed shell components.

| Area | Current protection | Remaining limitation |
| --- | --- | --- |
| Credential scope | `caldav-transport.js` requires a pinned HTTPS `origin` from the private 0600 credential file and checks every configured collection before contacting it. Private literals and local names are refused. | DNS rebinding or a public hostname resolving to an internal address is not prevented by a DNS lookup. One origin/account per instance. |
| Helper execution | `passwordCommand` uses an argv array and an executable absolute path outside temporary locations; stdout provides the secret. | A credential-file writer can still choose an executable. Helper arguments are visible in process listings. |
| Temporary files | Curl normally reads config from stdin. The request body uses an exclusive 0600 file in a private 0700 runtime directory; stale owned `caldav-clock-dav-*` directories are scavenged after ten minutes. | Legacy curl's explicitly warned fallback writes a private credential config until cleanup; abrupt termination may leave it until the next worker starts. |
| Calendar parser | `ical.js` caps input, events, recurrence, timezone observances and parsing work. `caldav.js` bounds DAV responses and rejects entities and unclosed/nested response openers. | The regex-based DAV extractor is not a complete namespace/structure-validating XML parser. A pathological native call is not terminated by a QML-side deadline. |
| Cache | `caldav-transport.js` validates snapshot schema, event fields/counts, time window and pinned-origin URLs before ctag reuse. `EventsModel.js` uses prototype-safe date maps. | A local writer who can forge a fully valid snapshot and matching ctag can influence displayed events; a ctag is a freshness hint, not authentication. Protect the cache directory. |
| Display and click-through | `EventsModel.js` neutralizes tooltip text; `Panel.qml` checks calendar colour syntax, validates the date key and builds an HTTPS day URL from configured settings. No event title becomes a command argument. | A settings writer can select the destination of `caldavDayUrlTemplate`; its origin is not pinned to the credential origin. The external launcher and shell components are outside this review. |
| Process trust | Shell and worker use argument arrays, without shell interpolation of event data or secrets in process argv. Curl does not follow redirects. | PATH can substitute `node` or `curl`; replacing the plugin's JS gives the same-user attacker code execution. Review and pin deployed commits. |

Regression coverage includes private-address refusal (the security tests use loopback and private addresses exclusively as rejected inputs), ctag/cache validation, malformed DAV and ICS limits, and transport cleanup. Run `node --test tests/*.test.js` after changes.

## CalDAV interoperability

`caldav.js:27-28` treats absent `supported-calendar-component-set` as VEVENT-capable; an explicit set without VEVENT is skipped. `caldav-transport.js:231-235` retries a missing self entry with PROPFIND Depth: 0, then proceeds without metadata if still absent. `caldav-transport.js:236-239` uses optional `getctag` only when present: without it each refresh performs REPORT. Apple-namespaced `calendar-color` is optional (`caldav.js:26-28`); absent colour falls back to accent in the panel. `caldav.js:57` sets curl `--anyauth` with the same `user =` config (`caldav.js:38-43`), allowing Basic or Digest negotiation. No push is implemented (`Service.qml` polls).

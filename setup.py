#!/usr/bin/env python3
"""Interactive CalDAV discovery and private clock configuration."""
import argparse
import getpass
import json
import os
from pathlib import Path
import re
import subprocess
import tempfile
import xml.etree.ElementTree as ET
from urllib.parse import urljoin, urlsplit

DAV = '{DAV:}'
CAL = '{urn:ietf:params:xml:ns:caldav}'
PLUGIN = 'offback.caldav-clock'


class DiscoveryHttpError(ValueError):
    def __init__(self, status, location=''):
        self.status = status
        self.location = location
        if 300 <= status < 400:
            # %{redirect_url} is server-supplied; keep only printable URL bytes.
            shown = re.sub(r'[^\x21-\x7e]', '', location)[:2048]
            hint = ' The server redirects' + (' to ' + shown if shown else '') + '; enter that HTTPS endpoint directly.'
            super().__init__(f'CalDAV discovery failed (HTTP {status}).{hint}')
        else:
            super().__init__(f'CalDAV discovery failed (HTTP {status}). Check URL, username and app password.')
PRINCIPAL = '<d:propfind xmlns:d="DAV:"><d:prop><d:current-user-principal/></d:prop></d:propfind>'
HOME = '<d:propfind xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav"><d:prop><c:calendar-home-set/></d:prop></d:propfind>'
LIST = '<d:propfind xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav"><d:prop><d:displayname/><d:resourcetype/><c:supported-calendar-component-set/></d:prop></d:propfind>'


def safe_url(origin, href):
    if not isinstance(href, str) or re.search(r'[\x00-\x1f\x7f?#]', href) or any(re.fullmatch(r'(?:\.|%2e){1,2}', segment, re.I) for segment in href.split('/')):
        raise ValueError('Unsafe DAV href')
    url = urljoin(origin + '/', href)
    parsed, base = urlsplit(url), urlsplit(origin)
    if parsed.scheme != 'https' or parsed.netloc != base.netloc or parsed.username or parsed.password or parsed.query or parsed.fragment:
        raise ValueError('DAV href leaves the configured HTTPS origin')
    return url


def properties(xml):
    if len(xml) > 2 * 1024 * 1024 or re.search(r'<!DOCTYPE|<!ENTITY', xml, re.I):
        raise ValueError('Unsafe or oversized DAV response')
    root = ET.fromstring(xml)
    if root.tag != DAV + 'multistatus':
        raise ValueError('Expected DAV multistatus response')
    for response in root.findall(DAV + 'response'):
        href = response.findtext(DAV + 'href')
        for stat in response.findall(DAV + 'propstat'):
            if (stat.findtext(DAV + 'status') or '').startswith('HTTP/1.1 200') or (stat.findtext(DAV + 'status') or '').startswith('HTTP/2 200'):
                prop = stat.find(DAV + 'prop')
                if href and prop is not None:
                    yield href, prop


def discover(origin, fetch, endpoint=None):
    url = safe_url(origin, endpoint or '/')
    def next_href(current, body, tag):
        for _, prop in properties(fetch(current, 0, body)):
            href = prop.findtext(tag + '/' + DAV + 'href')
            if href:
                return safe_url(origin, href)
        raise ValueError('Server did not return ' + tag.rsplit('}', 1)[-1])
    try:
        principal = next_href(url, PRINCIPAL, DAV + 'current-user-principal')
    except DiscoveryHttpError as error:
        if error.status != 405 or url != origin + '/':
            raise
        # Only a rejected web root gets the Nextcloud-specific fallback.
        principal = next_href(safe_url(origin, '/remote.php/dav/'), PRINCIPAL, DAV + 'current-user-principal')
    home = next_href(principal, HOME, CAL + 'calendar-home-set')
    calendars = []
    for href, prop in properties(fetch(home, 1, LIST)):
        address = safe_url(origin, href)
        kind = prop.find(DAV + 'resourcetype')
        if kind is None or kind.find(CAL + 'calendar') is None:
            continue
        supported = prop.find(CAL + 'supported-calendar-component-set')
        if supported is not None and not any(c.get('name') == 'VEVENT' for c in supported.findall(CAL + 'comp')):
            continue
        calendars.append((prop.findtext(DAV + 'displayname') or address, address))
    return list(dict((address, (name, address)) for name, address in calendars).values())


def curl_fetch(origin, username, password):
    if not username or not password or re.search('[\x00-\x1f]', username + password):
        raise ValueError('Invalid credentials')
    # --config - takes the secret on stdin, never in argv or shell history.
    # Quote and backslash-escape only, as caldav.js curlConfig() does; json.dumps()
    # would emit \uXXXX for non-ASCII, which curl's config parser does not decode.
    secret = (username + ':' + password).replace('\\', '\\\\').replace('"', '\\"')
    config = 'user = "' + secret + '"\n'
    def fetch(url, depth, body):
        safe_url(origin, url)
        with tempfile.TemporaryDirectory(prefix='caldav-setup-') as directory:
            output = Path(directory) / 'response'
            result = subprocess.run(['curl', '--silent', '--show-error', '--anyauth', '--max-time', '15', '--max-filesize', '2097152', '--config', '-', '-X', 'PROPFIND', '-H', 'Depth: ' + str(depth), '-H', 'Content-Type: application/xml', '--data-binary', body, '--output', str(output), '--write-out', '%{http_code} %{redirect_url}', url], input=config, text=True, capture_output=True, timeout=18)
            status, _, location = result.stdout.strip().partition(' ')
            if result.returncode or status != '207':
                if result.returncode == 0 and re.fullmatch(r'\d{3}', status):
                    raise DiscoveryHttpError(int(status), location.strip())
                raise ValueError('CalDAV discovery failed (HTTP ' + status[:3] + ', curl exit ' + str(result.returncode) + '). Check URL, username and app password.')
            if output.stat().st_size > 2 * 1024 * 1024:
                raise ValueError('DAV response too large')
            return output.read_text()
    return fetch


def private_json(path, data):
    path.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    if path.parent.stat().st_mode & 0o077:
        raise ValueError('Credential directory must be private (0700)')
    if path.is_symlink() or (path.exists() and not path.is_file()):
        raise ValueError('Refusing non-regular configuration target')
    fd, temp = tempfile.mkstemp(prefix='.caldav-setup-', dir=path.parent)
    try:
        with os.fdopen(fd, 'w') as handle:
            json.dump(data, handle, indent=2)
            handle.write('\n')
        os.replace(temp, path)
    finally:
        if os.path.exists(temp):
            os.unlink(temp)


def choose_link(urls):
    print('Optional: open any date in a web calendar. Use its HTTPS day URL, not a DAV collection.')
    base, marker, _ = (urls[0] if urls else '').partition('/remote.php/dav/')
    if marker:
        suggestion = base + '/index.php/apps/calendar/timeGridDay/{date}'
        print('For Nextcloud Calendar, type nextcloud to use: ' + suggestion)
    link = input('Day URL with {date} (Enter keeps settings, native keeps link for right-click, - disables): ').strip()
    if link.lower() == 'native':
        return {'openAction': 'native'}
    if marker and link.lower() == 'nextcloud':
        link = suggestion
    if not link:
        return {}
    if link == '-':
        return {'openAction': 'none', 'caldavDayUrlTemplate': ''}
    match = re.fullmatch(r'https://(?:[a-zA-Z0-9_-]+(?:\.[a-zA-Z0-9_-]+)*|\[[a-fA-F0-9:]+\])(?::([0-9]{1,5}))?/[^\s{}\\\x00-\x1f\x7f]*\{date\}[^\s{}\\\x00-\x1f\x7f]*', link)
    if not match or (match[1] and not 1 <= int(match[1]) <= 65535):
        raise ValueError('Use an HTTPS web calendar URL with exactly one {date} after the hostname and no credentials')
    urlsplit(link)  # Validate bracketed IPv6 literals beyond the character allowlist.
    action = input('Click mode: native, app or browser [native]: ').strip().lower() or 'native'
    if action not in ('native', 'app', 'browser'):
        raise ValueError('Choose native, app or browser')
    print(f'Open dates in {action}: {link}')
    return {'caldavDayUrlTemplate': link, 'openAction': action}


def read_clock(shell):
    data = json.loads(shell.read_text())
    layout = data['bar']['layout']
    entries = [item for section in layout.values() if isinstance(section, list) for item in section if isinstance(item, dict) and item.get('id') == PLUGIN]
    if len(entries) != 1:
        raise ValueError('Install and enable the clock plugin first; expected exactly one clock entry in shell.json')
    return data, entries[0]


def configure_links(shell):
    _, entry = read_clock(shell)
    link = choose_link(entry.get('caldavCalendarUrls', []))
    if not link or input('Update date clicks in shell.json? [y/N] ').strip().lower() != 'y':
        print('Nothing written.')
        return
    data, entry = read_clock(shell)
    entry.update(link)
    write_shell(shell, data)
    print('Saved. Run: omarchy restart shell')


def save(shell, credential, origin, username, password, urls, circled, link=None):
    data, entry = read_clock(shell)
    if not urls or len(urls) > 16 or not set(circled).issubset(urls):
        raise ValueError('Choose 1–16 calendars and circle only selected calendars')
    for url in urls:
        safe_url(origin, url)
    entry.update(caldavCalendarUrls=urls, caldavCircledCalendars=circled, circleColor='calendar')
    entry.update(link or {})
    previous = credential.read_bytes() if credential.exists() else None
    private_json(credential, {'origin': origin, 'username': username, 'password': password})
    try:
        write_shell(shell, data)
    except BaseException:
        # Leave the account exactly as it was: restore the previous secret, or
        # remove one that no settings entry now references.
        try:
            if previous is None:
                credential.unlink(missing_ok=True)
            else:
                credential.write_bytes(previous)
                os.chmod(credential, 0o600)
        except OSError:
            pass
        raise


def write_shell(shell, data):
    # Preserve existing shell.json mode; never place credentials here.
    # os.replace() on a symlink would detach a dotfiles-managed shell.json.
    if shell.is_symlink() or not shell.is_file():
        raise ValueError('Refusing to replace a non-regular shell.json')
    mode = shell.stat().st_mode & 0o777
    fd, temp = tempfile.mkstemp(prefix='.shell-caldav-', dir=shell.parent)
    try:
        os.fchmod(fd, mode)
        with os.fdopen(fd, 'w') as handle:
            json.dump(data, handle, indent=2)
            handle.write('\n')
        os.replace(temp, shell)
    finally:
        if os.path.exists(temp):
            os.unlink(temp)


def main(links_only=False):
    shell = Path.home() / '.config/omarchy/shell.json'
    credential = Path.home() / '.config/omarchy/omarchy-caldav-clock/caldav.json'
    print('CalDAV Clock setup — no changes until you confirm. Press Ctrl-C to cancel.')
    if shell.is_symlink() or not shell.is_file():
        raise ValueError('Missing or non-regular ~/.config/omarchy/shell.json; install the plugin first')
    if links_only:
        return configure_links(shell)
    endpoint = input('CalDAV URL (server root or DAV endpoint, e.g. https://cloud.example.com/dav/): ').strip()
    parts = urlsplit(endpoint)
    if parts.scheme != 'https' or not parts.hostname or parts.query or parts.fragment or parts.username or parts.password or re.search(r'[\x00-\x1f\x7f]', endpoint):
        raise ValueError('Enter an HTTPS CalDAV URL without credentials, query or fragment')
    origin = parts.scheme + '://' + parts.netloc
    if safe_url(origin, endpoint) != endpoint:
        raise ValueError('Invalid CalDAV URL')
    # Match the worker's origin policy before sending credentials to a server.
    check = subprocess.run(['node', '-e', 'require("./caldav-transport.js").pinnedOrigin(process.argv[1])', origin], cwd=Path(__file__).resolve().parent, capture_output=True, text=True)
    if check.returncode:
        raise ValueError('Server origin is not accepted by the clock; use a public HTTPS hostname')
    username = input('Username: ').strip()
    password = getpass.getpass('App password (hidden): ')
    calendars = discover(origin, curl_fetch(origin, username, password), endpoint)
    if not calendars:
        raise ValueError('No event calendars found in this account')
    print('\nCalendars found:')
    for index, (name, url) in enumerate(calendars, 1):
        print(f'  {index}. {name} — {url}')
    def choose(prompt, default):
        value = input(prompt).strip() or default
        numbers = [int(x) for x in re.split(r'[ ,]+', value)]
        if not numbers or any(n < 1 or n > len(calendars) for n in numbers):
            raise ValueError('Invalid calendar number')
        return list(dict.fromkeys(numbers))
    selected = choose('Sync numbers (comma separated; Enter for all): ', ','.join(str(i) for i in range(1, len(calendars) + 1)))
    circled = choose('Circle numbers (comma separated; Enter for all selected): ', ','.join(map(str, selected)))
    if not set(circled).issubset(selected):
        raise ValueError('Circled calendars must also be synced')
    urls = [calendars[n - 1][1] for n in selected]
    rings = [calendars[n - 1][1] for n in circled]
    link = choose_link(urls)
    if input(f'Write {len(urls)} calendars to shell.json and private credentials to caldav.json? [y/N] ').strip().lower() != 'y':
        print('Cancelled; nothing written.')
        return
    save(shell, credential, origin, username, password, urls, rings, link)
    print('Saved. Run: omarchy restart shell')


if __name__ == '__main__':
    try:
        parser = argparse.ArgumentParser(description=__doc__)
        parser.add_argument('--links-only', action='store_true', help='configure date clicks without DAV discovery or credentials')
        main(parser.parse_args().links_only)
    except (ValueError, OSError, KeyError, json.JSONDecodeError, subprocess.TimeoutExpired, ET.ParseError) as error:
        print('Setup failed: ' + str(error).replace('\n', ' ')[:240], file=__import__('sys').stderr)
        raise SystemExit(1)
    except KeyboardInterrupt:
        print('\nCancelled.')
        raise SystemExit(130)

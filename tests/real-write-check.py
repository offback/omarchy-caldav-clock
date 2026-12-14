#!/usr/bin/env python3
"""Verify the event-editor write path against a real CalDAV server.

Automated suites cover the write path only against a mock worker, so this script
does the real thing once, on a throwaway event that it deletes again:

  create -> sync -> load -> update -> external edit -> stale-ETag conflict
  -> unconfirmed delete refused -> read-only refusal -> confirmed delete -> gone

It writes to a live account. Pass the collection URLs and a date explicitly, and
read the plan it prints before it does anything:

  python3 tests/real-write-check.py --yes \
    --calendar https://cloud.example.com/remote.php/dav/calendars/me/personal/ \
    --readonly  https://cloud.example.com/remote.php/dav/calendars/me/birthdays/ \
    --date 2026-12-15

Every event it creates carries a "caldav-clock write test" title prefix and a
description marker, and it removes any leftovers before reporting. Credentials
come from the plugin's own 0600 file. Reads and writes go through
caldav-transport.js; one probe deliberately PUTs directly with curl, to move the
server ETag the way another client would.
"""
import argparse
import atexit
import datetime
import json
import os
import shutil
import subprocess
import sys
import tempfile

HERE = os.path.dirname(os.path.abspath(__file__))
WORKER = os.path.join(os.path.dirname(HERE), 'caldav-transport.js')
CREDS = os.path.expanduser('~/.config/omarchy/omarchy-caldav-clock/caldav.json')
TITLE = 'caldav-clock write test (auto-delete)'

parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
parser.add_argument('--calendar', required=True, help='writable collection URL')
parser.add_argument('--readonly', help='collection without write rights, for the refusal check')
parser.add_argument('--date', required=True, help='day for the test event, YYYY-MM-DD')
parser.add_argument('--zone', default='', help='IANA zone for the event (default: system zone)')
parser.add_argument('--yes', action='store_true', help='acknowledge that this writes to a live account')
args = parser.parse_args()

if not args.yes:
    sys.exit('refusing to write to a live calendar without --yes')
if not os.path.exists(CREDS):
    sys.exit('missing credential file: %s' % CREDS)

cache = tempfile.mkdtemp(prefix='caldav-write-check-')
atexit.register(shutil.rmtree, cache, True)
day = datetime.date.fromisoformat(args.date)
window = ((day - datetime.timedelta(days=1)).isoformat(), (day + datetime.timedelta(days=2)).isoformat())
checks = []


reset_pending = False


def worker(payload):
    global reset_pending
    payload = dict(payload, caldavCircledCategories=[], caldavCircledCalendars=[],
                   caldavCalendarUrls=sorted({args.calendar, args.readonly or args.calendar}))
    proc = subprocess.run(['node', WORKER, '--stdin'], input=json.dumps(payload),
                          capture_output=True, text=True, timeout=180,
                          env=dict(os.environ, XDG_CACHE_HOME=cache))
    try:
        result = json.loads(proc.stdout)
    except json.JSONDecodeError:
        return {'ok': False, 'code': 'unparseable', 'raw': proc.stdout[:200], 'stderr': proc.stderr[:200]}
    # A write reply asks for the snapshot cache to be dropped, exactly as
    # Service.qml does before its next refresh.
    if result.get('resetCache'):
        reset_pending = True
    return result


def sync():
    global reset_pending
    payload = {'from': window[0], 'to': window[1], 'resetCache': reset_pending}
    reset_pending = False
    return worker(payload)


def ours(events):
    # The sync projection carries no description, so match on the exact title
    # prefix this script writes (TITLE, plus ' updated'/' stale' variants).
    return [e for e in events if (e.get('title') or '').startswith(TITLE)]


def check(name, condition, detail=''):
    checks.append((name, bool(condition)))
    print(('PASS ' if condition else 'FAIL ') + name + (('  ' + str(detail)) if detail and not condition else ''))


def external_edit(resource, draft):
    """Rewrite the event as another client would, to move the server ETag."""
    creds = json.load(open(CREDS))
    day = args.date.replace('-', '')
    zone = draft.get('zone') or 'UTC'
    body = '\r\n'.join([
        'BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//other client//EN', 'BEGIN:VEVENT',
        'UID:' + resource['uid'], 'DTSTAMP:20260101T000000Z',
        'DTSTART;TZID=%s:%sT100000' % (zone, day),
        'DTEND;TZID=%s:%sT103000' % (zone, day),
        'SUMMARY:' + draft['title'] + ' (other client)', 'END:VEVENT', 'END:VCALENDAR', ''])
    config = 'user = "%s:%s"\n' % (creds['username'], creds['password'].replace('\\', '\\\\').replace('"', '\\"'))
    proc = subprocess.run(['curl', '-q', '--fail', '-sS', '--proto', '=https', '-K', '-', '-X', 'PUT',
                           '-H', 'Content-Type: text/calendar; charset=utf-8', '--data-binary', body,
                           resource['href']], input=config, capture_output=True, text=True, timeout=90)
    return proc.returncode, proc.stderr[:200]


def cleanup():
    left = []
    for event in ours(sync().get('events', [])):
        loaded = worker({'action': 'load', 'resource': event['resource']}).get('resource') or event['resource']
        result = worker({'action': 'delete', 'resource': loaded, 'confirmed': True})
        left.append((event.get('title'), result.get('ok')))
    if left:
        print('cleanup: %s' % (left,))
        check('leftover test events removed', all(ok for _, ok in left), left)


def main():
    print('calendar: %s\nreadonly: %s\ndate: %s\n' % (args.calendar, args.readonly, args.date))
    cleanup()  # remove any leftovers from an interrupted earlier run
    base = sync()
    check('baseline sync ok', base.get('ok'), base.get('code'))
    check('no leftover test events', not ours(base.get('events', [])), ours(base.get('events', [])))
    rights = {c['calendarUrl']: c['rights'] for c in base.get('calendars', [])}.get(args.calendar, {})
    check('writable calendar advertises write rights',
          rights.get('create') and rights.get('update') and rights.get('delete'), rights)
    if args.readonly:
        ro_rights = {c['calendarUrl']: c['rights'] for c in base.get('calendars', [])}.get(args.readonly, {})
        check('readonly calendar advertises no write rights', not ro_rights.get('create'), ro_rights)

    draft = {'title': TITLE, 'location': 'test', 'description': 'created by tests/real-write-check.py',
             'allDay': False, 'start': args.date + 'T10:00', 'end': args.date + 'T10:30',
             'zone': args.zone or base.get('zone') or 'UTC'}
    created = worker({'action': 'create', 'calendarUrl': args.calendar, 'draft': draft})
    check('create accepted', created.get('ok') and created.get('resetCache'), created)

    mine = ours(sync().get('events', []))
    check('created event appears in sync', len(mine) == 1, 'found %d' % len(mine))
    if not mine:
        return report()
    check('sync carries a full resource',
          all(mine[0]['resource'].get(k) for k in ('calendarUrl', 'href', 'uid', 'etag')), mine[0]['resource'])

    loaded = worker({'action': 'load', 'resource': mine[0]['resource']})
    check('load returns the draft', loaded.get('ok') and (loaded.get('draft') or {}).get('title') == TITLE, loaded)
    check('load reports canUpdate and canDelete', loaded.get('canUpdate') and loaded.get('canDelete'), loaded)
    resource = loaded.get('resource') or mine[0]['resource']

    edited = dict(loaded.get('draft') or draft, title=TITLE + ' updated')
    updated = worker({'action': 'update', 'resource': resource, 'draft': edited})
    check('update accepted', updated.get('ok') and updated.get('resetCache'), updated)
    reread = worker({'action': 'load', 'resource': resource})
    check('update persisted server-side', (reread.get('draft') or {}).get('title') == TITLE + ' updated',
          (reread.get('draft') or {}).get('title'))
    resource = reread.get('resource') or resource
    edited = dict(reread.get('draft') or edited)

    code, err = external_edit(resource, edited)
    check('external edit by another client succeeded', code == 0, err)
    stale = worker({'action': 'update', 'resource': resource, 'draft': dict(edited, title=TITLE + ' stale')})
    check('stale ETag update reports conflict', stale.get('ok') is False and stale.get('code') == 'conflict', stale)

    unconfirmed = worker({'action': 'delete', 'resource': resource})
    check('delete without confirmation refuses', unconfirmed.get('ok') is False and unconfirmed.get('code') == 'confirmation', unconfirmed)
    check('unconfirmed delete left the event in place', len(ours(sync().get('events', []))) == 1)

    if args.readonly:
        refused = worker({'action': 'create', 'calendarUrl': args.readonly, 'draft': draft})
        check('read-only calendar refuses create', refused.get('ok') is False and refused.get('code') == 'read-only', refused)

    current = worker({'action': 'load', 'resource': resource}).get('resource') or resource
    deleted = worker({'action': 'delete', 'resource': current, 'confirmed': True})
    check('confirmed delete accepted', deleted.get('ok') and deleted.get('resetCache'), deleted)
    check('event gone from sync', not ours(sync().get('events', [])))
    return report()


def report():
    cleanup()
    failed = [name for name, ok in checks if not ok]
    print('\n%d checks, %d failed' % (len(checks), len(failed)))
    if failed:
        print('failed: ' + ', '.join(failed))
    return 0 if not failed else 1


if __name__ == '__main__':
    sys.exit(main())

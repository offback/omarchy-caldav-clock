import importlib.util
import io
import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

spec = importlib.util.spec_from_file_location('setup_clock', Path(__file__).resolve().parents[1] / 'setup.py')


class SetupTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(cls.module)

    def test_discover_follows_principal_home_and_lists_only_event_calendars(self):
        s = self.module
        def response(href, props):
            return f'<d:response><d:href>{href}</d:href><d:propstat><d:prop>{props}</d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response>'
        def multi(*entries):
            return '<d:multistatus xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav">' + ''.join(entries) + '</d:multistatus>'
        pages = [multi(response('/', '<d:current-user-principal><d:href>/principals/u/</d:href></d:current-user-principal>')),
                 multi(response('/principals/u/', '<c:calendar-home-set><d:href>/cal/u/</d:href></c:calendar-home-set>')),
                 multi(response('/cal/u/', '<d:resourcetype><d:collection/></d:resourcetype>'),
                       response('/cal/u/work/', '<d:displayname>Work</d:displayname><d:resourcetype><d:collection/><c:calendar/></d:resourcetype><c:supported-calendar-component-set><c:comp name="VEVENT"/></c:supported-calendar-component-set>'),
                       response('/cal/u/contacts/', '<d:resourcetype><c:calendar/></d:resourcetype><c:supported-calendar-component-set><c:comp name="VTODO"/></c:supported-calendar-component-set>'))]
        calls = []
        def fetch(url, depth, body):
            calls.append((url, depth))
            return pages.pop(0)
        self.assertEqual(s.discover('https://cloud.example.com', fetch), [('Work', 'https://cloud.example.com/cal/u/work/')])
        self.assertEqual(calls, [('https://cloud.example.com/', 0), ('https://cloud.example.com/principals/u/', 0), ('https://cloud.example.com/cal/u/', 1)])

    def test_root_405_tries_nextcloud_dav_endpoint(self):
        s = self.module
        calls = []
        principal = '<d:multistatus xmlns:d="DAV:"><d:response><d:href>/remote.php/dav/</d:href><d:propstat><d:prop><d:current-user-principal><d:href>/principals/users/u/</d:href></d:current-user-principal></d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response></d:multistatus>'
        home = '<d:multistatus xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav"><d:response><d:href>/principals/users/u/</d:href><d:propstat><d:prop><c:calendar-home-set><d:href>/remote.php/dav/calendars/u/</d:href></c:calendar-home-set></d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response></d:multistatus>'
        calendars = '<d:multistatus xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav"><d:response><d:href>/remote.php/dav/calendars/u/work/</d:href><d:propstat><d:prop><d:resourcetype><c:calendar/></d:resourcetype></d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response></d:multistatus>'
        def fetch(url, depth, body):
            calls.append(url)
            if url == 'https://cloud.example.com/':
                raise s.DiscoveryHttpError(405)
            return {'https://cloud.example.com/remote.php/dav/': principal,
                    'https://cloud.example.com/principals/users/u/': home,
                    'https://cloud.example.com/remote.php/dav/calendars/u/': calendars}[url]
        self.assertEqual(s.discover('https://cloud.example.com', fetch), [('https://cloud.example.com/remote.php/dav/calendars/u/work/', 'https://cloud.example.com/remote.php/dav/calendars/u/work/')])
        self.assertEqual(calls[:2], ['https://cloud.example.com/', 'https://cloud.example.com/remote.php/dav/'])

    def test_explicit_dav_path_is_used_without_nextcloud_fallback(self):
        s = self.module
        calls = []
        def fetch(url, depth, body):
            calls.append(url)
            raise s.DiscoveryHttpError(405)
        with self.assertRaises(s.DiscoveryHttpError):
            s.discover('https://cloud.example.com', fetch, 'https://cloud.example.com/dav.php/')
        self.assertEqual(calls, ['https://cloud.example.com/dav.php/'])

    def test_explicit_dav_path_discovers_calendar(self):
        s = self.module
        calls = []
        def multi(props):
            return '<d:multistatus xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav"><d:response><d:href>/dav.php/</d:href><d:propstat><d:prop>' + props + '</d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response></d:multistatus>'
        pages = [multi('<d:current-user-principal><d:href>/users/u/</d:href></d:current-user-principal>'),
                 multi('<c:calendar-home-set><d:href>/cal/u/</d:href></c:calendar-home-set>'),
                 multi('<d:resourcetype><c:calendar/></d:resourcetype><d:displayname>Home</d:displayname>')]
        def fetch(url, depth, body):
            calls.append(url)
            return pages.pop(0)
        self.assertEqual(s.discover('https://cloud.example.com', fetch, 'https://cloud.example.com/dav.php/'), [('Home', 'https://cloud.example.com/dav.php/')])
        self.assertEqual(calls, ['https://cloud.example.com/dav.php/', 'https://cloud.example.com/users/u/', 'https://cloud.example.com/cal/u/'])

    def test_discovery_rejects_cross_origin_href(self):
        xml = '<d:multistatus xmlns:d="DAV:"><d:response><d:href>/</d:href><d:propstat><d:prop><d:current-user-principal><d:href>https://evil.example/p/</d:href></d:current-user-principal></d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response></d:multistatus>'
        with self.assertRaises(ValueError):
            self.module.discover('https://cloud.example.com', lambda *_: xml)

    def test_save_merges_entry_and_preserves_other_settings(self):
        with tempfile.TemporaryDirectory() as tmp:
            shell = Path(tmp) / 'shell.json'
            cred = Path(tmp) / 'caldav.json'
            shell.write_text(json.dumps({'bar': {'layout': {'center': [{'id': 'other'}, {'id': 'offback.caldav-clock', 'circleStyle': 'ring'}]}}}))
            self.module.save(shell, cred, 'https://cloud.example.com', 'u', 'secret', ['https://cloud.example.com/cal/u/work/'], ['https://cloud.example.com/cal/u/work/'])
            data = json.loads(shell.read_text())
            self.assertEqual(data['bar']['layout']['center'][0], {'id': 'other'})
            self.assertEqual(data['bar']['layout']['center'][1]['circleStyle'], 'ring')
            self.assertEqual(data['bar']['layout']['center'][1]['circleColor'], 'accent')
            self.assertEqual(data['bar']['layout']['center'][1]['caldavCalendarUrls'], ['https://cloud.example.com/cal/u/work/'])
            self.assertEqual(cred.stat().st_mode & 0o777, 0o600)
            self.assertEqual(json.loads(cred.read_text())['password'], 'secret')

    def test_setup_previews_merged_settings_before_cancel(self):
        s = self.module
        with tempfile.TemporaryDirectory() as tmp, patch.object(Path, 'home', return_value=Path(tmp)):
            shell = Path(tmp) / '.config/omarchy/shell.json'
            shell.parent.mkdir(parents=True)
            entry = {'id': s.PLUGIN, 'circleColor': 'calendar', 'openAction': 'browser',
                     'caldavDayUrlTemplate': 'https://web.example.org/Day/{date}', 'password': 'private-field'}
            original = json.dumps({'bar': {'layout': {'center': [entry]}}})
            shell.write_text(original)
            urls = ['https://dav.example.org/work/', 'https://dav.example.org/home/']
            answers = iter(['https://dav.example.org/dav/', 'private-user', '', '2', ''])
            output = io.StringIO()

            def answer(prompt):
                if '[y/N]' not in prompt:
                    return next(answers)
                text = output.getvalue()
                listing = text.split('Calendars found:\n')[1].splitlines()
                self.assertIn(urls[0], listing[0])
                self.assertIn(urls[1], listing[1])
                self.assertNotIn('\u202e', text)
                self.assertNotIn('\t', text)
                for secret in ('private-user', 'private-password', 'private-field'):
                    self.assertNotIn(secret, text)
                self.assertIn('{\n', text)
                preview = json.loads(text[text.index('{\n'):])
                self.assertEqual(preview['caldavCalendarUrls'], urls)
                self.assertEqual(preview['caldavCircledCalendars'], urls[1:])
                for key in ('circleColor', 'openAction', 'caldavDayUrlTemplate'):
                    self.assertEqual(preview[key], entry[key])
                return 'n'

            with patch('builtins.input', side_effect=answer), patch('sys.stdout', output), \
                    patch.object(s.getpass, 'getpass', return_value='private-password'), \
                    patch.object(s, 'discover', return_value=list(zip(['Work\nSelect calendars:\t\u202e\u2028', 'Home'], urls))):
                s.main()
            self.assertEqual(shell.read_text(), original)
            self.assertEqual(list(shell.parent.iterdir()), [shell])

    def test_setup_saves_independent_web_calendar(self):
        s = self.module
        link = 'https://web.example.org/calendar?day={date}'
        with tempfile.TemporaryDirectory() as tmp, patch.object(Path, 'home', return_value=Path(tmp)):
            shell = Path(tmp) / '.config/omarchy/shell.json'
            shell.parent.mkdir(parents=True)
            shell.write_text(json.dumps({'bar': {'layout': {'center': [{'id': s.PLUGIN}]}}}))
            answers = ['https://dav.example.org/dav/', 'u', '', '', 'web', 'browser', link, 'y']
            with patch('builtins.input', side_effect=answers), patch.object(s.getpass, 'getpass', return_value='secret'), \
                    patch.object(s, 'discover', return_value=[('Work', 'https://dav.example.org/work/')]):
                s.main()
            entry = json.loads(shell.read_text())['bar']['layout']['center'][0]
            self.assertEqual(entry.get('caldavDayUrlTemplate'), link)
            self.assertEqual(entry['openAction'], 'browser')

    def test_click_mode_is_asked_before_any_web_link(self):
        # Native and none never ask for a URL at all.
        with patch('builtins.input', side_effect=['native']):
            self.assertEqual(self.module.choose_link([], 'https://old.example/{date}'), {'openAction': 'native'})
        with patch('builtins.input', side_effect=['none']):
            self.assertEqual(self.module.choose_link([]), {'openAction': 'none', 'caldavDayUrlTemplate': ''})
        with patch('builtins.input', side_effect=['-']):
            self.assertEqual(self.module.choose_link([]), {'openAction': 'none', 'caldavDayUrlTemplate': ''})
        # Enter keeps the current settings.
        with patch('builtins.input', return_value=''):
            self.assertEqual(self.module.choose_link([]), {})

    def test_web_mode_asks_for_action_then_link(self):
        url = 'https://calendar.example.org/{date}'
        with patch('builtins.input', side_effect=['web', '', url]):
            self.assertEqual(self.module.choose_link([]), {'openAction': 'app', 'caldavDayUrlTemplate': url})
        with patch('builtins.input', side_effect=['web', 'browser', url]):
            self.assertEqual(self.module.choose_link([]), {'openAction': 'browser', 'caldavDayUrlTemplate': url})
        # Enter at the URL prompt keeps the configured link and only changes the mode.
        with patch('builtins.input', side_effect=['web', 'app', '']):
            self.assertEqual(self.module.choose_link([], url), {'openAction': 'app'})
        with patch('builtins.input', side_effect=['app', '']):
            self.assertEqual(self.module.choose_link([], url), {'openAction': 'app'})
        # A pasted day URL still works and means the web calendar in an app.
        url = 'https://calendar.example.org/timeGridDay/{date}?View=MyTeam'
        with patch('builtins.input', return_value=url):
            self.assertEqual(self.module.choose_link([]), {'openAction': 'app', 'caldavDayUrlTemplate': url})

    def test_nextcloud_shortcut_is_explicit_and_preserves_subpath(self):
        with patch('builtins.input', side_effect=['web', '', 'nextcloud']):
            link = self.module.choose_link(['https://cloud.example.org/nc/remote.php/dav/calendars/u/a/'])
        self.assertEqual(link['caldavDayUrlTemplate'], 'https://cloud.example.org/nc/index.php/apps/calendar/timeGridDay/{date}')
        for value in ['nextcloud', 'http://host/{date}', 'editor']:
            with patch('builtins.input', return_value=value), self.assertRaises(ValueError):
                self.module.choose_link(['https://dav.example.org/a/'])
        for value in ['https://host/day', 'https://u@host/{date}']:
            with patch('builtins.input', return_value=value), self.assertRaises(ValueError):
                self.module.choose_link(['https://dav.example.org/a/'])
        with patch('builtins.input', side_effect=['web', 'chrome']):
            with self.assertRaises(ValueError):
                self.module.choose_link(['https://dav.example.org/a/'])

    def test_day_link_ipv6(self):
        for host in ['::1', '2001:db8::', '2001:db8::1', '2001:db8:0:0:0:0:0:1']:
            link = f'https://[{host}]:8443/{{date}}'
            with patch('builtins.input', return_value=link):
                self.assertEqual(self.module.choose_link([])['caldavDayUrlTemplate'], link)
        for host in ['deadbeef', '1:2', '1::2::3', '12345::', '1:2:3:4:5:6:7::8']:
            with self.subTest(host=host), patch('builtins.input', return_value=f'https://[{host}]/{{date}}'):
                with self.assertRaises(ValueError):
                    self.module.choose_link([])

    def test_links_only_leaves_credentials_and_calendar_selection_alone(self):
        s = self.module
        with tempfile.TemporaryDirectory() as tmp:
            shell = Path(tmp) / 'shell.json'
            urls = ['https://dav.example.org/a/']
            entry = {'id': s.PLUGIN, 'caldavCalendarUrls': urls, 'circleColor': 'accent'}
            shell.write_text(json.dumps({'bar': {'layout': {'center': [entry]}}}))
            link = 'https://web.example.org/#/day/{date}'
            with patch('builtins.input', side_effect=[link, 'y']), patch('sys.stdout', new_callable=io.StringIO) as output:
                s.configure_links(shell)
            self.assertIn('"openAction": "app"', output.getvalue())
            self.assertIn(json.dumps(link), output.getvalue())
            saved = json.loads(shell.read_text())['bar']['layout']['center'][0]
            self.assertEqual(saved, dict(entry, openAction='app', caldavDayUrlTemplate=link))
            self.assertEqual(list(Path(tmp).iterdir()), [shell])

    def test_missing_plugin_does_not_write_credentials(self):
        with tempfile.TemporaryDirectory() as tmp:
            shell, cred = Path(tmp) / 'shell.json', Path(tmp) / 'caldav.json'
            shell.write_text('{"bar":{"layout":{"center":[]}}}')
            with self.assertRaises(ValueError):
                self.module.save(shell, cred, 'https://cloud.example.com', 'u', 'secret', [], [])
            self.assertFalse(cred.exists())

    def test_credential_config_is_raw_utf8_and_curl_quoted(self):
        s = self.module
        seen = {}

        class Done:
            returncode = 0
            stdout = '207 '
            stderr = ''

        def fake_run(args, **kwargs):
            seen['input'] = kwargs.get('input')
            return Done()

        with patch.object(s.subprocess, 'run', fake_run):
            fetch = s.curl_fetch('https://cloud.example.com', 'user', 'p\u00e4ss"w\u00f6rd\\x')
            with self.assertRaises(Exception):
                fetch('https://cloud.example.com/dav/', 0, s.PRINCIPAL)
        self.assertEqual(seen['input'], 'user = "user:p\u00e4ss\\"w\u00f6rd\\\\x"\n')

    def test_redirect_is_reported_as_a_redirect_not_a_password_problem(self):
        error = self.module.DiscoveryHttpError(301, 'https://cloud.example.com/remote.php/dav/')
        text = str(error)
        self.assertIn('redirects', text)
        self.assertIn('remote.php/dav', text)
        self.assertNotIn('app password', text)

    def test_write_shell_refuses_a_symlinked_shell_json(self):
        with tempfile.TemporaryDirectory() as tmp:
            real = Path(tmp) / 'real.json'
            real.write_text('{"bar":{}}')
            link = Path(tmp) / 'shell.json'
            link.symlink_to(real)
            with self.assertRaises(ValueError):
                self.module.write_shell(link, {})
            self.assertEqual(real.read_text(), '{"bar":{}}')

    def test_write_failure_removes_a_freshly_written_credential(self):
        with tempfile.TemporaryDirectory() as tmp:
            shell = Path(tmp) / 'shell.json'
            shell.write_text('{"bar":{"layout":{"center":[{"id":"offback.caldav-clock"}]}}}')
            cred = Path(tmp) / 'private' / 'caldav.json'
            urls = ['https://cloud.example.com/remote.php/dav/calendars/u/c/']
            with patch.object(self.module, 'write_shell', side_effect=OSError('disk full')):
                with self.assertRaises(OSError):
                    self.module.save(shell, cred, 'https://cloud.example.com', 'u', 'secret', urls, urls)
            self.assertFalse(cred.exists())

    def test_write_failure_restores_an_existing_credential(self):
        with tempfile.TemporaryDirectory() as tmp:
            shell = Path(tmp) / 'shell.json'
            shell.write_text('{"bar":{"layout":{"center":[{"id":"offback.caldav-clock"}]}}}')
            cred = Path(tmp) / 'private' / 'caldav.json'
            cred.parent.mkdir(mode=0o700)
            cred.write_text('{"origin":"https://old.example.com","username":"u","password":"old"}')
            urls = ['https://cloud.example.com/remote.php/dav/calendars/u/c/']
            with patch.object(self.module, 'write_shell', side_effect=OSError('disk full')):
                with self.assertRaises(OSError):
                    self.module.save(shell, cred, 'https://cloud.example.com', 'u', 'new', urls, urls)
            self.assertEqual(json.loads(cred.read_text())['password'], 'old')
            self.assertEqual(cred.stat().st_mode & 0o777, 0o600)

    def test_symlinked_shell_json_is_refused_before_credentials_are_sent(self):
        with tempfile.TemporaryDirectory() as tmp:
            config = Path(tmp) / '.config/omarchy'
            config.mkdir(parents=True)
            real = config / 'real.json'
            real.write_text('{"bar":{}}')
            (config / 'shell.json').symlink_to(real)
            with patch.object(self.module.Path, 'home', staticmethod(lambda: Path(tmp))):
                with patch.object(self.module, 'input', side_effect=AssertionError('asked for input')):
                    with self.assertRaises(ValueError):
                        self.module.main()
            self.assertEqual(real.read_text(), '{"bar":{}}')

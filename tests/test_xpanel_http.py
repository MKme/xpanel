"""Real local HTTP framing/rejection checks; no device or service listeners."""
import hashlib
import http.client
import json
import os
import socket
import threading
import time
import unittest
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from unittest.mock import patch

from xpanel_host import PanelService, MAX_BODY


class PanelHTTPTests(unittest.TestCase):
    counter = 0

    @classmethod
    def setUpClass(cls):
        cls.output = Path(os.environ['XPANEL_TEST_OUTPUT']) / 'http-request-cases'
        if cls.output.exists() and any(cls.output.iterdir()):
            raise RuntimeError('Use an empty task-owned HTTP fixture namespace.')

    def setUp(self):
        type(self).counter += 1
        self.directory = self.output / ('case-%02d' % self.counter)
        self.service = PanelService(self.directory, tls_port=0, discovery_port=0)
        service = self.service
        class Handler(BaseHTTPRequestHandler):
            def do_POST(self):
                service._serve(self)
            def log_message(self, *_):
                pass
        self.server = ThreadingHTTPServer(('127.0.0.1', 0), Handler)
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)
        self.thread.start()

    def tearDown(self):
        self.server.shutdown()
        self.server.server_close()
        self.thread.join(timeout=2)

    def request(self, body, origin='http://localhost:5173'):
        connection = http.client.HTTPConnection('127.0.0.1', self.server.server_port, timeout=5)
        try:
            connection.request('POST', '/panels/session', body=body, headers={'Origin': origin, 'Content-Type': 'application/json'})
            response = connection.getresponse()
            raw = response.read()
            return response.status, dict(response.getheaders()), raw
        finally:
            connection.close()

    def state(self):
        return json.dumps(self.service.state, sort_keys=True), hashlib.sha256((self.directory / 'state.json').read_bytes()).hexdigest()

    def test_hostile_valid_and_invalid_json_get_real_403_without_parsing_or_state_change(self):
        before = self.state()
        decoder = json.loads
        with patch('xpanel_host.json.loads', wraps=decoder) as parse:
            for _ in range(12):
                for body in (b'{"app":"xcom","clientId":"attacker-12345"}', b'{invalid-json'):
                    code, headers, raw = self.request(body, 'https://attacker.example')
                    self.assertEqual(code, 403)
                    self.assertEqual(decoder(raw)['code'], 'untrusted_origin')
                    self.assertNotIn('Access-Control-Allow-Origin', headers)
                    self.assertEqual(headers['Content-Type'], 'application/json')
                    self.assertEqual(headers['Cache-Control'], 'no-store')
                    self.assertEqual(int(headers['Content-Length']), len(raw))
            parse.assert_not_called()
        self.assertEqual(self.state(), before)
        self.assertEqual(self.service.state['commands'], {})

    def test_trusted_malformed_json_is_400_and_same_path_valid_json_is_200(self):
        before = self.state()
        code, headers, raw = self.request(b'{invalid-json')
        self.assertEqual(code, 400)
        self.assertEqual(json.loads(raw)['code'], 'invalid_request')
        self.assertEqual(headers['Access-Control-Allow-Origin'], 'http://localhost:5173')
        self.assertEqual(self.state(), before)
        code, _, raw = self.request(b'{"app":"xtoc","clientId":"valid-local-123"}')
        self.assertEqual(code, 200)
        self.assertTrue(json.loads(raw)['ok'])
        self.assertEqual(len(self.service.state['sessions']), 1)

    def test_strict_lengths_and_transfer_encoding_are_rejected_without_mutation(self):
        before = self.state()
        cases = [('Content-Length: -1\r\n', 400), ('Content-Length: nope\r\n', 400),
                 ('Content-Length: %s\r\n' % (MAX_BODY + 1), 413),
                 ('Content-Length: 1\r\nContent-Length: 1\r\n', 400),
                 ('Transfer-Encoding: chunked\r\nContent-Length: 0\r\n', 400)]
        for framing, expected in cases:
            with socket.create_connection(('127.0.0.1', self.server.server_port), timeout=5) as connection:
                request = ('POST /panels/session HTTP/1.1\r\nHost: localhost\r\nOrigin: http://localhost:5173\r\nContent-Type: application/json\r\n' + framing + '\r\n').encode()
                connection.sendall(request)
                response = http.client.HTTPResponse(connection)
                response.begin()
                self.assertEqual(response.status, expected)
                self.assertFalse(json.loads(response.read())['ok'])
                response.close()
        self.assertEqual(self.state(), before)

    def test_stalled_body_has_one_absolute_deadline_before_json_or_authorization(self):
        before = self.state()
        decoder = json.loads
        with patch('xpanel_host.BODY_READ_TIMEOUT', 0.25), patch('xpanel_host.json.loads', wraps=decoder) as parse:
            with socket.create_connection(('127.0.0.1', self.server.server_port), timeout=3) as connection:
                connection.sendall(b'POST /panels/session HTTP/1.1\r\nHost: localhost\r\nOrigin: http://localhost:5173\r\nContent-Type: application/json\r\nContent-Length: 100\r\n\r\n{')
                def trickle():
                    for _ in range(4):
                        time.sleep(0.1)
                        try:
                            connection.sendall(b' ')
                        except OSError:
                            return
                sender = threading.Thread(target=trickle, daemon=True)
                started = time.monotonic()
                sender.start()
                response = http.client.HTTPResponse(connection)
                response.begin()
                self.assertEqual(response.status, 408)
                self.assertEqual(decoder(response.read())['code'], 'request_timeout')
                self.assertLess(time.monotonic() - started, 2)
                response.close()
                sender.join(timeout=1)
            parse.assert_not_called()
        self.assertEqual(self.state(), before)


if __name__ == '__main__':
    unittest.main()

"""Focused fake-process backup checks. No USB, service startup or radio calls."""
import copy
import io
import json
import os
import threading
import unittest
from pathlib import Path
from unittest.mock import patch
from xpanel_host import PanelService


class FakeProcess:
    def __init__(self, output, code):
        self.stdout = io.BytesIO(output.encode())
        self.returncode = code

    def poll(self):
        return self.returncode


class BackupFallbackTests(unittest.TestCase):
    counter = 0

    @classmethod
    def setUpClass(cls):
        cls.output = Path(os.environ['XPANEL_TEST_OUTPUT']) / 'backup-process-cases'
        if cls.output.exists() and any(cls.output.iterdir()):
            raise RuntimeError('Use a new empty task-owned test output.')

    def setUp(self):
        type(self).counter += 1
        self.directory = self.output / ('backup-case-%02d' % self.counter)
        self.directory.mkdir(parents=True)
        self.service = PanelService.__new__(PanelService)
        self.service.data_dir = self.directory
        self.service.lock = threading.RLock()
        self.service.job = {'id': 'backup-job', 'state': 'running'}
        self.backups = self.directory / 'usb-backups'
        self.backups.mkdir()
        self.backup = self.backups / 'new-original.bin'

    @staticmethod
    def image(path, size=4 * 1024 * 1024):
        with path.open('wb') as stream:
            stream.truncate(size)

    def test_failed_fast_process_retries_slow_and_requires_full_image(self):
        commands = []
        def launch(command, **_):
            commands.append(command)
            self.image(Path(command[-1]), 1024 if len(commands) == 1 else 4 * 1024 * 1024)
            return FakeProcess('Read (24 %)\nA fatal error occurred: packet timeout' if len(commands) == 1 else 'Read (100 %)', 2 if len(commands) == 1 else 0)
        with patch.object(self.service, '_source_esptool', return_value=Path('fake-tool.py')), patch('xpanel_host.subprocess.Popen', side_effect=launch):
            self.service._backup_flash('COM-TEST', self.backup)
        self.assertEqual([c[c.index('--baud') + 1] for c in commands], ['230400', '115200'])
        self.assertTrue(all('read_flash' in c and 'write_flash' not in c for c in commands))
        self.assertEqual(self.backup.stat().st_size, 4 * 1024 * 1024)
        self.assertIn('115200', self.service.job['message'])
        rows = json.loads((self.directory / 'usb-diagnostics.json').read_text())['operations']
        self.assertEqual([(r['baud'], r['result']) for r in rows], [('230400', 'failed'), ('115200', 'completed')])
        self.assertIn('packet timeout', rows[0]['transcript'])

    def test_success_exit_with_short_image_also_falls_back(self):
        calls = []
        def read(args):
            calls.append(args)
            self.image(self.backup, 17 if len(calls) == 1 else 4 * 1024 * 1024)
        with patch.object(self.service, '_esptool', side_effect=read):
            self.service._backup_flash('COM-TEST', self.backup)
        self.assertEqual(len(calls), 2)
        self.assertEqual(self.backup.stat().st_size, 4 * 1024 * 1024)

    def test_complete_first_read_and_existing_backup_never_retry_or_overwrite(self):
        with patch.object(self.service, '_esptool', side_effect=lambda _: self.image(self.backup)) as run:
            self.service._backup_flash('COM-TEST', self.backup)
        self.assertEqual(run.call_count, 1)
        with patch.object(self.service, '_esptool') as run:
            with self.assertRaisesRegex(ValueError, 'existing backup was preserved'):
                self.service._backup_flash('COM-TEST', self.backup)
        run.assert_not_called()
        self.assertEqual(self.backup.stat().st_size, 4 * 1024 * 1024)

    def test_failed_and_short_reads_block_writes_and_preserve_pairing_in_both_workers(self):
        for worker in ('_update_worker', '_setup_worker'):
            with self.subTest(worker=worker):
                owned = {'id': 'panel-test', 'ownerApp': 'xtoc', 'clientId': 'test-client', 'paired': True, 'tokenHash': 'test-hash'}
                self.service.state = {'hostId': 'test-host', 'panels': {'panel-test': owned}}
                before = copy.deepcopy(self.service.state)
                self.service.job = {'id': 'backup-job', 'state': 'running'}
                info = {'ok': True, 'product': 'xpanel', 'deviceId': 'panel-test', 'board': 'cyd-ili9341', 'buildId': 'old', 'version': '0.1.0'}
                board = {'id': 'cyd-ili9341', 'buildId': 'new'}
                calls = []
                def read(args):
                    calls.append(args)
                    self.image(Path(args[-1]), 123)
                    if len(calls) == 1:
                        raise ValueError('fake read failure')
                payload = {'port': 'COM-TEST', 'reuseSettings': True}
                with patch.object(self.service, '_firmware', return_value={'boards': [board]}), patch.object(self.service, '_board_files', return_value=[]), patch.object(self.service, '_saved_usb_identity', return_value=owned), patch.object(self.service, '_serial_request', return_value=info), patch.object(self.service, '_esptool', side_effect=read):
                    if worker == '_update_worker':
                        self.service._update_worker({'app': 'xtoc', 'clientId': 'test-client'}, payload)
                    else:
                        self.service.pending_devices = {}
                        self.service._setup_worker({'app': 'xtoc', 'clientId': 'test-client'}, payload, board)
                self.assertEqual(len(calls), 2)
                self.assertTrue(all('read_flash' in c and 'write_flash' not in c for c in calls))
                self.assertEqual(self.service.state, before)
                self.assertEqual(self.service.job['state'], 'failed')
                self.assertIn('both USB speeds', self.service.job['message'])
                self.assertEqual(list(self.backups.iterdir()), [])

    def test_write_failure_never_retries_and_private_transcripts_are_bounded_redacted(self):
        output = 'A fatal error occurred: timeout\nssid=private-ssid\npassword=private-pass\ntoken=private-token\npairCode=123456\nC:\\private\\owner\\backup.bin\n'
        with patch.object(self.service, '_source_esptool', return_value=Path('fake-tool.py')), patch('xpanel_host.subprocess.Popen', return_value=FakeProcess(output, 2)) as run:
            with self.assertRaises(ValueError):
                self.service._esptool(['--baud', '230400', 'write_flash', '0x10000', 'firmware.bin'])
        self.assertEqual(run.call_count, 1)
        for _ in range(12):
            self.service._usb_diagnostic(['read_flash'], output * 200, 'failed', 2)
        saved = (self.directory / 'usb-diagnostics.json').read_text()
        for private in ('private-ssid', 'private-pass', 'private-token', '123456', 'owner', 'backup.bin'):
            self.assertNotIn(private, saved)
            self.assertNotIn(private, json.dumps(self.service.job))
        rows = json.loads(saved)['operations']
        self.assertEqual(len(rows), 8)
        self.assertLess(len(saved), 40000)
        self.assertTrue(all(len(row['transcript']) <= 4000 for row in rows))
        self.assertNotIn('usb-diagnostics', json.dumps(self.service.job))


if __name__ == '__main__':
    unittest.main()

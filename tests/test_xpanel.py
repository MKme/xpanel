"""Local XPanel host acceptance. Set XPANEL_TEST_OUTPUT to task-owned output."""
import hashlib
import json
import os
import ssl
import socket
import threading
import time
import unittest
import urllib.error
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from unittest.mock import patch

from xpanel_host import PanelService, PanelError, digest, now_ms


class PanelHostTests(unittest.TestCase):
    counter = 0

    @classmethod
    def setUpClass(cls):
        output = os.environ.get("XPANEL_TEST_OUTPUT")
        if not output:
            raise RuntimeError("Set XPANEL_TEST_OUTPUT to an empty task-owned output directory.")
        root = Path(output)
        if root.exists() and any(root.iterdir()):
            raise RuntimeError("Test output already contains data. Inspect and clean your previous task-owned test output, or select a new empty directory.")

    def setUp(self):
        PanelHostTests.counter += 1
        output = os.environ.get("XPANEL_TEST_OUTPUT")
        if not output:
            self.fail("Set XPANEL_TEST_OUTPUT to a new task-owned output directory.")
        self.directory = Path(output) / ("case-%02d" % self.counter)
        self.service = PanelService(self.directory, tls_port=0, discovery_port=0)
        self.service.start()
        self.assertEqual(self.service.error, "")
        service = self.service

        class Handler(BaseHTTPRequestHandler):
            def do_GET(self):
                service.handle(self)

            def do_POST(self):
                service.handle(self)

            def log_message(self, *_):
                pass

        self.server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        threading.Thread(target=self.server.serve_forever, daemon=True).start()
        self.base = "http://127.0.0.1:" + str(self.server.server_port)
        self.device_base = "https://127.0.0.1:" + str(self.service.tls_port)
        self.context = ssl.create_default_context(cafile=str(self.directory / "root-ca.pem"))
        _, session = self.request("/panels/session", {"app": "xtoc", "clientId": "test-client-123", "name": "XTOC"})
        self.token = session["token"]

    def tearDown(self):
        self.server.shutdown()
        self.server.server_close()
        self.service.stop()

    def request(self, path, payload=None, token=None, device=False, origin="http://localhost:5173", headers_extra=None):
        raw = json.dumps(payload).encode() if payload is not None else None
        headers = {"Content-Type": "application/json", "Origin": origin}
        if token:
            headers["Authorization"] = "Bearer " + token
        headers.update(headers_extra or {})
        request = urllib.request.Request((self.device_base if device else self.base) + path, data=raw, headers=headers)
        try:
            with urllib.request.urlopen(request, context=self.context if device else None, timeout=5) as response:
                return response.status, json.loads(response.read())
        except urllib.error.HTTPError as error:
            return error.code, json.loads(error.read())

    def panel(self, paired=True):
        self.device_token = "device-secret-for-test-only"
        self.service.state["panels"]["panel-123"] = {
            "id": "panel-123", "name": "Desk", "profile": "radio", "ownerApp": "xtoc", "clientId": "test-client-123",
            "paired": paired, "permissions": {"view": True, "control": True}, "tokenHash": digest(self.device_token)}
        self.service._save()
        self.publish()

    def publish(self):
        return self.request("/panels/publish", {"app": "xtoc", "clientId": "test-client-123", "frames": {
            "radio": {"title": "Radio", "lines": [{"label": "Message", "value": "Example"}], "buttons": [{"id": "radio:received:target1", "label": "Received"}], "updatedAt": now_ms()},
            "team": {"title": "Team", "lines": [], "buttons": [], "updatedAt": now_ms()},
            "alerts": {"title": "Alerts", "lines": [], "buttons": [], "updatedAt": now_ms()}}}, self.token)

    def action(self, **patches):
        payload = {"id": "test-action-0001", "action": "radio:received:target1", "profile": "radio", "createdAt": now_ms()}
        payload.update(patches)
        return self.request("/device/action", payload, self.device_token, device=True)

    def test_missing_invalid_and_wrong_device_tokens_fail_closed(self):
        self.panel()
        before = json.dumps(self.service.state, sort_keys=True)
        for token in (None, "invalid", self.token):
            status, _ = self.request("/device/action", {"id": "bypass-action"}, token, device=True)
            self.assertEqual(status, 401)
        self.assertEqual(before, json.dumps(self.service.state, sort_keys=True))

    def test_host_status_does_not_disclose_credentials(self):
        self.panel()
        status, body = self.request("/panels/status", token=self.token)
        self.assertEqual(status, 200)
        encoded = json.dumps(body)
        self.assertNotIn("tokenHash", encoded)
        self.assertNotIn(self.device_token, encoded)
        self.assertNotIn("PRIVATE KEY", encoded)
        self.assertEqual(body["panels"][0]["name"], "Desk")

    def test_plain_lan_token_is_not_a_management_session(self):
        self.panel()
        for token in (None, "not-a-token", self.device_token):
            status, _ = self.request("/panels/remove", {"panelId": "panel-123"}, token)
            self.assertEqual(status, 401)
            self.assertIn("panel-123", self.service.state["panels"])

    def test_hostile_browser_cannot_bootstrap(self):
        before = json.dumps(self.service.state, sort_keys=True)
        status, _ = self.request("/panels/session", {"app": "xcom", "clientId": "attacker-12345"}, origin="https://attacker.example")
        self.assertEqual(status, 403)
        self.assertEqual(before, json.dumps(self.service.state, sort_keys=True))

    def test_dns_rebinding_origin_and_host_cannot_bootstrap(self):
        before = json.dumps(self.service.state, sort_keys=True)
        status, body = self.request("/panels/session", {"app": "xtoc", "clientId": "rebind-client-123"},
            origin="http://attacker.example:8095", headers_extra={"Host": "attacker.example:8095"})
        self.assertEqual(status, 403)
        self.assertEqual(body["code"], "untrusted_origin")
        self.assertEqual(before, json.dumps(self.service.state, sort_keys=True))

    def test_wrong_application_owner_cannot_reassign_remove_or_complete(self):
        self.panel()
        _, other = self.request("/panels/session", {"app": "xcom", "clientId": "other-client-123"})
        for path in ("/panels/config", "/panels/remove"):
            status, _ = self.request(path, {"panelId": "panel-123", "profile": "alerts"}, other["token"])
            self.assertEqual(status, 403)
        self.assertEqual(self.service.state["panels"]["panel-123"]["profile"], "radio")

    def test_valid_action_is_delivered_once_with_durable_result(self):
        self.panel()
        self.assertEqual(self.action()[0], 200)
        self.assertEqual(self.action()[0], 200)
        _, body = self.request("/panels/commands?clientId=test-client-123", token=self.token)
        self.assertEqual(len(body["commands"]), 1)
        _, second = self.request("/panels/commands", token=self.token)
        self.assertEqual(second["commands"], [])
        self.request("/panels/result", {"id": "test-action-0001", "ok": True, "message": "Queued on MANET"}, self.token)
        _, frame = self.request("/device/state", token=self.device_token, device=True)
        self.assertEqual(frame["lastResult"]["message"], "Queued on MANET")
        self.assertEqual(frame["lastResult"]["state"], "complete")

    def test_expired_stale_unknown_and_malformed_actions_leave_commands_unchanged(self):
        self.panel()
        for update in ({"createdAt": now_ms() - 60000}, {"profile": "alerts"}, {"action": "eval"}, {"id": "x"}, {"createdAt": "now"}):
            self.assertGreaterEqual(self.action(**update)[0], 400)
            self.assertEqual(self.service.state["commands"], {})

    def test_unpaired_and_read_only_devices_fail_closed(self):
        self.panel(paired=False)
        self.assertEqual(self.action()[0], 403)
        self.service.state["panels"]["panel-123"]["paired"] = True
        self.request("/panels/config", {"panelId": "panel-123", "permissions": {"control": False}}, self.token)
        self.assertEqual(self.action()[0], 403)
        self.assertEqual(self.service.state["commands"], {})

    def test_lost_app_connection_removes_buttons_and_blocks_controls(self):
        self.panel()
        _, current = self.request("/device/state", token=self.device_token, device=True)
        self.assertTrue(current["sourceOnline"])
        self.assertTrue(current["frame"]["buttons"])
        # Advance elapsed time for both the host and action composer, without
        # mirroring the host's per-role publication bookkeeping.
        with patch("time.time", return_value=time.time() + 30):
            self.assertEqual(self.action()[0], 409)
            self.assertEqual(self.service.state["commands"], {})
            code, body = self.request("/device/state", token=self.device_token, device=True)
            self.assertEqual(code, 200)
            self.assertFalse(body["sourceOnline"])
            self.assertEqual(body["frame"]["buttons"], [])

    def test_profile_switch_is_local_and_persists_without_app(self):
        self.panel()
        self.service.last_publish.clear()
        self.assertEqual(self.action(action="panel.profile", profile="team")[0], 200)
        self.assertEqual(self.service.state["panels"]["panel-123"]["profile"], "team")
        self.assertEqual(len(self.service.state["commands"]), 1)
        self.assertEqual(self.service.state["commands"]["test-action-0001"]["action"], "panel.profile")
        self.assertEqual(self.action(id="test-action-unknown", action="panel.profile", profile="shell")[0], 400)

    def test_malformed_permissions_do_not_mutate_panel(self):
        self.panel()
        before = json.dumps(self.service.state, sort_keys=True)
        code, _ = self.request("/panels/config", {"panelId": "panel-123", "profile": "alerts", "name": "Changed", "permissions": "wrong"}, self.token)
        self.assertEqual(code, 400)
        self.assertEqual(before, json.dumps(self.service.state, sort_keys=True))

    def test_nonfinite_time_and_replayed_profile_actions_fail_safely(self):
        self.panel()
        for created in (float("nan"), float("inf"), True):
            self.assertEqual(self.action(createdAt=created)[0], 409)
        self.assertEqual(self.service.state["commands"], {})
        self.action(action="panel.profile", profile="team")
        self.action(id="test-action-0002", action="panel.profile", profile="alerts")
        self.action(action="panel.profile", profile="team")
        self.assertEqual(self.service.state["panels"]["panel-123"]["profile"], "alerts")

    def test_failed_usb_repair_preserves_working_pairing(self):
        self.panel()
        before = json.dumps(self.service.state, sort_keys=True)
        info = {"ok": True, "product": "xpanel", "version": "0.1.0", "board": "cyd-ili9341", "buildId": "test-build", "deviceId": "panel-123", "detectedController": "ili9341"}
        session = self.service._session(self.token)
        self.service.addresses = ["192.168.1.10"]
        with patch.object(self.service, "_board_files", return_value=[]), patch.object(self.service, "_serial_request", side_effect=[info, {"ok": False}]):
            self.service._setup_worker(session, {"port": "COM-TEST", "ssid": "example", "password": "example"}, {"id": "cyd-ili9341", "buildId": "test-build"})
        self.assertEqual(self.service.job["state"], "failed")
        self.assertEqual(self.service.pending_devices, {})
        self.assertEqual(before, json.dumps(self.service.state, sort_keys=True))

    def test_prior_device_credential_cannot_prove_new_usb_pairing(self):
        self.panel()
        candidate = dict(self.service.state["panels"]["panel-123"], paired=False, tokenHash=digest("new-usb-secret"))
        self.service.pending_devices["panel-123"] = candidate
        self.request("/device/state", token=self.device_token, device=True)
        self.assertNotIn("_usbProofAt", candidate)
        self.request("/device/state", token="invalid-usb-secret", device=True)
        self.assertNotIn("_usbProofAt", candidate)
        self.request("/device/state", token="new-usb-secret", device=True)
        self.assertGreater(candidate["_usbProofAt"], 0)

    def test_usb_setup_pairs_after_new_tls_proof_and_waits_for_saved_settings(self):
        session = self.service._session(self.token)
        self.service.addresses = ["192.168.1.10"]
        self.service.job = {"id": "setup-job-123", "state": "running", "app": session["app"], "clientId": session["clientId"]}
        info = {"ok": True, "product": "xpanel", "version": "0.1.0", "board": "cyd-ili9341", "buildId": "test-build", "deviceId": "panel-123", "detectedController": "ili9341"}
        devices = []
        def serial_request(port, payload, **options):
            if payload["op"] == "info":
                return info
            token = payload["token"]
            def device():
                deadline = time.monotonic() + 5
                while time.monotonic() < deadline:
                    _, state = self.request("/device/state", token=token, device=True)
                    if state.get("paired"):
                        self.request("/device/state", token=token, device=True, headers_extra={"X-XPanel-Settings-Saved": "1"})
                        return
                    time.sleep(0.05)
            thread = threading.Thread(target=device, daemon=True)
            devices.append(thread)
            thread.start()
            return {"ok": True, "op": "provision"}
        with patch.object(self.service, "_board_files", return_value=[]), patch.object(self.service, "_serial_request", side_effect=serial_request):
            self.service._setup_worker(session, {"port": "COM-TEST", "ssid": "example", "password": "example", "profile": "team"}, {"id": "cyd-ili9341", "buildId": "test-build"})
        for thread in devices:
            thread.join(timeout=5)
        self.assertEqual(self.service.job["id"], "setup-job-123")
        self.assertEqual(self.service.job["state"], "complete")
        self.assertTrue(self.service.state["panels"]["panel-123"]["paired"])
        self.assertEqual(self.service.state["panels"]["panel-123"]["profile"], "team")

    def saved_usb_reports(self, build_id="test-build"):
        info = {"ok": True, "product": "xpanel", "version": "0.1.0", "board": "cyd-ili9341", "buildId": build_id, "deviceId": "panel-123", "configured": True, "settingsSaved": True, "paired": True}
        status = dict(info, hostId=self.service.state["hostId"], tokenSha256=digest(self.device_token), caSha256=digest(self.service.ca_pem))
        return info, status

    def start_saved_update_proof(self):
        errors = []
        def prove():
            try:
                deadline = time.monotonic() + 5
                while self.service.job.get("state") != "activating" and time.monotonic() < deadline:
                    time.sleep(0.01)
                self.assertEqual(self.service.job["state"], "activating")
                self.assertEqual(self.request("/device/state", token="wrong", device=True, headers_extra={"X-XPanel-Settings-Saved": "1"})[0], 401)
                self.request("/device/state", token=self.device_token, device=True)
                self.assertEqual(self.service.job["state"], "activating")
                self.request("/device/state", token=self.device_token, device=True, headers_extra={"X-XPanel-Settings-Saved": "1"})
            except Exception as exc:
                errors.append(exc)
        thread = threading.Thread(target=prove, daemon=True)
        thread.start()
        return thread, errors

    def test_saved_usb_current_needs_no_credentials_or_writes_and_waits_for_fresh_proof(self):
        self.panel()
        panel = self.service.state["panels"]["panel-123"]
        panel.update(profile="supply", profileName="Saved station", display={"colorOrder": "rgb", "invert": True}, binding={"role": "supply", "sourceType": "stock", "sourceId": "exact-stock"})
        before = json.dumps(self.service.state, sort_keys=True)
        session = self.service._session(self.token)
        self.service.job = {"id": "update-current", "state": "running", "app": session["app"], "clientId": session["clientId"], "reuseSettings": True}
        # A prior saved-settings request cannot complete the later verification stage.
        self.request("/device/state", token=self.device_token, device=True, headers_extra={"X-XPanel-Settings-Saved": "1"})
        info, status = self.saved_usb_reports()
        thread, errors = self.start_saved_update_proof()
        with patch.object(self.service, "_firmware", return_value={"boards": [{"id": "cyd-ili9341", "buildId": "test-build"}]}), patch.object(self.service, "_board_files", return_value=[]), patch.object(self.service, "_serial_request", side_effect=[info, status]) as serial, patch.object(self.service, "_esptool") as flash:
            self.service._update_worker(session, {"port": "COM-TEST", "reuseSettings": True})
        thread.join(timeout=5)
        self.assertEqual(errors, [])
        self.assertFalse(thread.is_alive())
        flash.assert_not_called()
        self.assertEqual([call.args[1]["op"] for call in serial.call_args_list], ["info", "status"])
        self.assertEqual(self.service.job["state"], "complete")
        self.assertTrue(self.service.job["current"])
        self.assertEqual(self.service.job["step"], "ready")
        self.assertEqual(before, json.dumps(self.service.state, sort_keys=True))

    def test_saved_usb_update_preserves_pairing_and_flashes_only_verified_segments(self):
        self.panel()
        before = json.dumps(self.service.state, sort_keys=True)
        session = self.service._session(self.token)
        self.service.job = {"id": "update-older", "state": "running", "app": session["app"], "clientId": session["clientId"], "reuseSettings": True}
        old_info, old_status = self.saved_usb_reports("older-build")
        new_info, new_status = self.saved_usb_reports()
        firmware = self.directory / "test.bin"
        firmware.write_bytes(b"firmware-fixture")
        calls = []
        def esptool(args):
            calls.append(args)
            if "read_flash" in args:
                Path(args[-1]).write_bytes(bytes(4 * 1024 * 1024))
        thread, errors = self.start_saved_update_proof()
        with patch.object(self.service, "_firmware", return_value={"boards": [{"id": "cyd-ili9341", "buildId": "test-build"}]}), patch.object(self.service, "_board_files", return_value=[(0x10000, firmware)]), patch.object(self.service, "_serial_request", side_effect=[old_info, old_status, new_info, new_status]) as serial, patch.object(self.service, "_esptool", side_effect=esptool):
            self.service._update_worker(session, {"port": "COM-TEST", "reuseSettings": True})
        thread.join(timeout=5)
        self.assertEqual(errors, [])
        self.assertEqual(len(calls), 2)
        self.assertIn("read_flash", calls[0])
        self.assertIn("write_flash", calls[1])
        self.assertEqual(calls[1][-2:], ["0x10000", str(firmware)])
        self.assertEqual([call.args[1]["op"] for call in serial.call_args_list], ["info", "status", "info", "status"])
        self.assertEqual(self.service.job["state"], "complete")
        self.assertFalse(self.service.job["current"])
        self.assertEqual(before, json.dumps(self.service.state, sort_keys=True))

    def test_saved_usb_unconfigured_unknown_wrong_owner_or_pairing_fails_before_flash(self):
        self.panel()
        session = self.service._session(self.token)
        original = dict(self.service.state["panels"]["panel-123"])
        for change in ("unconfigured", "unknown", "wrong-owner", "unpaired", "wrong-token", "wrong-host", "wrong-selected"):
            self.service.state["panels"]["panel-123"] = dict(original)
            info, status = self.saved_usb_reports()
            payload = {"port": "COM-TEST", "reuseSettings": True}
            if change == "unconfigured": info["configured"] = False
            if change == "unknown": self.service.state["panels"].clear()
            if change == "wrong-owner": self.service.state["panels"]["panel-123"]["clientId"] = "other-client"
            if change == "unpaired": self.service.state["panels"]["panel-123"]["paired"] = False
            if change == "wrong-token": status["tokenSha256"] = digest("wrong-saved-token")
            if change == "wrong-host": status["hostId"] = "other-host"
            if change == "wrong-selected": payload["panelId"] = "other-panel"
            before = json.dumps(self.service.state, sort_keys=True)
            self.service.job = {"id": "reject-" + change, "state": "running"}
            with patch.object(self.service, "_serial_request", side_effect=[info, status]), patch.object(self.service, "_esptool") as flash, patch.object(self.service, "_board_files") as files:
                self.service._update_worker(session, payload)
            flash.assert_not_called()
            files.assert_not_called()
            self.assertEqual(self.service.job["state"], "failed", change)
            self.assertEqual(before, json.dumps(self.service.state, sort_keys=True))

    def test_saved_usb_setup_flag_rejects_malformed_or_new_credentials_and_dispatches_without_ssid(self):
        self.panel()
        session = self.service._session(self.token)
        with patch.object(self.service, "usb_ports", return_value=[{"port": "COM-TEST"}]), patch.object(self.service, "_firmware", return_value={"boards": [{"id": "cyd-ili9341", "buildId": "test-build"}]}), patch("xpanel_host.threading.Thread") as worker:
            for extra in ({"reuseSettings": "true"}, {"reuseSettings": 1}, {"reuseSettings": True, "ssid": "new"}, {"reuseSettings": True, "password": "new"}, {"reuseSettings": True, "profile": "team"}):
                before = json.dumps(self.service.state, sort_keys=True)
                with self.assertRaises(PanelError):
                    self.service._setup(session, {"port": "COM-TEST", **extra})
                self.assertEqual(before, json.dumps(self.service.state, sort_keys=True))
            worker.assert_not_called()
            body = self.service._setup(session, {"port": "COM-TEST", "board": "auto", "reuseSettings": True})
            self.assertTrue(body["ok"])
            self.assertTrue(body["job"]["reuseSettings"])
            self.assertEqual(worker.call_args.kwargs["target"], self.service._update_worker)
            worker.return_value.start.assert_called_once()

    def test_installer_progress_comes_from_real_subprocess_output(self):
        script = self.directory / "progress-fixture.py"
        script.write_text("print('4096 (25 %)'); print('8192 (100 %)')\n", encoding="utf-8")
        with patch.object(self.service, "_source_esptool", return_value=script):
            self.service._esptool(["read_flash"])
        self.assertEqual(self.service.job["step"], "backup")
        self.assertIn("100%", self.service.job["message"])
        self.assertEqual(self.service.job["progress"], 35)

    def test_restart_preserves_pairing_and_trust_and_expires_unfinished_commands(self):
        self.panel()
        self.action()
        root_before = (self.directory / "root-ca.pem").read_bytes()
        reloaded = PanelService(self.directory, tls_port=0, discovery_port=0)
        self.assertTrue(reloaded.state["panels"]["panel-123"]["paired"])
        self.assertEqual(reloaded.state["commands"]["test-action-0001"]["state"], "expired")
        reloaded._certificates()
        self.assertEqual(root_before, (self.directory / "root-ca.pem").read_bytes())
        self.assertEqual(reloaded._panel_for_device(self.device_token)["id"], "panel-123")

    def test_tls_accepts_paired_ca_and_rejects_untrusted_ca(self):
        self.panel()
        self.assertEqual(self.request("/device/state", token=self.device_token, device=True)[0], 200)
        with self.assertRaises(urllib.error.URLError):
            urllib.request.urlopen(self.device_base + "/device/state", context=ssl.create_default_context(), timeout=4)

    def test_half_open_tls_peer_does_not_block_a_reconnecting_panel(self):
        self.panel()
        stalled = socket.create_connection(("127.0.0.1", self.service.tls_port), timeout=3)
        try:
            stalled.sendall(b"\x16\x03\x01")
            time.sleep(0.05)
            started = time.monotonic()
            status, state = self.request("/device/state", token=self.device_token, device=True)
            self.assertEqual(status, 200)
            self.assertTrue(state["paired"])
            self.assertLess(time.monotonic() - started, 2)
        finally:
            stalled.close()

    def test_wrong_and_expired_pair_codes_preserve_unpaired_state(self):
        self.panel(paired=False)
        self.service.job = {"state": "pairing", "panelId": "panel-123", "pairCode": "123456", "expiresAt": now_ms() + 60000}
        self.assertEqual(self.request("/panels/pair", {"panelId": "panel-123", "code": "000000"}, self.token)[0], 403)
        self.assertFalse(self.service.state["panels"]["panel-123"]["paired"])
        self.service.job["expiresAt"] = now_ms() - 1
        self.assertEqual(self.request("/panels/pair", {"panelId": "panel-123", "code": "123456"}, self.token)[0], 400)
        self.assertFalse(self.service.state["panels"]["panel-123"]["paired"])

    def test_confirm_pair_and_revoke(self):
        self.panel(paired=False)
        self.service.job = {"state": "pairing", "panelId": "panel-123", "pairCode": "123456", "expiresAt": now_ms() + 60000}
        self.assertEqual(self.request("/panels/pair", {"panelId": "panel-123", "code": "123456", "profile": "team"}, self.token)[0], 200)
        self.assertTrue(self.service.state["panels"]["panel-123"]["paired"])
        self.assertEqual(self.service.job["state"], "activating")
        self.request("/device/state", token=self.device_token, device=True)
        self.assertEqual(self.service.job["state"], "activating")
        self.request("/device/state", token=self.device_token, device=True, headers_extra={"X-XPanel-Settings-Saved": "1"})
        self.assertEqual(self.service.job["state"], "complete")
        self.assertEqual(self.request("/panels/remove", {"panelId": "panel-123"}, self.token)[0], 200)
        self.assertEqual(self.request("/device/state", token=self.device_token, device=True)[0], 401)

    def test_bad_firmware_hash_and_path_escape_are_rejected(self):
        firmware = self.directory / "firmware"
        firmware.mkdir()
        (firmware / "test.bin").write_bytes(b"example")
        self.service.firmware_dir = firmware
        with self.assertRaises(ValueError):
            self.service._board_files({"segments": [{"file": "test.bin", "offset": "0x10000", "sha256": "0" * 64}]})
        with self.assertRaises(ValueError):
            self.service._board_files({"segments": [{"file": "../state.json", "sha256": "0" * 64}]})
        correct = hashlib.sha256(b"example").hexdigest()
        self.assertEqual(len(self.service._board_files({"segments": [{"file": "test.bin", "offset": "0x10000", "sha256": correct}]})), 1)

    def test_frame_schema_rejects_extra_pages_and_oversized_controls(self):
        for frames in ({"shell": {}}, {"radio": {"buttons": [{"id": "bad action", "label": "Run"}]}}, {"radio": {"lines": [{}] * 5}}):
            self.assertEqual(self.request("/panels/publish", {"frames": frames}, self.token)[0], 400)


    def test_seven_roles_settings_persist_and_zero_metric_is_preserved(self):
        self.panel()
        for role in ("radio", "team", "dispatch", "alerts", "power", "navigation", "supply"):
            self.assertEqual(self.request("/panels/config", {"panelId": "panel-123", "profile": role}, self.token)[0], 200)
        identifier = '{"site":"' + "s" * 200 + '","item":"' + "i" * 200 + '"}'
        settings = {"panelId": "panel-123", "profile": "power", "profileName": "Vehicle station", "binding": {"role": "supply", "sourceType": "stock", "sourceId": identifier}, "theme": {"accent": "#62edd8"}, "layout": {"pages": ["power", "supply"], "bindings": {"power": {"sourceType": "power-device", "sourceId": "battery-1"}}}, "display": {"colorOrder": "rgb", "invert": True}}
        self.assertEqual(self.request("/panels/config", settings, self.token)[0], 200)
        reloaded = PanelService(self.directory)
        panel = reloaded.state["panels"]["panel-123"]
        self.assertEqual(panel["binding"]["sourceId"], identifier)
        self.assertEqual(panel["profileName"], "Vehicle station")
        self.assertEqual(panel["display"], {"colorOrder": "rgb", "invert": True})
        device_settings = self.service._device_settings(panel)
        self.assertNotIn("bindings", device_settings["layout"])
        self.assertNotIn("binding", device_settings)
        self.assertEqual(device_settings["display"], {"colorOrder": "rgb", "invert": True})
        frame = PanelService._clean_frame({"lines": [{"label": "Stock", "value": 0}], "layout": "metric", "metric": {"value": 0}, "updatedAt": 0})
        self.assertEqual(frame["lines"][0]["value"], "0")
        self.assertEqual(frame["metric"]["value"], "0")
        self.assertEqual(frame["updatedAt"], 0)

    def test_selected_panel_source_waits_for_its_own_frame(self):
        self.panel()
        self.request("/panels/config", {"panelId": "panel-123", "profile": "power", "binding": {"role": "power", "sourceType": "power-device", "sourceId": "battery-1"}}, self.token)
        _, body = self.request("/device/state", token=self.device_token, device=True)
        self.assertFalse(body["sourceOnline"])
        self.assertEqual(body["frame"]["buttons"], [])
        source = {"title": "Truck battery", "layout": "metric", "metric": {"label": "Charge", "value": "73", "unit": "%"}, "trend": {"values": [71, 72, 73]}, "lines": [], "buttons": [{"id": "panel.open", "label": "Open"}], "record": {"kind": "power", "id": "battery-1", "revision": "stable-1"}, "updatedAt": 123456}
        self.assertEqual(self.request("/panels/publish", {"panelFrames": {"panel-123": {"frames": {"power": source}}}}, self.token)[0], 200)
        _, body = self.request("/device/state", token=self.device_token, device=True)
        self.assertTrue(body["sourceOnline"])
        self.assertEqual(body["frame"]["metric"]["value"], "73")
        self.assertEqual(body["frame"]["updatedAt"], 123456)

    def test_exact_touch_record_survives_a_later_source_frame(self):
        self.panel()
        self.request("/panels/config", {"panelId": "panel-123", "profile": "dispatch"}, self.token)
        def publish_task(identity):
            frame = {"title": "Task", "buttons": [{"id": "dispatch:complete", "label": "Complete"}], "record": {"kind": "task", "id": identity, "revision": "v1"}, "updatedAt": now_ms()}
            return self.request("/panels/publish", {"panelFrames": {"panel-123": {"frames": {"dispatch": frame}}}}, self.token)
        publish_task("task-A")
        _, first = self.request("/device/state", token=self.device_token, device=True)
        publish_task("task-B")
        self.assertEqual(self.action(action="dispatch:complete", profile="dispatch", frameId=first["frame"]["frameId"], record=first["frame"]["record"])[0], 200)
        command = self.service.state["commands"]["test-action-0001"]
        self.assertEqual(command["record"], {"kind": "task", "id": "task-A", "revision": "v1"})
        before = json.dumps(self.service.state["commands"], sort_keys=True)
        forged = {"kind": "task", "id": "task-B", "revision": "v1"}
        self.assertEqual(self.action(id="forged-action-002", action="dispatch:complete", profile="dispatch", frameId=first["frame"]["frameId"], record=forged)[0], 409)
        self.assertEqual(before, json.dumps(self.service.state["commands"], sort_keys=True))

    def test_touch_context_is_trusted_immutable_bounded_and_not_sent_to_device(self):
        self.panel()
        original = {"senderUnitId": 21, "adapter": "meshtastic", "teamId": "team-A", "mode": "S", "kid": 7,
                    "route": {"id": "route-A", "adapter": "meshtastic", "tier": "P", "bearer": "mesh", "label": "Primary", "enabled": True, "channel": 1},
                    "recipientId": "42", "replies": {"radio:received:target1": "Received"}}
        def publish(context):
            return self.request("/panels/publish", {"frames": {"radio": {"title": "Radio", "buttons": [{"id": "radio:received:target1", "label": "Received"}], "context": context}}}, self.token)
        self.assertEqual(publish(original)[0], 200)
        _, first = self.request("/device/state", token=self.device_token, device=True)
        self.assertNotIn("context", first["frame"])
        self.assertEqual(publish({**original, "senderUnitId": 99, "mode": "C", "route": {**original["route"], "channel": 5}})[0], 200)
        self.assertEqual(self.action(frameId=first["frame"]["frameId"], context={"senderUnitId": 666, "mode": "C"})[0], 200)
        self.assertEqual(self.service.state["commands"]["test-action-0001"]["context"], original)
        _, state = self.request("/device/state", token=self.device_token, device=True)
        self.assertNotIn("context", state["lastResult"])
        before_frames = json.dumps(self.service.frames[("xtoc", "test-client-123")], sort_keys=True)
        for invalid in ([], {"replies": {"x": "a" * 8193}}, {"route": {"channel": float("nan")}}, {"token": "private"}, {"route": {"keyBytes": "private"}}, {"replies": {str(i): "a" * 240 for i in range(40)}}):
            self.assertEqual(publish(invalid)[0], 400)
            self.assertEqual(before_frames, json.dumps(self.service.frames[("xtoc", "test-client-123")], sort_keys=True))

    def test_role_button_overrides_match_stable_prefixes(self):
        self.panel()
        layout = {"buttons": {"radio": [{"id": "radio:received", "label": "Copy", "color": "#62edd8"}], "team": [{"id": "team:check", "label": "Check"}]}}
        self.assertEqual(self.request("/panels/config", {"panelId": "panel-123", "layout": layout}, self.token)[0], 200)
        _, body = self.request("/device/state", token=self.device_token, device=True)
        self.assertEqual(body["frame"]["buttons"][0]["id"], "radio:received:target1")
        self.assertEqual(body["frame"]["buttons"][0]["label"], "Copy")
        frames = {"team": {"buttons": [{"id": "team:check:unit1", "baseId": "team:check", "label": "Original"}], "updatedAt": now_ms()}}
        self.request("/panels/publish", {"frames": frames}, self.token)
        self.action(action="panel.profile", profile="team")
        _, body = self.request("/device/state", token=self.device_token, device=True)
        self.assertEqual(body["frame"]["buttons"][0]["label"], "Check")

    def test_priority_takeover_can_return_and_only_new_alert_reopens(self):
        self.panel()
        self.request("/panels/config", {"panelId": "panel-123", "alertTakeover": {"enabled": True, "holdSeconds": 20}}, self.token)
        def publish_alert(identity):
            self.request("/panels/publish", {"frames": {"radio": {"title": "Radio", "updatedAt": now_ms()}, "alerts": {"title": "Priority", "priority": "critical", "record": {"kind": "alert", "id": identity}, "updatedAt": now_ms()}}}, self.token)
        publish_alert("alert-A")
        _, body = self.request("/device/state", token=self.device_token, device=True)
        self.assertEqual(body["profile"], "alerts")
        self.assertTrue(body["frame"]["takeover"])
        self.action(action="panel.profile", profile="radio")
        _, body = self.request("/device/state", token=self.device_token, device=True)
        self.assertEqual(body["profile"], "radio")
        publish_alert("alert-B")
        _, body = self.request("/device/state", token=self.device_token, device=True)
        self.assertEqual(body["profile"], "alerts")

    def test_takeover_global_alert_does_not_retarget_bound_page_and_returns_to_power(self):
        self.panel()
        self.request("/panels/config", {"panelId": "panel-123", "profile": "power", "layout": {"bindings": {"alerts": {"role": "alerts", "sourceType": "event", "sourceId": "bound-event"}}}, "alertTakeover": {"enabled": True}}, self.token)
        def publish(priority):
            return self.request("/panels/publish", {"frames": {"alerts": {"title": "Global attention", "priority": priority, "record": {"kind": "event", "id": "priority-event"}}}, "panelFrames": {"panel-123": {"frames": {"power": {"title": "Battery"}, "alerts": {"title": "Bound event", "record": {"kind": "event", "id": "bound-event"}}}}}}, self.token)
        self.assertEqual(publish("critical")[0], 200)
        _, body = self.request("/device/state", token=self.device_token, device=True)
        self.assertEqual(body["profile"], "alerts")
        self.assertEqual(body["baseProfile"], "power")
        self.assertEqual(body["frame"]["record"]["id"], "priority-event")
        self.assertEqual(body["frame"]["binding"], {})
        self.assertEqual(self.service.state["panels"]["panel-123"]["profile"], "power")
        publish("normal")
        _, body = self.request("/device/state", token=self.device_token, device=True)
        self.assertEqual(body["profile"], "power")
        self.action(action="panel.profile", profile="alerts")
        _, body = self.request("/device/state", token=self.device_token, device=True)
        self.assertEqual(body["frame"]["record"]["id"], "bound-event")

    def test_genuine_outbox_progress_does_not_redispatch(self):
        self.panel()
        self.action()
        self.request("/panels/commands", token=self.token)
        self.request("/panels/result", {"id": "test-action-0001", "ok": True, "message": "Queued", "outboxId": "outbox-1"}, self.token)
        update = {"title": "Radio", "actionResult": {"state": "transmitted", "message": "Transmitted on connected radio", "commandId": "test-action-0001", "outboxId": "outbox-1", "at": now_ms()}, "updatedAt": now_ms()}
        self.request("/panels/publish", {"frames": {"radio": update}}, self.token)
        _, body = self.request("/device/state", token=self.device_token, device=True)
        self.assertEqual(body["actionResult"]["state"], "transmitted")
        self.assertEqual(self.request("/panels/commands", token=self.token)[1]["commands"], [])
        update["actionResult"]["commandId"] = "unrelated-command"
        update["actionResult"]["outboxId"] = "other-outbox"
        self.request("/panels/publish", {"frames": {"radio": update}}, self.token)
        self.assertEqual(self.request("/device/state", token=self.device_token, device=True)[1]["actionResult"]["state"], "accepted")

    def test_malformed_new_configuration_and_cross_owner_publish_are_atomic(self):
        self.panel()
        before = json.dumps(self.service.state, sort_keys=True)
        for bad in ({"theme": {"accent": "purple"}}, {"display": {"invert": "true"}}, {"binding": {"sourceId": "x" * 513}}, {"layout": {"pages": ["radio", "radio"]}}, {"alertTakeover": {"enabled": True, "holdSeconds": float("nan")}}):
            self.assertEqual(self.request("/panels/config", {"panelId": "panel-123", **bad}, self.token)[0], 400)
            self.assertEqual(before, json.dumps(self.service.state, sort_keys=True))
        frames_before = json.dumps(self.service.frames[("xtoc", "test-client-123")], sort_keys=True)
        self.assertEqual(self.request("/panels/publish", {"frames": {"radio": {"title": "Wrong"}}, "panelFrames": {"someone-elses-panel": {"frames": {"radio": {}}}}}, self.token)[0], 403)
        self.assertEqual(frames_before, json.dumps(self.service.frames[("xtoc", "test-client-123")], sort_keys=True))

    def test_display_color_test_is_owned_and_does_not_touch_authorization(self):
        self.panel()
        before = json.dumps(self.service.state, sort_keys=True)
        self.assertEqual(self.request("/panels/display-test", {"panelId": "panel-123"}, self.token)[0], 200)
        _, body = self.request("/device/state", token=self.device_token, device=True)
        self.assertIn("displayTest", body)
        self.assertEqual(before, json.dumps(self.service.state, sort_keys=True))



    def test_native_result_states_publish_and_keep_other_pages_online(self):
        self.panel()
        self.action()
        self.request("/panels/commands", token=self.token)
        self.request("/panels/result", {"id": "test-action-0001", "ok": True, "message": "Queued", "outboxId": "outbox-native"}, self.token)
        states = ("pending", "accepted", "complete", "queued", "dispatching", "transmitted", "bearer-acknowledged", "operator-acknowledged", "acknowledged", "delivered", "failed", "expired", "cancelled", "closed", "paused", "unknown")
        for value in states:
            with self.subTest(state=value):
                frame = {"title": "Radio", "updatedAt": now_ms(), "actionResult": {"state": value, "message": value, "commandId": "test-action-0001", "outboxId": "outbox-native"}}
                code, _ = self.request("/panels/publish", {"frames": {"radio": frame, "navigation": {"title": "Still online", "updatedAt": now_ms()}}}, self.token)
                self.assertEqual(code, 200)
                _, body = self.request("/device/state", token=self.device_token, device=True)
                self.assertTrue(body["sourceOnline"])
                self.assertEqual(body["actionResult"]["state"], value)
                self.assertIn("navigation", self.service.frames[("xtoc", "test-client-123")])
        self.assertEqual(len(self.service.state["commands"]), 1)

    def test_bound_alerts_page_takeover_escalates_same_id_and_returns_to_binding(self):
        self.panel()
        self.request("/panels/config", {"panelId": "panel-123", "profile": "alerts", "layout": {"bindings": {"alerts": {"role": "alerts", "sourceType": "sensor", "sourceId": "bound-sensor"}}}, "alertTakeover": {"enabled": True, "minPriority": "warning", "holdSeconds": 20}}, self.token)
        def publish(priority, revision):
            return self.request("/panels/publish", {"frames": {"alerts": {"title": "Global SOS", "priority": priority, "record": {"kind": "member", "id": "person-9", "revision": revision}, "updatedAt": now_ms()}}, "panelFrames": {"panel-123": {"frames": {"alerts": {"title": "Bound sensor", "record": {"kind": "sensor", "id": "bound-sensor"}, "updatedAt": now_ms()}}}}}, self.token)
        self.assertEqual(publish("warning", "r1")[0], 200)
        _, body = self.request("/device/state", token=self.device_token, device=True)
        self.assertEqual(body["frame"]["record"]["id"], "person-9")
        self.assertTrue(body["frame"]["takeover"])
        self.action(action="panel.profile", profile="alerts")
        _, body = self.request("/device/state", token=self.device_token, device=True)
        self.assertEqual(body["frame"]["record"]["id"], "bound-sensor")
        self.assertEqual(publish("critical", "r1")[0], 200)
        _, body = self.request("/device/state", token=self.device_token, device=True)
        self.assertEqual(body["frame"]["record"]["id"], "person-9")
        self.action(action="panel.profile", profile="alerts", id="dismiss-action-0002")
        publish("critical", "r2")
        _, body = self.request("/device/state", token=self.device_token, device=True)
        self.assertEqual(body["frame"]["record"]["revision"], "r2")
        self.service.takeovers["panel-123"]["until"] = 0
        _, body = self.request("/device/state", token=self.device_token, device=True)
        self.assertEqual(body["frame"]["record"]["id"], "bound-sensor")

    def test_view_permission_pauses_data_results_actions_and_survives_restart(self):
        self.panel()
        sensitive = "PRIVATE-OPERATIONAL-VALUE"
        self.request("/panels/publish", {"frames": {"radio": {"title": sensitive, "lines": [{"label": "Person", "value": sensitive}], "record": {"kind": "message", "id": sensitive}, "buttons": [{"id": "panel.open", "label": sensitive}], "context": {"teamId": sensitive}, "updatedAt": now_ms()}}}, self.token)
        self.request("/panels/config", {"panelId": "panel-123", "permissions": {"view": False, "control": True}}, self.token)
        _, body = self.request("/device/state", token=self.device_token, device=True)
        self.assertNotIn(sensitive, json.dumps(body))
        self.assertEqual(body["frame"]["buttons"], [])
        self.assertFalse(body["sourceOnline"])
        self.assertEqual(self.action(action="panel.open")[0], 403)
        restored = PanelService(self.directory, tls_port=0, discovery_port=0)
        self.assertFalse(restored.state["panels"]["panel-123"]["permissions"]["view"])
        self.assertNotIn(sensitive, json.dumps(restored._frame(restored.state["panels"]["panel-123"])))
        self.request("/panels/config", {"panelId": "panel-123", "permissions": {"view": True, "control": True}}, self.token)
        _, body = self.request("/device/state", token=self.device_token, device=True)
        self.assertEqual(body["frame"]["title"], sensitive)



    def navigation_frame(self):
        at = now_ms()
        record = {"kind": "waypoint", "id": "imported:checkpoint", "revision": "feature-r1"}
        return {"title": "TRAINING RIDGE CHECKPOINT", "layout": "navigation", "record": record,
                "bearing": {"degrees": 0, "distance": "111 m", "label": "Ridge checkpoint"}, "updatedAt": at,
                "buttons": [{"id": "navigation.arrived:checkpoint", "label": "ARRIVED"}, {"id": "panel.open:checkpoint", "label": "OPEN MAP"}],
                "context": {"teamId": "private-host-only"}, "mapInput": {"source": "operational-vectors", "record": record,
                  "target": {"lat": 45.001, "lon": -80, "label": "Ridge checkpoint"}, "position": {"lat": 45, "lon": -80.0005, "at": at},
                  "features": [
                    {"id": "imported:route", "label": "Imported route", "kind": "route", "points": [[-80.001, 44.9998], [-80.0005, 45], [-80, 45.001]]},
                    {"id": "imported:area", "label": "Imported area", "kind": "area", "points": [[-80.002, 44.999], [-79.998, 44.999], [-79.998, 45.002], [-80.002, 45.002], [-80.002, 44.999]]},
                    {"id": "recorded:track", "label": "Actual track", "kind": "track", "points": [[-80.001, 44.9999], [-80.0005, 45]]},
                    {"id": "saved:point", "label": "Saved checkpoint", "kind": "point", "points": [[-80.0005, 45.0006]]}]}}

    def test_offline_map_projects_actual_route_boundary_track_checkpoint_and_pins_touch(self):
        self.panel()
        self.request("/panels/config", {"panelId": "panel-123", "profile": "navigation"}, self.token)
        frame = self.navigation_frame()
        self.assertEqual(self.request("/panels/publish", {"frames": {"navigation": frame}}, self.token)[0], 200)
        _, body = self.request("/device/state", token=self.device_token, device=True)
        wire = body["frame"]; snippet = wire["mapSnippet"]
        self.assertNotIn("mapInput", wire); self.assertNotIn("context", wire)
        self.assertEqual(snippet["source"], "operational-vectors"); self.assertTrue(snippet["northUp"])
        self.assertEqual((snippet["width"], snippet["height"]), (304, 80))
        self.assertEqual({segment["kind"] for segment in snippet["segments"]}, {"area", "route", "track"})
        self.assertEqual(snippet["markers"][0]["label"], "Saved checkpoint")
        self.assertLess(snippet["target"][1], snippet["position"][1]); self.assertGreater(snippet["scale"]["pixels"], 0)
        for segment in snippet["segments"]:
            x0,y0,x1,y1=segment["points"]
            self.assertTrue(0<=x0<304 and 0<=x1<304 and 0<=y0<80 and 0<=y1<80)
        old_id=wire["frameId"]
        frame["record"]={**frame["record"],"id":"different:target","revision":"feature-r2"}
        frame["mapInput"]["record"]=frame["record"]
        self.request("/panels/publish", {"frames": {"navigation": frame}}, self.token)
        code,_=self.action(id="map-exact-touch",action="panel.open:checkpoint",profile="navigation",frameId=old_id,record=snippet["record"])
        self.assertEqual(code,200)
        command=self.request("/panels/commands",token=self.token)[1]["commands"][0]
        self.assertEqual(command["record"],snippet["record"])
        self.assertEqual(command["context"]["teamId"],"private-host-only")

    def test_map_revision_bounds_gps_age_and_cache_identity(self):
        frame=self.navigation_frame(); value=frame["mapInput"]; at=value["position"]["at"]
        clean=PanelService._clean_frame(frame)
        first=PanelService._project_map(clean["mapInput"],True,at)
        self.assertEqual(first["visualRevision"],PanelService._project_map(value,True,at+1000)["visualRevision"])
        self.assertEqual(PanelService._project_map(value,True,at+60001)["status"],"stale")
        self.assertEqual(PanelService._project_map(value,False,at)["status"],"stale")
        for mutate in (lambda f:f["record"].update(revision="other"),lambda f:f["mapInput"]["features"].extend(f["mapInput"]["features"]*3),lambda f:f["mapInput"]["target"].update(lat=float("nan")),lambda f:f["mapInput"]["position"].update(at=now_ms()+6000)):
            damaged=json.loads(json.dumps(frame)); mutate(damaged)
            with self.assertRaises(PanelError): PanelService._clean_frame(damaged)
        self.panel();self.request("/panels/config",{"panelId":"panel-123","profile":"navigation"},self.token)
        frame["mapInput"]["position"]["at"]=now_ms()-61000
        self.request("/panels/publish",{"frames":{"navigation":frame}},self.token)
        stale=self.request("/device/state",token=self.device_token,device=True)[1]["frame"]
        self.assertEqual(stale["mapSnippet"]["status"],"stale");self.assertIn("position",stale["mapSnippet"])
        self.assertNotIn("bearing",stale);self.assertEqual([b["id"] for b in stale["buttons"]],["panel.open:checkpoint"])
        frame["mapInput"]["position"]=None
        self.request("/panels/publish",{"frames":{"navigation":frame}},self.token)
        waiting=self.request("/device/state",token=self.device_token,device=True)[1]["frame"]
        self.assertEqual(waiting["mapSnippet"]["status"],"waiting");self.assertNotIn("position",waiting["mapSnippet"])

    def test_partial_publication_refreshes_only_explicit_roles_and_omissions_preserve_data(self):
        self.panel();owner=("xtoc","test-client-123")
        original=json.dumps(self.service.frames[owner],sort_keys=True); timestamp=self.service.last_publish[owner]
        self.assertEqual(self.request("/panels/publish",{"merge":True,"panelFrames":{"panel-123":{"frames":{"power":{"title":"Battery","updatedAt":now_ms()}}}}},self.token)[0],200)
        self.assertEqual(json.dumps(self.service.frames[owner],sort_keys=True),original)
        self.assertEqual(self.service.last_publish[owner],timestamp)
        self.service.last_frame_publish[(*owner,"radio")]=now_ms()-16000
        self.service.last_panel_frame_publish[(*owner,"panel-123","power")]=now_ms()-16000
        self.request("/panels/publish",{"merge":True,"frames":{"team":{"title":"New team"}},"panelFrames":{"panel-123":{"frames":{"navigation":{"title":"New target"}}}}},self.token)
        panel=self.service.state["panels"]["panel-123"]
        self.assertFalse(self.service._source_frame(panel,"radio")[1]);self.assertTrue(self.service._source_frame(panel,"team")[1])
        self.assertFalse(self.service._source_frame(panel,"power")[1]);self.assertTrue(self.service._source_frame(panel,"navigation")[1])
        before=json.dumps(self.service.frames,sort_keys=True,default=str) if False else json.dumps(self.service.frames[owner],sort_keys=True)
        self.assertEqual(self.request("/panels/publish",{"merge":True,"frames":{"team":{"title":"Must not apply"},"radio":{"actionResult":{"state":"invented"}}}},self.token)[0],400)
        self.assertEqual(json.dumps(self.service.frames[owner],sort_keys=True),before)

    def test_view_off_clears_custom_titles_cached_maps_takeover_and_results(self):
        self.panel();secret="Privateperson-Secret-source"
        frame=self.navigation_frame();frame["title"]=secret;frame["metric"]={"label":secret,"value":15};frame["trend"]={"label":secret,"values":[1,2]}
        frame["actionResult"]={"state":"complete","message":secret}
        self.request("/panels/config",{"panelId":"panel-123","profile":"navigation","profileName":secret,"layout":{"labels":{"title":secret,"navigation.title":secret},"colors":{secret:"#62edd8"}},"alertTakeover":{"enabled":True,"minPriority":"warning","holdSeconds":20}},self.token)
        self.request("/panels/publish",{"frames":{"navigation":frame,"alerts":{"title":secret,"priority":"critical","record":{"kind":"member","id":secret,"revision":"r1"},"updatedAt":now_ms()}}},self.token)
        self.request("/device/state",token=self.device_token,device=True)
        self.request("/panels/config",{"panelId":"panel-123","permissions":{"view":False,"control":True}},self.token)
        body=self.request("/device/state",token=self.device_token,device=True)[1]
        self.assertNotIn(secret,json.dumps(body));self.assertNotIn("mapSnippet",body["frame"]);self.assertNotIn("metric",body["frame"]);self.assertNotIn("trend",body["frame"])
        self.assertIsNone(body["lastResult"]);self.assertIsNone(body["actionResult"]);self.assertEqual(body["settings"]["profileName"],"")
        self.assertFalse(body["settings"]["viewEnabled"]);self.assertNotIn("labels",body["settings"]["layout"])
        self.assertNotIn("panel-123",self.service.takeovers)
        self.assertEqual(self.action(action="panel.profile",profile="power")[0],403)

    def test_fresh_color_check_requires_exact_job_calibration_and_fresh_saved_mode_proof(self):
        self.panel();panel=self.service.state["panels"]["panel-123"]
        self.service.job={"id":"color-job","panelId":panel["id"],"app":"xtoc","clientId":"test-client-123","port":"COM-TEST","state":"display-check","expiresAt":now_ms()+60000,"displayCheck":{"required":True,"calibrated":False,"awaitingProof":False,"mode":{"colorOrder":"bgr","invert":False}}}
        payload={"jobId":"color-job","panelId":panel["id"],"port":"COM-TEST","colorOrder":"rgb","invert":True,"confirm":False}
        before=json.dumps(panel,sort_keys=True)
        self.assertEqual(self.request("/panels/display-confirm",payload,self.token)[0],400);self.assertEqual(json.dumps(panel,sort_keys=True),before)
        headers={"X-XPanel-Settings-Saved":"1","X-XPanel-Calibrated":"1","X-XPanel-Color":"bgr","X-XPanel-Invert":"0"}
        body=self.request("/device/state",token=self.device_token,device=True,headers_extra=headers)[1]
        self.assertEqual(self.service.job["state"],"display-check");self.assertIn("displayTest",body)
        for patch in ({"jobId":"old-job"},{"port":"COM-OTHER"}):
            self.assertEqual(self.request("/panels/display-confirm",{**payload,**patch},self.token)[0],409)
            self.assertEqual(json.dumps(panel,sort_keys=True),before)
        self.assertEqual(self.request("/panels/display-confirm",payload,self.token)[0],200)
        self.assertFalse(panel["display"]["verified"])
        self.assertEqual(self.request("/panels/display-confirm",{**payload,"confirm":True},self.token)[0],200)
        self.assertEqual(self.service.job["state"],"activating")
        self.request("/device/state",token=self.device_token,device=True,headers_extra=headers)
        self.assertEqual(self.service.job["state"],"activating")
        self.request("/device/state",token=self.device_token,device=True,headers_extra={**headers,"X-XPanel-Color":"rgb","X-XPanel-Invert":"1"})
        self.assertEqual(self.service.job["state"],"activating")
        time.sleep(.01)
        self.request("/device/state",token=self.device_token,device=True,headers_extra={**headers,"X-XPanel-Color":"rgb","X-XPanel-Invert":"1","X-XPanel-Display-Verified":"1"})
        self.assertEqual(self.service.job["state"],"complete");self.assertEqual(self.service.job["step"],"ready")
        self.assertTrue(panel["display"]["verified"])
        self.assertTrue(PanelService(self.directory,tls_port=0,discovery_port=0).state["panels"][panel["id"]]["display"]["verified"])


    def test_revisionless_sos_age_never_resets_takeover_hold_timeout_or_dismissal(self):
        self.panel();observed=now_ms()-10000
        self.request("/panels/config", {"panelId":"panel-123","profile":"power","alertTakeover":{"enabled":True,"minPriority":"warning","holdSeconds":20}}, self.token)
        def publish(age, priority="warning", revision=None, at=observed):
            record={"kind":"member","id":"17"}
            if revision:record["revision"]=revision
            self.assertEqual(self.request("/panels/publish",{"frames":{"power":{"title":"Battery","updatedAt":observed},"alerts":{"title":"Team SOS","priority":priority,"record":record,"lines":[{"label":"Age","value":str(age)+"s"},{"label":"Event","value":"Need help"}],"updatedAt":at}}},self.token)[0],200)
            return self.request("/device/state",token=self.device_token,device=True)[1]
        self.assertTrue(publish(10)["frame"]["takeover"])
        initial=dict(self.service.takeovers["panel-123"])
        self.assertTrue(publish(11)["frame"]["takeover"])
        self.assertEqual(self.service.takeovers["panel-123"],initial)
        self.service.takeovers["panel-123"]["until"]=0
        self.assertEqual(publish(12)["profile"],"power")
        self.assertEqual(self.service.takeovers["panel-123"]["until"],0)
        self.assertTrue(publish(13,"critical")["frame"]["takeover"])
        self.assertEqual(self.action(id="dismiss-sos-age",action="panel.profile",profile="power")[0],200)
        self.assertEqual(publish(14,"critical")["profile"],"power")
        self.assertTrue(publish(15,"critical",at=observed+1000)["frame"]["takeover"])
        self.assertEqual(self.action(id="dismiss-sos-new-time",action="panel.profile",profile="power")[0],200)
        self.assertTrue(publish(16,"critical",revision="real-source-revision-2")["frame"]["takeover"])
        self.assertEqual(self.action(id="dismiss-sos-revision",action="panel.profile",profile="power")[0],200)
        self.assertEqual(publish(17,"critical",revision="real-source-revision-2")["profile"],"power")

    def test_legacy_alert_fallback_excludes_dynamic_age_and_elapsed_content(self):
        def frame(age,elapsed,event="Trigger activated"):
            return {"title":"Trigger","priority":"critical","lines":[{"label":"Age","value":age},{"label":"Elapsed time","value":elapsed},{"label":"Received","value":age},{"label":"Event","value":event}]}
        first=PanelService._alert_identity(frame("10s","4m"))
        self.assertEqual(first,PanelService._alert_identity(frame("11s","5m")))
        self.assertNotEqual(first,PanelService._alert_identity(frame("11s","5m","New trigger condition")))

if __name__ == "__main__":
    unittest.main()

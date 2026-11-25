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

from xpanel_host import PanelService, digest, now_ms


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
        self.service.last_publish[("xtoc", "test-client-123")] = now_ms() - 30000
        self.assertEqual(self.action()[0], 409)
        _, body = self.request("/device/state", token=self.device_token, device=True)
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
        info = {"ok": True, "product": "xpanel", "version": "0.1.0", "board": "cyd-ili9341", "buildId": "test-build", "deviceId": "panel-123"}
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
        info = {"ok": True, "product": "xpanel", "version": "0.1.0", "board": "cyd-ili9341", "buildId": "test-build", "deviceId": "panel-123"}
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


if __name__ == "__main__":
    unittest.main()

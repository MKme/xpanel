"""XPanel LAN host. Public source: https://github.com/MKme/xpanel

The existing X Suite helper owns the browser control plane. Paired displays use
a separate TLS listener with a root certificate transferred over USB. No cloud,
broker, runtime downloads, or application database replication is involved.
"""
from __future__ import annotations

import datetime as dt
import hashlib
import ipaddress
import json
import math
import os
import re
import queue
import secrets
import socket
import ssl
import subprocess
import sys
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlparse

VERSION = "0.1.0"
PROFILES = ("radio", "team", "alerts")
MAX_BODY = 65536


def now_ms():
    return int(time.time() * 1000)


def digest(value):
    return hashlib.sha256(str(value).encode()).hexdigest()


def text(value, limit=100):
    return str(value or "").replace("\x00", "")[:limit]


def default_data_dir():
    configured = os.environ.get("XPANEL_DATA_DIR")
    if configured:
        return Path(configured)
    base = Path(os.environ.get("LOCALAPPDATA") or os.environ.get("XDG_DATA_HOME") or (Path.home() / ".local" / "share"))
    return base / "MKME" / "XPanel"


def local_addresses():
    addresses = {"127.0.0.1"}
    try:
        addresses.update(socket.gethostbyname_ex(socket.gethostname())[2])
    except OSError:
        pass
    # Enumerate actual adapters without an internet connection or remote lookup.
    if sys.platform == "win32":
        try:
            result = subprocess.run(["ipconfig"], capture_output=True, timeout=8, creationflags=0x08000000)
            for match in re.findall(rb"(?:IPv4[^:\r\n]*):\s*(\d+\.\d+\.\d+\.\d+)", result.stdout):
                addresses.add(match.decode())
        except (OSError, subprocess.SubprocessError):
            pass
    candidates = sorted(a for a in addresses if not a.startswith("169.254.") and a != "0.0.0.0")
    # UDP connect asks the OS which interface it would use; it sends no packet.
    # Prefer that real LAN interface over virtual-machine adapters during USB setup.
    probe = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    try:
        probe.connect(("192.0.2.1", 9))
        preferred = probe.getsockname()[0]
        if preferred in candidates:
            candidates.remove(preferred)
            candidates.insert(0, preferred)
    except OSError:
        pass
    finally:
        probe.close()
    return candidates


class PanelError(Exception):
    def __init__(self, message, status=400, code="invalid_request"):
        super().__init__(message)
        self.status, self.code = status, code


class PanelTLSServer(ThreadingHTTPServer):
    """Accept TCP promptly; a missing TLS peer must never block other panels."""
    daemon_threads = True
    request_queue_size = 32

    def __init__(self, address, handler, context):
        self.tls_context = context
        self.tls_slots = threading.BoundedSemaphore(16)
        super().__init__(address, handler)

    def process_request(self, request, client_address):
        if not self.tls_slots.acquire(blocking=False):
            self.shutdown_request(request)
            return
        try:
            super().process_request(request, client_address)
        except Exception:
            self.tls_slots.release()
            self.shutdown_request(request)
            raise

    def process_request_thread(self, request, client_address):
        connection = request
        try:
            request.settimeout(5)
            connection = self.tls_context.wrap_socket(request, server_side=True, do_handshake_on_connect=False)
            connection.settimeout(5)
            connection.do_handshake()
            connection.settimeout(10)
            self.finish_request(connection, client_address)
        except (OSError, ssl.SSLError):
            pass  # Radio power loss and incomplete TLS handshakes are normal reconnects.
        except Exception:
            self.handle_error(connection, client_address)
        finally:
            self.shutdown_request(connection)
            self.tls_slots.release()


class PanelService:
    def __init__(self, data_dir=None, firmware_dir=None, tls_port=8114, discovery_port=8115):
        self.data_dir = Path(data_dir) if data_dir else default_data_dir()
        self.firmware_dir = Path(firmware_dir) if firmware_dir else self._firmware_path()
        self.tls_port, self.discovery_port = tls_port, discovery_port
        self.lock = threading.RLock()
        self.started = False
        self.error = ""
        self.job = {"state": "idle", "step": "ready", "message": "Connect a CYD by USB to set up a panel.", "progress": 0}
        self.frames = {}
        self.last_publish = {}
        self.last_seen = {}
        self.pending_devices = {}
        self.limits = {}
        self.stop_event = threading.Event()
        self.tls_server = None
        self.udp_socket = None
        self._load()

    @staticmethod
    def _firmware_path():
        roots = [Path(getattr(sys, "_MEIPASS", Path(__file__).parent)), Path(__file__).parent]
        for root in roots:
            candidate = root / "xpanel-firmware"
            if (candidate / "manifest.json").is_file():
                return candidate
        repository_firmware = Path(__file__).resolve().parent.parent / "firmware" / "releases"
        if (repository_firmware / "manifest.json").is_file():
            return repository_firmware
        return roots[0] / "xpanel-firmware"

    def _load(self):
        self.data_dir.mkdir(parents=True, exist_ok=True)
        try:
            self.state = json.loads((self.data_dir / "state.json").read_text(encoding="utf-8"))
            if self.state.get("format") != "xpanel-host/1":
                raise ValueError("Unsupported saved XPanel settings")
        except FileNotFoundError:
            self.state = {"format": "xpanel-host/1", "hostId": secrets.token_hex(12), "sessions": {}, "panels": {}, "commands": {}}
            self._save()
        # A process restart must never replay a partially executed command.
        for command in self.state["commands"].values():
            if command.get("state") in ("pending", "claimed"):
                command.update(state="expired", ok=False, message="Host restarted; tap again if this action is still needed.")
        self._save()

    def _save(self):
        temporary = self.data_dir / "state.json.new"
        temporary.write_text(json.dumps(self.state, separators=(",", ":")), encoding="utf-8")
        if os.name != "nt":
            temporary.chmod(0o600)
        os.replace(temporary, self.data_dir / "state.json")

    def _certificates(self):
        from cryptography import x509
        from cryptography.hazmat.primitives import hashes, serialization
        from cryptography.hazmat.primitives.asymmetric import ec
        from cryptography.x509.oid import NameOID

        key_path, ca_path = self.data_dir / "root-key.pem", self.data_dir / "root-ca.pem"
        epoch = dt.datetime.now(dt.timezone.utc)
        if key_path.exists() != ca_path.exists():
            raise ValueError("XPanel trust files are incomplete. Restore the saved host settings before reconnecting panels.")
        if not key_path.exists():
            root_key = ec.generate_private_key(ec.SECP256R1())
            name = x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, "XPanel " + self.state["hostId"])])
            root_ca = (x509.CertificateBuilder().subject_name(name).issuer_name(name).public_key(root_key.public_key())
                       .serial_number(x509.random_serial_number()).not_valid_before(dt.datetime(2020, 1, 1, tzinfo=dt.timezone.utc))
                       .not_valid_after(epoch + dt.timedelta(days=36500)).add_extension(x509.BasicConstraints(ca=True, path_length=0), critical=True)
                       .add_extension(x509.KeyUsage(False, False, False, False, False, True, True, False, False), critical=True)
                       .sign(root_key, hashes.SHA256()))
            key_path.write_bytes(root_key.private_bytes(serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8, serialization.NoEncryption()))
            ca_path.write_bytes(root_ca.public_bytes(serialization.Encoding.PEM))
            if os.name != "nt":
                key_path.chmod(0o600)
        root_key = serialization.load_pem_private_key(key_path.read_bytes(), password=None)
        root_ca = x509.load_pem_x509_certificate(ca_path.read_bytes())
        server_key = ec.generate_private_key(ec.SECP256R1())
        hostname = "xpanel-" + self.state["hostId"]
        name = x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, hostname)])
        self.addresses = local_addresses()
        sans = ([x509.DNSName(hostname), x509.DNSName("localhost")]
                + [x509.IPAddress(ipaddress.ip_address(a)) for a in self.addresses]
                + [x509.DNSName(a) for a in self.addresses])
        leaf = (x509.CertificateBuilder().subject_name(name).issuer_name(root_ca.subject).public_key(server_key.public_key())
                .serial_number(x509.random_serial_number()).not_valid_before(dt.datetime(2020, 1, 1, tzinfo=dt.timezone.utc))
                .not_valid_after(min(epoch + dt.timedelta(days=36500 - 1), root_ca.not_valid_after_utc)).add_extension(x509.SubjectAlternativeName(sans), critical=False)
                .add_extension(x509.BasicConstraints(ca=False, path_length=None), critical=True).sign(root_key, hashes.SHA256()))
        server_key_path, server_cert_path = self.data_dir / "server-key.pem", self.data_dir / "server-cert.pem"
        server_key_path.write_bytes(server_key.private_bytes(serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8, serialization.NoEncryption()))
        server_cert_path.write_bytes(leaf.public_bytes(serialization.Encoding.PEM))
        if os.name != "nt":
            server_key_path.chmod(0o600)
        self.ca_pem = ca_path.read_text(encoding="ascii")
        context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
        context.minimum_version = ssl.TLSVersion.TLSv1_2
        context.load_cert_chain(server_cert_path, server_key_path)
        return context

    def start(self):
        with self.lock:
            if self.started:
                return
            self.stop_event.clear()
            try:
                context = self._certificates()
                service = self

                class DeviceHandler(BaseHTTPRequestHandler):
                    def do_GET(self):
                        service._serve(self, device=True)

                    def do_POST(self):
                        service._serve(self, device=True)

                    def log_message(self, *_):
                        pass

                self.tls_server = PanelTLSServer(("0.0.0.0", self.tls_port), DeviceHandler, context)
                self.tls_port = self.tls_server.server_port
                threading.Thread(target=self.tls_server.serve_forever, name="xpanel-tls", daemon=True).start()
                self.udp_socket = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
                self.udp_socket.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
                self.udp_socket.bind(("0.0.0.0", self.discovery_port))
                self.discovery_port = self.udp_socket.getsockname()[1]
                self.udp_socket.settimeout(1)
                threading.Thread(target=self._discovery, name="xpanel-discovery", daemon=True).start()
                self.started, self.error = True, ""
            except Exception as exc:
                self.error = "Panel connection needs attention: " + text(exc, 220)
                if self.tls_server:
                    self.tls_server.shutdown()
                    self.tls_server.server_close()
                    self.tls_server = None

    def stop(self):
        self.stop_event.set()
        if self.tls_server:
            self.tls_server.shutdown()
            self.tls_server.server_close()
        if self.udp_socket:
            self.udp_socket.close()
        self.started = False

    def _discovery(self):
        checked_at = time.monotonic()
        while not self.stop_event.is_set():
            try:
                raw, peer = self.udp_socket.recvfrom(1024)
                request = json.loads(raw)
                if request.get("type") != "xpanel-discover" or request.get("hostId") != self.state["hostId"]:
                    continue
                # Discovery is only a hint. The panel still validates the pinned CA.
                probe = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
                try:
                    probe.connect(peer)
                    host = probe.getsockname()[0]
                finally:
                    probe.close()
                self.udp_socket.sendto(json.dumps({"type": "xpanel-host", "hostId": self.state["hostId"], "host": host,
                                                   "port": self.tls_port, "epoch": int(time.time())}).encode(), peer)
            except (OSError, ValueError, TypeError):
                pass
            if time.monotonic() - checked_at > 30:
                checked_at = time.monotonic()
                try:
                    if local_addresses() != self.addresses:
                        # Reissue only the server leaf; the paired root remains stable.
                        context = self._certificates()
                        self.tls_server.tls_context = context
                except Exception:
                    pass

    def _rate_limit(self, key, maximum=10, period=60):
        now = time.monotonic()
        timestamps = [t for t in self.limits.get(key, []) if now - t < period]
        if len(timestamps) >= maximum:
            raise PanelError("Please wait before trying again.", 429, "rate_limited")
        timestamps.append(now)
        self.limits[key] = timestamps

    @staticmethod
    def _bearer(handler):
        header = handler.headers.get("Authorization", "")
        return header[7:] if header.startswith("Bearer ") else ""

    def _session(self, token):
        token_hash = digest(token) if token else ""
        for session in self.state["sessions"].values():
            if token_hash and secrets.compare_digest(session["tokenHash"], token_hash):
                return session
        raise PanelError("Pair this application with the panel host.", 401, "pairing_required")

    def _panel_for_device(self, token):
        token_hash = digest(token) if token else ""
        for panel in list(self.pending_devices.values()) + list(self.state["panels"].values()):
            if token_hash and secrets.compare_digest(panel["tokenHash"], token_hash):
                return panel
        raise PanelError("Panel pairing is required.", 401, "unauthorized")

    def _owned(self, session, panel_id):
        panel = self.pending_devices.get(panel_id) or self.state["panels"].get(panel_id)
        if not panel or panel["ownerApp"] != session["app"] or panel["clientId"] != session["clientId"]:
            raise PanelError("This panel belongs to another paired application.", 403, "wrong_owner")
        return panel

    def _public_panel(self, panel):
        return {k: panel[k] for k in ("id", "name", "profile", "ownerApp", "clientId", "paired", "permissions")} | {
            "lastSeen": self.last_seen.get(panel["id"], 0), "online": now_ms() - self.last_seen.get(panel["id"], 0) < 8000,
            "frame": self._frame(panel)[0]}

    def _frame(self, panel):
        source = (panel["ownerApp"], panel["clientId"])
        fresh = now_ms() - self.last_publish.get(source, 0) < 15000
        frame = self.frames.get(source, {}).get(panel["profile"])
        if not frame:
            frame = {"title": panel["profile"].title(), "lines": [{"label": "Application", "value": "Waiting for " + panel["ownerApp"].upper()}], "buttons": [], "updatedAt": 0}
        return frame, fresh

    def _firmware(self):
        try:
            manifest = json.loads((self.firmware_dir / "manifest.json").read_text(encoding="utf-8"))
            boards = manifest.get("boards", [])
            if isinstance(boards, dict):
                boards = [dict(value, id=key) for key, value in boards.items()]
            return dict(manifest, available=bool(boards), boards=[dict(b, label=b.get("label") or b.get("name") or b.get("id")) for b in boards])
        except (OSError, ValueError):
            return {"available": False, "version": VERSION, "boards": [], "message": "Install the current application package to include CYD firmware."}

    @staticmethod
    def usb_ports():
        try:
            from serial.tools import list_ports
            return [{"port": p.device, "description": p.description, "vid": p.vid, "pid": p.pid}
                    for p in list_ports.comports() if p.vid is not None]
        except ImportError:
            return []

    def _bootstrap(self, handler, payload):
        app, client_id = payload.get("app"), text(payload.get("clientId"), 100)
        if app not in ("xtoc", "xcom") or not re.fullmatch(r"[\w.-]{8,100}", client_id):
            raise PanelError("Choose a valid application identity.")
        peer = ipaddress.ip_address(handler.client_address[0])
        token = self._bearer(handler)
        if token:
            try:
                existing = self._session(token)
                if existing["app"] == app and existing["clientId"] == client_id:
                    return {"ok": True, "token": token, "hostId": self.state["hostId"]}
            except PanelError:
                pass
        local = peer.is_loopback
        if not local:
            self._rate_limit((str(peer), "bootstrap"), 5, 60)
            code = str(payload.get("pairCode") or "")
            pending = self.job
            if not (pending.get("state") == "pairing" and pending.get("expiresAt", 0) > now_ms()
                    and code and secrets.compare_digest(code, pending.get("pairCode", ""))):
                raise PanelError("Enter the pairing code shown on the USB-connected panel.", 403, "pairing_required")
            pending_panel = self.pending_devices.get(pending.get("panelId")) or self.state["panels"].get(pending.get("panelId"), {})
            if pending_panel.get("ownerApp") != app or pending_panel.get("clientId") != client_id:
                raise PanelError("Pair using the application that started setup.", 403, "wrong_owner")
        token = secrets.token_urlsafe(32)
        session = {"app": app, "clientId": client_id, "name": text(payload.get("name")), "tokenHash": digest(token)}
        self.state["sessions"][app + ":" + client_id] = session
        self._save()
        return {"ok": True, "token": token, "hostId": self.state["hostId"]}

    def _expire_commands(self):
        changed = False
        for command in self.state["commands"].values():
            if command["state"] in ("pending", "claimed") and command["expiresAt"] < now_ms():
                command.update(state="expired", ok=False, message="Action expired. Reconnect the application and tap again.")
                changed = True
        if changed:
            self._save()

    def management(self, handler, path, payload, query):
        if path == "/panels/session" and handler.command == "POST":
            return self._bootstrap(handler, payload)
        session = self._session(self._bearer(handler))
        self._expire_commands()
        if handler.command == "GET":
            if path == "/panels/status":
                return {"ok": True, "version": VERSION, "hostId": self.state["hostId"], "tlsPort": self.tls_port,
                        "addresses": getattr(self, "addresses", []), "panels": [self._public_panel(p) for p in (self.state["panels"] | self.pending_devices).values()
                            if p["ownerApp"] == session["app"] and p["clientId"] == session["clientId"]],
                        "usbPorts": self.usb_ports(), "firmware": self._firmware(), "setupJob": self._public_job(session), "error": self.error}
            if path == "/panels/setup":
                return {"ok": True, "job": self._public_job(session)}
            if path == "/panels/commands":
                if query.get("clientId", [session["clientId"]])[0] != session["clientId"]:
                    raise PanelError("Application identity does not match.", 403)
                commands = [c for c in self.state["commands"].values() if c["state"] == "pending"
                            and c["clientId"] == session["clientId"] and c["app"] == session["app"]]
                for command in commands:
                    command["state"] = "claimed"
                if commands:
                    self._save()
                return {"ok": True, "commands": commands}
        if handler.command != "POST":
            raise PanelError("Unknown panel endpoint.", 404)
        if payload.get("clientId", session["clientId"]) != session["clientId"] or payload.get("app", session["app"]) != session["app"]:
            raise PanelError("Application identity does not match.", 403)
        if path == "/panels/setup":
            return self._setup(session, payload)
        if path == "/panels/pair":
            panel = self._owned(session, payload.get("panelId"))
            self._rate_limit((session["clientId"], "pair"), 5, 60)
            if self.job.get("state") != "pairing" or self.job.get("panelId") != panel["id"] or self.job.get("expiresAt", 0) < now_ms():
                raise PanelError("Start USB setup again to get a new pairing code.")
            code = str(payload.get("code") or "")
            if not code or not secrets.compare_digest(code, self.job.get("pairCode", "")):
                raise PanelError("The code does not match the panel screen.", 403, "invalid_code")
            self._configure(panel, payload)
            panel["paired"] = True
            self.state["panels"][panel["id"]] = panel
            self.pending_devices.pop(panel["id"], None)
            self._save()
            self.job.update(state="activating", step="saving", message="Waiting for the display to save its accepted pairing...", progress=95,
                            panelId=panel["id"], app=session["app"], clientId=session["clientId"])
            self.job.pop("pairCode", None)
            return {"ok": True, "panel": self._public_panel(panel)}
        if path == "/panels/config":
            panel = self._owned(session, payload.get("panelId"))
            self._configure(panel, payload)
            self._save()
            return {"ok": True, "panel": self._public_panel(panel)}
        if path == "/panels/remove":
            panel = self._owned(session, payload.get("panelId"))
            self.state["panels"].pop(panel["id"], None)
            self.pending_devices.pop(panel["id"], None)
            self._save()
            return {"ok": True}
        if path == "/panels/publish":
            frames = payload.get("frames")
            if not isinstance(frames, dict) or set(frames) - set(PROFILES):
                raise PanelError("Choose a supported panel layout.")
            clean = {profile: self._clean_frame(frame) for profile, frame in frames.items()}
            key = (session["app"], session["clientId"])
            self.frames[key], self.last_publish[key] = clean, now_ms()
            return {"ok": True}
        if path == "/panels/result":
            command = self.state["commands"].get(payload.get("id"))
            if not command or command["clientId"] != session["clientId"] or command["app"] != session["app"]:
                raise PanelError("Unknown panel action.", 404)
            if command["state"] in ("pending", "claimed"):
                command.update(state="complete" if payload.get("ok") is True else "failed", ok=payload.get("ok") is True,
                               message=text(payload.get("message"), 140))
                self._save()
            return {"ok": True}
        raise PanelError("Unknown panel endpoint.", 404)

    def _public_job(self, session):
        if self.job.get("clientId") and (self.job.get("clientId") != session["clientId"] or self.job.get("app") != session["app"]):
            return {"state": "busy", "message": "Another application is setting up a panel.", "progress": 0}
        return {k: v for k, v in self.job.items() if k not in ("app", "clientId")}

    @staticmethod
    def _configure(panel, payload):
        profile = payload.get("profile", panel["profile"])
        if profile not in PROFILES:
            raise PanelError("Choose Radio Console, Team Watch or Alerts.")
        replacement = {"profile": profile, "name": text(payload.get("name", panel["name"]), 40) or "XPanel"}
        if "permissions" in payload:
            permissions = payload["permissions"]
            if not isinstance(permissions, dict):
                raise PanelError("Invalid panel permissions.")
            replacement["permissions"] = {"view": True, "control": permissions.get("control") is True}
        panel.update(replacement)

    @staticmethod
    def _clean_frame(frame):
        if not isinstance(frame, dict):
            raise PanelError("Invalid panel content.")
        lines, buttons = frame.get("lines", []), frame.get("buttons", [])
        if not isinstance(lines, list) or len(lines) > 4 or not isinstance(buttons, list) or len(buttons) > 4:
            raise PanelError("A panel page supports four readings and four buttons.")
        clean_lines = []
        for line in lines:
            if not isinstance(line, dict):
                raise PanelError("Invalid reading.")
            clean_lines.append({"label": text(line.get("label"), 25), "value": text(line.get("value"), 100), "tone": text(line.get("tone"), 16)})
        clean_buttons = []
        for button in buttons:
            if not isinstance(button, dict) or not re.fullmatch(r"[A-Za-z0-9_.:-]{1,80}", str(button.get("id", ""))):
                raise PanelError("Invalid button action.")
            clean_buttons.append({"id": button["id"], "label": text(button.get("label"), 20), "confirm": button.get("confirm") is True})
        updated = frame.get("updatedAt") or now_ms()
        if isinstance(updated, bool) or not isinstance(updated, (int, float)) or not math.isfinite(updated) or updated < 0:
            raise PanelError("Invalid reading timestamp.")
        return {"title": text(frame.get("title"), 35), "lines": clean_lines, "buttons": clean_buttons,
                "updatedAt": int(updated)}

    def device(self, handler, path, payload):
        panel = self._panel_for_device(self._bearer(handler))
        self.last_seen[panel["id"]] = now_ms()
        self._expire_commands()
        if handler.command == "GET" and path == "/device/state":
            if self.pending_devices.get(panel["id"]) is panel:
                panel["_usbProofAt"] = now_ms()
            if panel["paired"] and handler.headers.get("X-XPanel-Settings-Saved") == "1":
                if self.job.get("panelId") == panel["id"] and self.job.get("state") == "activating":
                    self.job.update(state="complete", step="paired", message="Panel connected. Its saved pairing reconnects automatically.", progress=100)
            frame, fresh = self._frame(panel)
            if not panel["paired"]:
                frame = {"title": "Confirm pairing", "lines": [{"label": "Code", "value": self.job.get("pairCode", "Restart USB setup")}], "buttons": [], "updatedAt": now_ms()}
            elif not panel["permissions"].get("control") or not fresh:
                frame = dict(frame, buttons=[])
            commands = [c for c in self.state["commands"].values() if c["panelId"] == panel["id"]]
            last = max(commands, key=lambda c: c["createdAt"]) if commands else None
            return {"ok": True, "panelId": panel["id"], "paired": panel["paired"], "profile": panel["profile"],
                    "frame": frame, "sourceOnline": fresh, "epoch": int(time.time()), "lastResult": last}
        if handler.command != "POST" or path != "/device/action":
            raise PanelError("Unknown device endpoint.", 404)
        if not panel["paired"]:
            raise PanelError("Confirm the pairing code in the application.", 403, "unpaired")
        command_id = str(payload.get("id") or "")
        if not re.fullmatch(r"[A-Za-z0-9_.:-]{8,120}", command_id):
            raise PanelError("Invalid action identity.")
        existing = self.state["commands"].get(command_id)
        if existing:
            if existing["panelId"] != panel["id"]:
                raise PanelError("Action identity belongs to another panel.", 403)
            return {"ok": True, "id": command_id, "state": existing["state"], "message": existing.get("message", "")}
        self._rate_limit((panel["id"], "action"), 20, 10)
        created = payload.get("createdAt")
        if isinstance(created, bool) or not isinstance(created, (int, float)) or not math.isfinite(created) or abs(now_ms() - created) > 30000:
            raise PanelError("Action expired. Refresh the panel and try again.", 409, "expired")
        if payload.get("action") == "panel.profile":
            if payload.get("profile") not in PROFILES:
                raise PanelError("Unknown panel layout.")
            panel["profile"] = payload["profile"]
            self.state["commands"][command_id] = {"id": command_id, "panelId": panel["id"], "app": panel["ownerApp"],
                "clientId": panel["clientId"], "profile": panel["profile"], "action": "panel.profile", "createdAt": now_ms(),
                "expiresAt": now_ms() + 30000, "state": "complete", "ok": True, "message": "Layout changed."}
            self._save()
            return {"ok": True, "id": command_id, "state": "complete", "message": "Layout changed."}
        if not panel["permissions"].get("control"):
            raise PanelError("This panel is configured for viewing.", 403, "read_only")
        frame, fresh = self._frame(panel)
        if not fresh:
            raise PanelError("Reconnect the owning application before using this action.", 409, "source_offline")
        if payload.get("profile") != panel["profile"] or payload.get("action") not in [b["id"] for b in frame.get("buttons", [])]:
            raise PanelError("This action has changed. Refresh the panel and try again.", 409, "stale_action")
        command = {"id": command_id, "panelId": panel["id"], "app": panel["ownerApp"], "clientId": panel["clientId"],
                   "profile": panel["profile"], "action": payload["action"], "createdAt": now_ms(), "expiresAt": now_ms() + 30000,
                   "state": "pending", "message": "Waiting for application"}
        self.state["commands"][command_id] = command
        completed = [key for key, value in self.state["commands"].items() if value["state"] not in ("pending", "claimed")]
        for key in completed[:-200]:
            del self.state["commands"][key]
        self._save()
        return {"ok": True, "id": command_id, "state": "pending", "message": "Waiting for application"}

    def _setup(self, session, payload):
        if self.error or not self.started:
            raise PanelError(self.error or "Panel connection is starting. Retry in a moment.", 503)
        if self.job.get("state") in ("running", "pairing", "activating") and self.job.get("expiresAt", now_ms() + 1) > now_ms():
            raise PanelError("Finish the current panel setup first.", 409, "busy")
        port = payload.get("port")
        if port not in [p["port"] for p in self.usb_ports()]:
            raise PanelError("Connect the CYD by USB and select its detected port.")
        manifest = self._firmware()
        board = next((b for b in manifest["boards"] if b.get("id") == payload.get("board")), None)
        if not board:
            raise PanelError("Choose an included CYD board profile.")
        ssid, password = payload.get("ssid"), payload.get("password", "")
        if not isinstance(ssid, str) or not 1 <= len(ssid.encode()) <= 32 or not isinstance(password, str) or len(password.encode()) > 64:
            raise PanelError("Enter the display's Wi-Fi network and password.")
        self.job = {"id": secrets.token_hex(8), "state": "running", "step": "connecting", "message": "Checking the connected display...", "progress": 5,
                    "app": session["app"], "clientId": session["clientId"], "expiresAt": now_ms() + 600000}
        threading.Thread(target=self._setup_worker, args=(session.copy(), dict(payload), dict(board)), name="xpanel-setup", daemon=True).start()
        return {"ok": True, "job": self._public_job(session)}

    def _progress(self, step, message, progress):
        with self.lock:
            self.job.update(step=step, message=message, progress=progress)

    @staticmethod
    def _serial_request(port, payload, wait=4):
        import serial
        device = serial.Serial(port=None, baudrate=115200, timeout=0.2, write_timeout=3)
        device.dtr, device.rts = False, False
        device.port = port
        with device:
            time.sleep(0.2)
            device.reset_input_buffer()
            device.write((json.dumps(payload, separators=(",", ":")) + "\n").encode())
            device.flush()
            deadline = time.monotonic() + wait
            while time.monotonic() < deadline:
                line = device.readline()
                try:
                    response = json.loads(line)
                    if isinstance(response, dict) and "ok" in response and response.get("op") == payload.get("op"):
                        return response
                except (ValueError, UnicodeDecodeError):
                    pass
        raise ValueError("The display did not answer. Check its USB connection, then retry.")

    def _esptool(self, args):
        if getattr(sys, "frozen", False):
            tool = Path(getattr(sys, "_MEIPASS", Path(sys.executable).parent)) / "xpanel-tools" / "esptool.exe"
            if not tool.is_file():
                raise ValueError("The packaged firmware installer is missing. Install the current application package.")
            command = [str(tool)] + args
        else:
            tool = self._source_esptool()
            command = [sys.executable, "-u", "-B", str(tool)] + args
        process = subprocess.Popen(command, stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
                                   creationflags=0x08000000 if sys.platform == "win32" else 0)
        chunks = queue.Queue()
        def read_output():
            while True:
                chunk = process.stdout.read1(2048)
                if not chunk:
                    break
                chunks.put(chunk.decode("utf-8", errors="replace"))
        reader = threading.Thread(target=read_output, name="xpanel-installer-progress", daemon=True)
        reader.start()
        deadline, transcript = time.monotonic() + 900, ""
        while process.poll() is None or reader.is_alive() or not chunks.empty():
            try:
                transcript = (transcript + chunks.get(timeout=0.2))[-16000:]
                matches = re.findall(r"\((\d+)\s*%\)", transcript)
                if matches:
                    percent = min(100, int(matches[-1]))
                    if "read_flash" in args:
                        self._progress("backup", f"Saving original firmware: {percent}% (USB backup, device unchanged)", 5 + percent * 0.30)
                    elif "write_flash" in args:
                        self._progress("firmware", f"Installing and verifying firmware: {percent}%", 40 + percent * 0.30)
            except queue.Empty:
                pass
            if time.monotonic() > deadline:
                process.kill()
                raise ValueError("USB operation timed out. Keep the display connected and retry setup.")
        reader.join(timeout=1)
        if process.returncode:
            raise ValueError("Firmware installation could not finish. Check USB, then retry from Panels.")

    def _source_esptool(self):
        # Linux bundles carry the established tool and its dependencies locally.
        bundled = Path(__file__).parent / "xpanel-tools" / "esptool.py"
        if bundled.is_file():
            return bundled
        # Development uses the owner's established offline PlatformIO tool.
        tool = Path.home() / ".platformio" / "packages" / "tool-esptoolpy" / "esptool.py"
        if tool.is_file():
            return tool
        try:
            import esptool
            return Path(esptool.__file__).parent.parent / "esptool.py"
        except ImportError:
            raise ValueError("The packaged firmware installer is missing. Install the current application package.")

    def _board_files(self, board):
        segments = board.get("segments") or [{"offset": "0x0", "file": board.get("file"), "sha256": board.get("sha256")}]
        verified = []
        for segment in segments:
            path = (self.firmware_dir / str(segment.get("file") or segment.get("path") or "")).resolve()
            if not path.is_relative_to(self.firmware_dir.resolve()) or not path.is_file():
                raise ValueError("The included firmware files are incomplete. Reinstall the application package.")
            expected = segment.get("sha256")
            if not expected or not secrets.compare_digest(hashlib.sha256(path.read_bytes()).hexdigest(), expected):
                raise ValueError("The included firmware failed its integrity check. Reinstall the application package.")
            offset = int(str(segment.get("offset", "0x0")), 0)
            if offset < 0 or offset + path.stat().st_size > 4 * 1024 * 1024:
                raise ValueError("Firmware segment is outside the supported CYD flash.")
            end = offset + path.stat().st_size
            if offset < 0xe000 and end > 0x9000:
                raise ValueError("Firmware segment would overwrite saved display settings.")
            if any(offset < old_offset + old_path.stat().st_size and end > old_offset for old_offset, old_path in verified):
                raise ValueError("Firmware segments overlap.")
            verified.append((offset, path))
        return verified

    def _setup_worker(self, session, payload, board):
        pending_id = None
        try:
            port = payload["port"]
            segments = self._board_files(board)
            try:
                info = self._serial_request(port, {"op": "info"})
            except Exception:
                info = {}
            with self.lock:
                previous = self.state["panels"].get(info.get("deviceId"))
                if previous and (previous["ownerApp"] != session["app"] or previous["clientId"] != session["clientId"]):
                    raise ValueError("Remove this panel from its owning application before pairing it here.")
            expected_build = board.get("buildId") or self._firmware().get("buildId")
            if not (info.get("product") == "xpanel" and info.get("version") == VERSION and info.get("board") == board["id"]
                    and expected_build and info.get("buildId") == expected_build):
                # Preserve the complete original image before replacing firmware.
                backup_dir = self.data_dir / "usb-backups"
                backup_dir.mkdir(exist_ok=True)
                backup = backup_dir / ("cyd-" + time.strftime("%Y%m%d-%H%M%S") + "-" + secrets.token_hex(3) + ".bin")
                self._progress("backup", "Saving the display's current firmware before installation...", 15)
                self._esptool(["--chip", "esp32", "--port", port, "--baud", "230400", "read_flash", "0", "0x400000", str(backup)])
                if not backup.is_file() or backup.stat().st_size != 4 * 1024 * 1024:
                    raise ValueError("The original firmware backup is incomplete. Installation has stopped.")
                self._progress("firmware", "Installing the included XPanel firmware...", 40)
                args = ["--chip", "esp32", "--port", port, "--baud", "230400", "write_flash", "--flash_size", "4MB"]
                for offset, path in segments:
                    args.extend([hex(offset), str(path)])
                self._esptool(args)
                time.sleep(2)
                info = self._serial_request(port, {"op": "info"}, wait=8)
            if not (info.get("product") == "xpanel" and info.get("version") == VERSION and info.get("board") == board["id"]
                    and info.get("buildId") == expected_build):
                raise ValueError("The display did not report XPanel firmware after installation.")
            panel_id = text(info.get("deviceId"), 80)
            if not re.fullmatch(r"[\w.-]{6,80}", panel_id):
                raise ValueError("The display did not supply a valid device identity.")
            with self.lock:
                previous = self.state["panels"].get(panel_id)
                if previous and (previous["ownerApp"] != session["app"] or previous["clientId"] != session["clientId"]):
                    raise ValueError("Remove this panel from its owning application before pairing it here.")
                secret = secrets.token_urlsafe(32)
                pair_code = f"{secrets.randbelow(1000000):06d}"
                self.pending_devices[panel_id] = {"id": panel_id, "name": text(payload.get("name"), 40) or "CYD Panel",
                    "profile": "radio", "ownerApp": session["app"], "clientId": session["clientId"], "paired": False,
                    "permissions": {"view": True, "control": True}, "tokenHash": digest(secret)}
                pending_id = panel_id
            self._progress("wifi", "Saving Wi-Fi and this host's pairing certificate on the display...", 75)
            hosts = [a for a in self.addresses if a != "127.0.0.1"]
            if not hosts:
                raise ValueError("Connect this computer to the LAN, then retry panel setup.")
            response = self._serial_request(port, {"op": "provision", "ssid": payload["ssid"], "password": payload.get("password", ""),
                "hostId": self.state["hostId"], "host": hosts[0], "port": self.tls_port, "caPem": self.ca_pem,
                "deviceId": panel_id, "token": secret, "pairCode": pair_code, "epoch": int(time.time())}, wait=10)
            if response.get("ok") is not True:
                raise ValueError("The display could not save its connection settings.")
            provisioned_at = now_ms()
            with self.lock:
                self.job.update(state="pairing", step="connecting", message="Connecting over Wi-Fi. USB pairing completes automatically when the display reaches its trusted host.", progress=85,
                                panelId=panel_id, pairCode=pair_code, expiresAt=now_ms() + 300000)
            # The operator selected this physical USB device and authorized setup.
            # A request using the unique USB-transferred token proves possession;
            # no separate code entry is needed for this already trusted USB path.
            deadline = time.monotonic() + 90
            while time.monotonic() < deadline:
                with self.lock:
                    candidate = self.pending_devices.get(panel_id)
                    if candidate and candidate.get("_usbProofAt", 0) >= provisioned_at:
                        self._configure(candidate, {"profile": payload.get("profile", "radio"), "name": payload.get("name", "CYD Panel")})
                        candidate["paired"] = True
                        candidate.pop("_usbProofAt", None)
                        self.state["panels"][panel_id] = candidate
                        self.pending_devices.pop(panel_id, None)
                        self._save()
                        self.job.update(state="activating", step="saving", message="Display verified over LAN. Saving its accepted pairing...", progress=95)
                        self.job.pop("pairCode", None)
                        break
                    if self.job.get("state") in ("activating", "complete"):
                        break
                time.sleep(0.2)
            else:
                raise ValueError("The display could not reach its trusted host. Check the 2.4 GHz Wi-Fi details and local network access, then retry.")
        except Exception as exc:
            with self.lock:
                if pending_id:
                    self.pending_devices.pop(pending_id, None)
                self.job.update(state="failed", step="attention", message=text(exc, 240), progress=0)
        finally:
            payload.clear()

    @staticmethod
    def _origin_allowed(handler):
        origin = handler.headers.get("Origin")
        if not origin:
            return True
        parsed = urlparse(origin)
        hostname = (parsed.hostname or "").lower()
        return parsed.scheme in ("http", "https") and (hostname in ("localhost", "127.0.0.1", "::1", "mkme.org", "www.mkme.org"))

    def _serve(self, handler, device=False):
        origin = handler.headers.get("Origin")
        try:
            if not device and not ipaddress.ip_address(handler.client_address[0]).is_loopback and not isinstance(handler.connection, ssl.SSLSocket):
                raise PanelError("Open Panels in the installed XTOC or XCOM application on the USB-connected computer.", 403, "local_host_required")
            if not device and not self._origin_allowed(handler):
                raise PanelError("Open Panels from your installed XTOC or XCOM application.", 403, "untrusted_origin")
            parsed = urlparse(handler.path)
            size = int(handler.headers.get("Content-Length", "0"))
            if size < 0 or size > MAX_BODY:
                raise PanelError("Panel request is too large.", 413)
            if handler.command == "POST" and handler.headers.get("Content-Type", "").split(";")[0] != "application/json":
                raise PanelError("Use a JSON panel request.", 415)
            payload = json.loads(handler.rfile.read(size)) if size else {}
            if not isinstance(payload, dict):
                raise PanelError("Invalid panel request.")
            with self.lock:
                response = self.device(handler, parsed.path, payload) if device else self.management(handler, parsed.path, payload, parse_qs(parsed.query))
            code = 200
        except PanelError as exc:
            response, code = {"ok": False, "error": str(exc), "code": exc.code}, exc.status
        except (ValueError, TypeError, KeyError):
            response, code = {"ok": False, "error": "Invalid panel request.", "code": "invalid_request"}, 400
        except Exception:
            response, code = {"ok": False, "error": "Panel service needs attention. Retry from Panels.", "code": "service_error"}, 500
        raw = json.dumps(response, separators=(",", ":")).encode()
        handler.send_response(code)
        handler.send_header("Content-Type", "application/json")
        handler.send_header("Content-Length", str(len(raw)))
        handler.send_header("Cache-Control", "no-store")
        if origin and not device and self._origin_allowed(handler):
            handler.send_header("Access-Control-Allow-Origin", origin)
            handler.send_header("Vary", "Origin")
            handler.send_header("Access-Control-Allow-Private-Network", "true")
        handler.end_headers()
        try:
            handler.wfile.write(raw)
        except (BrokenPipeError, ConnectionResetError):
            pass

    def handle(self, handler):
        if not urlparse(handler.path).path.startswith("/panels/"):
            return False
        self.start()
        self._serve(handler)
        return True


_default = None
_default_lock = threading.Lock()


def handle_panel_request(handler):
    global _default
    if not urlparse(handler.path).path.startswith("/panels/"):
        return False
    with _default_lock:
        if _default is None:
            _default = PanelService()
    return _default.handle(handler)


def stop_panel_service():
    if _default:
        _default.stop()

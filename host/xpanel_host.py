"""XPanel LAN host. Public source: https://github.com/MKme/xpanel

The existing X Suite helper owns the browser control plane. Paired displays use
a separate TLS listener with a root certificate transferred over USB. No cloud,
broker, runtime downloads, or application database replication is involved.
"""
from __future__ import annotations

import copy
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
PROFILES = ("radio", "team", "dispatch", "alerts", "power", "navigation", "supply")
RESULT_STATES = ("pending", "accepted", "complete", "queued", "dispatching", "transmitted", "bearer-acknowledged", "operator-acknowledged", "acknowledged", "delivered", "failed", "expired", "cancelled", "closed", "paused", "unknown")
MAX_BODY = 65536
BODY_READ_TIMEOUT = 3.0


def now_ms():
    return int(time.time() * 1000)


def digest(value):
    return hashlib.sha256(str(value).encode()).hexdigest()


def text(value, limit=100):
    return str("" if value is None else value).replace("\x00", "")[:limit]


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
        self.panel_frames = {}
        self.last_panel_publish = {}
        self.delivered_frames = {}
        self.takeovers = {}
        self.display_tests = {}
        self.display_diagnostics = {}
        self.last_publish = {}
        self.last_frame_publish = {}
        self.last_panel_frame_publish = {}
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

    def _settings(self, panel):
        result = {"binding": {}, "profileName": "", "theme": {}, "layout": {}, "alertTakeover": {"enabled": False, "minPriority": "critical", "holdSeconds": 20}, "display": {}, "configRevision": panel.get("configRevision", 0)}
        for key in ("binding", "profileName", "theme", "layout", "buttons", "alertTakeover", "display"):
            if key in panel:
                result[key] = copy.deepcopy(panel[key])
        result["priorityAlerts"] = result["alertTakeover"]["enabled"]
        return result

    def _device_settings(self, panel):
        # Record bindings and permissions remain host-owned; the display only needs rendering settings.
        settings = self._settings(panel)
        if panel.get("permissions", {}).get("view") is False:
            return {"profileName": "", "theme": settings["theme"], "display": settings["display"], "layout": {"colors": {key: value for key, value in settings["layout"].get("colors", {}).items() if key in ("accent", "text", "background", "panel", "muted", "border")}}, "configRevision": settings["configRevision"], "viewEnabled": False}
        return {"profileName": settings["profileName"], "theme": settings["theme"], "display": settings["display"],
                "layout": {key: value for key, value in settings["layout"].items() if key in ("colors", "labels")},
                "configRevision": settings["configRevision"]}

    @staticmethod
    def _binding_for(panel, profile):
        bindings = panel.get("layout", {}).get("bindings", {})
        if profile in bindings:
            return copy.deepcopy(bindings[profile])
        binding = panel.get("binding", {})
        return copy.deepcopy(binding) if binding.get("role", profile) == profile else {}

    def _public_panel(self, panel):
        frame, fresh = self._frame(panel)
        return {k: panel[k] for k in ("id", "name", "profile", "ownerApp", "clientId", "paired", "permissions")} | self._settings(panel) | {
            "lastSeen": self.last_seen.get(panel["id"], 0), "online": now_ms() - self.last_seen.get(panel["id"], 0) < 8000,
            "sourceOnline": fresh, "activeProfile": frame.get("profile", panel["profile"]), "frame": frame,
            "displayDiagnostics": copy.deepcopy(self.display_diagnostics.get(panel["id"], {}))}

    def _source_frame(self, panel, profile):
        owner = (panel["ownerApp"], panel["clientId"])
        key = (*owner, panel["id"])
        specific = self.panel_frames.get(key, {})
        if profile in specific:
            return copy.deepcopy(specific[profile]), now_ms() - self.last_panel_frame_publish.get((*key, profile), self.last_panel_publish.get(key, 0)) < 15000
        binding = self._binding_for(panel, profile)
        if binding.get("sourceId") or binding.get("id"):
            return {"title": profile.title(), "lines": [{"label": "Source", "value": binding.get("label") or "Selected record"}, {"label": "State", "value": "Waiting for current data"}], "buttons": [], "updatedAt": 0}, False
        frame = self.frames.get(owner, {}).get(profile)
        if not frame:
            return {"title": profile.title(), "lines": [{"label": "Application", "value": "Waiting for " + panel["ownerApp"].upper()}], "buttons": [], "updatedAt": 0}, False
        return copy.deepcopy(frame), now_ms() - self.last_frame_publish.get((*owner, profile), self.last_publish.get(owner, 0)) < 15000

    @staticmethod
    def _alert_identity(alert):
        record = alert.get("record") or {}
        if record.get("revision"):
            event = ["revision", record.get("kind"), record.get("id"), record["revision"]]
        elif record.get("id"):
            # updatedAt is the source observation time, not the publishing clock.
            # Age/elapsed rows change while the same SOS or trigger remains active.
            event = ["observation", record.get("kind"), record["id"], alert.get("updatedAt", 0)]
        else:
            stable = [line for line in alert.get("lines", []) if not re.search(r"age|elapsed|since|uptime|clock|received|reported|observed|updated|time", str(line.get("label", "")), re.IGNORECASE)]
            event = ["content", alert.get("title"), alert.get("updatedAt", 0), stable]
        return digest(json.dumps([event, alert.get("priority")], sort_keys=True))

    def _frame(self, panel):
        profile = panel["profile"]
        if panel.get("permissions", {}).get("view") is False:
            self.takeovers.pop(panel["id"], None)
            return {"title": "Display paused", "lines": [{"label": "Viewing", "value": "Disabled in the application"}], "buttons": [], "updatedAt": 0, "profile": profile, "baseProfile": profile}, False
        frame, fresh = self._source_frame(panel, profile)
        takeover = panel.get("alertTakeover", {})
        state = self.takeovers.setdefault(panel["id"], {})
        if takeover.get("enabled"):
            owner = (panel["ownerApp"], panel["clientId"])
            alert = copy.deepcopy(self.frames.get(owner, {}).get("alerts", {}))
            alert_fresh = bool(alert) and now_ms() - self.last_frame_publish.get((*owner, "alerts"), self.last_publish.get(owner, 0)) < 15000
            levels = {"normal": 0, "warning": 1, "critical": 2}
            if alert_fresh and levels.get(alert.get("priority"), 0) >= levels.get(takeover.get("minPriority", "critical"), 2):
                key = self._alert_identity(alert)
                if key != state.get("seen"):
                    state.update(seen=key, until=now_ms() + takeover.get("holdSeconds", 20) * 1000)
                if state.get("until", 0) > now_ms():
                    profile, frame, fresh = "alerts", alert, True
                    frame["takeover"] = True
        frame["profile"] = profile
        frame["baseProfile"] = panel["profile"]
        binding = {} if frame.get("takeover") else self._binding_for(panel, profile)
        frame["binding"] = binding
        labels = panel.get("layout", {}).get("labels", {})
        custom_title = labels.get(profile + ".title") or labels.get(profile) or labels.get("title")
        if custom_title:
            frame["title"] = custom_title
        configuration = panel.get("layout", {}).get("buttons")
        if isinstance(configuration, dict):
            configuration = configuration.get(profile)
        elif not isinstance(configuration, list):
            configuration = panel.get("buttons") if profile == panel["profile"] else None
        if configuration is not None:
            chosen = []
            for selected in configuration:
                button = next((b for b in frame.get("buttons", []) if b["id"] == selected["id"] or b.get("baseId") == selected["id"] or b["id"].startswith(selected["id"] + ":")), None)
                if button:
                    button = dict(button)
                    for key in ("label", "color", "confirm"):
                        if key in selected:
                            button[key] = selected[key]
                    chosen.append(button)
            frame["buttons"] = chosen[:4]
        if "mapInput" in frame:
            frame["mapSnippet"] = self._project_map(frame["mapInput"], fresh)
            if frame["mapSnippet"]["status"] != "current":
                frame.pop("bearing", None)
                frame["buttons"] = [button for button in frame.get("buttons", []) if not any(button["id"] == action or button["id"].startswith(action + ":") or button.get("baseId") == action for action in ("navigation.arrive", "navigation.arrived", "navigation.start"))]
        return frame, fresh

    def _remember_frame(self, panel, frame):
        snapshot = {"profile": frame.get("profile", panel["profile"]), "frame": copy.deepcopy(frame),
                    "binding": copy.deepcopy(frame.get("binding", {})), "profileName": panel.get("profileName", ""),
                    "configRevision": panel.get("configRevision", 0), "servedAt": now_ms()}
        identity = digest(json.dumps([panel["id"], snapshot["profile"], snapshot["configRevision"], frame], sort_keys=True, separators=(",", ":")))[:24]
        snapshot["frameId"] = identity
        entries = [item for item in self.delivered_frames.get(panel["id"], []) if now_ms() - item["servedAt"] < 30000 and item["frameId"] != identity]
        entries.append(snapshot)
        self.delivered_frames[panel["id"]] = entries[-32:]
        frame["frameId"] = identity
        return frame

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

        if path == "/panels/display-confirm":
            panel = self._owned(session, payload.get("panelId"))
            job, check = self.job, self.job.get("displayCheck", {})
            if (job.get("id") != payload.get("jobId") or job.get("panelId") != panel["id"] or job.get("port") != payload.get("port")
                    or job.get("app") != session["app"] or job.get("clientId") != session["clientId"]
                    or job.get("expiresAt", 0) <= now_ms() or not check.get("required")
                    or job.get("state") not in ("display-check", "activating")):
                raise PanelError("This display check changed. Refresh its active USB setup.", 409, "wrong_setup")
            order, inversion, confirm = payload.get("colorOrder"), payload.get("invert"), payload.get("confirm")
            if order not in ("rgb", "bgr") or not isinstance(inversion, bool) or not isinstance(confirm, bool) or not check.get("calibrated"):
                raise PanelError("Calibrate touch on this display, then choose and confirm its matching colors.")
            self._configure(panel, {"display": {"colorOrder": order, "invert": inversion}})
            panel["display"]["verified"] = confirm
            check.update(mode={"colorOrder": order, "invert": inversion}, awaitingProof=confirm)
            if confirm:
                check["confirmedAt"] = now_ms()
                job.update(state="activating", step="display-saving", message="Saving the confirmed colors. Waiting for fresh display proof...", progress=98)
            else:
                check.pop("confirmedAt", None)
                job.update(state="display-check", step="colors", message="Compare red, green, blue, black, white and teal on the display, then confirm.", progress=96)
                self.display_tests[panel["id"]] = {"id": secrets.token_hex(8), "until": now_ms()+15000, "holdSeconds": 15}
            self._save()
            return {"ok": True, "job": self._public_job(session)}

        if path == "/panels/display-test":
            panel = self._owned(session, payload.get("panelId"))
            self.display_tests[panel["id"]] = {"id": secrets.token_hex(8), "until": now_ms() + 15000, "holdSeconds": 15}
            return {"ok": True}
        if path == "/panels/publish":
            frames = payload.get("frames", {})
            if not isinstance(frames, dict) or set(frames) - set(PROFILES):
                raise PanelError("Choose a supported panel layout.")
            clean = {profile: self._clean_frame(frame) for profile, frame in frames.items()}
            per_panel = payload.get("panelFrames", {})
            if not isinstance(per_panel, dict) or len(per_panel) > 32:
                raise PanelError("Invalid per-panel content.")
            cleaned = {}
            for panel_id, value in per_panel.items():
                self._owned(session, panel_id)
                specific = value.get("frames", value) if isinstance(value, dict) else None
                if not isinstance(specific, dict) or set(specific) - set(PROFILES):
                    raise PanelError("Invalid per-panel layouts.")
                cleaned[panel_id] = {profile: self._clean_frame(frame) for profile, frame in specific.items()}
            merge = payload.get("merge", False)
            if not isinstance(merge, bool):
                raise PanelError("Choose a valid publishing mode.")
            key, published = (session["app"], session["clientId"]), now_ms()
            if not merge or "frames" in payload:
                self.frames[key] = {**self.frames.get(key, {}), **clean} if merge else clean
                self.last_publish[key] = published
                for role in clean:
                    self.last_frame_publish[(*key, role)] = published
            for panel_id, value in cleaned.items():
                specific_key = (*key, panel_id)
                self.panel_frames[specific_key] = {**self.panel_frames.get(specific_key, {}), **value} if merge else value
                self.last_panel_publish[specific_key] = published
                for role in value:
                    self.last_panel_frame_publish[(*specific_key, role)] = published
            return {"ok": True}
        if path == "/panels/result":
            command = self.state["commands"].get(payload.get("id"))
            if not command or command["clientId"] != session["clientId"] or command["app"] != session["app"]:
                raise PanelError("Unknown panel action.", 404)
            delivery = payload.get("state")
            if delivery is not None and delivery not in RESULT_STATES:
                raise PanelError("Invalid action delivery state.")
            outbox_id = self._identifier(payload.get("outboxId", command.get("outboxId", "")), 512)
            if delivery is not None:
                command["deliveryState"] = delivery
            if outbox_id:
                command["outboxId"] = outbox_id
            if command["state"] in ("pending", "claimed"):
                command.update(state="complete" if payload.get("ok") is True else "failed", ok=payload.get("ok") is True,
                               message=text(payload.get("message"), 140))
                self._save()
            elif delivery is not None or outbox_id:
                command["message"] = text(payload.get("message", command.get("message", "")), 140)
                self._save()
            return {"ok": True}
        raise PanelError("Unknown panel endpoint.", 404)

    def _public_job(self, session):
        if self.job.get("clientId") and (self.job.get("clientId") != session["clientId"] or self.job.get("app") != session["app"]):
            return {"state": "busy", "message": "Another application is setting up a panel.", "progress": 0}
        return {k: v for k, v in self.job.items() if k not in ("app", "clientId")}

    @staticmethod
    def _identifier(value, maximum=512):
        if not isinstance(value, str) or len(value) > maximum or "\x00" in value:
            raise PanelError("Invalid record identity.")
        return value

    @staticmethod
    def _color(value):
        if not isinstance(value, str) or not re.fullmatch(r"#[A-Fa-f0-9]{6}", value):
            raise PanelError("Choose a valid display color.")
        return value.lower()

    @staticmethod
    def _clean_binding(value):
        if not isinstance(value, dict):
            raise PanelError("Invalid display source.")
        result = {}
        for key, limit in (("sourceType", 64), ("sourceId", 512), ("kind", 64), ("id", 512), ("label", 80), ("squadId", 160), ("metric", 64)):
            if key in value:
                result[key] = PanelService._identifier(value[key], limit)
        if "role" in value:
            if value["role"] not in PROFILES:
                raise PanelError("Invalid source role.")
            result["role"] = value["role"]
        if "unitIds" in value:
            if not isinstance(value["unitIds"], list) or len(value["unitIds"]) > 32:
                raise PanelError("Invalid selected units.")
            result["unitIds"] = [PanelService._identifier(item, 160) for item in value["unitIds"]]
        for key in ("recipientId", "quantity"):
            if key in value:
                item = value[key]
                if isinstance(item, bool) or not isinstance(item, (int, float)) or not math.isfinite(item) or item < 0 or item > 9007199254740991 or (key == "recipientId" and int(item) != item):
                    raise PanelError("Invalid selected source parameter.")
                result[key] = item
        if "sourceType" not in result and "kind" in result:
            result["sourceType"] = result["kind"]
        if "sourceId" not in result and "id" in result:
            result["sourceId"] = result["id"]
        return result

    @staticmethod
    def _clean_buttons(buttons, maximum=4):
        if not isinstance(buttons, list) or len(buttons) > maximum:
            raise PanelError("Choose up to four display actions.")
        result = []
        for button in buttons:
            if not isinstance(button, dict) or not re.fullmatch(r"[A-Za-z0-9_.:-]{1,80}", str(button.get("id", ""))):
                raise PanelError("Invalid button action.")
            item = {"id": button["id"]}
            if "label" in button:
                item["label"] = text(button["label"], 24)
            if "color" in button:
                item["color"] = PanelService._color(button["color"])
            if "baseId" in button:
                if not re.fullmatch(r"[A-Za-z0-9_.:-]{1,80}", str(button["baseId"])):
                    raise PanelError("Invalid button identity.")
                item["baseId"] = button["baseId"]
            if "confirm" in button:
                if not isinstance(button["confirm"], bool):
                    raise PanelError("Invalid action confirmation setting.")
                item["confirm"] = button["confirm"]
            result.append(item)
        return result

    @staticmethod
    def _configure(panel, payload):
        profile = payload.get("profile", panel["profile"])
        if profile not in PROFILES:
            raise PanelError("Choose a supported panel role.")
        replacement = {"profile": profile, "name": text(payload.get("name", panel["name"]), 40) or "XPanel"}
        if "permissions" in payload:
            permissions = payload["permissions"]
            if not isinstance(permissions, dict):
                raise PanelError("Invalid panel permissions.")
            if set(permissions) - {"view", "control"} or any(not isinstance(value, bool) for value in permissions.values()):
                raise PanelError("Choose valid display permissions.")
            previous = panel.get("permissions", {})
            replacement["permissions"] = {key: permissions.get(key, previous.get(key, True)) for key in ("view", "control")}
        if "binding" in payload:
            replacement["binding"] = PanelService._clean_binding(payload["binding"])
        if "profileName" in payload:
            replacement["profileName"] = PanelService._identifier(payload["profileName"], 80)
        if "theme" in payload:
            theme = payload["theme"]
            if not isinstance(theme, dict) or set(theme) - {"accent", "text", "background", "panel", "muted", "border"}:
                raise PanelError("Invalid display theme.")
            replacement["theme"] = {key: PanelService._color(value) for key, value in theme.items()}
        if "buttons" in payload:
            replacement["buttons"] = PanelService._clean_buttons(payload["buttons"], 32)
        if "layout" in payload:
            layout = payload["layout"]
            if not isinstance(layout, dict) or set(layout) - {"labels", "colors", "buttons", "pages", "bindings"}:
                raise PanelError("Invalid display layout.")
            cleaned = {}
            for key in ("labels", "colors"):
                if key in layout:
                    value = layout[key]
                    if not isinstance(value, dict) or len(value) > 64 or any(not isinstance(k, str) or len(k) > 128 for k in value):
                        raise PanelError("Invalid display appearance.")
                    cleaned[key] = {k: PanelService._color(v) if key == "colors" else PanelService._identifier(v, 80) for k, v in value.items()}
            if "buttons" in layout:
                buttons = layout["buttons"]
                if isinstance(buttons, dict):
                    if set(buttons) - set(PROFILES):
                        raise PanelError("Invalid role actions.")
                    cleaned["buttons"] = {role: PanelService._clean_buttons(value) for role, value in buttons.items()}
                else:
                    cleaned["buttons"] = PanelService._clean_buttons(buttons, 32)
            if "bindings" in layout:
                value = layout["bindings"]
                if not isinstance(value, dict) or set(value) - set(PROFILES):
                    raise PanelError("Invalid role sources.")
                cleaned["bindings"] = {role: PanelService._clean_binding(binding) for role, binding in value.items()}
            if "pages" in layout:
                pages = layout["pages"]
                if not isinstance(pages, list) or not pages or len(pages) > 7 or any(role not in PROFILES for role in pages) or len(set(pages)) != len(pages):
                    raise PanelError("Choose unique supported role pages.")
                cleaned["pages"] = list(pages)
            replacement["layout"] = cleaned
        if "alertTakeover" in payload or "priorityAlerts" in payload:
            value = payload.get("alertTakeover", {"enabled": payload["priorityAlerts"]} if "priorityAlerts" in payload else {})
            if not isinstance(value, dict) or not isinstance(value.get("enabled", False), bool):
                raise PanelError("Invalid priority alert settings.")
            priority, seconds = value.get("minPriority", "critical"), value.get("holdSeconds", 20)
            if priority not in ("warning", "critical") or isinstance(seconds, bool) or not isinstance(seconds, (int, float)) or not math.isfinite(seconds) or not 5 <= seconds <= 120:
                raise PanelError("Invalid priority alert settings.")
            replacement["alertTakeover"] = {"enabled": value.get("enabled", False), "minPriority": priority, "holdSeconds": seconds}
        if "display" in payload:
            value = payload["display"]
            if not isinstance(value, dict) or set(value) - {"colorOrder", "invert"}:
                raise PanelError("Invalid display hardware settings.")
            display = {}
            if "colorOrder" in value:
                if value["colorOrder"] not in ("auto", "rgb", "bgr"):
                    raise PanelError("Invalid display color order.")
                display["colorOrder"] = value["colorOrder"]
            if "invert" in value:
                if value["invert"] != "auto" and not isinstance(value["invert"], bool):
                    raise PanelError("Invalid display inversion.")
                display["invert"] = value["invert"]
            replacement["display"] = display
        effective_layout = replacement.get("layout", panel.get("layout", {}))
        if effective_layout.get("pages") and profile not in effective_layout["pages"]:
            raise PanelError("The selected role must be included in its page list.")
        if any(panel.get(key) != value for key, value in replacement.items()):
            replacement["configRevision"] = panel.get("configRevision", 0) + 1
        panel.update(replacement)

    @staticmethod
    def _clean_record(value):
        if not isinstance(value, dict):
            raise PanelError("Invalid record target.")
        result = {"kind": PanelService._identifier(value.get("kind", ""), 64), "id": PanelService._identifier(value.get("id", ""), 512)}
        if "revision" in value:
            result["revision"] = PanelService._identifier(value["revision"], 128)
        return result

    @staticmethod
    def _clean_context(value):
        # Public routing metadata from the authenticated app, never device input or key material.
        if not isinstance(value, dict):
            raise PanelError("Invalid action context.")
        allowed = {"senderUnitId", "adapter", "teamId", "route", "mode", "kid", "recipientId", "replies", "signing", "sessionId", "opId", "keyRevision", "sourcePacketId"}
        if set(value) - allowed:
            raise PanelError("Action context supports public routing metadata only.")
        for key in ("senderUnitId", "kid"):
            if key in value and (isinstance(value[key], bool) or not isinstance(value[key], int) or not 1 <= value[key] <= 65535):
                raise PanelError("Invalid public action identity.")
        if "adapter" in value and value["adapter"] not in ("halow", "meshtastic", "meshcore", "reticulum"):
            raise PanelError("Invalid action adapter.")
        if "mode" in value and value["mode"] not in ("C", "S"):
            raise PanelError("Invalid action security mode.")
        if "teamId" in value and (not isinstance(value["teamId"], str) or len(value["teamId"]) > 256):
            raise PanelError("Invalid public team identity.")
        if "recipientId" in value and (isinstance(value["recipientId"], bool) or not isinstance(value["recipientId"], (str, int))):
            raise PanelError("Invalid public recipient.")
        if "signing" in value and not isinstance(value["signing"], bool):
            raise PanelError("Invalid signing selection.")
        for key in ("sessionId", "opId"):
            if key in value and (not isinstance(value[key], str) or len(value[key]) > 256):
                raise PanelError("Invalid public session identity.")
        if "keyRevision" in value and (not isinstance(value["keyRevision"], str) or not re.fullmatch(r"[a-fA-F0-9]{64}", value["keyRevision"])):
            raise PanelError("Invalid public key revision.")
        if "sourcePacketId" in value and (not isinstance(value["sourcePacketId"], str) or len(value["sourcePacketId"]) > 120 or "\x00" in value["sourcePacketId"]):
            raise PanelError("Invalid public source packet identity.")
        route = value.get("route")
        if route is not None and (not isinstance(route, dict) or set(route) - {"id", "adapter", "tier", "bearer", "label", "enabled", "channel", "destination"}):
            raise PanelError("Invalid public action route.")
        if isinstance(route, dict) and any(isinstance(item, (dict, list)) for item in route.values()):
            raise PanelError("Public route fields must be scalar values.")
        if "replies" in value and (not isinstance(value["replies"], dict) or any(not isinstance(reply, str) or len(reply) > 240 for reply in value["replies"].values())):
            raise PanelError("Invalid saved reply text.")
        nodes = 0
        def check(item, depth=0):
            nonlocal nodes
            nodes += 1
            if nodes > 512 or depth > 8:
                raise PanelError("Action context is too complex.")
            if isinstance(item, dict):
                if len(item) > 64 or any(not isinstance(key, str) or len(key) > 128 for key in item):
                    raise PanelError("Invalid action context fields.")
                for child in item.values():
                    check(child, depth + 1)
            elif isinstance(item, list):
                if len(item) > 64:
                    raise PanelError("Invalid action context list.")
                for child in item:
                    check(child, depth + 1)
            elif isinstance(item, float):
                if not math.isfinite(item):
                    raise PanelError("Invalid action context number.")
            elif item is not None and not isinstance(item, (str, int, bool)):
                raise PanelError("Invalid action context value.")
        check(value)
        if len(json.dumps(value, ensure_ascii=False, allow_nan=False, separators=(",", ":")).encode("utf-8")) > 8192:
            raise PanelError("Action context exceeds8 KB.")
        return copy.deepcopy(value)


    @staticmethod
    def _clean_map_input(value, record):
        if not isinstance(value, dict) or set(value) - {"source", "record", "target", "position", "features", "elapsedSeconds"} or value.get("source") != "operational-vectors":
            raise PanelError("Choose genuine offline operational map context.")
        bound = PanelService._clean_record(value.get("record"))
        if not record or not record.get("revision") or bound != record:
            raise PanelError("The map must match the displayed source and revision.")
        def coordinate(item):
            if not isinstance(item, (list, tuple)) or len(item) != 2 or any(isinstance(n, bool) or not isinstance(n, (int, float)) or not math.isfinite(n) for n in item) or abs(item[0]) > 180 or abs(item[1]) > 90:
                raise PanelError("Invalid operational map coordinate.")
            return [float(item[0]), float(item[1])]
        target = value.get("target")
        if not isinstance(target, dict) or set(target) - {"lat", "lon", "label"}:
            raise PanelError("Choose the bound map destination.")
        target_point = coordinate([target.get("lon"), target.get("lat")])
        position = value.get("position")
        if position is not None:
            if not isinstance(position, dict) or set(position) - {"lat", "lon", "at"}:
                raise PanelError("Invalid map position.")
            point = coordinate([position.get("lon"), position.get("lat")])
            at = position.get("at")
            if isinstance(at, bool) or not isinstance(at, (int, float)) or not math.isfinite(at) or at <= 0 or at > now_ms() + 5000:
                raise PanelError("Map position needs its actual observation time.")
            position = {"lon": point[0], "lat": point[1], "at": int(at)}
        features = value.get("features", [])
        if not isinstance(features, list) or len(features) > 8:
            raise PanelError("A map supports eight nearby operational features.")
        cleaned, count = [], 0
        for feature in features:
            if not isinstance(feature, dict) or set(feature) - {"id", "label", "kind", "points"} or feature.get("kind") not in ("point", "route", "track", "area"):
                raise PanelError("Invalid operational feature.")
            points = feature.get("points")
            if not isinstance(points, list) or not points or len(points) > 32 or feature["kind"] != "point" and len(points) < 2:
                raise PanelError("Invalid operational feature points.")
            count += len(points)
            if count > 96:
                raise PanelError("A map supports ninety-six observed geometry points.")
            cleaned.append({"id": PanelService._identifier(feature.get("id", ""), 512), "label": text(feature.get("label"), 32), "kind": feature["kind"], "points": [coordinate(point) for point in points]})
        result = {"source": "operational-vectors", "record": bound, "target": {"lon": target_point[0], "lat": target_point[1], "label": text(target.get("label"), 32)}, "position": position, "features": cleaned}
        if "elapsedSeconds" in value:
            elapsed = value["elapsedSeconds"]
            if isinstance(elapsed, bool) or not isinstance(elapsed, (int, float)) or not math.isfinite(elapsed) or not 0 <= elapsed <= 1000000000:
                raise PanelError("Invalid checkpoint elapsed time.")
            result["elapsedSeconds"] = int(elapsed)
        if len(json.dumps(result, separators=(",", ":")).encode()) > 12000:
            raise PanelError("The operational map context is too large.")
        return result

    @staticmethod
    def _project_map(value, source_online=True, now=None):
        """Project real geospatial context into a small north-up device canvas."""
        now = now_ms() if now is None else now
        origin = [value["target"]["lon"], value["target"]["lat"]]
        def metres(point):
            lon = (point[0] - origin[0] + 540) % 360 - 180
            return [lon * 111195 * max(.01, math.cos(origin[1] * math.pi / 180)), (point[1] - origin[1]) * 111195]
        position = value.get("position")
        endpoint = metres([position["lon"], position["lat"]]) if position else None
        radius = max(1000, math.hypot(*endpoint) * 2 if endpoint else 1000)
        fit = [[0, 0]] + ([endpoint] if endpoint else []) + [metres(point) for feature in value["features"] for point in feature["points"] if math.hypot(*metres(point)) <= radius]
        xmin, xmax = min(p[0] for p in fit), max(p[0] for p in fit)
        ymin, ymax = min(p[1] for p in fit), max(p[1] for p in fit)
        scale = max((xmax-xmin)/280, (ymax-ymin)/50, 1)
        def pixel(point):
            x, y = metres(point)
            return [152 + (x-(xmin+xmax)/2)/scale, 40-(y-(ymin+ymax)/2)/scale]
        def rounded(point):
            return [int(math.floor(n+.5)) for n in point]
        def clip(a, b):
            x0, y0, x1, y1 = *a, *b
            def code(x, y):
                return (1 if x < 3 else 2 if x > 300 else 0) | (4 if y < 12 else 8 if y > 67 else 0)
            for _ in range(10):
                first, last = code(x0, y0), code(x1, y1)
                if not (first | last): return rounded([x0, y0, x1, y1])
                if first & last: return None
                active = first or last
                if active & 8: y, x = 67, x0+(x1-x0)*(67-y0)/(y1-y0)
                elif active & 4: y, x = 12, x0+(x1-x0)*(12-y0)/(y1-y0)
                elif active & 2: x, y = 300, y0+(y1-y0)*(300-x0)/(x1-x0)
                else: x, y = 3, y0+(y1-y0)*(3-x0)/(x1-x0)
                if active == first: x0, y0 = x, y
                else: x1, y1 = x, y
            return None
        segments, markers = [], []
        for feature in value["features"]:
            points = [pixel(point) for point in feature["points"]]
            if feature["kind"] == "point":
                point = points[0]
                if 3 <= point[0] <= 300 and 12 <= point[1] <= 67:
                    markers.append({"x": rounded(point)[0], "y": rounded(point)[1], "label": feature["label"]})
            else:
                for a, b in zip(points, points[1:]):
                    line = clip(a, b)
                    if line: segments.append({"kind": feature["kind"], "points": line})
        amount = scale*48
        magnitude = 10 ** math.floor(math.log10(amount))
        unit = amount/magnitude
        length = (5 if unit >= 5 else 2 if unit >= 2 else 1)*magnitude
        gps_at = position["at"] if position else 0
        status = "waiting" if not gps_at else "current" if source_online and 0 <= now-gps_at <= 60000 else "stale"
        result = {"version": 1, "source": "operational-vectors", "label": "OFFLINE OPERATIONAL VECTORS", "width": 304, "height": 80, "northUp": True, "status": status, "gpsAt": gps_at, "record": copy.deepcopy(value["record"]), "target": rounded(pixel(origin)), "scale": {"pixels": int(math.floor(length/scale+.5)), "label": f"{length/1000:g} km" if length >= 1000 else f"{length:g} m"}, "segments": segments[:88], "markers": markers[:8]}
        if position: result["position"] = rounded(pixel([position["lon"], position["lat"]]))
        if "elapsedSeconds" in value: result["elapsedSeconds"] = value["elapsedSeconds"]
        result["visualRevision"] = digest(json.dumps([result["target"], result.get("position"), status, result["scale"], result["segments"], result["markers"]], sort_keys=True))[:24]
        return result


    @staticmethod
    def _clean_frame(frame):
        if not isinstance(frame, dict):
            raise PanelError("Invalid panel content.")
        lines = frame.get("lines", [])
        if not isinstance(lines, list) or len(lines) > 4:
            raise PanelError("A panel page supports four readings.")
        clean_lines = []
        for line in lines:
            if not isinstance(line, dict):
                raise PanelError("Invalid reading.")
            clean_lines.append({"label": text(line.get("label"), 25), "value": text(line.get("value"), 100), "tone": text(line.get("tone"), 16)})
        buttons = PanelService._clean_buttons(frame.get("buttons", []))
        for button in buttons:
            button.setdefault("label", button["id"][:24])
        updated = frame.get("updatedAt", now_ms())
        if isinstance(updated, bool) or not isinstance(updated, (int, float)) or not math.isfinite(updated) or updated < 0:
            raise PanelError("Invalid reading timestamp.")
        result = {"title": text(frame.get("title"), 35), "lines": clean_lines, "buttons": buttons, "updatedAt": int(updated)}
        if "context" in frame:
            result["context"] = PanelService._clean_context(frame["context"])
        if "record" in frame:
            result["record"] = PanelService._clean_record(frame["record"])
        if "mapInput" in frame:
            result["mapInput"] = PanelService._clean_map_input(frame["mapInput"], result.get("record"))
        if "layout" in frame:
            if frame["layout"] not in ("standard", "metric", "navigation"):
                raise PanelError("Invalid frame layout.")
            result["layout"] = frame["layout"]
        if "priority" in frame:
            if frame["priority"] not in ("normal", "warning", "critical"):
                raise PanelError("Invalid alert priority.")
            result["priority"] = frame["priority"]
        for key in ("metric", "bearing", "trend", "progress"):
            if key not in frame:
                continue
            value = frame[key]
            if not isinstance(value, dict):
                raise PanelError("Invalid display measurement.")
            clean = {name: text(value[name], 50) for name in ("label", "value", "unit", "distance") if name in value and (name != "value" or key == "metric")}
            if key == "bearing":
                angle = value.get("degrees")
                if isinstance(angle, bool) or not isinstance(angle, (int, float)) or not math.isfinite(angle):
                    raise PanelError("Invalid navigation bearing.")
                clean["degrees"] = angle % 360
            if key == "progress":
                amount = value.get("value")
                if isinstance(amount, bool) or not isinstance(amount, (int, float)) or not math.isfinite(amount) or not 0 <= amount <= 100:
                    raise PanelError("Invalid progress.")
                clean["value"] = amount
            if key == "trend":
                values = value.get("values", [])
                if not isinstance(values, list) or len(values) > 24 or any(isinstance(v, bool) or not isinstance(v, (int, float)) or not math.isfinite(v) for v in values):
                    raise PanelError("Invalid trend samples.")
                clean["values"] = list(values)
            result[key] = clean
        action_result = frame.get("actionResult", frame.get("result"))
        if action_result is not None:
            if not isinstance(action_result, dict) or action_result.get("state") not in RESULT_STATES:
                raise PanelError("Invalid action progress.")
            result["actionResult"] = {"state": action_result["state"], "message": text(action_result.get("message"), 140)}
            for key in ("commandId", "outboxId"):
                if key in action_result:
                    result["actionResult"][key] = PanelService._identifier(action_result[key], 512)
            if "at" in action_result:
                value = action_result["at"]
                if isinstance(value, bool) or not isinstance(value, (int, float)) or not math.isfinite(value) or value < 0:
                    raise PanelError("Invalid result timestamp.")
                result["actionResult"]["at"] = int(value)
        return result

    def device(self, handler, path, payload):
        panel = self._panel_for_device(self._bearer(handler))
        self.last_seen[panel["id"]] = now_ms()
        self._expire_commands()
        if handler.command == "GET" and path == "/device/state":
            if self.pending_devices.get(panel["id"]) is panel:
                panel["_usbProofAt"] = now_ms()
            if panel["paired"] and handler.headers.get("X-XPanel-Settings-Saved") == "1":
                if self.job.get("panelId") == panel["id"] and self.job.get("state") in ("activating", "display-check"):
                    reused = self.job.get("reuseSettings") is True
                    message = ("Display firmware is current. Saved settings verified over LAN." if self.job.get("current") else "Display updated. Saved settings verified over LAN.") if reused else "Panel connected. Its saved pairing reconnects automatically."

                    check = self.job.get("displayCheck", {})
                    if check.get("required") and not check.get("awaitingProof"):
                        calibrated = handler.headers.get("X-XPanel-Calibrated") == "1"
                        check["calibrated"] = calibrated
                        self.job.update(state="display-check", step="colors" if calibrated else "calibrate",
                                        message="Compare the display colors and confirm them in Panels." if calibrated else "Tap the display and follow its touch calibration targets, then compare its colors.", progress=96)
                        if calibrated and not check.get("testShown"):
                            check["testShown"] = True
                            self.display_tests[panel["id"]] = {"id": secrets.token_hex(8), "until": now_ms()+15000, "holdSeconds": 15}
                    elif not check.get("required") or (handler.headers.get("X-XPanel-Display-Verified") == "1"
                            and handler.headers.get("X-XPanel-Color") == check.get("mode", {}).get("colorOrder")
                            and handler.headers.get("X-XPanel-Invert") == ("1" if check.get("mode", {}).get("invert") else "0")
                            and now_ms() > check.get("confirmedAt", now_ms())):
                        self.job.update(state="complete", step="ready" if reused or check.get("required") else "paired", message=message, progress=100)
                        if check: check["awaitingProof"] = False
            if self.job.get("panelId") == panel["id"] and self.job.get("state") == "display-check":
                self.job.get("displayCheck", {})["calibrated"] = handler.headers.get("X-XPanel-Calibrated") == "1"
            controller, order, inversion = handler.headers.get("X-XPanel-LCD"), handler.headers.get("X-XPanel-Color"), handler.headers.get("X-XPanel-Invert")
            if controller in ("ili9341", "st7789", "unknown") and order in ("rgb", "bgr") and inversion in ("0", "1"):
                self.display_diagnostics[panel["id"]] = {"controller": controller, "colorOrder": order, "invert": inversion == "1"}
            frame, fresh = self._frame(panel)
            if self.job.get("panelId") == panel["id"] and self.job.get("displayCheck", {}).get("required") and self.job.get("state") in ("display-check", "activating"):
                frame, fresh = {"title": "CHECK DISPLAY COLORS", "lines": [{"label": "Panels setup", "value": "Calibrate touch, compare colors and confirm in the app"}], "buttons": [], "updatedAt": 0, "profile": panel["profile"]}, False
            if not panel["paired"]:
                frame = {"title": "Connecting securely", "lines": [{"label": "USB pairing", "value": "Waiting for trusted host"}], "buttons": [], "updatedAt": 0, "profile": panel["profile"]}
            elif not panel["permissions"].get("control") or not fresh:
                frame = dict(frame, buttons=[])
            if panel["paired"]:
                frame = self._remember_frame(panel, frame)
            # The CYD identifies the immutable snapshot by frameId; routing stays on the host.
            frame.pop("context", None)
            frame.pop("mapInput", None)
            commands = [c for c in self.state["commands"].values() if c["panelId"] == panel["id"] and c.get("action") not in ("panel.profile", "panel.dismiss-alert")]
            last = max(commands, key=lambda c: c["createdAt"]) if commands and panel["permissions"].get("view", True) else None
            action_result = None
            reported = frame.get("actionResult")
            if fresh and last and reported and (reported.get("commandId") == last["id"] or (last.get("outboxId") and reported.get("outboxId") == last["outboxId"])):
                action_result = copy.deepcopy(reported)
            elif last:
                action_result = {"state": last.get("deliveryState") or ("accepted" if last["state"] == "complete" else "failed" if last["state"] in ("failed", "expired") else "pending"), "message": last.get("message", ""), "commandId": last["id"]}
            test = self.display_tests.get(panel["id"])
            response = {"ok": True, "panelId": panel["id"], "paired": panel["paired"], "profile": frame.get("profile", panel["profile"]),
                        "baseProfile": panel["profile"], "profiles": panel.get("layout", {}).get("pages") or list(PROFILES), "frame": frame,
                        "sourceOnline": fresh, "epoch": int(time.time()), "lastResult": {key: last[key] for key in ("id", "state", "ok", "message", "deliveryState", "outboxId", "createdAt", "expiresAt") if key in last} if last else None, "actionResult": action_result, "settings": self._device_settings(panel)}
            if test and test["until"] > now_ms():
                response["displayTest"] = {"id": test["id"], "holdSeconds": test["holdSeconds"]}
            return response
        if handler.command != "POST" or path != "/device/action":
            raise PanelError("Unknown device endpoint.", 404)
        if not panel["paired"]:
            raise PanelError("Confirm the pairing code in the application.", 403, "unpaired")
        if panel["permissions"].get("view") is False:
            raise PanelError("Viewing is disabled for this display.", 403, "view_disabled")
        if self.job.get("panelId") == panel["id"] and self.job.get("displayCheck", {}).get("required") and self.job.get("state") in ("display-check", "activating"):
            raise PanelError("Finish the display color check in Panels first.", 403, "display_check")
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
        action = payload.get("action")
        if action in ("panel.profile", "panel.dismiss-alert"):
            if action == "panel.profile":
                profile = payload.get("profile")
                if profile not in (panel.get("layout", {}).get("pages") or PROFILES):
                    raise PanelError("Unknown panel layout.")
                panel["profile"] = profile
            state = self.takeovers.setdefault(panel["id"], {})
            state["until"] = 0
            self.state["commands"][command_id] = {"id": command_id, "panelId": panel["id"], "app": panel["ownerApp"],
                "clientId": panel["clientId"], "profile": panel["profile"], "action": action, "createdAt": now_ms(),
                "expiresAt": now_ms() + 30000, "state": "complete", "ok": True, "message": "Layout changed."}
            self._save()
            return {"ok": True, "id": command_id, "state": "complete", "message": "Layout changed."}
        if not panel["permissions"].get("control"):
            raise PanelError("This panel is configured for viewing.", 403, "read_only")
        frame, fresh = self._frame(panel)
        if not fresh:
            raise PanelError("Reconnect the owning application before using this action.", 409, "source_offline")
        snapshot = None
        frame_id = payload.get("frameId")
        if frame_id is not None:
            snapshot = next((entry for entry in reversed(self.delivered_frames.get(panel["id"], [])) if entry["frameId"] == frame_id and now_ms() - entry["servedAt"] < 30000), None)
            if not snapshot or snapshot["configRevision"] != panel.get("configRevision", 0):
                raise PanelError("The display source changed. Refresh and tap again.", 409, "stale_frame")
            source_frame = snapshot["frame"]
        else:
            source_frame = frame
        effective_profile = source_frame.get("profile", panel["profile"])
        if payload.get("profile") != effective_profile or action not in [b["id"] for b in source_frame.get("buttons", [])]:
            raise PanelError("This action has changed. Refresh the panel and try again.", 409, "stale_action")
        record = copy.deepcopy(source_frame.get("record", {}))
        if "record" in payload and self._clean_record(payload["record"]) != record:
            raise PanelError("The record target does not match the displayed action.", 409, "wrong_record")
        binding = copy.deepcopy(snapshot["binding"] if snapshot else source_frame.get("binding", self._binding_for(panel, effective_profile)))
        command = {"id": command_id, "panelId": panel["id"], "app": panel["ownerApp"], "clientId": panel["clientId"],
                   "profile": effective_profile, "action": action, "record": record, "binding": binding,
                   "profileName": snapshot["profileName"] if snapshot else panel.get("profileName", ""),
                   "context": copy.deepcopy(source_frame.get("context", {})),
                   "createdAt": now_ms(), "expiresAt": now_ms() + 30000, "state": "pending", "message": "Waiting for application"}
        self.state["commands"][command_id] = command
        completed = [key for key, value in self.state["commands"].items() if value["state"] not in ("pending", "claimed") and now_ms() - value["createdAt"] > 60000]
        for key in completed[:-200]:
            del self.state["commands"][key]
        self._save()
        return {"ok": True, "id": command_id, "state": "pending", "message": "Waiting for application"}

    def _setup(self, session, payload):
        if self.error or not self.started:
            raise PanelError(self.error or "Panel connection is starting. Retry in a moment.", 503)
        if self.job.get("state") in ("running", "pairing", "activating", "display-check") and self.job.get("expiresAt", now_ms() + 1) > now_ms():
            raise PanelError("Finish the current panel setup first.", 409, "busy")
        port = payload.get("port")
        if port not in [p["port"] for p in self.usb_ports()]:
            raise PanelError("Connect the CYD by USB and select its detected port.")
        manifest = self._firmware()
        automatic = payload.get("board", "auto") == "auto"
        board = next((b for b in manifest["boards"] if b.get("id") == ("cyd-ili9341" if automatic else payload.get("board"))), None)
        if board:
            board = dict(board, _auto=automatic)
        if not board:
            raise PanelError("Choose an included CYD board profile.")
        if "reuseSettings" in payload and not isinstance(payload["reuseSettings"], bool):
            raise PanelError("Choose a valid saved-settings update.")
        reuse = payload.get("reuseSettings") is True
        if reuse:
            if set(payload) - {"port", "board", "reuseSettings", "panelId", "app", "clientId"}:
                raise PanelError("Update the saved display without entering new setup settings.")
            if "panelId" in payload and (not isinstance(payload["panelId"], str) or not re.fullmatch(r"[\w.-]{6,80}", payload["panelId"])):
                raise PanelError("Choose a valid saved panel.")
            self.job = {"id": secrets.token_hex(8), "state": "running", "step": "connecting", "message": "Checking the saved USB-connected display...", "progress": 5,
                        "app": session["app"], "clientId": session["clientId"], "reuseSettings": True, "expiresAt": now_ms() + 600000, "port": port}
            threading.Thread(target=self._update_worker, args=(session.copy(), dict(payload)), name="xpanel-update", daemon=True).start()
            return {"ok": True, "job": self._public_job(session)}
        ssid, password = payload.get("ssid"), payload.get("password", "")
        if not isinstance(ssid, str) or not 1 <= len(ssid.encode()) <= 32 or not isinstance(password, str) or len(password.encode()) > 64:
            raise PanelError("Enter the display's Wi-Fi network and password.")
        self._configure({"profile": "radio", "name": "CYD Panel", "permissions": {"view": True, "control": True}}, payload)
        self.job = {"id": secrets.token_hex(8), "state": "running", "step": "connecting", "message": "Checking the connected display...", "progress": 5,
                    "app": session["app"], "clientId": session["clientId"], "expiresAt": now_ms() + 600000, "port": port}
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

    def _usb_diagnostic(self, args, transcript, result, return_code=None):
        # Private bounded operational output only, never provisioning arguments or API state.
        operation = next((value for value in ("read_flash", "write_flash") if value in args), "usb")
        baud = args[args.index("--baud") + 1] if "--baud" in args and args.index("--baud") + 1 < len(args) else "default"
        lines = []
        for line in str(transcript).splitlines()[-64:]:
            if re.search(r"ssid|password|token|pair.?code|bearer|secret|caPem|BEGIN .*KEY|[{}]", line, re.I):
                line = "[private content omitted]"
            line = re.sub(r"[A-Za-z]:[\\/][^\r\n]*", "<local path>", line)
            line = re.sub(r"(?<![\w:])/(?:[^\s/]+/)*[^\s]*", "<local path>", line)
            lines.append(line[:256])
        entry = {"at": now_ms(), "operation": operation, "baud": text(baud, 12), "result": result,
                 "transcript": "\n".join(lines)[-4000:]}
        if isinstance(return_code, int):
            entry["returnCode"] = return_code
        try:
            with self.lock:
                path = self.data_dir / "usb-diagnostics.json"
                previous = json.loads(path.read_text(encoding="utf-8")) if path.is_file() and path.stat().st_size <= 40000 else {}
                entries = previous.get("operations", []) if isinstance(previous, dict) else []
                entries = entries[-7:] if isinstance(entries, list) else []
                # Keep only records written by this format, bounded even after local file edits.
                entries = [row for row in entries if isinstance(row, dict) and isinstance(row.get("transcript"), str) and len(json.dumps(row)) <= 5000]
                temporary = self.data_dir / "usb-diagnostics.tmp"
                temporary.write_text(json.dumps({"format": "xpanel-usb-diagnostics/1", "operations": entries + [entry]}, ensure_ascii=True), encoding="utf-8")
                os.replace(temporary, path)
        except (OSError, ValueError, TypeError):
            pass  # Diagnostic storage must not change USB safety or expose paths in public errors.

    def _backup_flash(self, port, backup):
        # A new unique image is owned by this attempt. Never overwrite an accepted backup.
        if backup.exists():
            raise ValueError("An existing backup was preserved. Retry the display setup.")
        for attempt, baud in enumerate(("230400", "115200")):
            args = ["--chip", "esp32", "--port", port, "--baud", baud, "read_flash", "0", "0x400000", str(backup)]
            try:
                self._esptool(args)
                if backup.is_file() and not backup.is_symlink() and backup.stat().st_size == 4 * 1024 * 1024:
                    return
                self._usb_diagnostic(args, "Installer completed without a complete 4 MiB backup image.", "incomplete")
            except (ValueError, OSError, subprocess.SubprocessError):
                pass
            # Only this call's newly created, unverified output can be discarded.
            try:
                if backup.exists():
                    if not backup.is_file() or backup.is_symlink():
                        raise ValueError("The backup output could not be verified. Installation stopped before writing firmware.")
                    backup.unlink()
            except OSError:
                raise ValueError("The incomplete backup could not be cleared safely. Installation stopped before writing firmware.") from None
            if attempt == 0:
                self._progress("backup", "USB backup interrupted. Retrying safely at 115200 baud; device firmware is unchanged.", 5)
        raise ValueError("The full firmware backup failed at both USB speeds. Installation stopped before writing firmware. Try a shorter data cable or another USB port, then retry.")

    def _esptool(self, args):
        if getattr(sys, "frozen", False):
            tool = Path(getattr(sys, "_MEIPASS", Path(sys.executable).parent)) / "xpanel-tools" / "esptool.exe"
            if not tool.is_file():
                raise ValueError("The packaged firmware installer is missing. Install the current application package.")
            command = [str(tool)] + args
        else:
            tool = self._source_esptool()
            command = [sys.executable, "-u", "-B", str(tool)] + args
        try:
            process = subprocess.Popen(command, stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
                                       creationflags=0x08000000 if sys.platform == "win32" else 0)
        except OSError as exc:
            self._usb_diagnostic(args, str(exc), "launch-failed")
            raise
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
                        retry = "--baud" in args and args[args.index("--baud") + 1] == "115200"
                        label = "Retrying original firmware backup at 115200 baud" if retry else "Saving original firmware"
                        self._progress("backup", f"{label}: {percent}% (USB backup, device unchanged)", 5 + percent * 0.30)
                    elif "write_flash" in args:
                        self._progress("firmware", f"Installing and verifying firmware: {percent}%", 40 + percent * 0.30)
            except queue.Empty:
                pass
            if time.monotonic() > deadline:
                process.kill()
                process.wait(timeout=5)
                reader.join(timeout=1)
                process.stdout.close()
                self._usb_diagnostic(args, transcript, "timed-out", process.returncode)
                raise ValueError("USB operation timed out. Keep the display connected and retry setup.")
        reader.join(timeout=1)
        process.stdout.close()
        self._usb_diagnostic(args, transcript, "failed" if process.returncode else "completed", process.returncode)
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

    def _saved_usb_identity(self, session, info, status, requested_id=None):
        panel_id = info.get("deviceId")
        if info.get("ok") is not True or info.get("product") != "xpanel" or not isinstance(panel_id, str) or not re.fullmatch(r"[\w.-]{6,80}", panel_id):
            raise ValueError("Connect an already paired XPanel to update its saved settings.")
        if requested_id is not None and requested_id != panel_id:
            raise ValueError("The connected display is different from the selected saved panel.")
        panel = self.state["panels"].get(panel_id)
        if not panel or not panel.get("paired"):
            raise ValueError("Set up this display in Panels before using saved-settings update.")
        if panel.get("ownerApp") != session["app"] or panel.get("clientId") != session["clientId"]:
            raise ValueError("Update this display from its owning application's Panels screen.")
        for report in (info, status):
            if report.get("ok") is not True or report.get("product") != "xpanel" or report.get("deviceId") != panel_id or report.get("configured") is not True or report.get("settingsSaved") is not True or report.get("paired") is not True:
                raise ValueError("This display needs its saved pairing restored through Panels setup.")
        if status.get("hostId") != self.state["hostId"] or not isinstance(status.get("tokenSha256"), str) or not secrets.compare_digest(status["tokenSha256"], panel["tokenHash"]) or status.get("caSha256") != digest(self.ca_pem):
            raise ValueError("The display's saved pairing belongs to another host. Use its owning application.")
        return panel

    def _update_worker(self, session, payload):
        job_id = self.job.get("id")
        try:
            port = payload["port"]
            # USB reads establish the actual identity before considering any flash write.
            info = self._serial_request(port, {"op": "info"})
            status = self._serial_request(port, {"op": "status"})
            with self.lock:
                panel = self._saved_usb_identity(session, info, status, payload.get("panelId"))
                panel_id, token_hash = panel["id"], panel["tokenHash"]
            board = next((item for item in self._firmware()["boards"] if item.get("id") == info.get("board")), None)
            if not board:
                raise ValueError("The saved display's firmware profile is missing from this package.")
            expected = board.get("buildId") or self._firmware().get("buildId")
            if not isinstance(expected, str) or not expected:
                raise ValueError("The included firmware build identity is missing.")
            segments = self._board_files(board)
            current = info.get("version") == VERSION and info.get("buildId") == expected
            if not current:
                backup_dir = self.data_dir / "usb-backups"
                backup_dir.mkdir(exist_ok=True)
                backup = backup_dir / ("cyd-update-" + time.strftime("%Y%m%d-%H%M%S") + "-" + secrets.token_hex(3) + ".bin")
                self._progress("backup", "Saving the display before its firmware update...", 15)
                self._backup_flash(port, backup)
                if not backup.is_file() or backup.stat().st_size != 4 * 1024 * 1024:
                    raise ValueError("The firmware backup is incomplete. The update has stopped.")
                with self.lock:
                    self._saved_usb_identity(session, info, status, panel_id)
                    if self.job.get("id") != job_id:
                        raise ValueError("The update request changed before firmware installation.")
                self._progress("firmware", "Updating firmware and preserving the display's saved settings...", 40)
                args = ["--chip", "esp32", "--port", port, "--baud", "230400", "write_flash", "--flash_size", "4MB"]
                for offset, path in segments:
                    args.extend([hex(offset), str(path)])
                self._esptool(args)
                time.sleep(2)
                info = self._serial_request(port, {"op": "info"}, wait=8)
                status = self._serial_request(port, {"op": "status"}, wait=8)
                if info.get("board") != board["id"] or info.get("version") != VERSION or info.get("buildId") != expected:
                    raise ValueError("The display did not confirm the included firmware after updating.")
                with self.lock:
                    self._saved_usb_identity(session, info, status, panel_id)
            with self.lock:
                saved = self.state["panels"].get(panel_id)
                if not saved or saved.get("tokenHash") != token_hash or self.job.get("id") != job_id:
                    raise ValueError("The saved pairing changed during update. Refresh Panels.")
                self.job.update(state="activating", step="reconnecting", message="Verifying the saved pairing over the encrypted LAN...", progress=95,
                                panelId=panel_id, current=current, reuseSettings=True)
            # Only a subsequent authenticated TLS GET with Settings-Saved can complete this job.
            deadline = time.monotonic() + 60
            while time.monotonic() < deadline:
                with self.lock:
                    if self.job.get("id") != job_id:
                        return
                    if self.job.get("state") in ("complete", "display-check"):
                        return
                time.sleep(0.2)
            raise ValueError("Firmware is ready. Keep the display powered and restore its local network connection, then retry Update connected display.")
        except Exception as exc:
            with self.lock:
                if self.job.get("id") == job_id:
                    self.job.update(state="failed", step="attention", message=text(exc, 240), progress=0)
        finally:
            payload.clear()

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
            if board.get("_auto") and info.get("detectedController") in ("ili9341", "st7789"):
                wanted = "cyd-" + info["detectedController"]
                chosen = next((b for b in self._firmware()["boards"] if b["id"] == wanted), None)
                if chosen:
                    board = dict(chosen, _auto=True)
                    segments = self._board_files(board)
            expected_build = board.get("buildId") or self._firmware().get("buildId")
            if not (info.get("product") == "xpanel" and info.get("version") == VERSION and info.get("board") == board["id"]
                    and expected_build and info.get("buildId") == expected_build):
                # Preserve the complete original image before replacing firmware.
                backup_dir = self.data_dir / "usb-backups"
                backup_dir.mkdir(exist_ok=True)
                backup = backup_dir / ("cyd-" + time.strftime("%Y%m%d-%H%M%S") + "-" + secrets.token_hex(3) + ".bin")
                self._progress("backup", "Saving the display's current firmware before installation...", 15)
                self._backup_flash(port, backup)
                if not backup.is_file() or backup.stat().st_size != 4 * 1024 * 1024:
                    raise ValueError("The original firmware backup is incomplete. Installation has stopped.")
                self._progress("firmware", "Installing the included XPanel firmware...", 40)
                args = ["--chip", "esp32", "--port", port, "--baud", "230400", "write_flash", "--flash_size", "4MB"]
                for offset, path in segments:
                    args.extend([hex(offset), str(path)])
                self._esptool(args)
                time.sleep(2)
                info = self._serial_request(port, {"op": "info"}, wait=8)
            if board.get("_auto") and info.get("detectedController") in ("ili9341", "st7789") and info.get("board") != "cyd-" + info["detectedController"]:
                wanted = "cyd-" + info["detectedController"]
                chosen = next((b for b in self._firmware()["boards"] if b["id"] == wanted), None)
                if not chosen:
                    raise ValueError("The detected display driver is missing from this package.")
                board = dict(chosen, _auto=True);expected_build = board.get("buildId") or self._firmware().get("buildId")
                self._progress("firmware", "Applying the detected display driver...", 65)
                args = ["--chip", "esp32", "--port", port, "--baud", "230400", "write_flash", "--flash_size", "4MB"]
                for offset, path in self._board_files(board):
                    args.extend([hex(offset), str(path)])
                self._esptool(args);time.sleep(2);info = self._serial_request(port, {"op": "info"}, wait=8)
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
                candidate = copy.deepcopy(previous) if previous else {"id": panel_id, "name": "CYD Panel", "profile": "radio", "permissions": {"view": True, "control": True}}
                self._configure(candidate, payload)
                if "display" not in payload and info.get("displayVerified") and info.get("displayColorOrder") in ("rgb", "bgr") and isinstance(info.get("displayInvert"), bool):
                    candidate["display"] = {"colorOrder": info["displayColorOrder"], "invert": info["displayInvert"]}
                needs_colors = info.get("detectedController", "unknown") == "unknown" and info.get("displayVerified") is not True
                if needs_colors:
                    self.job["displayCheck"] = {"required": True, "calibrated": info.get("calibrated") is True, "mode": {"colorOrder": info.get("displayColorOrder") if info.get("displayColorOrder") in ("rgb", "bgr") else "bgr", "invert": info.get("displayInvert") is True}, "awaitingProof": False}
                candidate.update(ownerApp=session["app"], clientId=session["clientId"], paired=False, tokenHash=digest(secret))
                self.pending_devices[panel_id] = candidate
                pending_id = panel_id
            self._progress("wifi", "Saving Wi-Fi and this host's pairing certificate on the display...", 75)
            hosts = [a for a in self.addresses if a != "127.0.0.1"]
            if not hosts:
                raise ValueError("Connect this computer to the LAN, then retry panel setup.")
            response = self._serial_request(port, {"op": "provision", "ssid": payload["ssid"], "password": payload.get("password", ""),
                "hostId": self.state["hostId"], "host": hosts[0], "port": self.tls_port, "caPem": self.ca_pem,
                "deviceId": panel_id, "token": secret, "pairCode": pair_code, "epoch": int(time.time()), "display": payload.get("display", {})}, wait=10)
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

    @staticmethod
    def _read_raw_body(handler):
        # Drain only unambiguously framed, bounded bytes; do not decode or authorize.
        lengths = handler.headers.get_all("Content-Length", [])
        if handler.headers.get("Transfer-Encoding") is not None or len(lengths) > 1:
            handler.close_connection = True
            raise PanelError("Use a single Content-Length panel request.")
        length = lengths[0].strip() if lengths else "0"
        if not re.fullmatch(r"[0-9]+", length):
            handler.close_connection = True
            raise PanelError("Invalid panel request length.")
        size = int(length)
        if size > MAX_BODY:
            handler.close_connection = True
            raise PanelError("Panel request is too large.", 413)
        if not size:
            return b""
        previous_timeout = handler.connection.gettimeout()
        deadline, body = time.monotonic() + BODY_READ_TIMEOUT, bytearray()
        try:
            while len(body) < size:
                remaining = deadline - time.monotonic()
                if remaining <= 0:
                    raise TimeoutError()
                handler.connection.settimeout(remaining)
                chunk = handler.rfile.read1(min(4096, size - len(body)))
                if not chunk:
                    handler.close_connection = True
                    raise PanelError("Incomplete panel request body.")
                body.extend(chunk)
            return bytes(body)
        except TimeoutError:
            handler.close_connection = True
            raise PanelError("Panel request body timed out.", 408, "request_timeout") from None
        finally:
            handler.connection.settimeout(previous_timeout)

    def _serve(self, handler, device=False):
        origin = handler.headers.get("Origin")
        try:
            # Finish a bounded body read before returning a policy rejection, so
            # closing a rejected POST cannot reset a client still sending its body.
            body_error = None
            try:
                body = self._read_raw_body(handler)
            except PanelError as exc:
                body, body_error = b"", exc
            if not device and not ipaddress.ip_address(handler.client_address[0]).is_loopback and not isinstance(handler.connection, ssl.SSLSocket):
                raise PanelError("Open Panels in the installed XTOC or XCOM application on the USB-connected computer.", 403, "local_host_required")
            if not device and not self._origin_allowed(handler):
                raise PanelError("Open Panels from your installed XTOC or XCOM application.", 403, "untrusted_origin")
            if body_error:
                raise body_error
            parsed = urlparse(handler.path)
            if handler.command == "POST" and handler.headers.get("Content-Type", "").split(";")[0] != "application/json":
                raise PanelError("Use a JSON panel request.", 415)
            payload = json.loads(body) if body else {}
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

# XPanel

Offline LAN touch panels for **XTOC** and **XCOM**, using the ESP32 Cheap Yellow Display (CYD).

Give each display a job: **Radio Console**, **Team Watch**, or **Alerts**. Choose a profile in the application's Panels screen or tap the tabs on the display. Current information comes from the paired application, and permitted touch actions go through its ordinary message and acknowledgement workflows.

## Set up a display

Use an XTOC or XCOM build that includes **Panels** on the computer connected to the CYD.

1. Connect the CYD by USB and open **Panels**.
2. Select the detected USB device and its supported board profile: the classic 2.8-inch ILI9341 CYD or the ST7789 revision.
3. Choose a name and role, enter the local **2.4 GHz Wi-Fi** network and password, then select **Set up display** in XTOC or **Install and connect panel** in XCOM. The app includes the firmware and installer, saves the original flash before replacing firmware, and supplies the display's connection settings.
4. On first use, tap the three touch-calibration targets when they appear. The app confirms the USB-connected display over its encrypted LAN connection and waits for its saved settings before showing completion.
5. Keep the display powered. It now reconnects automatically after power loss, app restart or a LAN interruption. An optional physical-code pairing control is available in Panels for recovery.

Keep the CYD powered by USB after setup. The radio and application remain on their normal computer connections. An internet connection is unnecessary for the paired LAN workflow.

The [illustrated operator guide](docs/xpanel.md) covers setup, the three profiles, permission controls and recovery. [Offline HTML](docs/xpanel.html) and a [printable PDF](docs/xpanel.pdf) are included.

## What the first three profiles do

| Profile | XTOC | XCOM |
| --- | --- | --- |
| Radio | Latest received message, selected connection and sending identity; reply Received, send a GPS-backed check-in or open Comms | Selected connection/channel/person and received traffic; send Received or En route through Assured Delivery |
| Team | Selected member or recent roster status with report age; open Team | Roster count, recent reports, selected person and saved My location; send a check-in |
| Alerts | Team SOS, Rayhunter detections, matched triggers and received Intel Hits; acknowledge an exact Rayhunter alert or open its source view | Current Rayhunter alert, team SOS or pending delivery item; acknowledge the active Rayhunter alert |

Each page supports four readings and four large buttons. Actual actions depend on the paired application's current connections and permissions. Results distinguish queued work from acknowledgements supplied by the application and transport.

## LAN design

The installed application's existing MANET helper hosts the panel connection. Browser management uses the local helper on the same computer. Each CYD receives a device-specific credential and the host's root certificate over USB, then uses a TLS connection on the LAN. Discovery finds the same paired host after an address change.

- Existing helper management: localhost HTTP port **8095**, `/panels/*`.
- Authenticated CYD connection: TLS port **8114**, `/device/state` and `/device/action`.
- Local discovery: UDP port **8115**, limited to the selected host identity.
- Firmware, display assets and setup resources are bundled; operation continues across the local network during internet loss.

The host supplies selected display values. Team encryption keys and the full application database remain on the application host. A panel can be configured for viewing or allowed controls and can be revoked in Panels. Device settings use the ESP32's normal nonvolatile storage; retain physical control of your device.

Actions have unique identities, short expiry, an exact published target and a durable result. Reconnection refreshes the current page. It does not repeat an old transmission or acknowledgement.

## Source and development

- `firmware/src`: ESP32 application, touchscreen, calibration, Wi-Fi recovery and certificate-pinned LAN client.
- `firmware/include`: board configuration and common action/calibration guards.
- `firmware/lib`: locally vendored display library with its original licence and provenance.
- `firmware/releases/manifest.json`: firmware version, build identity, board profiles, segment offsets and SHA-256 hashes.
- `host/xpanel_host.py`: shared host, pairing, USB setup and scoped command gateway.
- `tests/test_xpanel.py`: local host protocol and authorization regression tests.
- [`integrations`](integrations/README.md): the seven maintained XTOC/XCOM adapter and screen sources, with application wiring and helper-protocol notes.

The normal operator uses the integrated desktop app setup. Windows USB setup is the qualified packaged path for this release. The following commands are for developers with the existing ESP32 build tools available locally:

```powershell
python -B firmware/scripts/build_firmware.py --package
```

This build helper checks for its local pinned ESP32 toolchain and does not download missing tools. `platformio.ini` defines both supported firmware profiles. The firmware uses Arduino-ESP32's existing Wi-Fi, TLS, Preferences, SPI and cJSON facilities plus the bundled display library.

For host tests, use an isolated task-owned output directory and the existing Python runtime containing `cryptography` and `pyserial`:

```powershell
$env:PYTHONPATH = "$PWD/host"
$env:XPANEL_TEST_OUTPUT = "$PWD/.test-output"
python -B -m unittest discover -s tests -v
```

Inspect and remove the disposable `.test-output` directory after preserving the results you need. It contains test identities and certificate keys; it is excluded from Git.

## Firmware updates

The application verifies the included manifest hashes and firmware build identity. Updates write the manifest's separate bootloader, partition, boot application and firmware segments, preserving the configured NVS region. A merged first-install image is also supplied for experienced developers; the manifest identifies it as first-install-only.

The host keeps original firmware backups, accepted credential hashes and certificate private keys in its private application-data directory. The display saves its accepted Wi-Fi and device credential in its own nonvolatile storage. Device backups and personal operating data stay private.

## Licence

Original XPanel code is released under the [MIT licence](LICENSE). Bundled third-party code retains its own licence and provenance. The [bundled firmware installer source and licences](third_party/esptool/README.md), and the ESP32 SDK/toolchain, retain their upstream terms. XTOC and XCOM retain their existing product licences.

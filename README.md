# XPanel

Offline LAN touch panels for **XTOC** and **XCOM**, using the ESP32 Cheap Yellow Display (CYD).

Give each display a job: **Radio**, **Team**, **Dispatch**, **Alerts**, **Power**, **Navigation**, or **Supply**. Bind it to the person, task, event, equipment, waypoint or stock record you want to follow. The display shows current information from its paired application, and touch actions use the application's normal records, permissions and communications workflows.

## Set up a display

Use an XTOC or XCOM build that includes **Panels** on the computer connected to the CYD.

1. Connect the CYD by USB and open **Panels**.
2. Select the detected USB device. Keep **Auto** for the board profile; the included firmware supports the classic 2.8-inch ILI9341 CYD and the ST7789 revision. An explicit profile is available in advanced setup.
3. Choose a name and role, enter the local **2.4 GHz Wi-Fi** network and password, then select **Set up display** in XTOC or **Install and connect panel** in XCOM. The app includes the firmware and installer, saves the original flash before replacing firmware, and supplies the display's connection settings.
4. On first touch, follow the three calibration targets if the display needs calibration. The app confirms the USB-connected display over its encrypted LAN connection and waits for its saved settings before showing completion.
5. Keep the display powered. It now reconnects automatically after power loss, app restart or a LAN interruption. An optional physical-code pairing control is available in Panels for recovery.

Keep the CYD powered by USB after setup. The radio and application remain on their normal computer connections. An internet connection is unnecessary for the paired LAN workflow.

The [illustrated operator guide](docs/xpanel.md) covers setup, the seven roles, source selection, permitted controls and recovery. [Offline HTML](docs/xpanel.html) and a [printable PDF](docs/xpanel.pdf) are included.

## Give each screen a useful job

| Role | Live view | Touch controls |
| --- | --- | --- |
| Radio | Selected connection, recipient and received traffic | Quick replies and check-ins through the application's connected transport; open the relevant communications view |
| Team | A chosen person or squad, reported status, position and check-in age | Cycle people, send supported status/check-in messages and open the selected team record |
| Dispatch | A selected task, destination, deadline and reported progress | Report supported task states, move to another task and open its exact record |
| Alerts | A bound sensor or event, source age and current attention state | Cycle events, acknowledge supported alerts and open the displayed source |
| Power | A chosen battery or equipment source, charge, watts, voltage, current and warnings | Select another equipment display, switch readings/trends, acknowledge a local warning and open the equipment record |
| Navigation | A selected waypoint, distance and bearing from the application's current GPS | Cycle waypoints, report arrival and open the exact waypoint |
| Supply | Selected stock, requests or transfers, available quantity, minimums and location | Issue, receive, request or advance a transfer through the application's existing inventory permissions and confirmation rules |

Each page has up to four readings and four large touch buttons. Power uses a large metric and a sparkline from real recent samples when available. Navigation draws its arrow from an actual supplied bearing. Reading ages use the underlying observation time. Delivery feedback follows the application's genuine queued, transmitted and acknowledged states.

## Choose exactly what a display follows

Use **Show on display** from a supported record in XTOC or XCOM, or choose its source in **Panels**. A panel can retain a different binding for each of its seven roles, so moving from a person to a battery and back restores the selected source. The Open action returns to the exact record shown when you pressed it, including its revision where the application supports one.

In **Panels**, choose the pages available on that device, change labels and colors, select permitted actions, and save a named profile for reuse. The physical display uses **Previous** and **Next** controls to cycle its enabled roles, a clear connection indicator, and a small result/age footer. Profiles and accepted settings restore after restart. Several panels can follow different records at the same station.

Optional **priority alert takeover** temporarily brings a qualifying warning or critical alert onto the screen. The normal selected page remains saved and returns when the priority event clears or the operator returns to it. The configured alert controls still apply during takeover.

The native interface uses XTOC's dark and teal palette, cached region updates and a separate network worker to keep touchscreen controls responsive. LCD calibration stores RGB/BGR order and inversion separately from the Wi-Fi pairing. **Auto** retains a saved verified color mode when a controller's ID cannot be read. Advanced display controls include a short red/green/blue, black/white and teal test; the reference CYD's corrected dark and teal colors were confirmed on its physical screen.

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
- [`integrations`](integrations/README.md): the maintained XTOC/XCOM adapter and screen sources, with application wiring and helper-protocol notes.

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

Connect an already paired panel by USB, select its detected port in **Panels**, and choose **Update connected display**. The application verifies the saved device and owner, preserves its Wi-Fi, pairing, role bindings, named profile and LCD calibration, and confirms reconnection over the encrypted LAN. A panel already on the included build is verified as current through the same flow.

The application verifies the included manifest hashes and firmware build identity. Updates write the manifest's separate bootloader, partition, boot application and firmware segments, preserving the configured NVS region. A merged first-install image is also supplied for experienced developers; the manifest identifies it as first-install-only.

The host keeps original firmware backups, accepted credential hashes and certificate private keys in its private application-data directory. The display saves its accepted Wi-Fi and device credential in its own nonvolatile storage. Device backups and personal operating data stay private.

## Licence

Original XPanel code is released under the [MIT licence](LICENSE). Bundled third-party code retains its own licence and provenance. The [bundled firmware installer source and licences](third_party/esptool/README.md), and the ESP32 SDK/toolchain, retain their upstream terms. XTOC and XCOM retain their existing product licences.

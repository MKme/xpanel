# XPanel

Offline LAN touch panels for **XTOC** and **XCOM**, using the ESP32 Cheap Yellow Display (CYD).

Give each display a job: **Radio**, **Team**, **Dispatch**, **Alerts**, **Power**, **Navigation**, or **Supply**. Bind it to the person, task, event, equipment, waypoint or stock record you want to follow. The display shows current information from its paired application, and touch actions use the application's normal records, permissions and communications workflows.

[![XTOC Panels with seven station roles, paired displays and a live CYD preview](docs/guide-assets/xpanel/xtoc-panels.png)](docs/guide-assets/xpanel/xtoc-panels.png)

*Actual XTOC interface with clearly labelled training records and simulated display/radio connections. The screen choices and controls are the current application; the pictured incident data is an example.*

[XPanel overview](https://store.mkme.org/xpanel-touch-displays/) · [Training Hub](https://store.mkme.org/training/) · [Hosted operator guide](https://www.mkme.org/xtoc/guides/xpanel.html)

**Start here:** [Illustrated operator guide](docs/xpanel.md) · [Offline HTML](docs/xpanel.html) · [Printable PDF](docs/xpanel.pdf) · [XTOC/XCOM integration reference](integrations/README.md)

XPanel is useful when a full application screen is doing another job. Leave the incident map on the laptop while a small display follows the reception crew. Put a water-stock issue control at the supply desk. Keep a battery's charge, load and warning beside the radio. Each display follows its selected record and opens that exact record on the main application when the operator needs more detail.

## Set up a display

Open **XPanel** from the main menu in XTOC or XCOM on the computer connected to the CYD. It is included in the default Simple and Expert menus. Earlier versions and screenshots call it **Panels**.

1. Connect the CYD by USB and open **XPanel**.
2. Select the detected USB device. Keep **Auto** for the board profile; the included firmware supports the classic 2.8-inch ILI9341 CYD and the ST7789 revision. An explicit profile is available in advanced setup.
3. Choose a name and role, enter the **2.4 GHz Wi-Fi** network and password on the host PC's LAN (the PC can use Ethernet or Wi-Fi), then select **Set up display** in XTOC or **Install and connect panel** in XCOM. The app includes the firmware and installer, saves the original flash before replacing firmware, and supplies the display's connection settings.
4. On first touch, follow the three calibration targets if the display needs calibration. When the app shows its color check, compare red, green, blue, black, white and teal with the physical bars, try an offered correction if needed and choose **Colors look correct**. The app confirms the USB-connected display over its encrypted LAN connection and waits for its saved settings before showing completion.
5. Keep the display powered. It now reconnects automatically after power loss, app restart or a LAN interruption. An optional physical-code pairing control is available in Panels for recovery.

Keep the CYD powered by USB after setup. The radio and application remain on their normal computer connections. An internet connection is unnecessary for the paired LAN workflow.

The [illustrated operator guide](docs/xpanel.md) covers setup, the seven roles, source selection, permitted controls and recovery. [Offline HTML](docs/xpanel.html) and a [printable PDF](docs/xpanel.pdf) are included.

[![XTOC first-use color confirmation, reference labels and correction choices](docs/guide-assets/xpanel/xtoc-relief-colors.png)](docs/guide-assets/xpanel/xtoc-relief-colors.png)

*Actual setup interface with simulated USB/device status. Compare your physical LCD with the labels and save the matching correction.*

## Hardware and enclosure choices

Use a **classic ESP32 2.8-inch resistive-touch CYD** with the 320 x 240 landscape display. Bundled board profiles support ILI9341 and ST7789 controller revisions; choose **Auto** in normal setup. Retain a USB **data** cable matched to the actual connector, a suitable 5 V USB supply/power bank and a mount that keeps the touchscreen and service access reachable.

| Hardware link | Link type | Choose for your actual board |
| --- | --- | --- |
| [DIYmalls ESP32-2432S028R 2.8-inch resistive CYD](https://www.amazon.com/dp/B0CG2WQGP9?tag=wbca-20) | Direct board product listing | Check the current board/controller revision and connector arrangement. |
| [ESP32-2432S028R case or enclosure](https://www.amazon.com/s?k=ESP32-2432S028R+2.8+case+enclosure&tag=wbca-20) | Model-specific search | Match PCB revision, USB port count/cutouts, screen opening and mounting points. |
| [Micro-USB / USB-C data cables](https://www.amazon.com/s?k=USB+data+cable+micro+USB+USB+C&tag=wbca-20) | Search | Select the connector fitted to the board and a cable that carries data. |
| [5 V USB power banks](https://www.amazon.com/s?k=5V+USB+power+bank&tag=wbca-20) | Search | Measure the display and complete host/router station through the intended duty period. |
| [Small display desk stand](https://www.amazon.com/s?k=small+display+desk+stand&tag=wbca-20) | Optional search | Keep the board stable and the power lead secure where the operator uses it. |

These are Amazon affiliate links. As an Amazon Associate, I earn from qualifying purchases. Search links help locate parts; enclosure fit depends on the exact board and case dimensions. Hardware shopping uses the internet. The installed panel and its paired application operate on the saved local network.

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

## Practical stations: fewer page changes, clearer operator jobs

### Relief reception and a water issue desk

At a community-hall relief post, keep **Team** on the actual reception crew and **Dispatch** on the recorded route-inspection task. The map operator can continue working in XTOC while reception reads the crew's status and report age. Request a fresh check-in when needed, follow its delivery result, and open that exact person or task on the main application for the full record.

At the staffed supply position, choose the actual drinking-water stock and **Show on display**. Save the issue amount, such as **5 L**. Read the displayed item and amount, hold **Issue** for about one second and release on that same button when the measured amount is handed out. The confirmed action enters the normal signed inventory history. A second screen can follow the expected depot transfer while the issue display stays on the stock balance.

[![XTOC Supply desk after a recorded 5 L water issue, with 75 L remaining and its Complete result](docs/guide-assets/xpanel/xtoc-relief-supply.png)](docs/guide-assets/xpanel/xtoc-relief-supply.png)

*Actual XTOC interface and signed training ledger with labelled synthetic relief stock. A 5 L issue reduced the training balance from 80 L to 75 L. Use the real item unit and configured quantity at your station.*

### MILSIM event control and participant support

Use clearly labelled exercise records for event administration and the existing event safety procedure for genuine emergencies. Put **Radio** beside the event-control radio, **Team** on the marshal/support crew, **Dispatch** on an aid-point resupply task, and **Supply** on drinking water or the specified radio-battery variant.

Save named profiles such as **EXERCISE CONTROL**, **WATER ISSUE** and **BATTERY RACK**. Choose the actual reply text, recipients and permitted actions for that station. A short reply uses the app's normal connection and delivery history; a supply confirmation uses its actual stock or transfer record. The display's Open control returns to the exact source for review.

[![XTOC Dispatch with a training access-route inspection, destination, deadline and task-report controls](docs/guide-assets/xpanel/xtoc-relief-dispatch.png)](docs/guide-assets/xpanel/xtoc-relief-dispatch.png)

*Actual application preview using a synthetic exercise-support task. Assignment controls follow the selected task's supported lifecycle.*

### Keep the communications battery within sight

Bind **Power** to the real battery or equipment source. Standard supported readings populate automatically. The display can show a large charge or power metric, input/output and a sparkline made from actual timestamped samples. **Switch equipment** changes the displayed source; the trend/open control opens that equipment's normal view. Local warning acknowledgement records the operator's response while new measurements continue updating.

[![XTOC Power monitor with a selected communications battery, charge, input, load and local warning controls](docs/guide-assets/xpanel/xtoc-relief-power.png)](docs/guide-assets/xpanel/xtoc-relief-power.png)

*Actual XTOC component with labelled synthetic equipment observations. Measurements appear when supplied by the selected equipment.*

### Put a destination on the support station

Choose a saved waypoint for **Navigation** and enable the publishing application's normal GPS source. The native **NORTH-UP / OFFLINE VECTORS** view shows the current position and target, a scale and GPS age, and context from saved operational routes, area boundaries, points and available tracks. Tap the middle role strip for the direction/distance details. Use the offered arrival or next-checkpoint action, or open that exact point on the main map for your selected basemap and wider route review.

[![XTOC native-size NORTH-UP operational map with current position, target, saved route and boundary](docs/guide-assets/xpanel/xtoc-panels-navigation.png)](docs/guide-assets/xpanel/xtoc-panels-navigation.png)

*Actual XTOC preview with clearly labelled synthetic training positions and saved geometry.*

XCOM's **Radio identity and connection** includes the sending person, connection/channel, **Display report security** and three actual quick-reply texts. **Automatic** preserves secure replies and uses the active loaded key; **Secure** requires that key; **Clear** applies to new clear reports while secure-source replies retain their protection. Save radio choices after reviewing the reply text. Keys and any Secure Session stay in the normal Comms workflow.

The [operator guide](docs/xpanel.md) walks through these jobs, every role's controls, signed inventory quantities, genuine delivery states, restart recovery and the ordinary USB update workflow.

## Choose exactly what a display follows

Use **Show on display** from a supported record in XTOC or XCOM, or choose its source in **Panels**. A panel can retain a different binding for each of its seven roles, so moving from a person to a battery and back restores the selected source. The Open action returns to the exact record shown when you pressed it, including its revision where the application supports one.

In **Panels**, choose the pages available on that device, change labels and colors, select permitted actions, and save a named profile for reuse. XTOC enables pages with fixed-order checkboxes; XCOM's **Page order · comma-separated roles** controls their selected sequence. For a viewing-only station, leave **Display view** on and turn touch actions off. Turning view off pauses the screen and hides its data in both apps. The physical display uses **Previous** and **Next** controls to cycle its enabled roles, a clear connection indicator, and a small result/age footer. Profiles and accepted settings restore after restart. Several panels can follow different records at the same station.

Optional **priority alert takeover** temporarily brings a qualifying warning or critical alert onto the screen. The normal selected page remains saved and returns when the configured hold time ends, the event clears or drops below the selected priority, or the operator changes page with **Previous / Next**. The configured alert controls still apply during takeover. The same event observation and severity stays dismissed after timeout or a page change; a new observation/revision or severity escalation can interrupt again.

The native interface uses XTOC's dark and teal palette, cached region updates and a separate network worker to keep touchscreen controls responsive. LCD calibration stores RGB/BGR order and inversion separately from the Wi-Fi pairing. **Auto** retains a saved verified color mode when a controller's ID cannot be read. The included red/green/blue, black/white and teal test lets the operator choose and save the matching color order and light/dark correction.

[![XTOC assigning a selected equipment record to a paired display](docs/guide-assets/xpanel/xtoc-relief-context.png)](docs/guide-assets/xpanel/xtoc-relief-context.png)

*The actual paired-display chooser assigns the exact selected source. This illustration uses labelled synthetic equipment and simulated panels.*

### Reports from a field phone

A field operator uses XCOM's ordinary check-in or report controls through the normal MANET or mesh connection. On the receiving PC, inspect the matched person/message and its report age. A CYD already bound to that Team or Radio source follows the updated record. Navigation uses the location source supplied by the publishing application; a field person's received position remains their reported position in Team and on the main map.

## What a button press means

Read the record and amount before a guarded physical action. A short tap shows **Hold this button to confirm**; hold for about one second and release inside the same button. Then inspect the actual result and its normal history. This applies to guarded stock, task and arrival actions where offered.

A radio reply or check-in is saved through the application's normal communications path. The screen follows its genuine queued, transmitted and acknowledgement states. A supply issue, receipt or request uses the existing signed inventory ledger and site permissions. Task controls report or update the supported task state. A local warning acknowledgement records the response to the particular displayed event. The middle Power role strip cycles its instrument and full-width readings pages.

Actions retain the source that was shown at touch time. The apps check the relevant current record before a guarded change, and preserve the command/result so a reconnect does not repeat a completed send or transaction. The Open action takes the operator to that exact record. Source ages remain tied to the underlying observation rather than the screen refresh.

## LAN design

The installed application's existing MANET helper hosts the panel connection. Browser management uses the local helper on the same computer. Each CYD receives a device-specific credential and the host's root certificate over USB, then uses a TLS connection on the LAN. Discovery finds the same paired host after an address change.

- Existing helper management: localhost HTTP port **8095**, `/panels/*`.
- Authenticated CYD connection: TLS port **8114**, `/device/state` and `/device/action`.
- Local discovery: UDP port **8115**, limited to the selected host identity.
- Firmware, display assets and setup resources are bundled; operation continues across the local network during internet loss.

The host supplies selected display values. Team encryption keys and the full application database remain on the application host. A panel can be configured for viewing or allowed controls and can be revoked in Panels. Device settings use the ESP32's normal nonvolatile storage; retain physical control of your device.

Actions have unique identities, short expiry, an exact published target and a durable result. Reconnection refreshes the current page while saved results protect completed sends and acknowledgements. **APP STALE** in the role strip and footer identifies stale application data separately from the LAN connection indicator. Restore the publishing app/source and check the refreshed observation age before continuing.

## Source and development

- `firmware/src`: ESP32 application, touchscreen, calibration, Wi-Fi recovery and certificate-pinned LAN client.
- `firmware/include`: board configuration and common action/calibration guards.
- `firmware/lib`: locally vendored display library with its original licence and provenance.
- `firmware/releases/manifest.json`: firmware version, build identity, board profiles, segment offsets and SHA-256 hashes.
- `host/xpanel_host.py`: shared host, pairing, USB setup and scoped command gateway.
- `tests/test_xpanel.py`: local host protocol and authorization regression tests.
- [`integrations`](integrations/README.md): the maintained XTOC/XCOM adapter and screen sources, with application wiring and helper-protocol notes.

The normal operator uses the integrated desktop app setup. The Windows desktop application provides the ordinary USB setup flow. The following commands are for developers with the existing ESP32 build tools available locally:

```powershell
python -B firmware/scripts/build_firmware.py --package
```

This build helper checks for its local pinned ESP32 toolchain and does not download missing tools. `platformio.ini` defines both supported firmware profiles. The firmware uses Arduino-ESP32's existing Wi-Fi, TLS, Preferences, SPI and cJSON facilities plus the bundled display library.

### Run the local release checks

Maintainers use the existing local toolchain and dependency runtimes. The local CI entry point builds both firmware profiles, checks the host/authentication/protocol and native guards, and validates release files and the public screenshot manifest:

```powershell
.\scripts\ci-local.ps1
```

To include the current XTOC/XCOM model, browser, TypeScript, packaging and maintained-adapter checks, point it at the adjacent source checkouts:

```powershell
.\scripts\ci-local.ps1 -XtocRoot ..\XTOC -XcomRoot ..\xcom
```

The default creates a fresh `.local-ci` run directory. For a chosen location, supply `-OutputDirectory` with a **new output directory for each run**. Supply `-Python` when selecting an already installed runtime containing the required host packages. Reports and logs remain in the selected output directory; disposable generated work is removed on a successful run unless `-KeepWork` is specified. Use `-SkipFirmwareBuild` only when intentionally checking the existing packaged firmware instead of rebuilding it. The normal check includes both profile builds. These checks run locally and use the existing tools; GitHub Actions workflows are absent.

For host tests, use an isolated task-owned output directory and the existing Python runtime containing `cryptography` and `pyserial`:

```powershell
$env:PYTHONPATH = "$PWD/host"
$env:XPANEL_TEST_OUTPUT = "$PWD/.test-output"
python -B -m unittest discover -s tests -v
```

Inspect and remove the disposable `.test-output` directory after preserving the results you need. It contains test identities and certificate keys; it is excluded from Git.

## Firmware updates

Connect an already paired panel by USB, select its detected port in **Panels**, and choose **Update connected display**. The application verifies the saved device and owner, preserves its Wi-Fi, pairing, role bindings, named profile and LCD calibration, and confirms reconnection over the encrypted LAN. A panel already on the included build is verified as current through the same flow.

[![XTOC ordinary USB upgrade with blank Wi-Fi fields and saved settings verified over LAN](docs/guide-assets/xpanel/xtoc-panels-upgrade.jpg)](docs/guide-assets/xpanel/xtoc-panels-upgrade.jpg)

*Actual application result with a real USB-connected CYD: Display updated, with saved settings verified over LAN. The network and password fields remain blank.*

The application verifies the included manifest hashes and firmware build identity. Updates write the manifest's separate bootloader, partition, boot application and firmware segments, preserving the configured NVS region. A merged first-install image is also supplied for experienced developers; the manifest identifies it as first-install-only.

The host keeps original firmware backups, accepted credential hashes and certificate private keys in its private application-data directory. The display saves its accepted Wi-Fi and device credential in its own nonvolatile storage. Device backups and personal operating data stay private.

## Licence

Original XPanel code is released under the [MIT licence](LICENSE). Bundled third-party code retains its own licence and provenance. The [bundled firmware installer source and licences](third_party/esptool/README.md), and the ESP32 SDK/toolchain, retain their upstream terms. XTOC and XCOM retain their existing product licences.

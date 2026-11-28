# Application integrations

These are the maintained XPanel adapters and screens used by XTOC and XCOM. Paths beneath `xtoc/` match the XTOC web application; paths beneath `xcom/` match the XCOM web application. Imports and global APIs refer to the applications' existing databases, packet codecs, radio transports, outboxes, inventory ledger and bundled helper runtime.

| Application | Included sources |
| --- | --- |
| XTOC core | `src/core/panels.ts`, `src/core/panelsModel.ts`, `src/core/panelsData.ts`, `src/core/panelsMap.ts`, `src/core/panelsPublish.ts`, `src/core/panelsContext.ts`, `src/core/usePanelSource.ts` |
| XTOC components | `src/components/PanelAssignmentDialog.tsx`, `src/components/PanelSetup.tsx` |
| XTOC pages | `src/pages/PanelsPage.tsx`, `src/pages/PanelsManager.tsx`, `src/pages/PanelsPage.css` |
| XCOM shared | `modules/shared/panels/panelsPower.js`, `modules/shared/panels/panelsMap.js`, `modules/shared/panels/panelsSources.js`, `modules/shared/panels/panelsClient.js`, `modules/shared/panels/panelsContext.js` |
| XCOM screen | `modules/panels/panels.js`, `styles/modules/panels.css` |
| Packaging references | `packaging/stage-xpanel.ps1`, `packaging/build-xpanel-installer.ps1` |

## Seven display roles

Both adapters publish `radio`, `team`, `dispatch`, `alerts`, `power`, `navigation` and `supply`. Each display keeps its own source bindings, page order, named profile, theme, labels, permitted buttons and optional priority-alert takeover.

| Role | Operational source and action paths |
| --- | --- |
| Radio | Current channel/link, incoming message, unread state and recipient; configured replies enter the application's normal durable delivery outbox. |
| Team | People or squads, reported check-in and position ages; select another person, request a check-in and open the exact person or squad. |
| Dispatch | Task, destination, deadline and status; XTOC queues reports tied to the original TASK packet. XCOM uses native SAR assignment status and Assured Delivery order acknowledgement where supported. |
| Alerts | Sensor observations, security alerts, events and triggers; native acknowledgement or an explicitly labeled local operator acknowledgement stays tied to the displayed record. |
| Power | Automatic standard equipment readings, recorded sample trends and warnings. Switch equipment changes the displayed selection; warning acknowledgement records the local operator review. |
| Navigation | Saved waypoint, current GPS bearing/distance, checkpoint elapsed time and arrival reporting. |
| Supply | Stock, requests and incoming transfers; quantities use the existing signed inventory transaction and site-authority checks. |

Available buttons follow the source's actual capabilities and current state. Save permissions against the role's complete action catalog so a task can progress from acknowledgement to completion, or a navigation page from start to arrival, without losing its later buttons. Each published frame still contains at most four current buttons.

## XTOC application wiring

Register the page in the existing router and start the publisher from the normal unlocked lifecycle. `startPanels()` returns its teardown and counts references, so the page can also subscribe while open.

~~~tsx
import { PanelsPage } from './pages/PanelsPage'
import { startPanels } from './core/panels'

// Inside the existing application access lifecycle:
useEffect(() => unlocked ? startPanels() : undefined, [unlocked])

// Inside the existing routes:
<Route path="/panels" element={<PanelsPage />} />
~~~

Add `panels` to the existing navigation-key type and registry:

~~~ts
{ key: 'panels', label: 'XPanel', path: '/panels', icon: 'CPU' }
~~~

Expose the stable `panels` module as **XPanel** in both normal menus. Include `panels` in XTOC's `NAV_SIMPLE_DEFAULT_VISIBLE` and XCOM's Simple preset `keepVisible` set, so selecting Simple does not hide the default display entry. Keep explicit customized visibility choices intact; retain the `/panels` route, `#panels` link and saved settings.

Add `panels` to `xtoc_open_view`'s `inputSchema.properties.view.enum` in `public/mcp-tools.json`, matching navigation order. The existing MCP view registry derives `/panels` from that entry. Refresh the bundled connector using the established `node tools/build-mcp-connector.mjs` command from `xtoc-web`, and retain the normal `test:mcp` contracts.

### Global assignment picker and main-screen navigation

Mount the assignment dialog globally beneath the router so a source control can open the picker from any relevant module. In the maintained `App.tsx`, `PanelsNavigation` owns the `xtoc:panel-open` listener and returns `<PanelAssignmentDialog />`:

~~~tsx
import { PanelAssignmentDialog } from './components/PanelAssignmentDialog'

function PanelsNavigation() {
  const navigate = useNavigate()
  useEffect(() => {
    const open = (event: Event) => {
      const path = (event as CustomEvent<{ path?: string }>).detail?.path
      if (!path || path.length > 2048) return
      const target = new URL(path, window.location.origin)
      if (
        target.origin === window.location.origin &&
        ['/comms', '/messages', '/team', '/sensors', '/intel',
         '/triggers', '/tasks', '/power', '/map', '/inventory',
         '/sar'].includes(target.pathname)
      ) navigate(target.pathname + target.search + target.hash)
    }
    window.addEventListener('xtoc:panel-open', open)
    return () => window.removeEventListener('xtoc:panel-open', open)
  }, [navigate])
  return <PanelAssignmentDialog />
}
~~~

Mount `<PanelsNavigation />` once within the existing router. The allowlist checks the URL's **pathname**, then retains its query and hash; comparing the entire URL string would discard the record selection. Preserve the application's existing legal acceptance, access lifecycle and radio permissions.

A real record control calls `showOnDisplay(role, binding)` from `core/panelsContext.ts`. The first argument is one of the seven role identifiers; the record kind belongs in `binding.sourceType`.

~~~tsx
import { showOnDisplay } from '../core/panelsContext'

<button onClick={() => showOnDisplay('team', {
  sourceType: 'member',
  sourceId: String(member.unitId),
  label: member.label,
})}>
  Show on display
</button>
~~~

The helper dispatches `xsuite:show-on-display` with `{ role, binding: { ...binding, role } }`. `PanelAssignmentDialog` validates the request, offers displays owned by the current app/client, and writes the selected source into `layout.bindings[role]` while preserving the other pages. Assignment updates the display; opening the main screen is a separate touch action.

### Exact source selection and repeated opening

`panelRecordPath()` in `panelsData.ts` maps the immutable command record to `/module?panelSource=<kind>&open=<id>` using `URLSearchParams`. The receiving page must select the record after its real data has loaded.

For roster, sensor, trigger, Power and map pages, use `usePanelSourceSelection` from `core/usePanelSource.ts`:

~~~tsx
usePanelSourceSelection((kind, id) => {
  if (kind !== 'member' ||
      !members.some(member => String(member.unitId) === id)) return false
  setSelectedId(Number(id))
  return true
})
~~~

Return `false` while the source is unavailable or still loading, and `true` after applying its selection. The hook handles each `location.key + sourceType + sourceId` request once, so opening the same record again after navigating within the module applies a fresh selection. The existing message/task packet views also retain their `useOpenItemParamSelection` behavior.

| XTOC record kind | Exact source ID | Main view and selection |
| --- | --- | --- |
| `member` | Roster `unitId` as a string | `/team` selects the person; map actions can additionally open that person's reported position. |
| `squad` | Stored squad `id` | `/team` selects the squad and opens its editor. |
| `message` | MESSAGE packet `rec.key` | `/messages` selects the original packet. |
| `task` | TASK packet `rec.key` | `/tasks` selects the original task. |
| `event` | EVENT/Intel packet `rec.key` | `/intel` selects the original report. |
| `sensor` | Sensor `nodeId` | `/sensors` selects the operational node. |
| `rayhunter-alert` | Alert `correlationId` | `/sensors` selects the matching node and observation in the alert review. |
| `trigger` | Stored trigger `id` | `/triggers` selects the operational trigger. |
| `power-asset` | Equipment `asset.id` | `/power` selects real equipment and opens its readings; `view=trend` retains the trend route. |
| `waypoint` | `JSON.stringify([savedLayer.id, savedFeature.id])` | `/map` resolves that saved point, selects its layer and opens the exact destination. |
| `stock` | `stockKey(site, bin, item)`, the JSON array `[site, bin, item]` | `/inventory` opens live stock and selects the site, storage and item. |
| `supply-request` | Signed request `id` | `/inventory` opens that request. |
| `supply-transfer` | Signed transfer `id` | `/inventory` opens that movement. |
| `sar-assignment` | Stored assignment `id` | `/sar` opens the assignment source. |

`InventoryPage` passes `openSource={ { sourceType, sourceId, requestKey: location.key } }` to the shared `InventoryWorkspace`. Its request-key dependency also handles repeated opening of the same stock, request or transfer. The workspace switches to live records and applies the actual stock fields or request/transfer selection.

Keep contextual controls in the maintained record pages and map popups. This source package contains the adapters and shared selection hook; the application's existing record pages supply their own selection state and native actions.

## XCOM application wiring

Load these classic scripts **in this order**, after the existing packet, roster, Assured Delivery, inventory and Rayhunter globals:

~~~html
<script src="modules/shared/panels/panelsPower.js"></script>
<script src="modules/shared/panels/panelsMap.js"></script>
<script src="modules/shared/panels/panelsSources.js"></script>
<script src="modules/shared/panels/panelsClient.js"></script>
<script src="modules/shared/panels/panelsContext.js"></script>

<a href="#panels" class="xNavItem" data-module="panels">XPanel</a>
~~~

`panelsPower.js` contains the existing shared Power `automaticPowerAssets` mapping, generated from XTOC's `src/core/power/autoSetup.ts` with the already bundled esbuild. `panelsSources.js` projects real records and executes native actions; `panelsClient.js` owns management, publishing and the command journal; `panelsContext.js` adds source controls and the global display picker.

`panelsMap.js` builds genuine saved operational vector context for the native north-up map. The existing `modules/shared/xtoc/importedPackets.js?v=offline` dependency loads after packetStore and before Panels sources in the normal index and required offline assets. This makes saved imported map context available at cold start before Map is opened; preserve the existing classic-script query matching so a later Map mount reuses that dependency.

Add the module entry and normal mount branch to the existing loader:

~~~js
panels: {
  name: 'Panels',
  description: 'Assign LAN touch displays to operational records',
  scripts: ['modules/panels/panels.js'],
  styles: ['styles/modules/panels.css'],
  dependencies: [],
}

// In the existing mount branch:
window.panelsModule = new globalThis.PanelsModule()
this.currentModuleInstance = window.panelsModule
~~~

Start `globalThis.xcomPanels?.start()` from normal application startup after legal acceptance and licence activation. Leaving the module destroys the screen subscription; the shared client keeps publishing and handling permitted touches. Its leader lease and durable command journal prevent duplicate execution across tabs and restart.

The Rayhunter adapter exposes `getActive()`, guarded `open(correlationId)` and the existing `acknowledge()`. Include all five shared scripts, the screen and CSS in the service worker's required assets. Bundle `guides/xpanel.html` and `guides/xpanel.pdf` in offline packaging and Help. Keep the maintained `test:panels` gate and focused saved-USB-update browser cases with the application.

XCOM's source catalog uses its native identifiers: `person`/`squad` roster selections, `delivery` order keys, `sar` assignment keys, `rayhunter` correlation IDs, `sos` unit IDs, `sensor` packet keys, `power` node/channel IDs, `equipment` automatic asset IDs, and `waypoint` packet-key/feature-index pairs. Supply uses the shared `stock`, `supply-request` and `supply-transfer` bindings. Map popup assignment resolves the exact feature/marker identity, including distinct co-located records.

`panel.open` selects the bound native record through the mounted module. For inventory, the maintained `InventoryModule.openSource({ sourceType, sourceId })` validates the three supply kinds, increments `requestKey` and renders the same `InventoryWorkspace` with that source. This retains a source request through React mounting and reopens the same record reliably. The shared `xsuite:display-open-source` event remains available to mounted inventory consumers.

Radio replies and check-ins create native Assured Delivery orders. XCOM's check-in uses the saved **My location** shown on the panel; navigation uses a current GPS fix. Dynamic action identities and frozen record revisions bind each touch to its route and source. Result frames follow the existing outbox's queued, transmitted, acknowledged, failed or expired state without redispatching the touch.

Preserve the maintained `modules/shared/delivery/delivery.js` acknowledgement hook: call and await `options.beforeCommit` with the proposed native receipt before persisting it, including a reused receipt. Panels uses that hook to validate the frozen route/security context and encode the ordinary receipt before committing the acknowledgement. Keep native codec chunking and all-part delivery progression intact.

### Normal Power lifecycle and packaging

The installed XCOM launcher calls `Start-PowerEquipmentIfNeeded` for the existing loopback Power helper on **8113**. It verifies helper health and leaves occupied ports with an inline recovery path. The browser adapter can also use the established desktop manager's `/session` and `/start/power` lifecycle after validating the manager's Power port entry and session token.

`scripts/helper-bins-utils.ps1` includes `power-helper` in the required helper manifest, including `windows/bin/XTOC-Power-Helper/XTOC-Power-Helper.exe`. `scripts/make-web-fileset.ps1` copies the approved shared Power source/runtime entrypoints and licences, then the established helper-bins overlay supplies the self-contained executable and its runtime files. Preserve the existing saved Power data location and helper reconnect behavior.

The normal panel screen discovers compatible equipment, requests any inherently required credential at connection time and configures standard measurements automatically. Accepted credentials remain with the verified Power helper. Standard SENTINEL power packets also populate the equipment source catalog through the existing packet decoder.

## Bundled helper and protocol

The existing MANET helper owns `host/xpanel_host.py` and starts the panel service through the installed application's normal launcher. Resolve management through `helperBaseUrl(8095)` in XTOC or `xcomHelperBaseUrl(8095)` in XCOM. Management uses loopback HTTP on the USB-connected computer; the device-facing LAN connection uses pinned TLS. Preserve the products' existing helper/runtime packaging and private firewall rules.

| Endpoint | Purpose |
| --- | --- |
| `POST /panels/session` | Bootstrap a scoped management credential from the trusted local application flow. |
| `GET /panels/status` | Discover USB ports, bundled firmware, owned displays, their configuration and setup progress. |
| `POST /panels/setup` | Start new-device USB setup, or a saved-settings update with `reuseSettings:true`. |
| `POST /panels/pair` | Optional physical-code recovery while an authorized setup is pending. |
| `POST /panels/config`, `POST /panels/remove` | Change or revoke an owned display. |
| `POST /panels/display-test` | Show the optional timed RGB/black/white/teal diagnostic pattern. |
| `POST /panels/publish` | Publish the seven role frames and per-display frames. |
| `GET /panels/commands`, `POST /panels/result` | Claim permitted touches and report their durable results. |
| `GET /device/state`, `POST /device/action` | Device-token-authenticated traffic over LAN TLS on **8114**. |

Publish the app/client defaults and each owned display's configured frames:

~~~js
{
  app, clientId,
  frames: { radio, team, dispatch, alerts, power, navigation, supply },
  panelFrames: {
    [panelId]: {
      frames: { radio, team, dispatch, alerts, power, navigation, supply }
    }
  }
}
~~~

The host chooses the per-display role frame before the legacy/global fallback. `layout.bindings[role]` retains independent source choices through Prev/Next; `layout.pages` stores page order. `profileName`, `theme`, labels, button overrides and `alertTakeover` persist with the owned display. Per-role button permissions come from the full action catalog while each frame publishes only its currently supported actions.

Management requests after bootstrap carry the accepted bearer credential. The host checks app/client ownership. Frames contain up to four lines and four buttons, plus supported metric, navigation, trend, progress and result fields. Button IDs use up to 80 ASCII letters, digits, `_`, `.`, `:` or `-`; `baseId` lets a configured button label/color match a dynamic action ID. Set `permissions.control:false` for a viewing display. UDP **8115** discovers the saved host identity; the paired certificate authenticates its proposed LAN address.

Publish byte-bounded batches with `merge:true`, preserving each complete role frame as one atomic entry. XTOC uses `panelsPublish.ts`; XCOM uses its shared client batching. Count UTF-8 bytes for the complete JSON envelope and keep each request within the maintained 60 KiB publisher budget. Merge each batch into the host's retained role maps rather than replacing roles omitted from that batch. Navigation `mapInput` carries saved operational geometry and actual position/target metadata; the host projects bounded `mapSnippet` coordinates and removes raw map input and routing context from the device response.

### Immutable records and host-only action context

A frame's `record: { kind, id, revision }` identifies its actual source. The host retains the delivered frame snapshot and copies that record, binding and profile into the authenticated management command for the touch. The app revalidates the target revision, permission, deadline and native store/outbox state before a mutation. Priority takeover keeps the effective global alert's own record and an empty takeover binding.

Optional `Frame.context` is **host-only public routing metadata** supplied by the authenticated app: sender unit, adapter, team, route, clear/secure mode, public key-slot identifier, recipient and configured replies. The host validates its whitelist and bounds, stores a deep copy with the frame, and copies that immutable snapshot to `command.context`. It removes `context` from the frame returned by `/device/state`; the touchscreen never receives it and never supplies authoritative routing context. Wi-Fi passwords, radio encryption keys and session tokens stay in their existing trusted stores.

Preserve the original packet security mode and key-slot identity when executing a source-bound reply. Use the application's existing secure packet codec and locally authorized keys. The host's public metadata snapshot does not grant access to key material. Native outbox progress updates `actionResult`/`progress` with the original `commandId` and `outboxId`; polling a result does not create another send.

### New setup and saved USB updates

New-device setup supplies the candidate credential and pinned root certificate through USB. The host confirms that the USB-connected candidate returns over authenticated TLS, then waits for the display's saved-settings proof before reporting job `complete`. Preserve the same job ID through that job's running, pairing, activation and completion. Keep the entered Wi-Fi password only in form/RAM through failure and retry; clear its unchanged submitted value only after that exact job reaches verified completion. Retain a newly edited value intended for another setup.

First setup can pause in `display-check` after calibration. Keep its job ID, physical reference-color test and the selected RGB/BGR/inversion mode through `/panels/display-confirm`, then wait for fresh saved-settings proof. The normal form exposes Standard colors, Swap red and blue, Invert light and dark, Apply both corrections and Colors look correct. A completed saved-settings update reuses the accepted calibration and display mode.

For an already paired USB display, **Update connected display** sends:

~~~js
// The management wrapper supplies app/client ownership and authentication.
{ port, board: 'auto', reuseSettings: true }
~~~

This path uses the device's saved Wi-Fi, pairing, certificate and display settings. The host probes the actual USB identity and checks its existing app/client owner before writes. It backs up and updates firmware when required, keeps a current build in place, and completes only after a fresh authenticated saved-settings TLS read. It does not reprovision a pairing token. Saved-update completion has no submitted Wi-Fi draft to clear.

The integrated applications bundle the approved host runtime, serial installer, firmware manifest/segments and illustrated guide. First use stays in Panels, followed by automatic saved reconnection. Platform-specific packaging and hardware acceptance are maintained with the corresponding product release.

## Keeping these copies current

Make changes in the maintained product source, retain its focused and ordinary local checks as applicable to the change, then copy these **twelve XTOC and seven XCOM source files** byte for byte into the matching integration paths. Keep the application wiring, context controls, source-opening hooks, helper packaging and illustrated guide aligned with that source.

After importing the Panels CSS, update the products' existing generated MISSION/MISSION TEAL surfaces. From `XTOC/xtoc-web`, `node tools/build-mission-skin.mjs` refreshes `src/mission-surfaces.css` and sibling XCOM `xcom/styles/mission-surfaces.css`. Review the generated delta and preserve existing local edits. `node tools/build-mission-skin.mjs --check` verifies the generated files; `npm run test:skins` also exercises unit and browser checks. This is a maintainer build step; installed applications include the generated styles.

The repository MIT licence applies to original XPanel code. The existing XTOC/XCOM applications, generated shared adapters, their dependencies and bundled third-party components retain their respective licences.



## Bundling the host and firmware

Copy `host/xpanel_host.py` beside the maintained MANET helper's `server.py`. Import `handle_panel_request` and `stop_panel_service`; dispatch `handle_panel_request(self)` before the existing GET/POST routes, returning when it handles a request. Call `stop_panel_service()` during the helper's ordinary shutdown. The existing packaged launcher continues to own startup.

The host accepts TCP promptly and performs each TLS handshake in a bounded worker with deadlines. This keeps a powered-off or half-open client from blocking other displays or reconnect attempts. UDP discovery reissues the server leaf certificate for changed local addresses while retaining the paired root.

The source reference scripts in `packaging/` belong in the maintained XTOC `scripts/` directory. `stage-xpanel.ps1` stages the hash-verified firmware from a local XPanel checkout; `build-xpanel-installer.ps1` packages the existing local ESP32 installer separately, preserving its source and licences. The product's MANET helper build embeds `xpanel-firmware` and the separate `xpanel-tools/esptool.exe`, plus its established serial/cryptography runtime. The normal application setup uses those bundled resources.

For Linux source integration, `host/install_linux_runtime.py` consumes the product's existing bundled platform wheels and portable installer sources. Its installer/update and launcher wiring is maintained in the product repository. Native platform qualification belongs with that product's release process.

These maintainer steps prepare an application build. The operator follows the illustrated Panels guide inside the finished application.

For XTOC PWA builds, include `xpanel` in the compact guide HTML precache allowlist, add `guides/xpanel.pdf`, and include `guides/guide-assets/xpanel/**/*.{png,jpg,jpeg,json}` in the existing Workbox patterns. Keep the guide, PDF and every image referenced by the canonical XPanel guide in the generated service-worker precache. XTOC's local `scripts/tests/xpanel-package.test.cjs` contract checks eligibility against the actual PWA configuration.

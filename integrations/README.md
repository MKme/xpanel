# Application integrations

These are the maintained XPanel adapter and screen sources added to XTOC and XCOM. Paths beneath `xtoc/` match the XTOC web application; paths beneath `xcom/` match the XCOM web application. Their database, radio, helper-fetch and UI imports use each application's existing bundled interfaces.

| Application | Included sources |
| --- | --- |
| XTOC | `src/core/panels.ts`, `src/core/panelsModel.ts`, `src/pages/PanelsPage.tsx`, `src/pages/PanelsPage.css` |
| XCOM | `modules/shared/panels/panelsClient.js`, `modules/panels/panels.js`, `styles/modules/panels.css` |

## XTOC wiring

Register the new page in the existing router and start the shared publisher from the application's normal unlocked lifecycle. `startPanels()` returns its teardown and counts references, so the page can also subscribe while it is open.

```tsx
import { PanelsPage } from './pages/PanelsPage'
import { startPanels } from './core/panels'

// Within the existing application component and access lifecycle:
useEffect(() => unlocked ? startPanels() : undefined, [unlocked])

// Within the existing route collection:
<Route path="/panels" element={<PanelsPage />} />
```

Add the `panels` key to the existing navigation-key type and registry, with the CPU icon in the sidebar:

```ts
{ key: 'panels', label: 'Panels', path: '/panels', icon: 'CPU' }
```

Add `panels` to the `xtoc_open_view` tool's `inputSchema.properties.view.enum` in `public/mcp-tools.json`, matching the navigation order. The existing MCP view registry derives the `/panels` route from that navigation entry. Refresh the bundled connector with the existing `node tools/build-mcp-connector.mjs` command from `xtoc-web`, and verify the normal `test:mcp` contracts.

The adapter requests a relevant main-app view through `xtoc:panel-open`. Mount a listener inside the existing router and accept the published paths:

```tsx
function PanelsNavigation() {
  const navigate = useNavigate()
  useEffect(() => {
    const open = (event: Event) => {
      const path = (event as CustomEvent<{ path?: string }>).detail?.path
      if (path && ['/comms', '/team', '/sensors', '/intel', '/triggers'].includes(path)) navigate(path)
    }
    window.addEventListener('xtoc:panel-open', open)
    return () => window.removeEventListener('xtoc:panel-open', open)
  }, [navigate])
  return null
}
```

Mount `<PanelsNavigation />` beneath the router. Preserve the application's existing access, legal acceptance and radio permissions. The adapter uses the existing composer-delivery outbox for sends, a current GPS fix for its check-in, and the stored Rayhunter acknowledgement API for the exact displayed alert. Team SOS, matched triggers and received Intel Hits link to their relevant source views.

## XCOM wiring

Load the shared client after the existing packet, roster, Assured Delivery and Rayhunter helpers in `index.html`:

```html
<script src="modules/shared/panels/panelsClient.js?v=panels-1"></script>
<a href="#panels" class="xNavItem" data-module="panels">Panels</a>
```

Add the module entry to the existing loader:

```js
panels: {
  name: 'Panels',
  description: 'Pair LAN touch displays for radio, team and alerts',
  scripts: ['modules/panels/panels.js'],
  styles: ['styles/modules/panels.css'],
  dependencies: [],
}
```

Initialize the module in the loader's normal mount branch:

```js
window.panelsModule = new globalThis.PanelsModule()
this.currentModuleInstance = window.panelsModule
```

Start `globalThis.xcomPanels?.start()` from normal application startup after legal acceptance and licence activation. Navigation destroys only the screen subscription; the shared client continues publishing and executing permitted actions. The client handles page exit and saved connections.

The existing Rayhunter adapter supplies `getActive: () => active ? { ...active } : null` alongside its existing `acknowledge()` function. Include the shared client, screen and CSS in the service worker's required app assets, and include `guides/xpanel.html` and `guides/xpanel.pdf` in offline packaging and Help. The normal `test:panels` gate in the maintained app exercises real packet encoding and the headless setup/role/retry workflow.

XCOM presets and check-ins create native orders through the existing Assured Delivery engine. The check-in uses the saved **My location** displayed on the panel. A dynamic action identity binds the selected connection, person and channel; a separate immutable identity binds the current Rayhunter acknowledgement. A durable command journal prevents duplicate execution across tabs and restart.

## Bundled helper and protocol

The existing MANET helper owns `host/xpanel_host.py` and starts its panel service through the normal installed-app launcher. Resolve its management address through `helperBaseUrl(8095)` in XTOC or `xcomHelperBaseUrl(8095)` in XCOM. Management uses loopback HTTP on the USB-connected computer; device traffic uses the separate pinned TLS listener. Preserve the app's existing helper/runtime packaging and private firewall rules.

| Endpoint | Purpose |
| --- | --- |
| `POST /panels/session` | Bootstrap a scoped management credential from the trusted local application flow. |
| `GET /panels/status` | Discover supported USB ports, bundled board firmware, owned displays and setup progress. |
| `POST /panels/setup` | Start USB setup with port, board, Wi-Fi, name and selected profile. |
| `POST /panels/pair` | Optional physical-code recovery while an authorized setup is pending. |
| `POST /panels/config`, `POST /panels/remove` | Change or revoke an owned display. |
| `POST /panels/publish` | Publish the three current role frames for this app/client. |
| `GET /panels/commands`, `POST /panels/result` | Claim permitted actions and report durable results. |
| `GET /device/state`, `POST /device/action` | Device-token-authenticated traffic over LAN TLS on port **8114**. |

Management requests after bootstrap carry the accepted bearer credential. App/client ownership is checked by the host. Frames contain up to four readings and four buttons; button IDs use up to 80 ASCII letters, digits, `_`, `.`, `:`, or `-`. The host and application both validate the current published action, its target and its deadline. Set `permissions.control` to `false` for a viewing display; the host removes its action buttons. UDP **8115** discovers the same saved host identity; the paired certificate authenticates the proposed LAN address.

USB setup supplies the candidate device credential and pinned root certificate. The host confirms that the USB-connected candidate returns over TLS, then waits for the display's saved-settings proof before reporting job `complete`. Preserve the same job ID through running, pairing, activation and completion. Keep the entered Wi-Fi password only in the form/RAM through failure and retry, and clear its unchanged submitted value only after that exact job reaches verified completion. Retain a newly edited value intended for another setup.

The integrated applications bundle the approved host runtime, serial installer, firmware manifest/segments and illustrated guide. First-use setup remains in **Panels**, followed by automatic saved reconnection. Platform-specific packaging and hardware acceptance are maintained with the corresponding application release.

## Keeping these copies current

After importing the Panels CSS, update the products' existing generated MISSION/MISSION TEAL surfaces. From `XTOC/xtoc-web`, `node tools/build-mission-skin.mjs` refreshes `xtoc-web/src/mission-surfaces.css` and the sibling XCOM `xcom/styles/mission-surfaces.css`. Review the generated delta and preserve existing local edits. `node tools/build-mission-skin.mjs --check` verifies the generated files; `npm run test:skins` also exercises the unit and browser checks. This is a maintainer build step; installed applications include the generated styles.

Make product changes in the corresponding application's maintained source, run its focused and ordinary local checks, then copy these seven files byte for byte into the matching paths here. Keep this wiring description and the illustrated guide aligned with the application. The repository MIT licence applies to this original XPanel code; the existing XTOC/XCOM applications, their dependencies and bundled third-party components retain their respective licences.


## Bundling the host and firmware

Copy `host/xpanel_host.py` beside the maintained MANET helper's `server.py`. Import `handle_panel_request` and `stop_panel_service`; dispatch `handle_panel_request(self)` before the existing GET/POST routes, returning when it handles a request. Call `stop_panel_service()` during the helper's ordinary shutdown. The existing packaged launcher continues to own startup.

The host accepts TCP promptly and performs each TLS handshake in a bounded worker with deadlines. This keeps a powered-off or half-open client from blocking other displays or reconnect attempts. UDP discovery reissues the server leaf certificate for changed local addresses while retaining the paired root.

The source reference scripts in `packaging/` belong in the maintained XTOC `scripts/` directory. `stage-xpanel.ps1` stages the hash-verified firmware from a local XPanel checkout; `build-xpanel-installer.ps1` packages the existing local ESP32 installer separately, preserving its source and licences. The product's MANET helper build embeds `xpanel-firmware` and the separate `xpanel-tools/esptool.exe`, plus its established serial/cryptography runtime. The normal application setup uses those bundled resources.

For Linux source integration, `host/install_linux_runtime.py` consumes the product's existing bundled platform wheels and portable installer sources. Its installer/update and launcher wiring is maintained in the product repository. Native platform qualification belongs with that product's release process.

These maintainer steps prepare an application build. The operator follows the illustrated Panels guide inside the finished application.

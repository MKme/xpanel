# XPanel touch displays for XTOC and XCOM

Put a radio console, team board, dispatch terminal, alert station, power monitor, navigator or supply station beside your main screen. Each Cheap Yellow Display keeps its own assignment. XTOC or XCOM supplies the readings and carries out its permitted touch actions.

## 1. Open Panels

Open **Panels** in the normal installed XTOC or XCOM application on the computer you will connect to the display by USB. Setup and the required connection service are included. After setup, the display runs over local Wi-Fi and reconnects with its saved assignment, including during internet loss.

Field operators can continue reporting from XCOM through the normal MANET, mesh or other selected link. The receiving PC application supplies its updated records to the paired display. The CYD joins 2.4 GHz Wi-Fi on that PC's LAN; the PC can use Ethernet or Wi-Fi.

Select a paired display at the top, choose a role, and inspect its live preview. Several displays can follow different people, equipment or jobs while you work in other modules.

![XTOC Panels: seven roles, paired displays, source choices and the live touchscreen preview. EXAMPLE DATA: the illustrated USB, displays, radio and records are simulated.](guide-assets/xpanel/xtoc-panels.png)

### A phone-to-PC field report

1. On the field phone, choose the normal sending person and working MANET or mesh connection in XCOM. For a check-in, verify the saved **My location** through XCOM's normal location controls.
2. Send an ordinary check-in or message/report using XCOM's normal controls.
3. On the receiving PC, inspect the matched person in **Team** or the received message. Confirm the identity, text/status and reported age.
4. A CYD already bound to that person or Radio source follows the receiving application's updated record while its operator continues working elsewhere.

Navigation uses the GPS source supplied by the application publishing that panel. A phone's field check-in updates the reported person; choose the intended publishing-app location source separately for destination guidance.

## 2. Connect and set up once

### Choose the hardware for this station

The supported starting point is a **classic ESP32 Cheap Yellow Display with a 2.8-inch resistive touchscreen and a 320 x 240 landscape screen**. The included board profiles cover ILI9341 and ST7789 controller revisions. **Auto** is the normal first choice in the app. Match the actual board and display controller when selecting an explicit profile.

| Part | What to choose | Why it matters at the station |
| --- | --- | --- |
| CYD board | Classic ESP32 2.8-inch resistive-touch board, such as ESP32-2432S028R | Matches the supported display size, touch controls and bundled firmware profiles. |
| USB data cable | Match the connector fitted to that board; retain a known-good data cable | USB carries installation and update data, as well as power. |
| 5 V USB supply or power bank | A suitable USB source and a cable that stays secure in the mount | Keeps the screen powered after its Wi-Fi connection is saved. Measure the complete station's duty period. |
| Enclosure and mount | Match the exact board revision, USB port arrangement, screen opening and mounting holes | Protects the board and keeps the display and service access usable. |
| Optional stand or stylus | A stable desk/vehicle mount and a suitable resistive-screen stylus | Helps a fixed operator reach the buttons without moving the board. |

**Hardware shopping:** [DIYmalls ESP32-2432S028R 2.8-inch resistive CYD board](https://www.amazon.com/dp/B0CG2WQGP9?tag=wbca-20) is a direct product listing. [CYD case/enclosure search](https://www.amazon.com/s?k=ESP32-2432S028R+2.8+case+enclosure&tag=wbca-20), [USB data-cable search](https://www.amazon.com/s?k=USB+data+cable+micro+USB+USB+C&tag=wbca-20) and [5 V USB power-bank search](https://www.amazon.com/s?k=5V+USB+power+bank&tag=wbca-20) are search links: choose the connector and physical fit for your actual board. Check the listing's current revision before ordering.

These are Amazon affiliate links. As an Amazon Associate, I earn from qualifying purchases. Hardware shopping uses the internet; the installed display workflow uses its saved local network.

### Install through the application

1. Connect the classic ESP32 **2.8-inch, 320 x 240 CYD** with a USB data cable. Open the setup section and choose its detected **USB display**. Leave the board on **Auto**. The ILI9341 and ST7789 profiles are available for explicit controller selection when needed.
2. Enter the display name and the **2.4 GHz Wi-Fi network** and password for the PC's LAN. The computer can connect to that LAN by Ethernet or Wi-Fi. Choose **Set up display** in XTOC or **Install and connect panel** in XCOM.
3. Keep USB connected while the application saves the original firmware, installs the bundled version and confirms the display over its encrypted LAN connection. When Windows asks, allow the **MANET helper** on the local network used by the display. Accept the browser's local-network permission if it appears.
4. Follow the three calibration targets on first touch when prompted. In the app's **Check your display's colors** or **Check your display colors** step, compare the physical red, green, blue, black, white and teal bars with their labels. Try the offered correction when needed, then choose **Colors look correct**.
5. Leave USB connected until the app confirms the saved settings and the display is **Online** with its assigned readings.

Normal USB setup pairs automatically and verifies the saved connection. Accepted Wi-Fi, trust and calibration settings are retained on the display. It can then use an ordinary USB power supply.

![XTOC integrated USB setup confirming the display's saved connection. EXAMPLE DATA: the USB port and network are simulated; the form's password is masked.](guide-assets/xpanel/xtoc-panels-setup.png)

![First-use color confirmation in XTOC, including the labelled reference bars, correction choices and Colors look correct button. TRAINING DATA: this actual setup screen uses simulated USB/device status; compare your own physical LCD with these labels.](guide-assets/xpanel/xtoc-relief-colors.png)

Your password stays only in the open setup form while that attempt is running or needs a retry. It clears after that setup is verified complete. The collapsed physical-code option supplies recovery pairing when the application asks for the current six-digit display code.

## 3. Show an existing record

Choose **Show on display** beside an actual person, squad, equipment item, sensor/event, task, saved destination or stock record. Select a paired display. The application chooses an appropriate role and assigns the selected source to that display.

A battery supplies its standard measurements; a person supplies status and check-ins; a task supplies its destination and deadline. Each role keeps its own source selection. Use **Prev** and **Next** on the display to move between its enabled pages.

![Show on display assigns the selected TRAINING Radio battery to the TRAINING Relief desk. TRAINING DATA: this is the actual paired-display chooser with a synthetic equipment record and simulated display.](guide-assets/xpanel/xtoc-relief-context.png)

Touch **Open on PC**, **Open on main**, **Open messages** or **Open map**, as offered by the role, to bring that displayed record or destination into view in its paired application. Its exact source remains attached to the action as new reports arrive.

## 4. Choose a useful job

| Role | What the display follows | Useful touch actions |
| --- | --- | --- |
| Radio console | Team/channel, latest message, unread information and connection state | Send configured replies, change recipient and open messages. |
| Team status | People or a squad, status, last check-in and position age | Select a person, request a check-in, send your check-in or open the map. |
| Dispatch | Selected task, destination and deadline | Acknowledge and report progress or completion; open the task. |
| Alert station | Selected sensor, Team SOS, Intel Hit or other received event, with its source and age | Use the source's available local acknowledgement or open the event. |
| Power monitor / Power desk | Charge, input/output, voltage and other measurements supplied by the selected equipment | Switch equipment, inspect its trends or acknowledge its current warning locally. |
| Navigation | Saved destination, direction, distance, checkpoint and elapsed time | Select a checkpoint, report arrival and open the destination on the map. |
| Supply desk / Supply point | Stock, requests and incoming transfers | Record issued/received quantities, create a supply request or open its record. |

Readings keep their source time and age. Available buttons follow the selected source, your touch permissions and the application's normal controls.

### Radio console: keep the current conversation beside the radio

Select the team's normal connection and your sending identity in Panels. The radio page keeps the current connection/channel, latest readable message and its source age within reach. A selected person can supply the reply recipient; use the recipient control when the report is meant for someone else.

Choose **Received**, **At checkpoint** or **Need supplies** as useful station buttons. In XTOC, expand **Quick reply text and packet security** to read and edit the actual transmitted text; the short button label is edited separately. Replies to an encrypted source keep that source's team-key protection. Keep the installed team key and ordinary radio destination ready through the app's normal controls. A check-in uses the location supplied by the application and your selected identity.

After pressing a reply, read the result and its normal delivery record. **Queued** means the app has saved it for delivery; transmitted and acknowledgement states follow the actual transport. **Open messages** or **Open on PC** opens the exact displayed message so the operator can continue the conversation on the main screen.

![Radio console following Route team Delta's reception report, with a Received reply saved to the normal outbox and visibly Queued. TRAINING DATA: the app uses synthetic relief records and a simulated radio connection; this image shows a saved delivery request.](guide-assets/xpanel/xtoc-relief-radio.png)

### Team status: keep one crew or squad in view

Use **Show on display** on a real person or squad, or select that source in Panels. The page shows the reported status, check-in time and available position age. An overview can follow several recent people; a bound person remains the selected reference when another crew reports.

Use **Next person** to change the selection, **Request check-in** when you need a fresh report, or **Open map** to inspect that person's actual reported position. A self check-in uses the sending identity and application location configured for that station. Read both the report time and the delivery result when a crew is overdue.

![Team status follows the reception crew's reported status, last check-in and position age, with Request check-in and Open map controls. TRAINING DATA: Route team Delta and the display are synthetic records in the actual application.](guide-assets/xpanel/xtoc-relief-team.png)

### Dispatch: work a support task without losing its destination

Assign the display from the actual task record. Read the task, recipient/destination and deadline before using **Acknowledge**, **In progress** or **Complete**. This is useful for a route inspection, an aid-point resupply, moving communications equipment or another support job already recorded in the app.

XTOC sends the corresponding task-status report through its normal delivery system. XCOM also advances supported saved assignment states. The exact task shown at the touch remains attached to the command. Open it on the main application when you need its full instructions, map context or history. If the record changes and the app asks for a fresh action, review the current task and touch the refreshed control.

![Dispatch follows an East access-route inspection with its destination, deadline and actual task-report buttons. TRAINING DATA: this support assignment and paired display are synthetic records in the current XTOC application.](guide-assets/xpanel/xtoc-relief-dispatch.png)

### Alert station: see which event needs the operator

Choose a particular sensor or event when the station has one watch duty, or use the overview for the app's received attention items. Native sources include team distress reports, sensor observations, Rayhunter events, Intel Hits and supported matched triggers. The source identity and observation age stay visible.

Use the acknowledgement offered for that source. Rayhunter and Power controls record a local operator response to the displayed event or warning. Other sources open their native record for review. A new source report supplies the next condition update. When optional priority takeover is enabled, a qualifying urgent event can temporarily occupy the display while its normal source assignment remains saved.

![XTOC Alert station showing a current equipment warning and its local acknowledgement action. EXAMPLE DATA: the battery reading, paired displays and radio are simulated.](guide-assets/xpanel/xtoc-panels-alerts.png)

### Power: follow the equipment that keeps the station running

Bind the real communications battery, solar/input source or connected load. Standard measurements populate automatically when the source supplies them: charge, input/output power, voltage, current, temperature or stored energy. The larger metric and available recent-sample trend help an operator notice a change while working elsewhere.

**Switch equipment** selects another source to display. Use the trend/open action to inspect that equipment's normal readings and history. **Acknowledge warning** records the current local operator response while measurements continue updating. Section 6 shows the Power and Navigation views in detail.

### Navigation: keep a selected checkpoint within reach

Choose the actual saved waypoint and allow the application's location source. The page shows destination direction and distance from the current supplied position, plus checkpoint/session information and source age. Use the next-checkpoint control to select another saved destination, then open that exact point on the main map when reviewing the route.

Read the position source before reporting arrival. XTOC uses its permitted current application position; XCOM's navigation GPS is enabled in Panels. XCOM's radio check-in control separately uses its saved **My location** and identifies that source on the screen. Use the offered **Start** or arrival action as appropriate for the paired app's normal navigation workflow.

![Navigation assigned to the saved East reception checkpoint, with the publishing application's position, NORTH-UP vector map and arrival control. TRAINING DATA: the current XTOC application uses synthetic relief coordinates and saved geometry.](guide-assets/xpanel/xtoc-relief-navigation.png)

### Supply: record the quantity actually issued or received

Choose the actual stock, request or transfer record. Check the item variant and base unit: drinking water in litres is a different record from cases of bottled water, and one radio-battery model is a different item from another. The page follows the selected site, storage location and balance or transfer state.

Save the amount under **Quantity** or **Quantity per confirmed touch**. For example, a staffed water issue point can save **5 L**. Read the displayed item and amount, hold **Issue** for about one second, then release on that same button. Read the recorded result and the normal signed inventory history. **Receive** uses the current stock/transfer operation; **Request** creates the ordinary supply request. These actions use the signed inventory history and the acting site's existing authority.

The application guards the record version before writing. When a balance has changed, review its refreshed value before another confirmed touch. **Open on main** or **Open on PC** brings that exact stock, request or transfer into view so the operator can inspect the full history or choose the normal fulfillment workflow.

![Supply desk after recording a 5 L issue: the water balance is 75 L and Complete identifies the signed inventory result. TRAINING DATA: the actual application and signed training ledger started with 80 L of synthetic stock.](guide-assets/xpanel/xtoc-relief-supply.png)

## 5. Save the layout and touch controls

Select the display, role and **Source** or **Display source**. Choose its permitted large touch buttons, edit their labels or colors, and save with **Apply to [display name]** in XTOC or **Save display assignment** in XCOM. For a viewing-only station, leave **Display view** on and turn **Touch actions** off in XTOC or **Enable touch actions** off in XCOM. Turning **Display view** off pauses the display and hides its readings in either application.

Expand **Profile, labels and colors** in XTOC or **Customize this display** in XCOM to set the name, screen title, colors and a named profile such as **Radio Desk**, **Vehicle** or **Power Rack**. Save a named profile to reuse the arrangement. In XTOC, the **Page navigation and priority alerts** checkboxes choose the enabled roles in the fixed displayed order. In XCOM, **Page order · comma-separated roles** sets the selected sequence, such as `radio,team,power`.

Enable priority-alert takeover when that display should temporarily show urgent events. Choose the priority and hold time. It returns when the configured hold time ends, the event clears or drops below the selected priority, or you change page with **Prev / Next**. The event's source and age stay visible during the takeover. The same event observation and severity stays dismissed after timeout or a page change. A new observation/revision or severity escalation can interrupt again.

![XTOC source assignment, Display view and Touch actions permissions, supported action checkboxes and editable button labels for a Power station. TRAINING DATA: the current manager follows a synthetic communications battery and simulated display.](guide-assets/xpanel/xtoc-relief-power.png)

Choose the sending person and normal radio connection in Panels. XTOC's **Quick reply text and packet security** section shows the actual reply text separately from its button label. Choose the report recipient when needed. In XCOM, expand **Radio identity and connection**, choose **Sending person**, **Radio connection** and **Mesh channel**, and read the three actual **Received reply**, **Checkpoint reply** and **Supplies reply** texts before **Save radio choices**. Each XCOM reply accepts 1 to 240 characters. **Display report security** offers **Automatic**, **Secure** or **Clear**. Automatic preserves an encrypted source reply and uses the active loaded key for new protected reports; Secure requires the correct loaded key. Clear applies to new clear reports while encrypted-source replies retain their protection. Manage keys and any linked Secure Session in normal **Comms**. If the key or sending settings change, review them and use the refreshed display action.

### Use a guarded physical button

Read the displayed record, item/quantity or destination before acting. A short tap on a guarded button shows **Hold this button to confirm**. Hold it for about one second, keep your finger on that button and release inside the same button. Then inspect the actual result and its normal delivery, task or inventory history. This applies to guarded stock transactions, task-state changes and arrival reports where the offered action uses confirmation.

Watch the touch result. **Queued** means the request is saved in the normal delivery system. Transmitted and acknowledgement states follow its actual delivery record. Open **Delivery history** in XTOC or **Assured Delivery** in XCOM for the complete result. XTOC task buttons send the corresponding status report; XCOM also updates supported assignment progress. Local alert and Power acknowledgements record the operator's response to that exact event or warning.

For Supply, set the **Quantity** or **Quantity per confirmed touch** before saving. Read the item and amount before a guarded Issue, Receive or Request, then hold the button for about one second and release on the same button. Transactions use the application's normal inventory history. If a record has changed and the app asks you to refresh, check its current value and touch the refreshed action.

## 6. Use Power and Navigation

### Power readings

Choose equipment in its normal Power or sensor workflow, then **Show on display**, or select it directly in Panels. Supported standard measurements populate automatically. **Switch equipment** changes which equipment you see. Open the main view for that equipment's recorded readings and trends. The panel's trend uses actual timestamped samples. Tap the middle of the physical Power role strip to cycle the large instrument and the two full-width readings pages.

### Direction to a checkpoint

Select a saved destination for **Navigation**. In XTOC, choose **Allow current location**; in XCOM, enable **Use this device GPS for navigation** and accept the location request. The normal **OFFLINE VECTORS** view is **NORTH-UP**. It plots the selected target, the current supplied position, saved routes, area boundaries, points and available recorded tracks, with a scale and GPS age. The filled current-position marker and amber target identify the guidance endpoints; an amber X marks a last-known stale position. Read **GPS WAITING** or the stale state when a fresh fix is needed.

Tap the middle of the physical role strip to switch between map and details. The direction/distance details use the same publishing application's position. The vector context comes from your saved operational records; consult the full application map for your selected basemap and wider route review.

Use the offered **Start**, **Next checkpoint** or **Next waypoint** controls for the navigation session, then **Report arrival** or **Arrived** to record or send the normal arrival report. XCOM radio check-ins use its saved **My location**, marked **XCOM saved**; check that saved location in the normal location controls before a check-in.

![Current XTOC 320 x 240 Navigation preview: NORTH-UP operational vectors, saved route and boundary, current position, target, 100 m scale and source age. TRAINING DATA: positions and records are synthetic; this is the actual app preview.](guide-assets/xpanel/xtoc-panels-navigation.png)

![Current XCOM Navigation preview with the same NORTH-UP vector presentation, current GPS age and distance, saved route, boundary and recorded track. TRAINING DATA: the application uses synthetic positions and saved records.](guide-assets/xpanel/xcom-panels-navigation.png)

## 7. Put the displays to work in the field

### Flood reception, route inspection and water issue

A community-hall relief post has one operator receiving crew reports and another issuing supplies. Give the radio operator a **Radio console**, put **Team status** on the actual reception crew and assign **Dispatch** to the recorded route-inspection task. Keep a **Supply desk** beside the water issue position and **Power** on the communications battery.

1. Create or select the real crew, support task, stock and equipment through their ordinary app modules. Use **Show on display** on each record and choose the corresponding paired screen.
2. At the supply position, check the shelter, bin, water item and available amount. Save the measured issue size, such as 5 L, and allow the needed Issue/Receive/Request actions. Read the item and quantity, hold the chosen guarded button for about one second and release on the same button. Check the actual result and signed inventory history.
3. At reception, read the crew's report age. Request a check-in if appropriate, follow its delivery result, and open that exact person on the main map when the reported position matters to the job.
4. For route work, read the task destination and deadline, acknowledge it, and use the supported progress report when the work changes. The normal application retains its instructions and reports.
5. Keep the app and LAN powered. A network interruption leaves the last reading with its age; restoration refreshes the source. A queued report remains a delivery request until the normal transport supplies its result.

A second supply display can follow the expected depot transfer while the issue screen stays on stock. A viewing-only display can show crew status at the reception position with **Display view** on and touch actions off. This arrangement gives each operator the information for the job without repeatedly changing the main map operator's page.

### MILSIM event control and participant support

Use clearly labelled exercise records for game administration and the existing event safety procedure for genuine emergencies. Put **Team** on the marshal/support crew, **Dispatch** on an actual support task such as replenishing an aid point, and **Supply** on drinking water or the specific radio-battery stock. A **Power desk** can follow the event-control communications battery.

Save named profiles such as **EXERCISE CONTROL**, **WATER ISSUE** and **BATTERY RACK**. Select the permitted buttons and actual issue quantity before using the station. The radio operator can send a configured short response while event control continues working on the main map. Received distress and sensor events remain identifiable by their native source and report age.

For an arrival exercise, select a saved checkpoint, enable the normal location source and read the supplied position before reporting arrival. For a supply exercise, issue a measured quantity and inspect its signed history on the main application. Rehearse app/device restart and LAN restoration so the next operator recognizes the saved station and its current readings.

### A compact battery and equipment watch

A radio battery can have its own screen even when the main computer is open to messages. Choose the actual equipment source, verify charge and input/output readings, then leave Power visible. When a warning is shown, open that equipment's native trend, take the normal source/equipment action and acknowledge the current local warning when appropriate. New measurements continue updating the display.

Use the measured load of the display, host computer, router and radios when choosing the station's power reserve. Keep the accepted enclosure, USB cable and supply together as a repeatable kit. A firmware update is performed from the same Panels screen with saved settings.

## 8. Update and reconnect

For an already paired display, connect it by USB, select its port in Panels and choose **Update connected display**. Saved Wi-Fi, pairing, calibration and display settings are reused automatically. Leave the new-display Wi-Fi fields blank. Wait for completion and the saved connection to be confirmed. If the bundled firmware is already current, the application checks it and verifies the existing connection.

![Actual USB-connected CYD upgrade in XTOC: Wi-Fi fields remain blank and Ready shows Display updated, with saved settings verified over LAN. This is the application result with real hardware attached.](guide-assets/xpanel/xtoc-panels-upgrade.jpg)

Keep the paired application running on the saved LAN. App, display or Wi-Fi restarts restore the assignment and permissions automatically. During an interruption the display keeps its last readings with their age and reconnects. **APP STALE** in the role strip and footer means the publishing application's data is no longer current, even if the separate LAN indicator still shows a network connection. Restore the paired app/source and read the refreshed observation age before continuing; the live state returns when fresh application data arrives.

| What you see | Recovery |
| --- | --- |
| USB display absent | Reconnect with a USB data cable and use **Find connected displays** or **Find panels**. |
| Calibration targets | Tap the three targets in order and continue. |
| Finding trusted host | Keep the paired application open on the saved LAN and allow its normal local-network permission. Follow the inline message. |
| APP STALE while LAN is connected | Keep the publishing app open, restore its source/connection and wait for fresh data; check the observation age. |
| Source needs attention | Open that source and use its normal connection or credential controls. |
| Identity, recipient or position requested | Select the indicated value in Panels or the application's ordinary location controls. |
| Physical colors need adjustment | Expand **Display hardware** or **Display color diagnostics**, show the color test, choose the matching color order/inversion and save. |
| Setup needs a retry | Keep USB connected and retry from Panels. The open form retains the password for that setup attempt. |

Use **Unpair** when retiring a display or changing its owning application. USB setup in the intended application supplies the new trusted connection. The computer retains full application records and radio keys; each display receives its selected readings and permitted actions.

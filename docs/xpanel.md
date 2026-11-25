# XPanel touch displays for XTOC and XCOM

Put a radio console, team board, dispatch terminal, alert station, power monitor, navigator or supply station beside your main screen. Each Cheap Yellow Display keeps its own assignment. XTOC or XCOM supplies the readings and carries out its permitted touch actions.

## 1. Open Panels

Open **Panels** in the normal installed XTOC or XCOM application on the computer you will connect to the display by USB. Setup and the required connection service are included. After setup, the display runs over local Wi-Fi and reconnects with its saved assignment, including during internet loss.

Select a paired display at the top, choose a role, and inspect its live preview. Several displays can follow different people, equipment or jobs while you work in other modules.

![XTOC Panels: seven roles, paired displays, source choices and the live touchscreen preview. EXAMPLE DATA: the illustrated USB, displays, radio and records are simulated.](guide-assets/xpanel/xtoc-panels.png)

## 2. Connect and set up once

1. Connect the classic ESP32 **2.8-inch, 320 x 240 CYD** with a USB data cable. Open the setup section and choose its detected **USB display**. Leave the board on **Auto**. The ILI9341 and ST7789 profiles are available for explicit controller selection when needed.
2. Enter the display name and the **2.4 GHz Wi-Fi network** and password shared with the computer. Choose **Set up display** in XTOC or **Install and connect panel** in XCOM.
3. Keep USB connected while the application saves the original firmware, installs the bundled version and confirms the display over its encrypted LAN connection. When Windows asks, allow the **MANET helper** on the local network used by the display. Accept the browser's local-network permission if it appears.
4. Follow the three calibration targets on first touch when prompted. Leave USB connected until setup confirms completion and the display is **Online** with its assigned readings.

Normal USB setup pairs automatically and verifies the saved connection. Accepted Wi-Fi, trust and calibration settings are retained on the display. It can then use an ordinary USB power supply.

![XTOC integrated USB setup confirming the display's saved connection. EXAMPLE DATA: the USB port and network are simulated; the form's password is masked.](guide-assets/xpanel/xtoc-panels-setup.png)

Your password stays only in the open setup form while that attempt is running or needs a retry. It clears after that setup is verified complete. The collapsed physical-code option supplies recovery pairing when the application asks for the current six-digit display code.

## 3. Show an existing record

Choose **Show on display** beside an actual person, squad, equipment item, sensor/event, task, saved destination or stock record. Select a paired display. The application chooses an appropriate role and assigns the selected source to that display.

A battery supplies its standard measurements; a person supplies status and check-ins; a task supplies its destination and deadline. Each role keeps its own source selection. Use **Prev** and **Next** on the display to move between its enabled pages.

![The paired-display chooser assigns the selected Field battery to Desk display. EXAMPLE DATA: this is the current application chooser with a simulated equipment record and paired displays.](guide-assets/xpanel/xtoc-panels-context.png)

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

![XTOC Alert station showing a current equipment warning and its local acknowledgement action. EXAMPLE DATA: the battery reading, paired displays and radio are simulated.](guide-assets/xpanel/xtoc-panels-alerts.png)

## 5. Save the layout and touch controls

Select the display, role and **Source** or **Display source**. Choose its permitted large touch buttons, edit their labels or colors, and save with **Apply to [display name]** in XTOC or **Save display assignment** in XCOM. **Display view** and **Touch actions** in XTOC, or **Enable touch actions** in XCOM, let you make a viewing station or an operator station.

Expand **Profile, labels and colors** in XTOC or **Customize this display** in XCOM to set the name, screen title, colors and a named profile such as **Radio Desk**, **Vehicle** or **Power Rack**. Save a named profile to reuse the arrangement. Choose the enabled pages and their order in the page-navigation controls.

Enable priority-alert takeover when that display should temporarily show urgent events. Choose the priority and hold time. It returns to its normal assignment after the takeover interval; the event's source and age stay visible.

![XCOM source assignment, permitted touch buttons and Team status preview. EXAMPLE DATA: the illustrated display, radio, person and records are simulated.](guide-assets/xpanel/xcom-panels.png)

Choose the sending person and normal radio connection in Panels. XTOC's **Quick reply text and packet security** section shows the actual reply text separately from its button label. Choose the report recipient when needed. In XCOM, save the person, radio and mesh-channel choices under **Radio identity and connection**.

Watch the touch result. **Queued** means the request is saved in the normal delivery system. Transmitted and acknowledgement states follow its actual delivery record. Open **Delivery history** in XTOC or **Assured Delivery** in XCOM for the complete result. XTOC task buttons send the corresponding status report; XCOM also updates supported assignment progress. Local alert and Power acknowledgements record the operator's response to that exact event or warning.

For Supply, set the **Quantity** or **Quantity per confirmed touch** before saving. Confirm Issue, Receive or Request against the displayed item and amount. Transactions use the application's normal inventory history. If a record has changed and the app asks you to refresh, check its current value and touch the refreshed action.

## 6. Use Power and Navigation

### Power readings

Choose equipment in its normal Power or sensor workflow, then **Show on display**, or select it directly in Panels. Supported standard measurements populate automatically. **Switch equipment** changes which equipment you see. Open the main view for that equipment's recorded readings and trends. The panel's trend uses actual timestamped samples.

![XCOM Power desk preview with charge, input, output, voltage and a recorded trend. TRAINING DATA: this current application preview uses synthetic equipment observations.](guide-assets/xpanel/xcom-panels-power.png)

### Direction to a checkpoint

Select a saved destination for **Navigation**. In XTOC, choose **Allow current location**; in XCOM, enable **Use this device GPS for navigation** and accept the location request. The large arrow and distance follow the application's current position. The waiting-for-position state identifies when a fresh fix is needed.

Use the offered **Start**, **Next checkpoint** or **Next waypoint** controls for the navigation session, then **Report arrival** or **Arrived** to record or send the normal arrival report. XCOM radio check-ins use its saved **My location**, marked **XCOM saved**; check that saved location in the normal location controls before a check-in.

![XTOC Navigation preview with a destination arrow, 111 m distance, checkpoint and elapsed time. EXAMPLE DATA: the destination, current position and displays are simulated.](guide-assets/xpanel/xtoc-panels-navigation.png)

## 7. Update and reconnect

For an already paired display, connect it by USB, select its port in Panels and choose **Update connected display**. Saved Wi-Fi, pairing, calibration and display settings are reused automatically. Leave the new-display Wi-Fi fields blank. Wait for completion and the saved connection to be confirmed. If the bundled firmware is already current, the application checks it and verifies the existing connection.

![Actual USB-connected CYD update in XTOC: the network and password fields are blank, and Ready confirms current firmware and saved settings verified over LAN. This application capture shows the ordinary update result with real hardware attached.](guide-assets/xpanel/xtoc-panels-update.jpg)

Keep the paired application running on the saved LAN. App, display or Wi-Fi restarts restore the assignment and permissions automatically. During an interruption the display keeps its last readings with their age and reconnects.

| What you see | Recovery |
| --- | --- |
| USB display absent | Reconnect with a USB data cable and use **Find connected displays** or **Find panels**. |
| Calibration targets | Tap the three targets in order and continue. |
| Finding trusted host | Keep the paired application open on the saved LAN and allow its normal local-network permission. Follow the inline message. |
| Source needs attention | Open that source and use its normal connection or credential controls. |
| Identity, recipient or position requested | Select the indicated value in Panels or the application's ordinary location controls. |
| Physical colors need adjustment | Expand **Display hardware** or **Display color diagnostics**, show the color test, choose the matching color order/inversion and save. |
| Setup needs a retry | Keep USB connected and retry from Panels. The open form retains the password for that setup attempt. |

Use **Unpair** when retiring a display or changing its owning application. USB setup in the intended application supplies the new trusted connection. The computer retains full application records and radio keys; each display receives its selected readings and permitted actions.

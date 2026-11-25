# XPanel touch displays for XTOC and XCOM

Give each Cheap Yellow Display a radio, team or alert role. Put it beside your radio, on a dashboard or at a field station, with touch actions connected to its paired application.

Open **Panels** in installed XTOC or XCOM on the USB-connected computer. The application starts its connection service. After setup, the display reconnects over your local Wi-Fi, including during internet loss.

## 1. Start with your display

Connect your classic ESP32 2.8-inch, 320 x 240 Cheap Yellow Display with a USB data cable. Choose **CYD 2.8 inch ILI9341** or **CYD 2.8 inch ST7789 revision** to match your board's controller.

Use **Find connected displays** in XTOC or **Find panels** in XCOM to refresh the USB list.

![XTOC Panels entry screen, role choices and live preview. Training example with synthetic team and sensor readings.](guide-assets/xpanel/xtoc-panels.png)

The illustrated screens use demonstration equipment and readings. Your USB list, team names and received information come from your own setup.

## 2. Install and pair once

1. Choose the role you want. In **Add a display** in XTOC, or **Connect a display** in XCOM, choose the USB display and the matching board.
2. Enter the name you want for this screen, its **2.4 GHz Wi-Fi network**, and that network's password. Use the network shared with the computer running the application.
3. In XTOC, choose **Set up display**. In XCOM, choose **Install and connect panel**. Keep the USB cable connected while the application saves the original firmware, writes the included XPanel firmware and checks the installed version. When Windows asks, allow the **MANET helper** on the local network used by the display. Accept the browser's local-network prompt if it appears.
4. On first touch, follow the three calibration targets if the physical screen asks for calibration. The display saves the result for later use.
5. Leave USB connected while the display joins Wi-Fi and the application confirms the secure connection. Normal USB setup pairs the display automatically and verifies its saved settings. If it explicitly asks for a code, enter the **six-digit code on the display** and select **Pair display**.
6. Wait for setup to confirm completion, **Online**, and the selected role's readings. USB power can now be supplied from your normal power source; the connection runs over Wi-Fi.

![XTOC USB setup and pairing controls. The network name and display are training examples; the password field is masked.](guide-assets/xpanel/xtoc-panels-setup.png)

The application retains your entered password only in the open form while setup is running or needs a retry. It clears that value when this setup is confirmed complete. Accepted Wi-Fi and pairing settings are retained on the display. Future firmware updates preserve the display's saved configuration. A new pairing code is entered when you deliberately set up or pair a display again.

## 3. Choose a useful role

Each display has its own name, role and touch permission. Choose the role under **Your displays**, then select **Save display**. The physical screen also has tabs for its available pages.

| Role | What you see | Useful touch actions |
| --- | --- | --- |
| Radio desk in XTOC; Radio console in XCOM | Recent message text, sending identity and connection information | Send a short reply. XTOC also offers **Check in OK** when the selected connection and sending identity are ready. |
| Team watch in XTOC; Team status in XCOM | Team members or a selected person, status and the age of the latest reports | Open Team in XTOC; send the selected person's check-in in XCOM. |
| Alert station | Team SOS and Rayhunter alerts; XTOC also shows matched triggers and received Intel Hits, with source and age | Acknowledge the displayed Rayhunter alert locally, or open the corresponding XTOC source module. |

In XTOC, **Team watch** can follow the latest reports across the roster or one selected person. **Sending team member** supplies the identity for touch sends. A roster with one member selects that identity automatically; with several people, choose the person operating this panel. **Send through** starts with the application's selected transport and lets you choose MANET, Meshtastic, MeshCore or Reticulum. The normal connection's saved channel or destination is reused.

![XTOC Alert station live preview with a synthetic sensor detection, report age and an Acknowledge action.](guide-assets/xpanel/xtoc-panels-alerts.png)

Turn **Allow touchscreen actions** off in XTOC, or **Touch control** off in XCOM, to make a display a viewing station. Save the change. This is useful for a public-facing team board or a screen placed where accidental touches are likely.

## 4. Use XCOM's radio and team controls

In XCOM, **What your panels show** holds the **Person**, **Radio connection** and **Mesh channel** choices. Automatic radio selection uses a connected supported radio. Choose a specific route or channel when needed, then select **Save panel choices**. Preview a role to see the information it will show.

![XCOM person, radio connection and channel choices beside a Team status preview. All illustrated device and radio data are simulated.](guide-assets/xpanel/xcom-panels-controls.png)

**RECEIVED** and **EN ROUTE** create the selected person's normal XCOM message packets. **CHECK IN** uses the saved **My location** shown on the panel, marked **XCOM saved**. Set that location using the normal XCOM location controls before sending a position report. Team alert states and pending numbered orders remain visible alongside the received team information.

In XTOC, select **Allow location for check-ins** and accept the browser's location request once. **Check in OK** then obtains the computer's current location and creates a normal CHECKIN/LOC packet. Its position belongs to the computer supplying that location. **Received** addresses the sender of the displayed message and queues a normal message through the selected connection.

## 5. Read the result and reconnect

Touch actions show their current result on the display. A saved or queued result means the application recorded the request for its normal delivery system. Read the actual transport and delivery state in **Communication - Delivery history** in XTOC or **Assured Delivery** in XCOM. An operator acknowledgement remains distinct from a transport send result.

**Acknowledge** on Alert station records a local acknowledgement of that displayed Rayhunter alert. The alert's received time and source identity remain attached to its record. The source's next report supplies updated information about the condition.

In XTOC, active team SOS, medical and help reports take priority on Alert station. Team reports open **Team**. A matched trigger opens **Triggers**, and an Intel Hit opens **Intel**. These screens retain their own record and follow-up controls. The panel labels the source state directly.

Keep the paired application running. You can change modules while panel readings continue updating. When the application, display or Wi-Fi restarts, the saved pairing and selected role are restored automatically. During a connection loss, the display retains its last readings with their age and reconnects. Fresh source information enables the available touch actions again.

## 6. Recover from a problem

| What you see | What to do |
| --- | --- |
| The USB display is absent | Use a USB data cable, reconnect the board and choose **Find connected displays** or **Find panels**. Select the port belonging to your display. |
| The screen asks for calibration | Tap each of the three targets in order, then continue with the screen. |
| The pairing code is rejected or has expired | Read the current six-digit code on the physical display. Start display setup again if it asks for a new code. |
| The display is reconnecting | Restore the saved 2.4 GHz Wi-Fi network and keep its paired application open. Read the inline connection message and choose **Retry connection** when offered. |
| Touch sends need an identity or location | Choose the sending person in Panels. In XTOC, allow location for check-ins; in XCOM, set and check **My location**. |
| The application says to open Panels on the USB-connected computer | Open Panels in the normal installed XTOC or XCOM application on that computer, then repeat setup there. |
| Firmware or the secure connection needs attention | Reopen the current complete application package, return to Panels and retry. The inline message identifies the component needing attention. |

Use **Unpair** when retiring a display or changing its owning application. Run USB setup again in the intended application, then confirm its new physical code. Each paired display receives the selected readings and permitted actions; the computer retains the application's complete records and credentials.

# Mascot companion

The companion keeps Monaw available as a small mascot above your other windows. Click **Open mascot companion** (the mascot icon in the top app bar) to enter companion mode. Drag the mascot itself to move it, or click it to open or collapse its chat. The **×** beside it closes the mascot and returns to Monaw.

## Ask for help

The chat opens out of the mascot and folds back into it. It starts with only a message box; the conversation, its status and **New companion chat** appear once you have sent something. When Windows is set to reduce motion, it opens and closes at once.

Type a question and press **Send**, or press Enter. Shift+Enter inserts a new line. The companion uses the same selected model, default workspace, permissions, and task runtime as the full application. A model connection must already be configured in Monaw.

**Help with this screen** (the monitor icon) opens a display selector that names the model and whether it runs on this computer or in the cloud. If that model cannot read pictures, or its server is offline, Monaw says so before taking anything. It never switches to another model by itself.

Choose a display, then **Take snapshot**. Nothing is uploaded at this point. The preview is the exact picture that would be sent. Check it for private information; a snapshot shows one moment, so take another when the screen changes.

| Choice | What it does |
| --- | --- |
| **Choose an area** | Sends only the part you drag over, with its original detail where it fits. This is the best way to share small text, and usually uses fewer tokens than the whole screen. With the keyboard, use the arrow keys to move the area and Shift with the arrow keys to resize it. |
| **Sharper** | Sends a larger picture for this question only. It may use more tokens. |
| **Let Monaw use tools for this request** | Off by default: Monaw only looks at the picture and answers. When on, tools follow your usual permissions and approvals. |

**Send** checks the model again, stores the picture with the conversation, and sends it with your question. Later questions do not send it again; choose **Share the last snapshot again** when you want that. If sending fails, your question and the picture are kept for another try. Removing the preview, collapsing the bubble, or closing the mascot discards an unsent picture. Deleting the conversation deletes its pictures and other uploads from this computer. What a cloud provider already received follows that provider's rules.

### Windows Monaw hides

On Windows, Monaw blacks out windows of password managers and terminals it recognizes, for its own agent and for the mascot, before the picture is made smaller. The preview says how many were hidden. The list cannot recognize everything: a bank page, a private message, or a password shown in a browser looks like any other window, so check the preview. On other systems Monaw cannot find these windows and the preview says so.

### Picture size

Models charge for width and height, not file size, so Monaw makes pictures smaller before sending them and never enlarges them.

| Picture | Most pixels sent |
| --- | --- |
| Whole screen or area from the mascot | 1024 × 576 |
| The same with **Sharper** | 1600 × 1000 |
| Window or web page the agent captures | 1280 × 800, or 1600 × 1000 when you ask for more detail |
| Any other image, including photos you attach | 1600 × 1000 for the model; your file is unchanged |

These are pixel totals, so a wide or tall picture keeps its shape; no side is longer than 2,048. Text of ordinary size on a whole-screen picture is often unreadable to a model, and Monaw says so in the preview.

The saving depends on the model. Models that charge by area use fewer tokens. Gemini 3 and later use a fixed amount per image whatever its size, and some older models have a minimum, so a smaller picture saves little or nothing there. The usage Monaw shows for images before a reply is an estimate from each provider's published rules.

There is no background recording or automatic screen-analysis loop. This first version does not start at login, listen for speech, or monitor screen changes. If you ask Monaw to perform a task, its existing browser and computer-use tools remain governed by your configured permissions.

## Task controls and full chat

**Stop task** asks the backend to stop the run; hiding the mascot or closing its stream does not stop a task. If the connection breaks, the companion checks whether the run is still active before allowing another send. An unconfirmed stop leaves the task available for inspection in Monaw.

Choose **Open full Monaw** to view the same conversation, including history and attachments. Tasks requiring approval, access, a response to an in-turn question, or recovery show **Continue this task in Monaw**. Complete those steps in the full window. The companion does not bypass or approve permission requests.

**New companion chat** starts a fresh conversation. Earlier conversations remain in the full app's history. The companion's latest chat stays in memory while hidden; after an application restart, find it in the main chat history.

## Close, hide, and quit

The close button beside the mascot closes only the mascot and returns to the full Monaw window as you left it, including its conversation, size, and maximized or full-screen state. It does not quit Monaw or stop a task. Reopen the mascot with the app-bar companion button, Monaw's tray icon, or **Show companion** in the tray menu; its latest chat is still there.

The tray menu keeps the other actions separate: **Open Monaw** shows the full window, **Hide companion** hides the mascot without opening the full window, and **Quit Monaw** stops the application.

**Settings → Appearance → When you close the window** decides what closing the full window does:

| Choice | What happens |
| --- | --- |
| **Automatic** (default) | Quits Monaw. Once you have used the mascot since starting Monaw, the window hides to the tray instead and Monaw keeps running. |
| **Ask every time** | Asks whether to minimize or quit. **Remember my choice** saves the answer as this setting. |
| **Minimize** | Minimizes to the taskbar. Monaw and its tasks keep running. |
| **Quit Monaw** | Stops Monaw and its tasks, also after you have used the mascot. |

**Quit Monaw** in the tray menu always stops the application and its backend. The setting is saved on this computer by the desktop app.

The mascot remains within a display's usable area when opening or collapsing its bubble, and is repositioned if a display is removed. Screen capture can fail when the OS denies screen-recording access or the selected display disconnects; the companion restores itself and displays the failure.

## Development and validation

- `frontend/electron/companion.cjs` owns the window, tray, display selection, capture, and validated IPC handlers.
- `frontend/electron/final-exit.cjs` saves page data and ends the process after the last quit step, because Electron's timers sometimes stopped at that point and left Monaw in the background. It works without timers, and app events after `will-quit`, such as `quit`, do not run on Windows. In the first seconds of a new profile it leaves the exit to Electron instead: Chromium saves the encryption key about ten seconds after making it, and ending the process earlier would lose every saved key and the access to run history.
- `frontend/electron/close-behavior.cjs` decides what closing the full window does, and `genie.ts` draws the opening and closing motion.
- `frontend/src/features/companion/Companion.tsx` owns the compact chat and unsent snapshot preview; `snapshotPicture.ts` makes the picture that is sent. `backend/app/agent/image_budget.py` limits every image again before a model request. It uses the existing authenticated uploads, chat stream, and Stop APIs.
- The preload exposes fixed companion operations. IPC validates both renderer identity and the companion window for capture operations. No filesystem paths, arbitrary capture options, or continuous capture streams are exposed.
- Electron unit tests cover window bounds, tray recovery, sender checks, failed captures, overlapping requests, and hiding during capture. Renderer tests cover delayed uploads, removal, duplicate-send prevention, stop confirmation, and task handoff.
- `e2e/companion.spec.ts` exercises the real Electron/preload/backend flow with the controlled model provider and a synthetic screen image, including the width and height really sent to the model, backend Stop, approval handoff, and Quit cleanup. It never captures the test operator's desktop.

Before a Windows release, also check real capture on multiple displays with mixed DPI, dragging and transparency, tray restoration, screen-recording restrictions, and a real vision-capable provider. Linux development checks do not establish Windows behavior.

Development validation passed on Linux: renderer production build, TypeScript application and renderer checks, 457 frontend tests (plus focused reruns after the snapshot fix), 58 Electron checks with 4 Windows-only skips, and the companion Electron end-to-end test. The end-to-end test uses a synthetic image and a controlled model; it does not establish real-provider vision quality or Windows display behavior.

# Mascot companion

The companion keeps Monaw available as a small mascot above your other windows. Click **Open mascot companion** (the mascot icon in the top app bar) to enter companion mode. Drag the handle above the mascot to move it. Click the mascot to open or collapse its chat bubble.

## Ask for help

Type a question and press **Send**, or press Enter. Shift+Enter inserts a new line. The companion uses the same selected model, default workspace, permissions, and task runtime as the full application. A model connection must already be configured in Monaw.

**Help with this screen** opens a display selector. Choose a display, then **Take snapshot**. Monaw briefly hides the companion while capturing the display. The preview includes its capture time; remove it with **Remove screen snapshot** or send it with your question. A snapshot describes that moment, rather than a live view. Capture again when the screen changes.

Capturing does not upload the image. **Send** uploads the selected snapshot to Monaw's local attachment store and submits it with the question to the configured model provider. Check the preview for private information before sending. Removing the preview, collapsing the bubble, or hiding the companion discards the unsent image from the companion. Sent attachments follow the normal conversation storage and retention rules.

There is no background recording or automatic screen-analysis loop. This first version does not start at login, listen for speech, or monitor screen changes. If you ask Monaw to perform a task, its existing browser and computer-use tools remain governed by your configured permissions.

## Task controls and full chat

**Stop task** asks the backend to stop the run; hiding the mascot or closing its stream does not stop a task. If the connection breaks, the companion checks whether the run is still active before allowing another send. An unconfirmed stop leaves the task available for inspection in Monaw.

Choose **Open full Monaw** to view the same conversation, including history and attachments. Tasks requiring approval, access, a response to an in-turn question, or recovery show **Continue this task in Monaw**. Complete those steps in the full window. The companion does not bypass or approve permission requests.

**New companion chat** starts a fresh conversation. Earlier conversations remain in the full app's history. The companion's latest chat stays in memory while hidden; after an application restart, find it in the main chat history.

## Close, hide, and quit

The close button beside the mascot closes only the mascot and returns to the full Monaw window as you left it, including its conversation, size, and maximized or full-screen state. It does not quit Monaw or stop a task. Reopen the mascot with the app-bar companion button, Monaw's tray icon, or **Show companion** in the tray menu; its latest chat is still there.

The tray menu keeps the other actions separate: **Open Monaw** shows the full window, **Hide companion** hides the mascot without opening the full window, and **Quit Monaw** stops the application.

Once companion mode is enabled, closing the full window hides that window and keeps Monaw running. Use **Quit Monaw** in the tray menu to stop the application and its backend. The ordinary close-to-quit behavior is retained until companion mode has been enabled in that application session.

The mascot remains within a display's usable area when opening or collapsing its bubble, and is repositioned if a display is removed. Screen capture can fail when the OS denies screen-recording access or the selected display disconnects; the companion restores itself and displays the failure.

## Development and validation

- `frontend/electron/companion.cjs` owns the window, tray, display selection, capture, and validated IPC handlers.
- `frontend/src/features/companion/Companion.tsx` owns the compact chat and unsent snapshot preview. It uses the existing authenticated uploads, chat stream, and Stop APIs.
- The preload exposes fixed companion operations. IPC validates both renderer identity and the companion window for capture operations. No filesystem paths, arbitrary capture options, or continuous capture streams are exposed.
- Electron unit tests cover window bounds, tray recovery, sender checks, failed captures, overlapping requests, and hiding during capture. Renderer tests cover delayed uploads, removal, duplicate-send prevention, stop confirmation, and task handoff.
- `e2e/companion.spec.ts` exercises the real Electron/preload/backend flow with the controlled model provider and a synthetic screen image, including backend Stop, approval handoff, and Quit cleanup. It never captures the test operator's desktop.

Before a Windows release, also check real capture on multiple displays with mixed DPI, dragging and transparency, tray restoration, screen-recording restrictions, and a real vision-capable provider. Linux development checks do not establish Windows behavior.

Development validation passed on Linux: renderer production build, TypeScript application and renderer checks, 457 frontend tests (plus focused reruns after the snapshot fix), 58 Electron checks with 4 Windows-only skips, and the companion Electron end-to-end test. The end-to-end test uses a synthetic image and a controlled model; it does not establish real-provider vision quality or Windows display behavior.

# Windows computer use

Monaw first reads the Windows UI Automation (UIA) control tree. For example, it can identify a **Save** button by name and control type and invoke it without moving the pointer. The initial observation and the `after_state` returned after an action batch use the same default. If UIA provides no usable controls, Monaw tries a window screenshot automatically.

## Inspect and act

1. Resolve the exact window and call `computer_functions_get_window_state`. Leave `include_text=true` and omit `include_screenshot` for automatic fallback. Set `include_screenshot=false` to prevent a screenshot for that observation only. Approval requests, denials and cancellations stop the observation.
2. Look for a unique match in `uia.elements`. Prefer `invoke`, `set_value` or `select_option` with the matching `element_index`. If other controls are visible but the target is missing, or the task depends on appearance, request a fresh state with `include_screenshot=true`. Vision-capable models can inspect that image.
3. Pass the latest `state_id` to `computer_functions_act`. Coordinate and UIA input require a fresh state. Coordinates are pixels of the picture that was returned; Monaw converts them to the real window and refuses ones outside the picture. App launches and keyboard shortcuts can target a resolved window without one.
4. Check the verification result and inspect `after_state` before continuing. If the outcome is unclear, inspect the window again before attempting another action.

Snapshots expire after 10 minutes and belong to the execution principal, chat, control session and turn. A batch consumes the snapshot and invalidates all snapshots of that window. Before input, Monaw checks the live HWND, PID, process creation time, title, physical bounds and DPI, plus any captured accessibility tree and a small grayscale sample of any captured screenshot. A change in pixels can reveal a stale observation but cannot prove an action succeeded. Pointer input also checks focus and the actual window under the pointer. After earlier input changes the UI, later coordinate actions require another observation.

UIA actions work while another window is in the foreground. `set_value` supports Edit controls and other controls that implement UIA `ValuePattern`, such as some Document and ComboBox controls. If a control lacks the requested pattern, Monaw reports an error. It never automatically retries a failed UIA action with a mouse click or keystroke. The UIA path does not support `secondary_action`. When a batch mixes UIA and physical input, Monaw activates the window immediately before the first coordinate, keyboard, scroll or drag action.

Window screenshots use Win32 `PrintWindow` with `PW_RENDERFULLCONTENT` and pass through the existing sensitive-window redaction. Windows of recognized password managers and terminals are blacked out at full size first; the picture is then reduced to at most 1280 × 800 pixels in total (1600 × 1000 when the user asked for more detail). When the reduction may make small text unreadable, the result says so. `PrintWindow` depends on the target application's rendering support. Minimized windows are rejected before capture rather than capturing taskbar stubs, and protected or unsupported content or some hardware-accelerated windows can yield blank pixels or an error. Monaw reports those failures and does not replace the isolated capture with a screenshot of the visible desktop, which could show an unrelated window.

Launching an app with command-line arguments asks for approval in Default mode, because arguments can make an app run something else.

Stop cooperatively interrupts action boundaries, character/modifier loops, drag steps, verification polling and launch waits. Held keys and mouse buttons are released in cleanup. Approved replays use the same tool executor, cancellation scope and desktop lock as initial calls. Native UIA provider calls already in progress cannot be forcibly interrupted. Completed input is not undone; the desktop remains locked while a worker stops.

## Verify outcomes

Each batch result includes per-action results, `completed_actions`, a `verified` flag, and `after_state` when a follow-up capture succeeds. A click or shortcut returning `ok` confirms input delivery. Text setters and selections check the actual resulting value. Unreadable values produce `verification_unavailable` and mismatches produce `verification_failed`. Partial failures carry `retryable=false` and an instruction to inspect before continuing.

For other outcomes, attach an explicit check to an action:

```json
{
  "state_id": "cfs_…",
  "actions": [{
    "type": "invoke",
    "element_index": 7,
    "expect": {"type": "file_exists", "path": "exports/report.txt"}
  }]
}
```

Supported checks are `file_exists` with `path`, `window_title` with exact `equals`, and `element_value`/`selected_option` with `element_index` and `equals`. Relative file paths resolve in the chat workspace and are pinned before approval; read permission is checked before input and during verification. File existence alone does not prove file contents or that an existing file was saved again. Checks poll for up to one second; a slow application may need a fresh observation afterward.

Typing and UIA setters share the 4,000-character limit and credential checks. Native password flags and control labels are inspected before text entry. Keyboard layout support is checked for the whole string before any characters are sent, preventing duplicated prefixes when Unicode needs clipboard paste. Paste restores previous text clipboard content unless the user copied something new meanwhile; sensitive or non-text clipboard data is left intact.

Regression tests use isolated desktop and UIA adapters. They cover ownership, window reuse/movement/scaling, changed accessibility/pixels, partial cancellation, held-input cleanup, Unicode fallback, clipboard races, revoked permissions, verified values/selections/files and approved replay locking. Real display scaling, multiple physical monitors and third-party UIA providers still require Windows acceptance testing.

On Windows, `$env:MONAW_TEST_REAL_UIA='1'; uv run --project backend pytest backend/app/agent/tests/test_background_capture.py` also runs an opt-in acceptance test against a temporary native window. It records and replays individual and batched UIA value changes, repairs a stale locator with a test model and screenshot, and checks that the foreground window remains unchanged. Its permission grants are confined to the test.

## Desktop playbooks

On the latest successful reply, open **More reply actions** and choose **Save as playbook** to save supported steps. Desktop recording supports UI Automation `invoke`, `set_value`, and `select_option` actions without custom per-action expectations, including fully completed batches of those actions. Each batch action becomes a separate replay step. The recorded target is an exact process and window title plus a control type and automation ID (or a control name for non-editable controls). Window handles, state IDs, element indices, and UIA runtime IDs are resolved again on each replay.

Replay captures a fresh, permission-checked control tree, requires a unique matching target, and uses the normal action and approval checks. If a control is missing or ambiguous, a model can suggest one replacement from a redacted control tree. A vision-capable model also receives a permission-checked screenshot when one is available for the same window. Monaw captures and validates a fresh state again before acting. A successful repair updates the saved playbook version. Uncertain or partially completed input stops for review. Coordinate input, batches containing unsupported actions, sensitive fields, and editable controls without an automation ID cannot be compiled into desktop playbooks.

# Windows computer use

Discover the app and exact window, capture `computer_functions_get_window_state`, and pass its `state_id` to `computer_functions_act`. Use `include_text=true` for UIA element indexes. Coordinate and UIA input require a snapshot; app launches and keyboard shortcuts can target a resolved window without one.

Snapshots expire after 120 seconds and belong to the execution principal, chat, control session and turn. A batch consumes the snapshot and invalidates all snapshots of that window. Before input, Monaw checks the live HWND, PID, process creation time, title, physical bounds and DPI, plus any captured accessibility tree and a small grayscale image sample. These image checks detect material changes and are a heuristic, not a semantic guarantee. Pointer input also checks focus and the actual window under the pointer. After earlier input changes the UI, later coordinate actions require another observation.

UIA `invoke`, `set_value`, and `select_option` actions use native UI Automation patterns against the selected window and do not activate it or move the pointer. `set_value` supports both Edit controls and non-Edit UIA `ValuePattern` controls (such as `Document` or `ComboBox` controls) without focusing. A batch containing only these actions can run while another window is foreground. If a control lacks the requested UIA pattern, Monaw returns an explicit error instead of falling back to pointer or keyboard input. `secondary_action` and window-level `type_text` require interaction methods outside this non-focus path. Coordinate, keyboard, scroll, and drag actions still require activation; for mixed batches Monaw waits until the first physical-input action before activating the target.

Window screenshots use Win32 `PrintWindow` with `PW_RENDERFULLCONTENT` and pass through the existing sensitive-window redaction. `PrintWindow` depends on the target application's rendering support. Minimized windows are rejected before capture rather than capturing taskbar stubs, and protected or unsupported content or some hardware-accelerated windows can yield blank pixels or an error. Monaw reports those failures and does not replace the isolated capture with a screenshot of the visible desktop, which could show an unrelated window.

Stop cooperatively interrupts action boundaries, character/modifier loops, drag steps, verification polling and launch waits. Held keys and mouse buttons are released in cleanup. Approved replays use the same tool executor, cancellation scope and desktop lock as initial calls. Native UIA provider calls already in progress cannot be forcibly interrupted. Completed input is not undone; the desktop remains locked while a worker stops.

Each batch result includes per-action results, `completed_actions`, a `verified` flag, and `after_state` when a follow-up capture succeeds. A click or shortcut returning `ok` confirms input delivery. Text setters and selections check the actual resulting value. Unreadable values produce `verification_unavailable`; mismatches produce `verification_failed`. Uncertain invocation/setter failures never automatically repeat input. Partial failures carry `retryable=false` and an instruction to inspect before continuing.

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

---
name: computer-use
description: "Windows computer use through computer_functions tools. Inspect UI Automation controls first, with window screenshots as a fallback. Also supports clipboard, processes and diagnostics."
display_name: Windows computer use
summary: Inspect and control native Windows applications with focused, verified actions.
version: 2.1.0
enabled_by_default: true
always: true
tier: internal
os:
  - windows
---

Use these tools for Windows computer-use tasks.

## Computer Use Policy

### Preferred flow

- Call `computer_functions_list_apps` to inspect configured/running apps.
- Resolve exactly one target with `computer_functions_get_window`.
- Call `computer_functions_get_window_state` with the default `include_text=true` and omit `include_screenshot`. Both the initial observation and `after_state` read the Windows UI Automation (UIA) control tree first. If UIA returns no usable controls, Monaw automatically tries a window screenshot.
- Identify a unique control in `uia.elements` by its name, type and automation ID. Prefer `invoke`, `set_value` or `select_option` with its current `element_index`. These actions can run in the background.
- If the tree omits the target or the task requires visual evidence, request `include_screenshot=true` on a fresh window state. Use coordinates only when you can verify the target and no suitable UIA action is available. Never use a screenshot to bypass a permission decision.
- Pass the latest `state_id` to one short `computer_functions_act` batch. Check per-action verification and inspect `after_state` before continuing. Request a fresh state if the result is unclear.

### Rules

- Use browser tools for websites. Do not use desktop control for normal browser automation.
- Pointer and UIA actions require a fresh `state_id`. It belongs to this chat, control session and turn, expires after 10 minutes, and is consumed by one batch. Every snapshot of an interacted window is invalidated, including other chats' snapshots.
- Monaw activates the window immediately before the first coordinate, keyboard, scroll or drag action. Avoid changing focus for UIA actions.
- Coordinates are pixels of the state's screenshot, which is often smaller than the window; Monaw converts them. Without a screenshot they are window pixels. `coordinate_mode=absolute` uses physical screen pixels, like control bounds, and can be negative on secondary monitors. If the window, scaling or observed UI changes, capture a new state before acting.
- Screenshots are made smaller to save tokens. If small text in one is unreadable, use the UIA text. If that lacks it, say so and offer a sharper picture; set `sharp=true` only when the user asks for it.
- Batch only inputs that remain valid in the same observed UI. A later coordinate action stops if earlier input changes that UI. Refresh after opening menus, dialogs or another work surface.
- `status=ok` can mean input was delivered. Claim an outcome only when `verification.verified=true` or fresh observation proves it. Use an action's `expect` for `window_title` (exact `equals`), `element_value` or `selected_option` (`element_index` and `equals`), or `file_exists` (`path`). File existence does not prove file contents or that an existing file was saved again.
- A partial error, unknown outcome or cancellation requires inspection. Earlier actions may have completed. Never replay the batch or repeat input blindly. Stop is checked between actions and within keyboard, drag and wait loops, but cannot undo inputs already delivered or interrupt an in-flight native provider call.
- Text entry is limited to 4,000 characters per action. Both typing and UIA setters inspect the actual control and reject password/credential fields. Use direct user control for those fields.
- UIA actions use Invoke, Value, and Selection patterns without moving the pointer or foregrounding the target. If a control lacks the needed pattern, the action returns an error and does not silently fall back to focused input. `secondary_action` is unsupported through the non-focus UIA path.
- Window screenshots use Win32 `PrintWindow` with `PW_RENDERFULLCONTENT`, then apply sensitive-window redaction. A target app may not support background rendering, and protected, minimized, hardware-accelerated, or otherwise unsupported windows can return blank or failed captures. In that case Monaw reports a capture error instead of substituting pixels from the visible desktop.
- Do not interact with terminal apps, Codex, Monaw, password managers, security tools, or system security/privacy dialogs.
- If a window is ambiguous, inspect apps/windows again and choose one exact target before acting.

### Actions in `computer_functions_act`

- `launch_app` opens an app by configured alias.
- `invoke`, `set_value` and `select_option` use `element_index` from the latest `state_id`.
- `click` uses window-relative coordinates by default.
- `type_text` types into the focused target window. Use `clear=true` to replace focused text.
- `press_key` sends a key or key chord such as `Return`, `Escape`, `Control_L+a` or `Alt+f4`.
- `scroll` scrolls from a window-relative point.
- `drag` moves between window-relative points.

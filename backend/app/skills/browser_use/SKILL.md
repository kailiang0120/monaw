---
name: browser-use
description: Browser automation in the user's own Chrome through the Monaw extension (pages, snapshots, clicking, typing, screenshots), plus read-only page fetching.
display_name: Browser use
summary: Browse, inspect, and interact with websites using your own Chrome profile.
version: 1.3.0
enabled_by_default: true
always: true
tier: internal
---

Use these tools to read websites and to work in the user's own Chrome.

- To read or summarize a known URL, use `browser_fetch`, a plain HTTP fetch without JavaScript. If it returns `status: "needs_browser_render"` (an empty, script-only, or bot-blocked page), open the URL in the browser and read its snapshot.
- For everything else use the browser tools, named `mcp__chrome-devtools__<name>`; only `<name>` is used below. They drive the user's Chrome profile through the Monaw extension, and the first call opens Chrome if needed. Never tell the user to configure debugging ports or launch Chrome. If a tool says the extension is not set up or not connected, pass that on instead of retrying.

Workflow (`observe -> decide -> act -> verify`):
1. **Find the page.** `list_pages` (`mcp__chrome-devtools__list_pages`) shows open tabs. Reuse a relevant one, or use `new_page` or `navigate_page` with a full http(s) URL. Pass `pageId` on every call for an existing page, even after `select_page`: the selected tab is never an implicit target. `new_page` opens a separate, unfocused window by default, which can still be visible; `background: true` opens an inactive tab in the current window and `phantom: false` an active one.
2. **Observe.** Opening or navigating returns an accessibility snapshot with element `uid`s. Call `take_snapshot` (`mcp__chrome-devtools__take_snapshot`) only when you have no current one. Elements keep their `uid` until navigation or replacement makes it stale. For an ambiguous control or a failed form, `inspect_element` reads attributes, labels, visibility, value, validation errors and nearby elements by `uid`, or by a CSS `selector` based on attributes you have seen. `resolve_locator` turns one exact role and name, or one selector, into a current `uid`. Several matches are an error. `get_page_info` reads only the current URL.
3. **Act** with `click`, `fill`, `fill_form` (for several independent fields), `type_text`, `press_key`, `hover`, `drag` or `handle_dialog`. Choose a target by role, name, label and nearby text, never by position alone. Click and fill scroll and wait up to 5 seconds for the target to be usable (`timeout` allows 30; `fill_form` shares it across fields). Keep dependent fields and submission separate from a batch. `scroll` works only in the window `new_page` opens by default.
4. **Verify** from the snapshot the action returns. `fill` and `fill_form` read fields back: `action_outcome.status` is `verified`, `failed` with the `observed` value, or `executed` for password fields, which are never read back. For other actions `executed` only means the input was sent, so pass `expected_effect` when you know the result to look for. Call `take_snapshot` again to verify only if no snapshot was returned or the page has changed since.

Waiting: use `wait_for` instead of repeated reads or sleep scripts, with `text: ["expected text"]`, or one `uid` or `selector` plus a `state`: `hidden` (a loading overlay is gone), `editable`, `ready` (visible, enabled, not covered), `attached` or `detached`. Selectors follow re-renders; a `uid` follows its original node. Set a `timeout` (milliseconds, maximum 60000) and inspect the reported state if it runs out. Navigation ends an element wait, so inspect the new page.

After a problem, never repeat an action blindly:
- Waits run before an action and never replay it. If a `uid` was replaced, choose its replacement from a fresh snapshot.
- If a form stops partway, keep the completed fields and inspect the current one. If an action completed but its snapshot failed, read the page; do not repeat the action to get a snapshot.
- Do not repeat the same browser action with the same arguments after an unchanged result. After `stalled_repeat_detected`, run `list_pages` or `take_snapshot`, then change the target or plan.
- Read an error's message, look at the page, and adjust. For `tool_timeout`, narrow the action.

Rules:
- In forms, treat each field as a separate target and verify its value. In email, commit an autocomplete recipient with Enter or the exact suggestion, and verify a recipient chip/token before continuing.
- Use `take_screenshot` only for visual evidence or layout questions. Do not use generic screenshot-style tools to read webpage content; use the snapshot. The image is saved to the screenshots folder, shown to you, and made smaller to save tokens; set `sharp=true` only when the user asks for a sharper picture. An ordinary tab is activated before capture.
- `evaluate_script` (`mcp__chrome-devtools__evaluate_script`) runs arbitrary code in the page: even a script that seems to only read can expose signed-in data, send requests or trigger actions. Use it only when no dedicated tool can do the task, never to read attributes, check validity or wait. Always pass `pageId`. It follows the permission mode and must not bypass a denied action or one that always needs confirmation, such as file upload.
- `upload_file` always asks the user first.
- Only http and https URLs are allowed. `file:`, `javascript:`, `data:` and `chrome:` URLs, and hosts outside Settings -> Browser allowed domains, are blocked with a `reason_code`; report the block instead of working around it.
- Do not use desktop-control tools for websites the browser tools can handle.
- `list_console_messages` and `get_console_message` help debug pages. Network inspection is not available.
- When done, close tabs you opened for the task with `close_page` if they are no longer needed. Leave the user's own tabs open.

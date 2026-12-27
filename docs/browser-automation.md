# Browser Automation

Monaw drives your own Chrome, with your saved logins, bookmarks, and tabs, through the **Monaw Chrome extension** (`browser-extension/`). The extension relays Chrome DevTools commands through Chrome's `chrome.debugger` API. There is no permission prompt and no change to Chrome's own settings; while Monaw works, Chrome shows "Monaw started debugging this browser".

The `browser-use` skill bundles two things:

| Part | What it does |
| --- | --- |
| Browser tools (`mcp__chrome-devtools__*`) | Open and switch tabs, read pages as accessibility snapshots, click, fill forms, type, press keys, handle dialogs, upload files, take screenshots, and read console messages. |
| `browser_fetch` | Read-only HTTP fetch of a known URL, parsed with Scrapling. It never opens a browser and does not run JavaScript. |

There is no separate isolated browser profile and no other browser engine.

`new_page` opens a separate, unfocused Chrome window by default, so it does not select a tab in the user's current window. It uses the same Chrome profile and signed-in state. Set `background: true` to open an inactive tab in the current window; set `phantom: false` to open an active tab there. Chrome still creates a normal window: `focused: false` does not guarantee it stays hidden or off-screen. Screenshots use CDP capture without activating Phantom tabs; screenshots of ordinary tabs retain the existing behavior and activate the target tab/window first. Background rendering can still be subject to Chrome's scheduling and rendering behavior.

## Watch a background page

While a task runs, the reply shows the current browser action. Choose **Preview** to expand a read-only image of a bound Phantom page. The row shows the hostname and omits the URL path and query. Images can contain private page content.

Monaw requests an image about once per second while the preview is open and the app is visible. Collapse it or press Escape to stop. Switching chats, changing the target page, pausing, waiting for approval or ending the run also closes the preview. Ordinary tabs, file operations and `browser_fetch` do not start browser previews.

To handle a sign-in yourself, choose **Pause to take over in Chrome** when available. Wait for the run to pause before using Chrome. Check the current page, then choose **Continue execution** in the composer. If an action has an uncertain result, check whether it took effect before retrying.

After the reply finishes, expand **Details** for the recorded steps. Verification applies to individual actions. A dispatched command may still need to be checked.

## Browser playbooks

On the latest completed reply, open **More reply actions** and choose **Save as playbook** to save a supported workflow for deterministic replay. This option requires a recent successful trace in the same session. Browser steps currently support opening a Phantom page and semantic `click` or `fill` actions. A fresh page is opened on replay, then the recorded CSS locator and, when available, its accessibility role and name are tried on the same origin. If both fail before input, the model can propose a replacement which is validated before the action and saved only after success. A vision-capable model also receives a screenshot when the normal permission-checked capture succeeds; otherwise it uses the page snapshot. An imported `element_exists` assertion can also include an author-supplied `secondary_locator` with the same origin. If the primary target is missing, replay checks the alternate through the normal permissions and saves it after a unique match. If an accessibility role/name primary or alternate locator is missing or ambiguous, a model may propose a CSS selector; Monaw accepts it only if a fresh unique resolution has exactly that role, name, and origin. An imported `url_contains` assertion can include a `secondary_value` containing an author-approved alternate URL substring (and either field may reference declared parameters or earlier step outputs, preserving templates on heal); Monaw accepts it only on the same Phantom page and origin. These assertion repairs never repeat the preceding action, and Monaw never model-heals `url_contains` without an author-approved `secondary_value` or `element_exists` without an exact author-supplied `{origin, role, name}`. Other failed post-action assertions stop for review because the action may already have had an effect.

Playbook replay uses the normal permissions and approvals. Unsupported actions, incomplete traces, sensitive inputs, and failures with an uncertain effect prevent compilation. A failed semantic lookup may be discarded when Monaw can prove no input was dispatched. Matching first uses the trigger intent or an explicitly saved trigger example, including for scheduled requests. Each example is an exact phrase or a template such as `Find {{term}}`, and must include each declared manual string parameter once. Add or edit examples in the Playbook library. Exact matches do not need a model call.

You can opt an individual playbook into meaning-based matching in the library. For an unmatched request, Monaw sends the request, enabled playbook intents, trigger examples, and parameter names to the configured model, which uses tokens and may select the wrong workflow. The saved step arguments are not sent for matching. Ambiguous exact templates, uncertain or invalid model output, and unmatched requests continue through the normal agent loop. Model-selected parameter values must appear literally in the request and satisfy the schema; currently, only string parameters without automatic date defaults are supported for meaning-based matching. Matching is skipped when there are more than 20 compatible enabled playbooks or the candidate descriptions exceed the model-routing size limit. Replay still uses the normal permissions and approvals. Meaning-based matching is not available for requests with attachments, continuations, or recovery runs.

Read-only tool results are not automatically inferred or substituted by the compiler. For explicit step-to-step dataflow in an authored or imported playbook, a step using an allowlisted read-only tool (`datetime`, `calculator`, `file_reader`, `read_file`, `browser_fetch`, `get_page_info`, `inspect_element`) can declare `outputs` with `json_path` or `text`, `max_length`, and an optional `pattern`, and later steps can reference them via `{{steps.<step_id>.<output_name>}}`. These bindings are strictly forward-only, filtered against credential patterns, and cannot alter target locators, origins, or desktop targets (and `new_page` URL templates freeze the origin). Redacted results stop replay instead of being passed to later actions, and text inside a parameter or tool result is treated literally even if it resembles a template. Output-pattern matching is time-limited; a pattern that exceeds the limit stops replay. For values that change between runs from user input or the clock, inspect the compiled steps and use explicit playbook parameters. In the Playbook library, a string parameter can be configured to default to today's date in local time or UTC. An imported playbook can also set `"x-monaw-source":"local_date"` (or `"utc_date"`) on a string parameter. When omitted at replay, it resolves once to that day's ISO date using the backend device's clock. An explicit parameter overrides the default. This source must be configured by the user; compilation does not infer it from an observed date. All step and assertion parameters are validated before the first action, so a missing value in a later step or assertion stops replay before input.

## Setting Up the Extension

Branded Google Chrome 137 and later ignore the `--load-extension` and `--disable-extensions-except` flags (and Chrome 142+ removed the temporary `DisableLoadExtensionCommandLineSwitch` override), so the extension is loaded once by hand:

1. In Settings -> Browser, click **Set up extension**. Monaw copies the extension to `%USERPROFILE%\.monaw\browser\extension`, pairs it, opens that folder, and tries to open `chrome://extensions`.
2. In Chrome, turn on **Developer mode** (top right of `chrome://extensions`).
3. Click **Load unpacked** and select the folder. Load it in the Chrome profile you want Monaw to use.

The status changes to **Connected** within a few seconds. Phantom window support ships in extension version `1.1.0`; when a newer extension ships with Monaw (such as upgrading from `1.0.0`), the button reads **Update extension**, which copies the new files into the same folder so the extension reloads itself on connect. Chrome 125 or later is required.

## How It Connects

The built-in `chrome-devtools` server runs as `python -m app.skills.browser_use.extension` from the backend folder (`backend/app/skills/browser_use/extension/`, started by `backend/app/skills/mcp_bridge/builtin.py`). It serves the browser tools over MCP and listens on `ws://127.0.0.1:8436/extension` (`browser.extension_port`) for the extension. It is not listed under Settings -> Tools -> MCP and runs even when your own MCP connections are switched off. The server keeps the `chrome-devtools` name and tool names so permissions, the repeat guard, and the chat UI recognise its tools.

- Only loopback connections are accepted, and the `Origin` header must be the extension's fixed origin (`chrome-extension://nklbigohmenhbcfdincebbokjpeaaihc`). Web pages cannot connect, because browsers always send their real origin.
- The extension then sends the pairing token from `pairing.json` in its folder. The token is created on setup and kept across updates.
- One extension connection is served at a time; a second Chrome profile is refused.

The extension holds no policy of its own. It forwards DevTools commands to tabs; lists, opens, focuses, and closes tabs; and reports page events. Tabs that Monaw opens join a **Monaw** tab group. It asks for the `debugger`, `tabs`, `tabGroups`, `storage`, and `alarms` permissions, with no host permissions or content scripts.

If the extension is not connected when a browser tool runs, Monaw opens Chrome normally (its last-used profile, with no debugging flags, detached so Chrome outlives Monaw) and waits up to 35 seconds for the extension. Clicking **Cancel** on Chrome's debugging banner detaches Monaw from that tab until the next browser tool call. Monaw never closes your Chrome.

## Tools

Every tool that acts on or reads an existing page requires its explicit `pageId`
from `list_pages` or `new_page`. `select_page` may focus a tab, but does not set an
implicit target for subsequent calls. This prevents interleaved conversations
from redirecting each other's actions through shared selected-tab state.

| Tool | Notes |
| --- | --- |
| `list_pages`, `select_page`, `new_page`, `navigate_page`, `close_page` | Pages have small numeric ids that stay stable while the tab is open. `new_page` defaults to a separate unfocused window; `background: true` uses an inactive tab in the current window, and `phantom: false` uses an active tab there. `navigate_page` takes `type` `url`, `back`, `forward`, or `reload`. A page that fails to load is reported as an error with Chrome's reason. The last open page cannot be closed. |
| `get_page_info`, `resolve_locator` | Read the page's address and title, or find the element a role, name, or selector refers to. |
| `take_snapshot` | The main frame's accessibility tree as lines such as `uid=1_5 button "Submit"`. A node keeps its `uid` until the page navigates. Accessible iframes are included. |
| `inspect_element` | Read one element's attributes, labels, visibility, validation errors and nearby elements by snapshot `uid` or a unique main-document CSS selector. Password and hidden-input values are redacted. |
| `click`, `hover`, `drag` | Real mouse events at the element's centre. Click automatically waits for an enabled, unobstructed, stable target. Hidden checkboxes and radios can use a visible label; hidden controls without a usable label are not force-clicked. |
| `scroll` | Sends one permission-checked wheel event to the center of an explicit Phantom viewport without activating the window. `deltaY` and optional `deltaX` are bounded to ±2000 CSS pixels; a nested scrollable element under the center can receive the event. Scroll steps are not currently compiled into playbooks. |
| `fill`, `fill_form`, `type_text`, `press_key` | `fill` types into text fields, picks a `<select>` option by text or value, and takes `"true"` / `"false"` for checkboxes, radios, and switches. |
| `handle_dialog` | Accepts or dismisses an open `alert` / `confirm` / `prompt`. While a dialog is open, other page tools report it instead of hanging. A dialog that is already closed is reported as an error. |
| `take_screenshot` | Captures the viewport, the full page, or one element (`uid`). Activates ordinary tabs first; Phantom tabs use CDP capture without window activation. The picture is reduced to at most 1280 × 800 pixels in total, or 1600 × 1000 with `sharp`; coordinates taken from it are converted back to the page. |
| `wait_for` | Wait for text or an element condition: attached, detached, visible, hidden, enabled, disabled, editable or ready. CSS selectors are rechecked across DOM replacements; uids refer to the original node. |
| `evaluate_script`, `upload_file` | Scripts are arbitrary code execution, never read-only DOM inspection, and require an explicit `pageId`. They may read authenticated data, issue requests or trigger actions. `upload_file` takes `filePaths`, a list of absolute local paths. |
| `list_console_messages`, `get_console_message` | Console messages and uncaught errors, kept for the last three navigations. |

Snapshots and screenshots are returned in the chat and never written to arbitrary paths. Chrome blocks extensions from `chrome://` pages and the Chrome Web Store.

Opening/navigating pages and actions that support `includeSnapshot` return a fresh snapshot by default. Set it to `false` when another observation is unnecessary. Reuse returned snapshots for verification and the next target instead of immediately calling `take_snapshot` again. If the action completed but its snapshot failed, the result preserves completion and reports the read failure separately.

Click and fill scroll the target into view and wait for readiness before dispatch. Filling also waits for read-only fields to unlock. The default readiness budget is 5000 ms, configurable per call with `timeout` up to 30000 ms. `fill_form` shares that budget across its fields and returns one final snapshot. If it stops partway through, its error reports completed uids and the field where it stopped; completed fields are not replayed. Replaced nodes require a fresh snapshot rather than guessing a replacement. Use explicit `wait_for` for longer dynamic transitions (up to 60000 ms).

The harness provides at most four short workflow hints per turn when it sees opportunities to reuse a returned snapshot, replace repeated reads with a condition wait, batch independent fields, or use dedicated tools instead of repeated scripts. Each hint type appears at most once. Guidance does not rewrite calls, skip fresh observations, replay actions, or alter saved tool results.

## Permissions

Each browser tool has an explicit entry in Monaw's permission table (`BUILTIN_TOOL_POLICIES` in `builtin.py`) instead of a guess from its name:

Unknown built-in tools are blocked until an explicit policy is added. A read-only annotation, trusted-tool setting or low-risk override cannot downgrade `evaluate_script` into an observation. The script and explicit target page are part of its exact approval payload. Default and Custom follow their execution confirmation settings; Auto Review evaluates the script's actual effects; Full Access permits scripts without an ordinary approval prompt. Existing hard blocks and always-confirm tools still apply. This classification is not a JavaScript sandbox or a proof that arbitrary code is harmless.

| Tools | Treated as | Asks first? |
| --- | --- | --- |
| `list_pages`, `select_page`, `take_snapshot`, `get_page_info`, `resolve_locator`, `inspect_element`, `take_screenshot`, `wait_for`, console readers | Read | No |
| `click`, `hover`, `drag`, `scroll`, `handle_dialog` | Click | Follows your permission mode (no prompt in the default interactive mode) |
| `fill`, `fill_form`, `type_text`, `press_key` | Type | Follows your permission mode |
| `navigate_page`, `new_page`, `close_page` | Navigation | Follows your permission mode |
| `evaluate_script` | Run code (high risk) | Yes, outside Full access |
| `upload_file` | File change (high risk) | Always |

The **Navigation target domains** setting (`allowed_domains`) is a navigation-target policy. Before an explicit URL in `navigate_page` or `new_page` reaches Chrome, Monaw checks that submitted URL:

- Only `http` and `https` are allowed. `file:`, `javascript:`, `data:`, `blob:`, `about:`, `chrome:`, `chrome-extension:`, `devtools:`, and `view-source:` URLs are blocked with a `reason_code`.
- Submitted hosts outside **Navigation target domains** are blocked.
- Scheduled and other non-interactive runs need an allowed-domains list and may only open public hosts.
- `navigate_page` with `initScript` is refused; page JavaScript goes through `evaluate_script`, which asks first.

This is not browser-origin containment. It does not inspect the current origin of existing tabs or restrict snapshots, screenshots, page selection, back/forward/reload without a URL, click-driven navigation, popups, or Chrome redirects. An allowed URL may lead Chrome to another origin. The separate interaction and unattended-run permission rules still apply, but do not turn the domain list into an all-origin boundary. Use a Chrome profile whose accessible tabs and accounts you intend the agent to use.

The shell sandbox does not contain your personal Chrome, desktop automation, or external MCP servers. Each uses its own permissions and environment. Controlled adapter tests cover which submitted targets are intercepted and show that returned redirect/popup destinations are not checked; these are not live-Chrome containment tests.

Mutating browser tools are guarded against loops: repeating the same action with unchanged page text inserts a recovery checkpoint (`stalled_repeat_detected`) that tells the model to take a snapshot or list pages before trying again.

## Screenshots

Images returned by browser tools (for example `take_screenshot`) are saved as `mcp_screenshot_*` files in the screenshots folder and shown to the model for that step only. They are not attached to the final answer unless you ask for the image. The default folder is:

```text
%USERPROFILE%\.monaw\browser\screenshots\
```

The screenshots folder stays readable and writable for the agent even though the rest of Monaw's runtime folder is protected.

## browser_fetch

Use `browser_fetch` when you give Monaw a URL and only need its text, links, metadata, HTML, or a CSS-selector extract. It returns JSON with `status`, `url`, `final_url`, `fetcher`, `http_status`, `title`, `content`, `links`, `metadata`, and `truncated`.

| Argument | Meaning |
| --- | --- |
| `mode` | `auto` (default) flags pages that look empty, script-only, or bot-blocked; `http` returns the raw HTTP result as is. |
| `selector` | CSS selector to extract instead of the whole page. |
| `output` | `text`, `markdown`, `html`, `links`, or `metadata`. |
| `max_chars` | Content limit (500 to 200,000). |
| `timeout_ms` | Request timeout (1 to 120 seconds). |

When a page needs JavaScript, `browser_fetch` returns `status: "needs_browser_render"` with whatever it fetched and a `hint` to open the URL with `mcp__chrome-devtools__new_page` (or `navigate_page`) and read it with `take_snapshot`. The old `dynamic` and `stealth` modes now return that same hint without fetching.

URL safety:

- Only `http` and `https` URLs, and only hosts in **Navigation target domains** when that list is set.
- Hosts that resolve to private, loopback, link-local, reserved, or multicast addresses are refused (`blocked_host`).
- Every redirect hop is checked against the same rules before it is followed (`redirect_domain_not_allowed`, `blocked_redirect_host`), and the final URL is checked again.
- Non-interactive runs need an allowed-domains list.

`browser_fetch` holds no browser state, so it can run in parallel with other read-only tools.

## Settings

Open Settings -> Browser.

| Setting | Meaning |
| --- | --- |
| Status | Whether Chrome was found and whether the extension is connected. **Reconnect** restarts the built-in browser server and the extension reconnects; Chrome stays open. |
| Monaw extension | **Set up extension**, **Update extension**, or **Set up again**, with the folder to load and the setup steps. |
| Extension port (`extension_port`) | Local port the extension connects to. Default 8436; settings file only. |
| Navigation target domains (`allowed_domains`) | Explicit navigation targets and `browser_fetch` URLs. Fetch also checks redirect hops; Chrome redirects and implicit navigation are outside this guard. Empty allows any target in interactive chats; unattended navigation/fetch requires a list. |
| Screenshots folder (`screenshots_dir`) | Where browser screenshots are saved. |

Settings files from earlier versions may still contain removed browser options: those of the old Python browser engine (`headless`, `keep_alive`, `dom_inspection_engine`, iframe options, `system_connection_strategy`, `system_cdp_url`, `downloads_dir`, `traces_dir`) and of the former Chrome remote-debugging connection (`connection`, `system_profile_directory`, `auto_approve_local_debugging`). They are ignored when the file loads and dropped on the next save. A saved MCP server entry for `chrome-devtools-mcp --autoConnect` from older versions is removed the same way.

The same status is available from `GET /api/diagnostics/browser-use`: `chrome_found`, an `extension` object (`installed`, `paired`, `installed_version`, `bundled_version`, `update_available`, `connected`, `connected_version`, `last_error`), and a `devtools` object with the built-in server's `running`, `connected`, `state`, `tool_count`, and `last_error`. `POST /api/diagnostics/browser-use/reset` restarts the server. Paths are not returned, except by `POST /api/diagnostics/browser-use/extension/install`, which sets up or updates the extension and returns the folder to load in Chrome.

## Common Errors

| Reason code or message | Meaning | Action |
| --- | --- | --- |
| "The Monaw Chrome extension is not set up" | Setup never ran. | Click **Set up extension** in Settings -> Browser. |
| "the Monaw extension has not connected" | Chrome is open but the extension did not connect within 35 seconds. | Check the extension is on at `chrome://extensions` in the profile you use. |
| "Google Chrome was not found" | Chrome is not installed. | Install Google Chrome 125 or later. |
| "Port 8436 is already in use" | Another program holds the extension port. | Change `browser.extension_port` in the settings file, then click **Set up again**. |
| `domain_not_allowed`, `url_scheme_not_allowed`, `blocked_host` | The target URL policy refused the URL. | Adjust **Navigation target domains** or use a public http(s) URL. |
| `needs_browser_render` (status) | `browser_fetch` could not read a JavaScript page. | Open it with `new_page` and `take_snapshot`. |
| `browser_snapshot_required`, `browser_stale_element` | There is no snapshot yet, or the element is gone since the last one. Nothing was clicked. | Take a new snapshot and use its current `uid`. |
| `browser_element_not_ready` | The element stayed hidden, disabled, or covered. | Wait for it, or close what covers it. |
| `browser_dialog_open` | The page shows an alert or question. | Answer it with `handle_dialog`. |
| `selector_not_found` | `browser_fetch` found no text for the selector. | Fetch the page without the selector. |
| `tool_timeout` | A browser call took too long. | Narrow the action instead of repeating it. |

## Troubleshooting

| Symptom | Check |
| --- | --- |
| Status shows Chrome **Not found**. | Install Google Chrome. Monaw does not use other Chromium browsers on Windows. |
| Extension stays **Waiting for Chrome**. | Load the folder with **Load unpacked** and check the extension is on. Its toolbar popup shows the connection state and has a **Reconnect** button. |
| Extension popup says the pairing was rejected. | Click **Set up again** in Settings -> Browser; the extension picks up the new pairing on its next attempt. |
| Status shows **Needs attention**. | Click **Reconnect**. If it persists, check `backend.log` in Monaw's runtime folder for the browser server's error. |
| Monaw uses the wrong Chrome profile. | Load the extension only in the profile you want Monaw to use; it controls the profile it is loaded in. |
| A page fetch returns `needs_browser_render`. | Expected for JavaScript-heavy pages; the model should switch to the browser tools. |

For development, the opt-in `test_browser_real_extension.py` test runs a copied extension against a loopback fixture in a disposable Chromium profile. Set `MONAW_TEST_REAL_EXTENSION=1` and `MONAW_TEST_EXTENSION_CHROMIUM` to a Chrome for Testing or unbranded Chromium executable that supports loading unpacked extensions from the command line, then run `uv run --directory backend --locked pytest app/agent/tests/test_browser_real_extension.py`. Branded Google Chrome 137+ ignores `--load-extension` and `--disable-extensions-except`, so pointing that variable at installed Google Chrome fails fast with Chrome's warning. It checks the actual extension bridge while synthetic text input continues in the focused browser window during background actions. This headless test does not exercise the user's signed-in Chrome profile or physical desktop input.

## Safety Notes

Browser automation acts in your logged-in Chrome profile: it can click, type, submit forms, and read authenticated pages. Use **Navigation target domains** to limit which sites it may open, and keep sensitive actions behind your permission mode's approval prompts.

"""Tool definitions served by the extension server.

These are the browser tool names the permission table, URL guard, stall
guard, prompts and UI key off (``mcp__chrome-devtools__<name>``). Arguments
that write files (``filePath``) or run init scripts are not offered.
"""

from __future__ import annotations

from typing import Any

_PAGE_ID = {"type": "number", "description": "Required target page ID from list_pages or new_page. Always pass it explicitly, including after select_page."}
_UID = {"type": "string", "description": "The uid of an element on the page from the page content snapshot"}
_SELECTOR = {"type": "string", "maxLength": 1000, "description": "CSS selector for one element in the main document. Use observed IDs/attributes; multiple matches are an error. Prefer uid for elements in snapshots or frames."}
_SEMANTIC_LOCATOR = {
    "type":"object", "additionalProperties":False,
    "description":"Resolve this locator against a fresh accessibility snapshot within the explicitly selected page and origin. Ambiguous or inaccessible targets fail without dispatch.",
    "properties":{
        "cssSelector":{"type":"string", "minLength":1, "maxLength":1000},
        "role":{"type":"string", "minLength":1, "maxLength":200},
        "name":{"type":"string", "minLength":1, "maxLength":1000},
        "origin":{"type":"string", "minLength":1, "maxLength":500,
         "description":"Expected origin, for example https://example.com. The selected page/frame must match exactly."},
    },
    "required":["origin"],
    "oneOf":[
        {"required":["cssSelector"], "not":{"anyOf":[{"required":["role"]}, {"required":["name"]}]}},
        {"required":["role", "name"], "not":{"required":["cssSelector"]}},
    ],
}
_TIMEOUT = {
    "type": "integer",
    "description": "Maximum wait time in milliseconds. If set to 0, the default timeout will be used.",
}
_INCLUDE_SNAPSHOT = {"type": "boolean", "default": True, "description": "Return the updated page snapshot with the action. Enabled by default; reuse this snapshot instead of calling take_snapshot again. Set false only when the result is not needed."}

_ACTION_TIMEOUT = {"type": "integer", "minimum": 0, "maximum": 30000, "description": "Readiness wait budget in milliseconds, default 5000. For fill_form, shared across all fields. Waits before dispatch; never retries a submitted action."}


def _schema(properties: dict[str, Any], required: list[str] | None = None) -> dict[str, Any]:
    """Require explicit page targets so interleaved tasks cannot share selection."""
    required = list(required or [])
    if "pageId" in properties and "pageId" not in required:
        required.append("pageId")
    schema: dict[str, Any] = {"type": "object", "properties": properties, "additionalProperties": False}
    if required:
        schema["required"] = required
    return schema


TOOL_DEFINITIONS: list[dict[str, Any]] = [
    {
        "name": "resolve_locator",
        "description": "Resolve one unique CSS selector or exact accessibility role/name against a fresh page snapshot. Returns a current uid, page/frame identity and current URL; it never performs an action. CSS selectors are limited to the main document.",
        "inputSchema": {
            "type": "object", "additionalProperties": False,
            "properties": {
                "pageId": {"type": "number", "description": "Exact page ID from list_pages."},
                "cssSelector": {"type": "string", "minLength": 1, "maxLength": 1000},
                "role": {"type": "string", "minLength": 1, "maxLength": 200},
                "name": {"type": "string", "maxLength": 1000},
            },
            "required": ["pageId"],
            "oneOf": [
                {"required": ["cssSelector"], "not": {"anyOf": [{"required": ["role"]}, {"required": ["name"]}]}},
                {"required": ["role", "name"], "not": {"required": ["cssSelector"]}},
            ],
        },
        "readOnly": True,
    },
    {
        "name": "list_pages",
        "description": "Get a list of pages open in the browser.",
        "inputSchema": _schema({}),
        "readOnly": True,
    },
    {
        "name": "get_page_info",
        "description": "Read trusted current page identity and URL without looking up document elements. Requires an explicit pageId.",
        "inputSchema": _schema({"pageId": {**_PAGE_ID, "description": "Exact page ID from list_pages."}}, ["pageId"]),
        "readOnly": True,
    },
    {
        "name": "select_page",
        "description": "Inspect or focus a page. Continue passing its pageId explicitly on every subsequent call.",
        "inputSchema": _schema({
            "pageId": {"type": "number", "description": "The ID of the page to select. Call list_pages to get available pages."},
            "bringToFront": {"type": "boolean", "description": "Whether to focus the page and bring it to the top."},
        }, ["pageId"]),
        "readOnly": True,
    },
    {
        "name": "new_page",
        "description": "Open a new tab and load a URL. On success, structured results include a run-scoped page_id and canonical page_origin for later page-bound actions.",
        "inputSchema": _schema({
            "url": {"type": "string", "description": "URL to load in a new page."},
            "background": {
                "type": "boolean",
                "description": "Open a tab in the current Chrome window without activating it. This opts out of the default dedicated Phantom window. Default is false.",
            },
            "phantom": {
                "type": "boolean",
                "description": "Open the page in a separate, unfocused Chrome window dedicated to this automation. Defaults to true unless background is true. Set false to use the current window.",
            },
            "timeout": _TIMEOUT,
            "includeSnapshot": _INCLUDE_SNAPSHOT,
        }, ["url"]),
    },
    {
        "name": "navigate_page",
        "description": "Go to a URL, or back, forward, or reload.",
        "inputSchema": _schema({
            "pageId": _PAGE_ID,
            "includeSnapshot": _INCLUDE_SNAPSHOT,
            "type": {
                "type": "string",
                "enum": ["url", "back", "forward", "reload"],
                "description": "Navigate the page by URL, back or forward in history, or reload.",
            },
            "url": {"type": "string", "description": "Target URL (only type=url)"},
            "ignoreCache": {"type": "boolean", "description": "Whether to ignore cache on reload."},
            "handleBeforeUnload": {
                "type": "string",
                "enum": ["accept", "dismiss"],
                "description": "Whether to auto accept or dismiss beforeunload dialogs triggered by this navigation. Default is accept.",
            },
            "timeout": _TIMEOUT,
        }),
    },
    {
        "name": "close_page",
        "description": "Closes the page by its ID. The last open page cannot be closed.",
        "inputSchema": _schema({
            "pageId": {"type": "number", "description": "The ID of the page to close. Call list_pages to list pages."},
        }, ["pageId"]),
    },
    {
        "name": "take_snapshot",
        "description": (
            "Take a text snapshot of the target page based on the a11y tree. The snapshot lists page elements "
            "along with a unique identifier (uid). Always use the latest snapshot. Prefer taking a snapshot over "
            "taking a screenshot."
        ),
        "inputSchema": _schema({
            "pageId": _PAGE_ID,
            "verbose": {"type": "boolean", "description": "Accepted for compatibility; the snapshot is always the same."},
        }),
        "readOnly": True,
    },
    {
        "name": "inspect_element",
        "description": "Read one element's DOM attributes, labels, value, visibility, interaction readiness, validation errors and nearby elements. No scripts to write and no page mutations. Supply exactly one uid or CSS selector; password/hidden input values are redacted.",
        "inputSchema": _schema({"pageId": _PAGE_ID, "uid": _UID, "selector": _SELECTOR}),
        "readOnly": True,
    },
    {
        "name": "take_screenshot",
        "description": "Take a screenshot of the page or element.",
        "inputSchema": _schema({
            "pageId": _PAGE_ID,
            "format": {
                "type": "string",
                "enum": ["png", "jpeg", "webp"],
                "description": 'Type of format to save the screenshot as. Default is "png"',
            },
            "quality": {
                "type": "number",
                "minimum": 0,
                "maximum": 100,
                "description": "Compression quality for JPEG and WebP formats (0-100). Ignored for PNG format.",
            },
            "uid": {
                "type": "string",
                "description": "The uid of an element on the page from the page content snapshot. If omitted, takes a page screenshot.",
            },
            "fullPage": {
                "type": "boolean",
                "description": "If set to true takes a screenshot of the full page instead of the currently visible viewport. Incompatible with uid.",
            },
            "sharp": {
                "type": "boolean",
                "description": "Only when the user asked for a sharper picture. It uses more tokens. For small text, prefer uid.",
            },
        }),
        "readOnly": True,
    },
    {
        "name": "capture_live_frame",
        "description": "Capture an in-memory viewport image for a specified Phantom page owned by the active run. This read-only operation does not activate the page or write a screenshot file.",
        "inputSchema": _schema({"pageId": {**_PAGE_ID, "description": "Exact page ID returned by this run's new_page action."}}),
        "readOnly": True,
    },
    {
        "name": "wait_for",
        "description": "Wait for page text OR a specific element state. Use selector + hidden for loading overlays, editable for fields, or ready for a visible enabled element without a covering overlay. Returns a fresh snapshot by default. CSS targets are rechecked as the DOM changes; uid targets track the original node.",
        "inputSchema": _schema({
            "pageId": _PAGE_ID,
            "text": {
                "type": "array",
                "items": {"type": "string"},
                "minItems": 1,
                "description": "Non-empty list of texts. Resolves when any value appears on the page.",
            },
            "uid": _UID,
            "selector": _SELECTOR,
            "state": {"type": "string", "enum": ["attached", "detached", "visible", "hidden", "enabled", "disabled", "editable", "ready"], "description": "Element condition, default visible. Supply exactly one uid or selector; do not combine with text. ready requires the element's center in the viewport, enabled, not busy and unobstructed."},
            "timeout": {**_TIMEOUT, "minimum": 0, "maximum": 60000},
            "includeSnapshot": {"type": "boolean", "description": "Return the updated page snapshot when the condition is met. Default true."},
        }),
        "readOnly": True,
    },
    {
        "name": "click",
        "description": "Click an element after automatically waiting for it to be enabled, unobstructed and stable. Use either a fresh uid or a semantic locator with an explicit pageId and expected frame origin. Ambiguous or changed targets fail before dispatch. Returns an updated snapshot by default.",
        "inputSchema": _schema({
            "pageId": _PAGE_ID,
            "pageOrigin": {"type":"string", "minLength":1, "maxLength":500,
                "description":"Expected canonical top-level origin. The explicit pageId must match it."},
            "timeout": _ACTION_TIMEOUT,
            "uid": _UID,
            "locator": _SEMANTIC_LOCATOR,
            "dblClick": {"type": "boolean", "description": "Set to true for double clicks. Default is false."},
            "includeSnapshot": _INCLUDE_SNAPSHOT,
        }),
    },
    {
        "name": "scroll",
        "description": "Scroll the viewport of an explicit Phantom page using a bounded background wheel event at its center. This can also scroll a nested element under that point. It never activates the window.",
        "inputSchema": _schema({
            "pageId": _PAGE_ID,
            "deltaX": {"type": "number", "minimum": -2000, "maximum": 2000, "description": "Horizontal scroll in CSS pixels; default 0."},
            "deltaY": {"type": "number", "minimum": -2000, "maximum": 2000, "description": "Vertical scroll in CSS pixels; positive scrolls down."},
            "includeSnapshot": _INCLUDE_SNAPSHOT,
        }, ["pageId", "deltaY"]),
    },
    {
        "name": "hover",
        "description": "Hover over the provided element",
        "inputSchema": _schema({"pageId": _PAGE_ID, "uid": _UID, "includeSnapshot": _INCLUDE_SNAPSHOT}, ["uid"]),
    },
    {
        "name": "drag",
        "description": "Drag an element onto another element",
        "inputSchema": _schema({
            "pageId": _PAGE_ID,
            "from_uid": {"type": "string", "description": "The uid of the element to drag"},
            "to_uid": {"type": "string", "description": "The uid of the element to drop into"},
            "includeSnapshot": _INCLUDE_SNAPSHOT,
        }, ["from_uid", "to_uid"]),
    },
    {
        "name": "fill",
        "description": "Fill a field or select an option after automatically waiting for the control to be usable. Use either a fresh uid or a semantic locator with an explicit pageId and expected frame origin. Ambiguous or changed targets fail before dispatch. Returns an updated snapshot by default.",
        "inputSchema": _schema({
            "pageId": _PAGE_ID,
            "pageOrigin": {"type":"string", "minLength":1, "maxLength":500,
                "description":"Expected canonical top-level origin. The explicit pageId must match it."},
            "timeout": _ACTION_TIMEOUT,
            "uid": _UID,
            "locator": _SEMANTIC_LOCATOR,
            "value": {
                "type": "string",
                "description": 'The value to fill in. "true" or "false" for checkboxes and toggles, "true" for radio buttons.',
            },
            "includeSnapshot": _INCLUDE_SNAPSHOT,
        }, ["value"]),
    },
    {
        "name": "fill_form",
        "description": "Fill independent form fields in one call, waiting for each to be usable. Returns one final snapshot; if interrupted, reports completed fields so they are not repeated.",
        "inputSchema": _schema({
            "pageId": _PAGE_ID,
            "timeout": _ACTION_TIMEOUT,
            "elements": {
                "type": "array",
                "description": "Elements from snapshot to fill out.",
                "items": {
                    "type": "object",
                    "properties": {
                        "uid": {"type": "string", "description": "The uid of the element to fill out"},
                        "value": {
                            "type": "string",
                            "description": 'Value for the element. "true" or "false" for checkboxes and toggles, "true" for radio buttons.',
                        },
                    },
                    "required": ["uid", "value"],
                    "additionalProperties": False,
                },
            },
            "includeSnapshot": _INCLUDE_SNAPSHOT,
        }, ["elements"]),
    },
    {
        "name": "type_text",
        "description": "Type text using keyboard into a previously focused input",
        "inputSchema": _schema({
            "pageId": _PAGE_ID,
            "includeSnapshot": _INCLUDE_SNAPSHOT,
            "text": {"type": "string", "description": "The text to type"},
            "submitKey": {"type": "string", "description": 'Optional key to press after typing. E.g., "Enter", "Tab", "Escape"'},
        }, ["text"]),
    },
    {
        "name": "press_key",
        "description": (
            "Press a key or key combination. Use this when other input methods like fill() cannot be used "
            "(e.g., keyboard shortcuts, navigation keys, or special key combinations)."
        ),
        "inputSchema": _schema({
            "pageId": _PAGE_ID,
            "key": {
                "type": "string",
                "description": 'A key or a combination (e.g., "Enter", "Control+A", "Control++", "Control+Shift+R"). Modifiers: Control, Shift, Alt, Meta',
            },
            "includeSnapshot": _INCLUDE_SNAPSHOT,
        }, ["key"]),
    },
    {
        "name": "handle_dialog",
        "description": "If a browser dialog was opened, use this command to handle it",
        "inputSchema": _schema({
            "pageId": _PAGE_ID,
            "includeSnapshot": _INCLUDE_SNAPSHOT,
            "action": {"type": "string", "enum": ["accept", "dismiss"], "description": "Whether to dismiss or accept the dialog"},
            "promptText": {"type": "string", "description": "Optional prompt text to enter into the dialog."},
        }, ["action"]),
    },
    {
        "name": "upload_file",
        "description": "Upload one or more files through a provided element.",
        "inputSchema": _schema({
            "pageId": _PAGE_ID,
            "uid": {"type": "string", "description": "The uid of the file input element on the page from the page content snapshot"},
            "filePaths": {
                "type": "array",
                "items": {"type": "string"},
                "minItems": 1,
                "description": "One or more absolute local file paths to upload.",
            },
            "includeSnapshot": _INCLUDE_SNAPSHOT,
        }, ["uid", "filePaths"]),
    },
    {
        "name": "evaluate_script",
        "description": (
            "Execute arbitrary JavaScript in an explicitly identified browser page. This is code execution, NOT read-only DOM inspection: scripts can read authenticated data, send requests, submit forms or trigger other actions. "
            "Prefer inspect_element for DOM details and wait_for for readiness. Permission mode governs execution approval. Returns JSON-serializable results."
        ),
        "inputSchema": _schema({
            "pageId": _PAGE_ID,
            "function": {
                "type": "string",
                "description": (
                    "A JavaScript function declaration to be executed by the tool in the currently selected page. "
                    "Example without arguments: `() => { return document.title }` or `async () => { return await fetch(\"example.com\") }`. "
                    "Example with arguments: `(el) => { return el.innerText; }`"
                ),
            },
            "args": {
                "type": "array",
                "items": {"type": "string", "description": "The uid of an element on the page from the page content snapshot"},
                "description": "An optional list of arguments (element uids from the page content snapshot) to pass to the function.",
            },
        }, ["pageId", "function"]),
        "readOnly": False,
    },
    {
        "name": "list_console_messages",
        "description": "List all console messages for the currently selected page since the last navigation.",
        "inputSchema": _schema({
            "pageId": _PAGE_ID,
            "pageSize": {"type": "integer", "minimum": 1, "description": "Maximum number of messages to return. When omitted, returns all messages."},
            "pageIdx": {"type": "integer", "minimum": 0, "description": "Page number to return (0-based). When omitted, returns the first page."},
            "types": {
                "type": "array",
                "items": {"type": "string"},
                "description": "Filter messages to only return messages of the specified types (for example log, warning, error). When omitted or empty, returns all messages.",
            },
            "includePreservedMessages": {
                "type": "boolean",
                "description": "Set to true to return the preserved messages over the last 3 navigations.",
            },
        }),
        "readOnly": True,
    },
    {
        "name": "get_console_message",
        "description": "Gets a console message by its ID. You can get all messages by calling list_console_messages.",
        "inputSchema": _schema({
            "pageId": _PAGE_ID,
            "msgid": {"type": "number", "description": "The msgid of a console message on the page from the listed console messages"},
        }, ["msgid"]),
        "readOnly": True,
    },
]

TOOL_NAMES = frozenset(tool["name"] for tool in TOOL_DEFINITIONS)

# Conditions are observations, never caller-supplied executable verifier code.
_EXPECTED_EFFECT = {
    "type":"object", "additionalProperties":False,
    "properties":{
        "type":{"type":"string", "enum":["url_changed", "url_equals", "element_appeared", "element_disappeared", "value_equals", "dialog_opened", "dialog_closed", "download_started"]},
        "selector":_SELECTOR, "value":{"type":"string"},
        "timeout":{"type":"integer", "minimum":0, "maximum":10000, "default":2000},
    }, "required":["type"],
}
for _tool in TOOL_DEFINITIONS:
    if _tool["name"] in {"click", "fill"}:
        _targets = ["uid", "locator", "visual_target"] if _tool["name"] == "click" else ["uid", "locator"]
        _tool["inputSchema"]["oneOf"] = [
            {"required": [target], "not": {"anyOf": [
                {"required": [other]} for other in _targets if other != target
            ]}}
            for target in _targets
        ]
    if not _tool.get("readOnly"):
        _tool["inputSchema"]["properties"]["expected_effect"] = _EXPECTED_EFFECT
    if _tool["name"] == "click":
        _tool["inputSchema"]["required"] = ["pageId"]
        _tool["inputSchema"]["properties"]["visual_target"] = {
            "type":"object", "additionalProperties":False,
            "description":"Controlled fallback after a fresh accessibility snapshot cannot identify the target. Use a current viewport screenshot binding. One click only, same policy gate, no automatic retries. x and y are pixels of that screenshot; inaccessible frames are unsupported.",
            "properties":{"screenshot_id":{"type":"string"}, "x":{"type":"number", "minimum":0}, "y":{"type":"number", "minimum":0}},
            "required":["screenshot_id", "x", "y"],
        }

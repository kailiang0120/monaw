import asyncio
import json

import pytest

from app.skills.browser_use.extension.keys import key_events, parse_key_combo
from app.skills.browser_use.extension.bridge import ExtensionError
from app.skills.browser_use.extension.dom_inspection import ACTION_TARGET, READ_ELEMENT
from app.skills.browser_use.extension.session import ToolError, _friendly_chrome_error
from app.skills.browser_use.extension.toolset import BrowserTools, _TARGET_FACTS
from app.skills.browser_use.extension.page_state import PAGE_STATE
from app.skills.browser_use.extension.form_policy import _INSTALL
from app.skills.browser_use.extension.tools_schema import TOOL_DEFINITIONS, TOOL_NAMES
from app.skills.mcp_bridge.builtin import BUILTIN_TOOL_POLICIES, CHROME_DEVTOOLS_SERVER


def _ax(node_id, role, name="", children=(), backend=None, parent=None, ignored=False, properties=(), value=None):
    node = {
        "nodeId": str(node_id), "role": {"value": role}, "name": {"value": name}, "ignored": ignored,
        "childIds": [str(child) for child in children], "properties": list(properties),
    }
    if backend is not None:
        node["backendDOMNodeId"] = backend
    if parent is not None:
        node["parentId"] = str(parent)
    if value is not None:
        node["value"] = {"value": value}
    return node


PAGE_TREE = [
    _ax(1, "RootWebArea", "Example", children=[2], backend=1),
    _ax(2, "generic", children=[3, 4, 6, 7], parent=1, backend=2),
    _ax(3, "heading", "Welcome", parent=2, backend=10, properties=[{"name": "level", "value": {"value": 1}}]),
    _ax(4, "button", "Submit", children=[5], parent=2, backend=11,
        properties=[{"name": "focusable", "value": {"value": True}}]),
    _ax(5, "StaticText", "Submit", parent=4, backend=12),
    _ax(6, "textbox", "Email", parent=2, backend=13, value="a@b.c"),
    _ax(7, "none", parent=2, ignored=True, backend=14),
]


class FakeChrome:
    """Stands in for the extension: tabs plus a scripted DevTools page."""

    def __init__(self):
        self.connected = True
        self.listeners = []
        self.calls: list[tuple[str, dict]] = []
        self.tabs = [{"id": 7, "url": "https://example.com/", "title": "Example", "active": True, "focusedWindow": True}]
        self.loader = "L1"
        self.ready_state = "complete"
        self.tree = list(PAGE_TREE)
        self.fill_kind = {"kind": "type"}
        self.open_dialog_on_release = False
        self.open_dialog_on_wheel = False
        self.lose_wheel_reply = False
        self.hidden_nodes: set[int] = set()
        self.label_point = None
        self.element_states = [{"attached": True, "visible": True, "enabled": True, "editable": True, "ready": True}]

    def add_listener(self, listener):
        self.listeners.append(listener)

    def emit(self, method, params, tab_id=7):
        for listener in self.listeners:
            listener({"type": "event", "event": "cdp", "tabId": tab_id, "method": method, "params": params})

    async def request(self, method, params=None, *, timeout=30.0):
        params = params or {}
        if method == "tabs.list":
            return list(self.tabs)
        if method == "tabs.create":
            self.calls.append((method, params))
            tab = {"id": 8, "url": "about:blank", "title": "", "active": True, "focusedWindow": True}
            self.tabs.append(tab)
            return tab
        if method in {"tabs.activate", "tabs.close"}:
            self.calls.append((method, params))
            return True
        assert method == "cdp"
        cdp, args = params["method"], params["params"]
        self.calls.append((cdp, args))
        if cdp == "Page.getFrameTree":
            return {"frameTree": {"frame": {"id": "F1", "loaderId": self.loader, "url":self.tabs[0]["url"]}}}
        if cdp == "Page.getLayoutMetrics":
            return {"cssLayoutViewport": {"clientWidth": 800, "clientHeight": 600}}
        if cdp == "Page.createIsolatedWorld":
            return {"executionContextId":1}
        if cdp == "Accessibility.getFullAXTree":
            return {"nodes": self.tree}
        if cdp == "Accessibility.getPartialAXTree":
            return {"nodes":[node for node in self.tree if node.get("backendDOMNodeId") == args["backendNodeId"]]}
        if cdp == "DOM.getContentQuads":
            if args["backendNodeId"] in self.hidden_nodes:
                return {"quads": [[5, 5, 5, 5, 5, 5, 5, 5]]}  # Visually hidden: no area.
            return {"quads": [[10, 20, 110, 20, 110, 60, 10, 60]]}
        if cdp == "DOM.resolveNode":
            return {"object": {"objectId": f"obj-{args['backendNodeId']}"}}
        if cdp == "Runtime.callFunctionOn":
            function = args["functionDeclaration"]
            if "el.ownerDocument.activeElement === el" in function:
                return {"result":{"value":True}}
            if function == _TARGET_FACTS:
                return {"result":{"value":{"tag":"input", "type":"text", "attached":True, "frame_url":self.tabs[0]["url"]}}}
            if function in {READ_ELEMENT, ACTION_TARGET}:
                state = self.element_states[0]
                if len(self.element_states) > 1:
                    self.element_states.pop(0)
                return {"result": {"value": state}}
            if "el.labels" in function:
                return {"result": {"value": self.label_point}}
            return {"result": {"value": self.fill_kind if "el.select" in function else 42}}
        if cdp == "Runtime.evaluate":
            if args["expression"] == "document.readyState":
                return {"result": {"value": self.ready_state}}
            if args["expression"].startswith(_INSTALL):
                return {"result": {"value": {"installed": True, "violations": 0}}}
            if args["expression"] == PAGE_STATE:
                return {"result":{"value":{"document":self.loader, "revision":0, "url":self.tabs[0]["url"], "width":800, "height":600, "scale":1}}}
            if args["expression"] == "location.href":
                return {"result":{"value":self.tabs[0]["url"]}}
            if args["expression"] == "globalThis":
                return {"result": {"objectId": "global"}}
            return {"result": {"value": "Hello Welcome"}}
        if cdp == "Page.navigate":
            self.loader = "L2"
            self.emit("Page.frameNavigated", {"frame": {"id": "F1", "loaderId": self.loader}}, params["tabId"])
            asyncio.get_running_loop().call_soon(self.emit, "Page.loadEventFired", {}, params["tabId"])
            return {"frameId": "F1", "loaderId": "L2"}
        if cdp == "Input.dispatchMouseEvent" and args["type"] == "mouseReleased" and self.open_dialog_on_release:
            self.emit("Page.javascriptDialogOpening", {"type": "alert", "message": "Hi"})
            await asyncio.sleep(5)  # Chrome holds the reply while the dialog is open.
        if cdp == "Input.dispatchMouseEvent" and args["type"] == "mouseWheel" and self.open_dialog_on_wheel:
            self.emit("Page.javascriptDialogOpening", {"type": "alert", "message": "Hi"})
            await asyncio.sleep(5)
        if cdp == "Input.dispatchMouseEvent" and args["type"] == "mouseWheel" and self.lose_wheel_reply:
            raise ExtensionError("connection_lost", "Connection closed after wheel dispatch")
        if cdp == "Page.captureScreenshot":
            return {"data": "aGVsbG8="}
        return {}


def _run(tools, name, **arguments):
    """Target the fixture page explicitly for page-scoped operations."""
    definition = next((item for item in TOOL_DEFINITIONS if item["name"] == name), {})
    if "pageId" in definition.get("inputSchema", {}).get("properties", {}):
        arguments.setdefault("pageId", 1)
    return asyncio.run(tools.call(name, arguments))


def _tools():
    chrome = FakeChrome()
    return BrowserTools(chrome), chrome


def test_foreign_extension_navigation_error_has_a_specific_safe_reason():
    assert _friendly_chrome_error(
        "Cannot access a chrome-extension:// URL of different extension"
    ) == "Chrome blocked automation because the target belongs to a different extension."


def test_phantom_scroll_is_bounded_and_never_activates_a_window():
    tools, chrome = _tools()
    chrome.tabs[0]["phantom"] = True
    output = _run(tools, "scroll", deltaY=400, includeSnapshot=False)
    wheel = [args for method, args in chrome.calls if method == "Input.dispatchMouseEvent"]
    assert wheel == [{"type": "mouseWheel", "x": 400, "y": 300, "deltaX": 0, "deltaY": 400}]
    assert output.action_outcome["action_executed"] is True
    assert not any(method in {"tabs.activate", "Page.bringToFront"} for method, _ in chrome.calls)
    for delta in (float("nan"), float("inf"), 2001, 0, True):
        with pytest.raises(ToolError, match="Scroll deltas"):
            _run(tools, "scroll", deltaY=delta, includeSnapshot=False)
    assert len([1 for method, _ in chrome.calls if method == "Input.dispatchMouseEvent"]) == 1


def test_scroll_refuses_nonphantom_page_and_missing_authorization():
    tools, chrome = _tools()
    with pytest.raises(ToolError, match="requires a Phantom page"):
        _run(tools, "scroll", deltaY=300, includeSnapshot=False)
    chrome.tabs[0]["phantom"] = True
    tools = BrowserTools(chrome)
    tools.require_authorization = True
    with pytest.raises(ToolError):
        _run(tools, "scroll", deltaY=300, includeSnapshot=False)
    assert not any(method == "Input.dispatchMouseEvent" for method, _ in chrome.calls)


def test_phantom_scroll_returns_if_the_page_opens_a_dialog():
    tools, chrome = _tools()
    chrome.tabs[0]["phantom"] = True
    chrome.open_dialog_on_wheel = True
    output = _run(tools, "scroll", deltaY=300, includeSnapshot=False)
    assert any("opened a dialog" in line for line in output.lines)
    assert len([1 for method, args in chrome.calls if method == "Input.dispatchMouseEvent" and args["type"] == "mouseWheel"]) == 1


def test_phantom_scroll_does_not_repeat_after_a_lost_reply():
    tools, chrome = _tools()
    chrome.tabs[0]["phantom"] = True
    chrome.lose_wheel_reply = True
    output = _run(tools, "scroll", deltaY=300, includeSnapshot=False)
    assert output.action_outcome["status"] == "uncertain"
    assert len([1 for method, args in chrome.calls if method == "Input.dispatchMouseEvent" and args["type"] == "mouseWheel"]) == 1


def test_interleaved_callers_cannot_inherit_another_page_target():
    """A second caller's selection cannot redirect an implicit operation."""
    tools, chrome = _tools()
    chrome.tabs.append({"id": 8, "url": "https://other.example/", "title": "Other", "active": False})

    async def scenario():
        """Interleave selections and require A to retain its explicit page."""
        await tools.pages.resolve(1)
        await tools.pages.resolve(2)
        with pytest.raises(ToolError, match="pageId is required"):
            await tools.pages.resolve(None)
        page_id, session = await tools.pages.resolve(1)
        assert page_id == 1
        assert session.tab_id == 7
        for definition in TOOL_DEFINITIONS:
            schema = definition["inputSchema"]
            if "pageId" in schema["properties"]:
                assert "pageId" in schema["required"]

    asyncio.run(scenario())


def test_tool_names_are_a_subset_of_the_policy_table():
    policies = BUILTIN_TOOL_POLICIES[CHROME_DEVTOOLS_SERVER]
    assert TOOL_NAMES <= set(policies)
    for tool in TOOL_DEFINITIONS:
        properties = tool["inputSchema"]["properties"]
        assert "filePath" not in properties and "initScript" not in properties
    upload = next(tool for tool in TOOL_DEFINITIONS if tool["name"] == "upload_file")
    assert "filePaths" in upload["inputSchema"]["required"]


def test_list_pages_uses_stable_page_ids():
    tools, chrome = _tools()
    output = _run(tools, "list_pages")
    assert output.lines == ["## Pages\n1: Example (https://example.com/) [selected]"]
    chrome.tabs.insert(0, {"id": 3, "url": "about:blank", "title": "", "active": False, "focusedWindow": True})
    text = _run(tools, "list_pages").lines[0]
    assert "1: Example (https://example.com/) [selected]" in text and "2: about:blank" in text


def test_snapshot_format_and_uid_stability():
    tools, chrome = _tools()
    first = _run(tools, "take_snapshot").lines[0]
    assert first.splitlines() == [
        "## Latest page snapshot",
        'uid=1_1 RootWebArea "Example"',
        '  uid=1_2 heading "Welcome" level="1"',
        '  uid=1_3 button "Submit" focusable',
        '  uid=1_5 textbox "Email" value="a@b.c"',
    ]
    second = _run(tools, "take_snapshot").lines[0]
    assert 'uid=1_3 button "Submit"' in second
    # A navigation changes the loader id, so old uids become stale.
    chrome.emit("Page.frameNavigated", {"frame": {"id": "F1", "loaderId": "L9"}})
    with pytest.raises(ToolError, match="before the page navigated"):
        _run(tools, "click", uid="1_3")
    assert "uid=3_" in _run(tools, "take_snapshot").lines[0]


def test_click_dispatches_mouse_events_at_the_element_center():
    tools, chrome = _tools()
    _run(tools, "take_snapshot")
    output = _run(tools, "click", uid="1_3")
    assert output.lines[0] == "Successfully clicked on the element"
    assert output.lines[-1].startswith("## Latest page snapshot")
    mouse = [args for method, args in chrome.calls if method == "Input.dispatchMouseEvent"]
    assert [event["type"] for event in mouse] == ["mouseMoved", "mousePressed", "mouseReleased"]
    assert (mouse[1]["x"], mouse[1]["y"]) == (60, 40)


def test_actions_wait_for_usable_stable_controls_without_replaying():
    tools, chrome = _tools()
    _run(tools, "take_snapshot")
    chrome.calls.clear()
    chrome.element_states = [
        {"attached": True, "ready": False, "covered": True},
        {"attached": True, "ready": True, "bounds": {"x": 10}},
        {"attached": True, "ready": True, "bounds": {"x": 20}},
        {"attached": True, "ready": True, "bounds": {"x": 20}},
    ]
    result = _run(tools, "click", uid="1_3")
    reads = [i for i, (method, args) in enumerate(chrome.calls)
             if method == "Runtime.callFunctionOn" and args["functionDeclaration"] == ACTION_TARGET]
    presses = [i for i, (method, args) in enumerate(chrome.calls)
               if method == "Input.dispatchMouseEvent" and args["type"] == "mousePressed"]
    assert len(reads) == 4 and len(presses) == 1 and presses[0] > reads[-1]
    assert result.lines[-1].startswith("## Latest page snapshot")
    assert sum(method == "Accessibility.getFullAXTree" for method, _ in chrome.calls) == 1
    assert _run(tools, "click", uid="1_3", includeSnapshot=False).lines == ["Successfully clicked on the element"]
    chrome.calls.clear()
    chrome.element_states = [{"attached": False, "ready": False}]
    with pytest.raises(ToolError, match="replaced or removed"):
        _run(tools, "fill", uid="1_5", value="x")
    assert not any(method.startswith("Input.") for method, _ in chrome.calls)


def test_fill_form_reports_partial_completion_and_does_not_repeat_fields():
    tools, chrome = _tools()
    _run(tools, "take_snapshot")
    chrome.element_states = [
        {"attached": True, "ready": True}, {"attached": True, "ready": True},
        {"attached": True, "ready": False, "readonly": True},
    ]
    output = _run(tools, "fill_form", timeout=200, elements=[
        {"uid": "1_5", "value": "person@example.com"}, {"uid": "1_3", "value": "blocked"},
    ])
    assert "stopped at uid 1_3" in output.lines[0]
    from app.skills.browser_use.extension.__main__ import _result
    assert _result(output).isError is True
    assert "Completed uids: 1_5" in output.lines[1]
    assert output.lines[-1].startswith("## Latest page snapshot")
    assert [args for method, args in chrome.calls if method == "Input.insertText"] == [{"text": "person@example.com"}]


def test_snapshot_failure_preserves_completed_action(monkeypatch):
    from app.skills.browser_use.extension import toolset
    tools, chrome = _tools()
    _run(tools, "take_snapshot")

    async def unavailable(_session):
        raise ToolError("Page navigated during read")

    monkeypatch.setattr(toolset, "take_snapshot", unavailable)
    output = _run(tools, "click", uid="1_3")
    assert output.lines[0] == "Successfully clicked on the element"
    assert "do not repeat the completed action" in output.lines[1]
    assert sum(method == "Input.dispatchMouseEvent" and args["type"] == "mousePressed"
               for method, args in chrome.calls) == 1


def test_click_that_opens_a_dialog_returns_without_waiting_and_blocks_reads():
    tools, chrome = _tools()
    _run(tools, "take_snapshot")
    chrome.open_dialog_on_release = True
    output = _run(tools, "click", uid="1_3")
    assert "opened a dialog" in output.lines[0]
    with pytest.raises(ToolError, match="handle_dialog"):
        _run(tools, "take_snapshot")
    assert _run(tools, "handle_dialog", action="accept").lines[0] == "Successfully accepted the dialog"
    assert ("Page.handleJavaScriptDialog", {"accept": True}) in chrome.calls


def test_fill_types_into_text_fields_and_reports_unfillable_elements():
    tools, chrome = _tools()
    _run(tools, "take_snapshot")
    assert _run(tools, "fill", uid="1_5", value="me@x.y").lines[0] == "Successfully filled out the element"
    assert ("Input.insertText", {"text": "me@x.y"}) in chrome.calls
    chrome.fill_kind = {"kind": "error", "message": "This element cannot be filled."}
    with pytest.raises(ToolError, match="Could not fill uid 1_3"):
        _run(tools, "fill_form", elements=[{"uid": "1_3", "value": "x"}])


def test_unknown_uid_and_missing_snapshot_errors():
    tools, _chrome = _tools()
    with pytest.raises(ToolError, match="No snapshot found"):
        _run(tools, "click", uid="1_3")
    _run(tools, "take_snapshot")
    with pytest.raises(ToolError, match="was not found"):
        _run(tools, "hover", uid="9_9")


def test_navigate_waits_for_load_and_lists_pages():
    tools, chrome = _tools()
    output = _run(tools, "navigate_page", url="https://example.com/next")
    assert output.lines[0] == "Successfully navigated to https://example.com/next."
    assert any(line.startswith("## Pages") for line in output.lines)
    assert output.lines[-1].startswith("## Latest page snapshot")
    with pytest.raises(ToolError, match="Either URL or a type"):
        _run(tools, "navigate_page")


def test_navigation_ignores_an_old_load_until_the_requested_document_is_ready():
    """A delayed previous-page load cannot expose an incomplete new document."""
    tools, chrome = _tools()
    original_request = chrome.request

    async def request(method, params=None, *, timeout=30.0):
        """Acknowledge the requested navigation before its document commits."""
        if method == "cdp" and params["method"] == "Page.navigate":
            chrome.emit("Page.loadEventFired", {})
            return {"frameId": "F1", "loaderId": "L2"}
        return await original_request(method, params, timeout=timeout)

    async def scenario():
        """Advance commit and readiness separately while checking the waiter."""
        await tools.pages.resolve(1)
        chrome.request = request
        task = asyncio.create_task(tools.call("navigate_page", {
            "pageId": 1, "url": "https://example.com/next", "includeSnapshot": False,
        }))
        try:
            with pytest.raises(TimeoutError):
                await asyncio.wait_for(asyncio.shield(task), timeout=0.15)
            chrome.loader = "L2"
            chrome.ready_state = "loading"
            chrome.emit("Page.frameNavigated", {"frame": {"id": "F1", "loaderId": "L2"}})
            with pytest.raises(TimeoutError):
                await asyncio.wait_for(asyncio.shield(task), timeout=0.15)
            chrome.ready_state = "complete"
            output = await asyncio.wait_for(task, timeout=1)
            assert "still loading" not in output.lines[0]
        finally:
            task.cancel()
            await asyncio.gather(task, return_exceptions=True)

    asyncio.run(scenario())


def test_new_page_opens_a_tab_and_selects_it():
    tools, chrome = _tools()
    output = _run(tools, "new_page", url="https://example.org/")
    assert output.structured_content["page_id"] == 2
    assert "page_origin" in output.structured_content
    assert ("tabs.create", {"active": True, "phantom": True}) in chrome.calls
    assert any("2: about:blank [selected]" in line for line in output.lines)
    assert output.lines[-1].startswith("## Latest page snapshot")


def test_new_page_background_preserves_same_window_behavior():
    tools, chrome = _tools()
    _run(tools, "new_page", url="https://example.org/", background=True)
    assert ("tabs.create", {"active": False, "phantom": False}) in chrome.calls


def test_new_page_can_opt_out_of_phantom_window():
    tools, chrome = _tools()
    _run(tools, "new_page", url="https://example.org/", phantom=False)
    assert ("tabs.create", {"active": True, "phantom": False}) in chrome.calls


def test_close_page_refuses_the_last_page():
    tools, chrome = _tools()
    _run(tools, "list_pages")
    with pytest.raises(ToolError, match="The last open page cannot be closed"):
        _run(tools, "close_page", pageId=1)
    assert not any(method == "tabs.close" for method, _ in chrome.calls)


def test_screenshot_returns_an_image_block():
    tools, chrome = _tools()
    # A deliberately non-image payload still exercises ordinary screenshot
    # transport without advertising a coordinate binding.
    output = _run(tools, "take_screenshot", fullPage=True)
    assert output.images == [{"data": "aGVsbG8=", "mimeType": "image/png"}]
    assert ("tabs.activate", {"tabId": 7}) in chrome.calls


def test_phantom_screenshot_does_not_activate_its_window():
    tools, chrome = _tools()
    chrome.tabs[0]["phantom"] = True
    output = _run(tools, "take_screenshot", pageId=1, fullPage=True)
    assert output.images == [{"data": "aGVsbG8=", "mimeType": "image/png"}]
    assert not any(method == "tabs.activate" for method, _ in chrome.calls)
    assert any(method == "Page.captureScreenshot" for method, _ in chrome.calls)


def test_wait_for_and_evaluate_script():
    tools, chrome = _tools()
    assert "found" in _run(tools, "wait_for", text=["Welcome"]).lines[0]
    output = _run(tools, "evaluate_script", pageId=1, function="() => 42")
    assert output.lines == ["Script ran on page and returned:\n```json\n42\n```"]


def test_inspect_element_uses_fixed_read_only_queries_and_releases_targets():
    tools, chrome = _tools()
    _run(tools, "take_snapshot")
    chrome.element_states = [{"attached": True, "tag": "input", "attributes": {"id": "email"},
                              "validation": {"invalid": True, "message": "Enter an email"}}]
    output = _run(tools, "inspect_element", uid="1_5")
    assert json.loads(output.lines[0].split("\n", 1)[1])["validation"]["invalid"] is True
    selector = 'input[name="email"]'
    _run(tools, "inspect_element", selector=selector)
    reads = [args for method, args in chrome.calls if method == "Runtime.callFunctionOn"]
    assert all(call["functionDeclaration"] == READ_ELEMENT for call in reads)
    assert reads[-1]["arguments"] == [{"value": selector}, {"value": True}]
    assert ("Runtime.releaseObject", {"objectId": "obj-13"}) in chrome.calls
    assert ("Runtime.releaseObject", {"objectId": "global"}) in chrome.calls
    assert not any(method.startswith("Input.") for method, _ in chrome.calls)


def test_wait_for_dynamic_element_states_returns_one_fresh_snapshot():
    tools, chrome = _tools()
    chrome.element_states = [{"attached": True, "editable": False}, {"attached": True, "editable": True}]
    output = _run(tools, "wait_for", selector="#email", state="editable", timeout=1000)
    assert output.lines[0] == "Element reached state: editable."
    assert "Latest page snapshot" in output.lines[1]
    assert sum(method == "Accessibility.getFullAXTree" for method, _ in chrome.calls) == 1
    # A selector is reevaluated on each poll; removing an overlay also satisfies hidden.
    chrome.element_states = [{"attached": True, "visible": True}, {"attached": False, "visible": False}]
    output = _run(tools, "wait_for", selector="#loading", state="hidden", includeSnapshot=False, timeout=1000)
    assert output.lines == ["Element reached state: hidden."]
    assert sum(method == "Accessibility.getFullAXTree" for method, _ in chrome.calls) == 1
    assert sum(method == "Runtime.releaseObject" for method, _ in chrome.calls) == 2


def test_element_wait_reports_failures_instead_of_treating_them_as_hidden():
    tools, chrome = _tools()
    chrome.element_states = [{"error": "Selector matches multiple elements. Narrow it to one element."}]
    with pytest.raises(ToolError, match="multiple elements"):
        _run(tools, "wait_for", selector="input", state="hidden")
    chrome.element_states = [{"attached": True, "visible": False, "ready": False}]
    with pytest.raises(ToolError, match="Timed out.*ready.*Last observed state"):
        _run(tools, "wait_for", selector="#email", state="ready", timeout=10)
    with pytest.raises(ToolError, match="exactly one"):
        _run(tools, "inspect_element", uid="1_5", selector="#email")
    with pytest.raises(ToolError, match="not both"):
        _run(tools, "wait_for", text=["Done"], selector="#email")
    assert sum(method == "Runtime.releaseObject" for method, _ in chrome.calls) == 2


def test_upload_requires_existing_absolute_files(tmp_path):
    tools, chrome = _tools()
    _run(tools, "take_snapshot")
    with pytest.raises(ToolError, match="do not exist"):
        _run(tools, "upload_file", uid="1_5", filePaths=["relative.txt"])
    upload = tmp_path / "a.txt"
    upload.write_text("x", encoding="utf-8")
    assert "Network upload completion has not been verified" in _run(tools, "upload_file", uid="1_5", filePaths=[str(upload)]).lines[0]
    assert ("DOM.setFileInputFiles", {"files": [str(upload)], "backendNodeId": 13}) in chrome.calls


def test_console_messages_are_buffered_per_navigation():
    tools, chrome = _tools()
    _run(tools, "list_pages")
    _run(tools, "take_snapshot")
    chrome.emit("Runtime.consoleAPICalled", {"type": "log", "args": [{"type": "string", "value": "hello"}]})
    chrome.emit("Runtime.exceptionThrown", {"exceptionDetails": {"exception": {"description": "TypeError: x"}}})
    text = _run(tools, "list_console_messages").lines[0]
    assert "msgid=1 [log] hello" in text and "msgid=2 [error] TypeError: x" in text
    assert "TypeError: x" in _run(tools, "get_console_message", msgid=2).lines[0]
    chrome.emit("Page.frameNavigated", {"frame": {"id": "F1", "loaderId": "L5"}})
    assert "<no console messages found>" in _run(tools, "list_console_messages").lines[0]
    assert "hello" in _run(tools, "list_console_messages", includePreservedMessages=True).lines[0]


def test_not_set_up_extension_gives_guidance(monkeypatch):
    tools, chrome = _tools()
    chrome.connected = False
    with pytest.raises(ToolError, match="Set up extension"):
        _run(tools, "list_pages")


@pytest.mark.parametrize(("combo", "modifiers", "key"), [
    ("Enter", [], "Enter"),
    ("Control+A", ["Control"], "a"),
    ("Control++", ["Control"], "+"),
    ("ctrl+shift+r", ["Control", "Shift"], "r"),
])
def test_key_combos(combo, modifiers, key):
    parsed_modifiers, definition = parse_key_combo(combo)
    assert parsed_modifiers == modifiers and definition.key == key


def test_key_events_send_text_only_without_shortcut_modifiers():
    enter = key_events("Enter")
    assert enter[0]["type"] == "keyDown" and enter[0]["text"] == "\r"
    select_all = key_events("Control+A")
    assert [event["type"] for event in select_all] == ["rawKeyDown", "rawKeyDown", "keyUp", "keyUp"]
    assert "text" not in select_all[1] and select_all[1]["modifiers"] == 2
    with pytest.raises(ToolError):
        key_events("Hyper+X")


def test_stdio_server_lists_the_tools_and_explains_missing_setup(tmp_path):
    """Start the real server process and talk MCP to it, as the backend does."""
    import os
    import socket
    import sys
    from pathlib import Path

    from mcp import ClientSession, StdioServerParameters
    from mcp.client.stdio import stdio_client

    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        port = sock.getsockname()[1]
    backend = Path(__file__).resolve().parents[3]
    env = {**os.environ, "MONAW_HOME": str(tmp_path / "home"), "AGENT_RUNTIME_DIR": str(tmp_path / "home" / "runtime"),
           "MONAW_BROWSER_EXTENSION_PORT": str(port)}

    async def scenario():
        params = StdioServerParameters(command=sys.executable, args=["-m", "app.skills.browser_use.extension"],
                                       env=env, cwd=str(backend))
        async with stdio_client(params) as (read, write):
            async with ClientSession(read, write) as session:
                await session.initialize()
                listed = await session.list_tools()
                result = await session.call_tool("list_pages", {})
        return {tool.name for tool in listed.tools}, result

    names, result = asyncio.run(scenario())
    assert names == set(TOOL_NAMES)
    assert result.isError and "Set up extension" in result.content[0].text


def test_click_on_a_hidden_control_clicks_its_visible_label():
    """Custom radios (such as Apple's colour swatches) hide the input and draw its label."""
    tools, chrome = _tools()
    _run(tools, "take_snapshot")
    chrome.hidden_nodes = {13}
    chrome.label_point = {"x": 300, "y": 150}
    assert _run(tools, "click", uid="1_5").lines[0] == "Successfully clicked on the element"
    pressed = [args for method, args in chrome.calls if method == "Input.dispatchMouseEvent" and args["type"] == "mousePressed"]
    assert (pressed[-1]["x"], pressed[-1]["y"]) == (300, 150)


def test_click_on_a_hidden_control_without_a_label_does_not_force_a_click():
    tools, chrome = _tools()
    _run(tools, "take_snapshot")
    chrome.hidden_nodes = {13}
    chrome.element_states = [{"attached": True, "visible": False, "ready": False}]
    with pytest.raises(ToolError, match="action was not dispatched"):
        _run(tools, "click", uid="1_5", timeout=30)
    assert not any(method == "Input.dispatchMouseEvent" for method, _ in chrome.calls)
    assert not any(method == "Runtime.callFunctionOn" and "el.click()" in args["functionDeclaration"]
                   for method, args in chrome.calls)


def test_settle_stops_when_an_in_page_navigation_finishes():
    from app.skills.browser_use.extension.session import TabSession

    async def scenario():
        session = TabSession(bridge=None, tab_id=1, main_frame_id="F1")
        loop = asyncio.get_running_loop()
        loop.call_later(0.05, session.on_event, "Page.frameStartedLoading", {"frameId": "F1"})
        loop.call_later(0.3, session.on_event, "Page.frameStoppedLoading", {"frameId": "F1"})
        started = loop.time()
        await session.settle_after_action(timeout=5)
        return loop.time() - started

    assert asyncio.run(scenario()) < 1.0


def _inputs(chrome):
    return [(args["type"], args.get("key") or args.get("button"), args.get("x")) for method, args in chrome.calls
            if method in {"Input.dispatchKeyEvent", "Input.dispatchMouseEvent"} and args["type"] != "mouseMoved"]


async def _authorized(tools, name, action_id="action", **arguments):
    context = (await tools.call("__monaw_action_context", {"tool_name": name, "arguments": arguments})
               ).structured_content["browser_action_context"]
    return await tools.call(name, {**arguments, "__monaw_authorization": {**context, "action_id": action_id}}, call_id=action_id)


class _ChangesOnPress(FakeChrome):
    """The page reacts to the first press by moving focus or removing the target."""

    pressed = False

    async def request(self, method, params=None, **kwargs):
        if method == "cdp" and params["method"] == "Runtime.callFunctionOn" and self.pressed:
            function = params["params"]["functionDeclaration"]
            if "el.ownerDocument.activeElement === el" in function:
                return {"result": {"value": False}}
            if function == _TARGET_FACTS:
                return {"result": {"value": {"attached": False}}}
        if method == "cdp" and params["method"] == "Runtime.evaluate" and params["params"]["expression"] == "document.activeElement":
            return {"result": {"objectId": "obj-13"}}
        if method == "cdp" and params["method"] == "DOM.describeNode":
            return {"node": {"backendNodeId": 13}}
        if method == "cdp" and params["method"] == "DOM.getContentQuads" and params["params"]["backendNodeId"] == 13:
            return {"quads": [[210, 20, 310, 20, 310, 60, 210, 60]]}
        result = await super().request(method, params, **kwargs)
        if method == "cdp" and params["params"].get("type") in {"rawKeyDown", "keyDown", "mousePressed"}:
            self.pressed = True
        return result


@pytest.mark.parametrize("name,arguments,expected", [
    ("press_key", {"key": "Tab"}, [("rawKeyDown", "Tab", None), ("keyUp", "Tab", None)]),
    ("click", {"uid": "1_3"}, [("mousePressed", "left", 60), ("mouseReleased", "left", 60)]),
])
def test_an_authorized_press_is_always_released(name, arguments, expected):
    async def scenario():
        chrome = _ChangesOnPress()
        tools = BrowserTools(chrome)
        await tools.call("take_snapshot", {"pageId": 1})
        tools.require_authorization = True
        output = await _authorized(tools, name, pageId=1, includeSnapshot=False, **arguments)
        assert _inputs(chrome) == expected
        assert output.action_outcome["status"] != "uncertain", output.lines
    asyncio.run(scenario())


@pytest.mark.parametrize("change", [{"href": "https://evil.example/"}, {"type": "submit"}])
def test_a_click_rewritten_on_mousedown_is_released_without_completing(change):
    class Rewrites(FakeChrome):
        pressed = False

        async def request(self, method, params=None, **kwargs):
            if method == "cdp" and params["method"] == "Runtime.callFunctionOn" and params["params"]["functionDeclaration"] == _TARGET_FACTS:
                facts = {"tag": "a", "type": "", "href": "https://example.com/next", "attached": True, "frame_url": "https://example.com/"}
                return {"result": {"value": {**facts, **(change if self.pressed else {})}}}
            result = await super().request(method, params, **kwargs)
            if method == "cdp" and params["params"].get("type") == "mousePressed":
                self.pressed = True
            return result

    async def scenario():
        chrome = Rewrites()
        tools = BrowserTools(chrome)
        await tools.call("take_snapshot", {"pageId": 1})
        tools.require_authorization = True
        output = await _authorized(tools, "click", pageId=1, uid="1_3", includeSnapshot=False)
        assert _inputs(chrome) == [("mousePressed", "left", 60), ("mouseReleased", "left", 0)]
        assert output.action_outcome["status"] == "uncertain"
    asyncio.run(scenario())


def test_a_refused_key_releases_its_modifier_and_is_not_sent():
    async def scenario():
        chrome = _ChangesOnPress()
        tools = BrowserTools(chrome)
        await tools.call("take_snapshot", {"pageId": 1})
        tools.require_authorization = True
        output = await _authorized(tools, "press_key", pageId=1, key="Shift+Tab", includeSnapshot=False)
        assert _inputs(chrome) == [("rawKeyDown", "Shift", None), ("keyUp", "Shift", None)]
        assert output.action_outcome["status"] == "uncertain"
    asyncio.run(scenario())


def test_a_refused_first_press_sends_nothing():
    async def scenario():
        chrome = _ChangesOnPress()
        tools = BrowserTools(chrome)
        await tools.call("take_snapshot", {"pageId": 1})
        tools.require_authorization = True
        arguments = {"pageId": 1, "key": "Tab", "includeSnapshot": False}
        context = (await tools.call("__monaw_action_context", {"tool_name": "press_key", "arguments": arguments})
                   ).structured_content["browser_action_context"]
        chrome.pressed = True
        with pytest.raises(ToolError):
            await tools.call("press_key", {**arguments, "__monaw_authorization": context})
        assert _inputs(chrome) == []
    asyncio.run(scenario())


def test_an_interrupted_drag_lets_go_without_dropping():
    """The drop stays strictly checked; a refused one is released off both targets."""
    async def scenario():
        chrome = _ChangesOnPress()
        tools = BrowserTools(chrome)
        await tools.call("take_snapshot", {"pageId": 1})
        tools.require_authorization = True
        output = await _authorized(tools, "drag", pageId=1, from_uid="1_3", to_uid="1_5", includeSnapshot=False)
        assert _inputs(chrome) == [("mousePressed", "left", 60), ("mouseReleased", "left", 0)]
        assert output.action_outcome["status"] == "uncertain"
    asyncio.run(scenario())


class _FailedLoad(FakeChrome):
    async def request(self, method, params=None, **kwargs):
        if method == "cdp" and params["method"] == "Page.navigate":
            self.calls.append((params["method"], params["params"]))
            return {"frameId": "F1", "errorText": "net::ERR_NAME_NOT_RESOLVED"}
        if method == "cdp" and params["method"] == "Page.getNavigationHistory":
            return {"currentIndex": 0, "entries": [{"id": 1, "url": "https://example.com/"}]}
        return await super().request(method, params, **kwargs)


@pytest.mark.parametrize("name", ["navigate_page", "new_page"])
def test_a_page_that_did_not_load_is_an_error_without_page_text(name):
    chrome = _FailedLoad()
    chrome.tabs[0]["title"] = "Chrome does not allow automation on this page"
    output = _run(BrowserTools(chrome), name, url="https://missing.example/")
    assert output.is_error is True
    assert "ERR_NAME_NOT_RESOLVED" in output.lines[0]
    assert chrome.tabs[0]["title"] not in "\n".join(output.lines)
    # Chrome confirmed the result, so the run does not need a manual review.
    assert output.action_outcome["status"] == "executed"
    assert output.action_outcome["verification"]["passed"] is False


def test_going_back_without_history_is_an_error():
    chrome = _FailedLoad()
    with pytest.raises(ToolError, match="no previous page"):
        _run(BrowserTools(chrome), "navigate_page", type="back")
    assert not any(method == "Page.navigateToHistoryEntry" for method, _ in chrome.calls)


class _DialogReply(FakeChrome):
    error = "No dialog is showing"

    async def request(self, method, params=None, **kwargs):
        if method == "cdp" and params["method"] == "Page.handleJavaScriptDialog":
            if self.error:
                raise ExtensionError("chrome_error", self.error)
            self.emit("Page.javascriptDialogOpening", {"type": "confirm", "message": "Second"})
            return {}
        return await super().request(method, params, **kwargs)


def _with_dialog(error):
    chrome = _DialogReply()
    chrome.error = error
    tools = BrowserTools(chrome)
    _run(tools, "take_snapshot")
    chrome.emit("Page.javascriptDialogOpening", {"type": "confirm", "message": "First"})
    return tools


def test_a_dialog_that_was_already_closed_is_not_reported_as_answered():
    tools = _with_dialog("No dialog is showing")
    with pytest.raises(ToolError, match="already closed; nothing was accepted"):
        _run(tools, "handle_dialog", action="accept")
    assert tools.pages.session(7).dialog is None


def test_a_failed_dialog_answer_is_not_success_and_keeps_the_dialog():
    tools = _with_dialog("Internal error")
    output = _run(tools, "handle_dialog", action="accept")
    assert output.action_outcome["status"] == "uncertain"
    assert not any("Successfully" in line for line in output.lines)
    assert tools.pages.session(7).dialog is not None


def test_answering_a_dialog_keeps_the_next_one_open():
    tools = _with_dialog("")
    _run(tools, "handle_dialog", action="accept", includeSnapshot=False)
    assert tools.pages.session(7).dialog["message"] == "Second"


def test_script_exceptions_are_returned_as_data_not_error_text():
    class Throws(FakeChrome):
        async def request(self, method, params=None, **kwargs):
            if method == "cdp" and params["params"].get("userGesture"):
                return {"exceptionDetails": {"exception": {"description": "TypeError: x is null"}}}
            return await super().request(method, params, **kwargs)

    output = _run(BrowserTools(Throws()), "evaluate_script", function="() => x.y")
    assert output.is_error is True
    assert "TypeError" not in "\n".join(output.lines)
    assert output.structured_content["script_exception"] == "TypeError: x is null"


def test_stop_ends_a_fill_after_the_current_input():
    async def scenario():
        chrome = FakeChrome()
        chrome.tree = [dict(node) for node in chrome.tree]
        chrome.tree[1]["childIds"] = [*chrome.tree[1]["childIds"], "8"]
        chrome.tree.append(_ax(8, "textbox", "Second", backend=15, parent=2))
        typing, reply = asyncio.Event(), asyncio.Event()
        request = chrome.request

        async def slow(method, params=None, **kwargs):
            result = await request(method, params, **kwargs)
            if method == "cdp" and params["method"] == "Input.insertText":
                typing.set()
                await reply.wait()
            return result

        chrome.request = slow
        tools = BrowserTools(chrome)
        await tools.call("take_snapshot", {"pageId": 1})
        fields = [node.uid for node in tools.pages.session(7).nodes.values() if node.role == "textbox"]
        call = asyncio.create_task(tools.call("fill_form", {
            "pageId": 1, "elements": [{"uid": uid, "value": f"value {uid}"} for uid in fields]}, call_id="fill"))
        await asyncio.wait_for(typing.wait(), 5)
        await tools.stop("fill")
        output = await asyncio.wait_for(call, 5)
        assert [args["text"] for method, args in chrome.calls if method == "Input.insertText"] == [f"value {fields[0]}"]
        assert output.is_error and output.action_outcome["status"] == "uncertain"
        assert output.action_outcome["action_executed"] is True
        # The server stays usable for the next request.
        assert (await tools.call("list_pages", {})).lines
    asyncio.run(scenario())


def test_stop_during_a_press_waits_for_the_release():
    async def scenario():
        chrome = FakeChrome()
        pressed, reply = asyncio.Event(), asyncio.Event()
        request = chrome.request

        async def slow(method, params=None, **kwargs):
            result = await request(method, params, **kwargs)
            if method == "cdp" and params["params"].get("type") == "rawKeyDown":
                pressed.set()
                await reply.wait()
            return result

        chrome.request = slow
        tools = BrowserTools(chrome)
        await tools.call("take_snapshot", {"pageId": 1})
        call = asyncio.create_task(tools.call("press_key", {"pageId": 1, "key": "Control+a"}, call_id="press"))
        await asyncio.wait_for(pressed.wait(), 5)
        stop = asyncio.create_task(tools.stop("press"))
        await asyncio.sleep(0.05)
        reply.set()
        await stop
        await asyncio.wait_for(call, 5)
        assert _inputs(chrome) == [("rawKeyDown", "Control", None), ("keyUp", "Control", None)]
    asyncio.run(scenario())


def test_a_call_stopped_before_its_turn_never_starts():
    async def scenario():
        chrome = FakeChrome()
        tools = BrowserTools(chrome)
        await tools.call("take_snapshot", {"pageId": 1})
        await tools.stop("late")
        with pytest.raises(ToolError, match="Stopped by the user"):
            await tools.call("click", {"pageId": 1, "uid": "1_3"}, call_id="late")
        assert _inputs(chrome) == []
    asyncio.run(scenario())

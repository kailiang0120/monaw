import asyncio
import json
import shutil
import subprocess
from pathlib import Path
from types import SimpleNamespace

import pytest

from app.skills.browser_use.extension.action_executor import ActionAttempt, current_attempt
from app.skills.browser_use.extension.dom_inspection import LOCATOR_FACTS
from app.skills.browser_use.extension.session import SnapshotNode
from app.skills.browser_use.extension.toolset import BrowserTools, ToolOutput
from app.skills.browser_use.extension import toolset as browser_toolset
from app.skills.browser_use.extension.session import ToolError


def test_successful_action_result_records_exact_ax_target_locators():
    tools = object.__new__(BrowserTools)
    node = SnapshotNode("u7", "loader", 7, "button", "Save report", frame_id="frame-a", document_id="loader")
    session = SimpleNamespace(dialog=None, nodes={"u7": node}, main_frame_id="frame-a",
                              frames={"frame-a":{"loaderId":"loader", "url":"https://example.test/path"}})

    async def locator(_session, actual_node, function):
        assert actual_node is node
        assert function == LOCATOR_FACTS
        return {"css_selector": "button[data-testid=\"save\"]", "xpath": "/html[1]/body[1]/button[1]",
                "tag": "button", "attributes": {"data-testid": "save"}}

    tools._call_on = locator
    attempt = ActionAttempt("click", {"uid": "u7"}, "action", dispatched=True)
    attempt.page_origin = "https://example.test"
    token = current_attempt.set(attempt)
    try:
        async def capture_and_finish():
            await tools._capture_target_locator(session, node)
            output = ToolOutput()
            tools._publish_action_locator_metadata(output, attempt)
            return await tools._with_snapshot(output, session, include=False)
        output = asyncio.run(capture_and_finish())
    finally:
        current_attempt.reset(token)

    assert output.structured_content["target_locators"] == [{
        "uid": "u7", "role": "button", "name": "Save report",
        "origin":"https://example.test",
        "css_selector": 'button[data-testid="save"]',
        "xpath": "/html[1]/body[1]/button[1]", "tag": "button",
        "attributes": {"data-testid": "save"},
    }]
    assert output.structured_content["page_origin"] == "https://example.test"


def _run_locator_script(markup, setup="", target="document.querySelector('button')"):
    node = shutil.which("node")
    if not node:
        pytest.skip("Node.js is needed to execute the locator JavaScript against a DOM.")
    root = Path(__file__).parents[4] / "frontend"
    script = f"""
      import {{ JSDOM }} from 'jsdom';
      const dom = new JSDOM({json.dumps(markup)});
      const document = dom.window.document;
      {setup}
      const makeLocator = new Function('Node', 'return (' + {json.dumps(LOCATOR_FACTS)} + ')')(dom.window.Node);
      const target = {target};
      const result = makeLocator.call(target);
      const cssTarget = result.css_selector ? document.querySelector(result.css_selector) : null;
      const xpathTarget = result.xpath ? document.evaluate(result.xpath, document, null, dom.window.XPathResult.FIRST_ORDERED_NODE_TYPE, null).singleNodeValue : null;
      process.stdout.write(JSON.stringify({{result, cssMatchesTarget: cssTarget === target, xpathMatchesTarget: xpathTarget === target}}));
    """
    try:
        completed = subprocess.run([node, "--input-type=module", "-e", script], cwd=root,
                                   capture_output=True, text=True, check=True)
    except (subprocess.CalledProcessError, FileNotFoundError) as exc:
        if "Cannot find package 'jsdom'" in getattr(exc, "stderr", ""):
            pytest.skip("jsdom is not installed in frontend/node_modules.")
        raise
    return json.loads(completed.stdout)


def test_nested_id_xpath_resolves_exact_element_and_quoted_id():
    result = _run_locator_script('<main><section><button id="both&apos;and&quot;quotes">Save</button></section></main>')
    assert result["result"]["xpath"] == "/html/body[1]/main[1]/section[1]/button[1]"
    assert result["xpathMatchesTarget"] is True
    assert result["cssMatchesTarget"] is True


def test_duplicate_stable_attributes_fall_back_to_unique_structural_selector():
    result = _run_locator_script('<main><button data-testid="same">A</button><button data-testid="same">B</button></main>',
                                 target="document.querySelectorAll('button')[1]")
    assert result["result"]["css_selector"]
    assert result["cssMatchesTarget"] is True
    assert result["xpathMatchesTarget"] is True


def test_shadow_dom_target_does_not_advertise_page_level_selectors():
    result = _run_locator_script('<div id="host"></div>',
                                 setup="const shadow = document.querySelector('#host').attachShadow({mode:'open'}); shadow.innerHTML = '<button id=\"inside\">Go</button>';",
                                 target="document.querySelector('#host').shadowRoot.querySelector('button')")
    assert result["result"]["css_selector"] is None
    assert result["result"]["xpath"] is None


@pytest.mark.parametrize("markup,sensitive", [
    ('<input type="password">', True),
    ('<input autocomplete="one-time-code">', True),
    ('<input id="api_key">', True),
    ('<input aria-label="Search reports">', False),
])
def test_locator_metadata_flags_sensitive_controls_without_returning_values(markup, sensitive):
    result = _run_locator_script(markup, target="document.querySelector('input')")["result"]
    assert result["sensitive"] is sensitive
    assert "value" not in result


class _ResolverSession:
    def __init__(self, nodes, *, frame_loader="doc-a", css_node_ids=None):
        self.loader_id = "doc-a"
        self.main_frame_id = "frame-a"
        self.frames = {"frame-a": {"id":"frame-a", "loaderId":frame_loader,
                                  "url":"https://example.test/private/path?token=secret"}}
        self.nodes = {node.uid:node for node in nodes}
        self.css_node_ids = css_node_ids or [101]

    async def prepare(self): pass
    async def refresh_frames(self): pass

    async def send(self, method, params):
        if method == "DOM.getDocument": return {"root":{"nodeId":1}}
        if method == "DOM.querySelectorAll": return {"nodeIds":list(self.css_node_ids)}
        if method == "DOM.describeNode": return {"node":{"backendNodeId":int(params["nodeId"])}}
        raise AssertionError(method)


def _resolver_tools(monkeypatch, session):
    tools = object.__new__(BrowserTools)
    async def page(_arguments, _name): return 17, session
    tools._page = page
    async def snapshot(_session): return "fresh snapshot"
    monkeypatch.setattr(browser_toolset, "take_snapshot", snapshot)
    async def validate(_session, _node): return None
    monkeypatch.setattr(browser_toolset, "validate_identity", validate)
    async def state(_session): return {"url":"https://example.test/private/path?token=secret"}
    monkeypatch.setattr(browser_toolset, "read_page_state", state)
    return tools


def test_resolver_returns_fresh_css_uid_with_exact_page_frame_and_origin(monkeypatch):
    node = SnapshotNode("fresh-uid", "doc-a", 101, "button", "Save", frame_id="frame-a", document_id="doc-a")
    session = _ResolverSession([node])
    tools = _resolver_tools(monkeypatch, session)
    output = asyncio.run(tools._tool_resolve_locator({"pageId":17, "cssSelector":"button[data-testid='save']"}))
    resolved = output.structured_content["resolved_locator"]
    assert resolved == {"pageId":17, "uid":"fresh-uid", "role":"button", "name":"Save",
                        "frameId":"frame-a", "documentId":"doc-a", "origin":"https://example.test",
                        "url":"https://example.test/private/path"}
    assert "secret" not in json.dumps(resolved)


@pytest.mark.parametrize("locator", [
    {"cssSelector":"button"},
    {"role":"button", "name":"Save"},
])
def test_resolver_rejects_duplicate_targets(monkeypatch, locator):
    first = SnapshotNode("u1", "doc-a", 101, "button", "Save", frame_id="frame-a", document_id="doc-a")
    if "cssSelector" in locator:
        session = _ResolverSession([first], css_node_ids=[101, 102])
    else:
        second = SnapshotNode("u2", "doc-a", 102, "button", "Save", frame_id="frame-a", document_id="doc-a")
        session = _ResolverSession([first, second])
    tools = _resolver_tools(monkeypatch, session)
    with pytest.raises(ToolError, match="multiple"):
        asyncio.run(tools._tool_resolve_locator({"pageId":17, **locator}))


def test_resolver_rejects_missing_and_stale_frame_targets(monkeypatch):
    node = SnapshotNode("u1", "doc-a", 101, "button", "Save", frame_id="frame-a", document_id="doc-old")
    session = _ResolverSession([node], frame_loader="doc-a")
    tools = _resolver_tools(monkeypatch, session)
    with pytest.raises(ToolError, match="No element matched"):
        asyncio.run(tools._tool_resolve_locator({"pageId":17, "role":"button", "name":"Missing"}))
    with pytest.raises(ToolError, match="frame changed"):
        asyncio.run(tools._tool_resolve_locator({"pageId":17, "role":"button", "name":"Save"}))


def test_semantic_action_context_binds_fresh_target_and_expected_origin(monkeypatch):
    node = SnapshotNode("fresh-u1", "doc-a", 101, "button", "Save", frame_id="frame-a", document_id="doc-a")
    session = SimpleNamespace(dialog=None, tab_id=4, main_frame_id="frame-a", current_url="https://example.test/",
        loader_id="doc-a", connection_epoch=0, same_document=0,
        frames={"frame-a":{"id":"frame-a", "loaderId":"doc-a", "url":"https://example.test/"}},
        nodes={node.uid:node}, inaccessible_frames=set(), navigation=0)
    tools = object.__new__(BrowserTools)
    async def page(_arguments, _name): return 17, session
    tools._page = page
    async def resolve(_session, locator, *, expected_origin=None):
        assert locator["role"] == "button" and locator["name"] == "Save"
        assert expected_origin == "https://example.test"
        return node, "https://example.test"
    tools._resolve_locator_node = resolve
    async def call_on(_session, actual_node, *_args):
        assert actual_node is node
        return {"attached":True, "tag":"button", "id":"save", "form_controls":[]}
    tools._call_on = call_on
    async def wait(*_args): return None
    tools._wait_actionable = wait
    async def refresh_session(): return None
    session.refresh_frames = refresh_session
    async def resolve_origins(_session): return None
    async def page_state(_session): return {"url":"https://example.test/", "document":"doc-a"}
    monkeypatch.setattr(browser_toolset, "resolve_frame_origins", resolve_origins)
    monkeypatch.setattr(browser_toolset, "read_page_state", page_state)
    arguments = {"pageOrigin":"https://example.test", "locator":{"role":"button", "name":"Save",
                  "origin":"https://example.test"}, "includeSnapshot":False}
    context = asyncio.run(tools._build_context("click", arguments, prepare_target=True))
    assert context["page_id"] == 17
    assert context["target"]["uid"] == "fresh-u1"
    assert context["target"]["backend_node_id"] == 101
    assert context["target"]["role"] == "button" and context["target"]["name"] == "Save"
    assert context["target"]["frame_id"] == "frame-a"
    assert context["parameters_hash"] == browser_toolset.canonical_hash(arguments)


def test_page_origin_selects_one_current_page_and_never_uses_selected_fallback():
    class Pages:
        def __init__(self, urls):
            self.tabs = [SimpleNamespace(tab_id=index + 1, url=url) for index, url in enumerate(urls)]
            self.resolve_ids = []
        async def list_tabs(self): return self.tabs
        def page_id_for(self, tab_id): return tab_id + 10
        async def resolve(self, page_id):
            self.resolve_ids.append(page_id)
            tab = self.tabs[page_id - 11]
            session = SimpleNamespace(dialog=None, current_url=tab.url, main_frame_id="frame-a",
                frames={"frame-a":{"url":tab.url}}, prepare=self._prepare, refresh_frames=self._prepare)
            return page_id, session
        async def _prepare(self): return None

    tools = object.__new__(BrowserTools)
    tools.pages = Pages(["https://example.test/private/path?secret=1", "https://other.test/"])
    page_id, _session = asyncio.run(tools._page({"pageOrigin":"https://example.test/"}, "click"))
    assert page_id == 11
    assert tools.pages.resolve_ids == [11]
    with pytest.raises(ToolError, match="does not match"):
        asyncio.run(tools._page({"pageId":12, "pageOrigin":"https://example.test"}, "click"))

    tools.pages = Pages(["https://example.test/a", "https://example.test/b"])
    with pytest.raises(ToolError, match="multiple open pages"):
        asyncio.run(tools._page({"pageOrigin":"https://example.test"}, "click"))
    page_id, _session = asyncio.run(tools._page({"pageId":12, "pageOrigin":"https://example.test"}, "click"))
    assert page_id == 12
    with pytest.raises(ToolError, match="No open page"):
        asyncio.run(tools._page({"pageOrigin":"https://missing.test"}, "click"))


def test_semantic_click_schema_requires_explicit_page_and_exclusive_target():
    import jsonschema
    from app.skills.browser_use.extension.tools_schema import TOOL_DEFINITIONS
    schema = next(tool["inputSchema"] for tool in TOOL_DEFINITIONS if tool["name"] == "click")
    jsonschema.validate({"locator":{"role":"button", "name":"Save", "origin":"https://example.test"},
                         "pageId":17, "pageOrigin":"https://example.test"}, schema)
    jsonschema.validate({"pageId":17, "uid":"fresh-uid"}, schema)
    visual = {"screenshot_id":"fresh-capture", "x":10, "y":20}
    jsonschema.validate({"pageId":17, "visual_target":visual}, schema)
    for invalid in (
        {"uid":"fresh-uid"},
        {"locator":{"role":"button", "name":"Save", "origin":"https://example.test"}},
        {"locator":{"role":"button", "name":"Save", "origin":"https://example.test"},
         "pageOrigin":"https://example.test"},
        {"uid":"fresh-uid", "locator":{"role":"button", "name":"Save", "origin":"https://example.test"},
         "pageId":17},
        {"pageId":17, "uid":"fresh-uid", "visual_target":visual},
    ):
        with pytest.raises(jsonschema.ValidationError):
            jsonschema.validate(invalid, schema)

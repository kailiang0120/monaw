"""Trace, compile and deterministic replay against disposable real Chrome."""
from __future__ import annotations

import asyncio
import base64
import json
from unittest.mock import patch
from urllib.parse import urlsplit
from urllib.request import urlopen

import websockets

from app.agent.database import Database
from app.agent.playbooks import (PlaybookStore, compile_trace_with_llm, get_successful_trace,
                                 record_tool_attempt, replay_in_turn)
from app.agent.tests.test_browser_real_chrome import isolated_chrome
from app.skills.browser_use.extension.session import ToolError
from app.skills.browser_use.extension.toolset import ActionPreflightError, BrowserTools


def _browser_websocket(page_websocket: str) -> str:
    port = urlsplit(page_websocket).port
    with urlopen(f"http://127.0.0.1:{port}/json/version", timeout=5) as response:
        return json.load(response)["webSocketDebuggerUrl"]


class _ChromeExtensionBridge:
    """Small CDP adapter with the same tab methods the extension relay exposes."""

    connected = True

    def __init__(self, socket):
        self.socket = socket
        self.pending = {}
        self.listeners = []
        self.counter = 0
        self.next_tab_id = 7
        self.tab_by_target = {}
        self.target_by_tab = {}
        self.session_by_tab = {}
        self.phantom_by_tab = {}
        self.reader = asyncio.create_task(self._read())

    def add_listener(self, callback):
        self.listeners.append(callback)

    async def _read(self):
        async for raw in self.socket:
            message = json.loads(raw)
            if "id" in message:
                future = self.pending.pop(message["id"], None)
                if future and not future.done():
                    future.set_result(message)
                continue
            method = message.get("method")
            params = message.get("params") or {}
            if method == "Target.attachedToTarget":
                target_id = (params.get("targetInfo") or {}).get("targetId")
                if target_id in self.tab_by_target:
                    self.session_by_tab[self.tab_by_target[target_id]] = params.get("sessionId")
            session_id = message.get("sessionId")
            if session_id:
                tab_id = next((tab for tab, sid in self.session_by_tab.items() if sid == session_id), None)
                if tab_id is not None:
                    for callback in list(self.listeners):
                        callback({"event":"cdp", "tabId":tab_id, "method":method, "params":params})

    async def _send(self, method, params=None, *, tab_id=None, timeout=30):
        self.counter += 1
        request_id = self.counter
        future = asyncio.get_running_loop().create_future()
        self.pending[request_id] = future
        message = {"id":request_id, "method":method, "params":params or {}}
        if tab_id is not None:
            session_id = self.session_by_tab.get(int(tab_id))
            if not session_id:
                raise ToolError("Isolated Chrome target is not attached.")
            message["sessionId"] = session_id
        await self.socket.send(json.dumps(message))
        response = await asyncio.wait_for(future, timeout)
        if "error" in response:
            raise ToolError(response["error"].get("message", "Chrome DevTools command failed."))
        return response.get("result") or {}

    async def _attach(self, target_id, *, phantom=False):
        tab_id = self.tab_by_target.get(target_id)
        if tab_id is None:
            self.next_tab_id += 1
            tab_id = self.next_tab_id
            self.tab_by_target[target_id] = tab_id
            self.target_by_tab[tab_id] = target_id
        self.phantom_by_tab[tab_id] = bool(phantom)
        if tab_id not in self.session_by_tab:
            result = await self._send("Target.attachToTarget", {"targetId":target_id, "flatten":True})
            self.session_by_tab[tab_id] = result["sessionId"]
        return tab_id

    async def request(self, method, params=None, *, timeout=30):
        params = params or {}
        if method == "tabs.list":
            targets = await self._send("Target.getTargets")
            rows = []
            for target in targets.get("targetInfos") or []:
                if target.get("type") != "page":
                    continue
                target_id = str(target.get("targetId") or "")
                tab_id = await self._attach(target_id, phantom=self.phantom_by_tab.get(self.tab_by_target.get(target_id), False))
                rows.append({"id":tab_id, "url":str(target.get("url") or ""),
                    "title":str(target.get("title") or ""), "active":False, "focusedWindow":False,
                    "phantom":self.phantom_by_tab.get(tab_id, False)})
            return rows
        if method == "tabs.create":
            target = await self._send("Target.createTarget", {
                "url":"about:blank", "newWindow":bool(params.get("phantom")),
            })
            tab_id = await self._attach(str(target["targetId"]), phantom=bool(params.get("phantom")))
            return {"id":tab_id, "url":"about:blank", "title":"", "active":bool(params.get("active")),
                    "focusedWindow":False, "phantom":bool(params.get("phantom"))}
        if method == "tabs.close":
            tab_id = int(params["tabId"])
            result = await self._send("Target.closeTarget", {"targetId":self.target_by_tab[tab_id]})
            return bool(result.get("success"))
        if method == "tabs.activate":
            await self._send("Page.bringToFront", {}, tab_id=int(params["tabId"]))
            return True
        if method == "cdp":
            return await self._send(params["method"], params.get("params") or {}, tab_id=int(params["tabId"]), timeout=timeout)
        raise AssertionError(method)

    async def evaluate(self, tab_id: int, expression: str):
        result = await self._send("Runtime.evaluate", {"expression":expression, "returnByValue":True}, tab_id=tab_id)
        return (result.get("result") or {}).get("value")


def _serialized_tool_result(output) -> str:
    structured = dict(output.structured_content)
    if output.action_outcome is not None:
        structured["action_outcome"] = output.action_outcome
    return json.dumps({"structured_content":structured, "is_error":output.is_error,
                       "content":[{"type":"text", "text":line} for line in output.lines]}, ensure_ascii=False)


async def _record_compile_replay(page_websocket, fixture_url, tmp_path):
    browser_ws = _browser_websocket(page_websocket)
    async with websockets.connect(browser_ws, origin="http://localhost") as socket:
        bridge = _ChromeExtensionBridge(socket)
        tools = BrowserTools(bridge)
        intent = "Open the fixture, fill the note, and save it"
        run_id = "real-chrome-playbook-" + str(id(bridge))

        # Explore once through the actual browser tools and record their real outputs.
        open_args = {"url":fixture_url, "phantom":True, "includeSnapshot":False}
        opened = await tools.call("new_page", open_args)
        page_id = opened.structured_content["page_id"]
        origin = opened.structured_content["page_origin"]
        assert origin == f"{urlsplit(fixture_url).scheme}://{urlsplit(fixture_url).netloc}"
        assert opened.structured_content["page_id"] == page_id
        record_tool_attempt(run_id, intent, "mcp__chrome-devtools__new_page", open_args,
                            _serialized_tool_result(opened), "ok")

        fill_args = {"pageId":page_id, "pageOrigin":origin,
            "locator":{"cssSelector":"#email", "origin":origin},
            "value":"playbook-note", "includeSnapshot":False}
        filled = await tools.call("fill", fill_args)
        assert filled.action_outcome["status"] == "verified"
        assert filled.structured_content["target_locators"][0]["css_selector"] == "#email"
        record_tool_attempt(run_id, intent, "mcp__chrome-devtools__fill", fill_args,
                            _serialized_tool_result(filled), "ok")

        click_args = {"pageId":page_id, "pageOrigin":origin,
            "locator":{"role":"button", "name":"Save draft", "origin":origin},
            "includeSnapshot":False}
        clicked = await tools.call("click", click_args)
        assert clicked.action_outcome["action_executed"] is True
        assert clicked.structured_content["target_locators"][0]["name"] == "Save draft"
        record_tool_attempt(run_id, intent, "mcp__chrome-devtools__click", click_args,
                            _serialized_tool_result(clicked), "ok")

        trace = get_successful_trace(run_id)
        assert trace and trace["compile_blocker"] == "" and len(trace["steps"]) == 3
        assert all("pageId" not in step["args_template"] and "uid" not in step["args_template"]
                   for step in trace["steps"])

        class TestCompiler:
            calls = 0
            async def chat(self, **kwargs):
                self.calls += 1
                request = json.loads(kwargs["messages"][0]["content"])
                return json.dumps({"name":"Real Chrome save", "trigger_intent":intent,
                    "parameters_schema":{"type":"object", "properties":{}}, "steps":request["steps"]})

        compiler = TestCompiler()
        compiled = await compile_trace_with_llm(trace, compiler, name="Real Chrome save", trigger_intent=intent)
        assert len(compiled["steps"]) == 3

        database = Database(tmp_path / "real-chrome-playbook.sqlite")
        database.init_db()
        store = PlaybookStore(database)
        saved = store.save(compiled)
        book = store.get(saved["id"])
        assert book and len(book["steps"]) == 3

        # Replay goes through the playbook sequencer and the same exact browser
        # authorization context, but no LLM client is available to the runner.
        tools.require_authorization = True
        class BrowserToolRunner:
            lifecycle = type("Lifecycle", (), {"review_requested":False})()
            async def replay_playbook_steps(self, calls):
                call = calls[0]
                full_name = call["name"]
                short_name = full_name.removeprefix("mcp__chrome-devtools__")
                args = call["arguments"]
                context_result = await tools.call("__monaw_action_context", {
                    "tool_name":short_name, "arguments":args,
                })
                binding = context_result.structured_content["browser_action_context"]
                result = await tools.call(short_name, {**args, "__monaw_authorization":binding})
                payload = _serialized_tool_result(result)
                if short_name == "take_screenshot" and result.images:
                    image_path = tmp_path / "repair-real-chrome.png"
                    image_path.write_bytes(base64.b64decode(result.images[0]["data"]))
                    data = json.loads(payload)
                    data["images"] = [{"path": str(image_path), "mime_type": result.images[0]["mimeType"]}]
                    payload = json.dumps(data)
                return [{"status":"complete", "output":payload}]

        runner = BrowserToolRunner()
        replay = await replay_in_turn(book, {}, runner)
        assert replay["status"] == "ok", replay
        assert len(replay["results"]) == 3
        assert compiler.calls == 1, "replay must not invoke the compiler/LLM again"
        replay_open = json.loads(replay["results"][0]["output"])["structured_content"]
        replay_page_id = replay_open["page_id"]
        assert replay_page_id != page_id
        session = tools.pages.sessions[tools.pages.tab_for_page(replay_page_id)]
        assert session.phantom is True
        tab_id = tools.pages.tab_for_page(replay_page_id)
        assert await bridge.evaluate(tab_id, "document.querySelector('#email').value") == "playbook-note"
        assert await bridge.evaluate(tab_id, "window.sent") == 1

        # Change the fixture's selector on the next fresh page and exercise the
        # bounded repair against Chrome's actual current DOM and resolver.
        class RepairModel:
            calls = 0
            _supports_vision = True
            async def chat(self, **kwargs):
                self.calls += 1
                assert "fresh_page_snapshot" in kwargs["messages"][0]["content"]
                assert kwargs["messages"][0]["images"][0]["path"] == str(tmp_path / "repair-real-chrome.png")
                return json.dumps({"locator":{"cssSelector":"#email-v2", "origin":origin}})

        class ChangedBrowserRunner(BrowserToolRunner):
            llm_client = RepairModel()
            async def replay_playbook_steps(self, calls):
                call = calls[0]
                try:
                    response = await super().replay_playbook_steps(calls)
                except ActionPreflightError as exc:
                    return [{"status":"complete", "output":json.dumps({"is_error":True,
                        "structured_content":{"action_preflight_failure":{
                            "reason_code":exc.reason_code, "action_executed":False}}})}]
                if call["name"].endswith("new_page"):
                    created = json.loads(response[0]["output"])["structured_content"]["page_id"]
                    target = tools.pages.tab_for_page(created)
                    await bridge.evaluate(target, "document.querySelector('#email').id='email-v2'; document.querySelector('#email-v2').setAttribute('aria-label','New email field')")
                return response

        changed = ChangedBrowserRunner()
        with patch("app.agent.database.get_db", return_value=database), patch(
                "app.agent.tool_observations.configured_screenshots_dir", return_value=tmp_path):
            repaired = await replay_in_turn(book, {}, changed)
        assert repaired["status"] == "ok", repaired
        assert changed.llm_client.calls == 1
        assert repaired["healed_steps"] == [{"step":1, "version":2}]
        updated = store.get(book["id"])
        assert updated["steps"][1]["args_template"]["locator"]["cssSelector"] == "#email-v2"

        # A missing assertion selector can use a pre-authorized alternative
        # without repeating the save action that produced the success message.
        assertion_book = dict(compiled)
        assertion_book["steps"] = [dict(step) for step in compiled["steps"]]
        assertion_book["steps"][-1]["assertions"] = [{
            "type":"element_exists", "locator":{"origin":origin, "cssSelector":"#old-success"},
            "secondary_locator":{"origin":origin, "cssSelector":"#success"},
        }]
        assertion_book = store.save(assertion_book)
        class AssertionRunner(BrowserToolRunner):
            def __init__(self):
                self.names = []
            async def replay_playbook_steps(self, calls):
                self.names.append(calls[0]["name"])
                try:
                    return await super().replay_playbook_steps(calls)
                except ToolError as exc:
                    # The extension's MCP server serializes this same ToolError.
                    return [{"status":"complete", "output":json.dumps({"is_error":True,
                        "content":[{"type":"text", "text":str(exc)}]})}]
        assertion_runner = AssertionRunner()
        with patch("app.agent.database.get_db", return_value=database):
            assertion_replay = await replay_in_turn(assertion_book, {}, assertion_runner)
        assert assertion_replay["status"] == "ok", assertion_replay
        assert assertion_runner.names.count("mcp__chrome-devtools__click") == 1
        assert assertion_runner.names.count("mcp__chrome-devtools__resolve_locator") == 2
        created = json.loads(assertion_replay["results"][0]["output"])["structured_content"]["page_id"]
        assert await bridge.evaluate(tools.pages.tab_for_page(created), "window.sent") == 1
        assert store.get(assertion_book["id"])["steps"][-1]["assertions"][0]["locator"]["cssSelector"] == "#success"

        # The real page changes its URL after one save. A user-authorized
        # alternate may update the assertion, but must never repeat the click.
        url_book = dict(compiled)
        url_book["steps"] = [dict(step) for step in compiled["steps"]]
        url_book["steps"][-1]["assertions"] = [{"type":"url_contains", "origin":origin,
                                                  "value":"/old-done", "secondary_value":"/done"}]
        url_book = store.save(url_book)
        url_runner = AssertionRunner()
        with patch("app.agent.database.get_db", return_value=database):
            url_replay = await replay_in_turn(url_book, {}, url_runner)
        assert url_replay["status"] == "ok", url_replay
        assert url_runner.names.count("mcp__chrome-devtools__click") == 1
        created = json.loads(url_replay["results"][0]["output"])["structured_content"]["page_id"]
        assert await bridge.evaluate(tools.pages.tab_for_page(created), "window.sent") == 1
        assert store.get(url_book["id"])["steps"][-1]["assertions"][0]["value"] == "/done"

        # The model may repair an assertion only when a freshly resolved CSS
        # target has the exact role/name already supplied by the author.
        semantic_book = dict(compiled)
        semantic_book["steps"] = [dict(step) for step in compiled["steps"]]
        semantic_book["steps"][-1]["assertions"] = [{
            "type":"element_exists", "locator":{"origin":origin, "cssSelector":"#old-success"},
            "secondary_locator":{"origin":origin, "role":"status", "name":"Export complete"},
        }]
        semantic_book = store.save(semantic_book)
        class AssertionModel:
            calls = 0
            _supports_vision = True
            async def chat(self, **kwargs):
                self.calls += 1
                request = json.loads(kwargs["messages"][0]["content"])
                assert request["required_role"] == "status" and request["required_name"] == "Export complete"
                assert kwargs["messages"][0]["images"][0]["path"] == str(tmp_path / "repair-real-chrome.png")
                return json.dumps({"cssSelector":"#new-success"})
        class SemanticAssertionRunner(AssertionRunner):
            def __init__(self):
                super().__init__()
                self.llm_client = AssertionModel()
                self.page_id = None
            async def replay_playbook_steps(self, calls):
                result = await super().replay_playbook_steps(calls)
                name = calls[0]["name"]
                if name.endswith("new_page"):
                    self.page_id = json.loads(result[0]["output"])["structured_content"]["page_id"]
                elif name.endswith("click"):
                    tab = tools.pages.tab_for_page(self.page_id)
                    await bridge.evaluate(tab, """(() => {
                        for (const id of ['new-success', 'duplicate-success']) {
                            const el = document.createElement('div'); el.id = id;
                            el.setAttribute('role', 'status'); el.setAttribute('aria-label', 'Export complete');
                            document.body.appendChild(el);
                        }
                    })()""")
                return result
        semantic_runner = SemanticAssertionRunner()
        with patch("app.agent.database.get_db", return_value=database), patch(
                "app.agent.tool_observations.configured_screenshots_dir", return_value=tmp_path):
            semantic_replay = await replay_in_turn(semantic_book, {}, semantic_runner)
        assert semantic_replay["status"] == "ok", semantic_replay
        assert semantic_runner.llm_client.calls == 1
        assert semantic_runner.names.count("mcp__chrome-devtools__click") == 1
        assert await bridge.evaluate(tools.pages.tab_for_page(semantic_runner.page_id), "window.sent") == 1
        stored_assertion = store.get(semantic_book["id"])["steps"][-1]["assertions"][0]
        assert stored_assertion["locator"]["cssSelector"] == "#new-success"
        assert stored_assertion["secondary_locator"]["name"] == "Export complete"

        # Step-output dataflow against real Chrome: read the current page origin
        # via get_page_info and bind it into the fill step and url_contains assertion.
        dataflow_book = store.save({
            "name": "Real Chrome dataflow",
            "trigger_intent": "real chrome dataflow",
            "steps": [
                {"step_id": "open", "tool": "mcp__chrome-devtools__new_page",
                 "args_template": {"url": fixture_url, "phantom": True, "includeSnapshot": False}},
                {"step_id": "info", "tool": "mcp__chrome-devtools__get_page_info", "args_template": {},
                 "outputs": {"page_origin": {"from": "json_path", "path": ["origin"], "max_length": 120}}},
                {"step_id": "fill_note", "tool": "mcp__chrome-devtools__fill",
                 "args_template": {"pageOrigin": origin, "locator": {"cssSelector": "#email", "origin": origin},
                                   "value": "from-{{steps.info.page_origin}}", "includeSnapshot": False}},
                {"step_id": "save_note", "tool": "mcp__chrome-devtools__click",
                 "args_template": {"pageOrigin": origin, "locator": {"role": "button", "name": "Save draft", "origin": origin},
                                   "includeSnapshot": False},
                 "assertions": [{"type": "url_contains", "origin": origin, "value": "/done"}]},
            ],
        })
        dataflow_runner = AssertionRunner()
        dataflow_replay = await replay_in_turn(dataflow_book, {}, dataflow_runner)
        assert dataflow_replay["status"] == "ok", dataflow_replay
        dataflow_page = json.loads(dataflow_replay["results"][0]["output"])["structured_content"]["page_id"]
        assert await bridge.evaluate(tools.pages.tab_for_page(dataflow_page), "document.querySelector('#email').value") == f"from-{origin}"
        database.close()
        bridge.reader.cancel()
        await asyncio.gather(bridge.reader, return_exceptions=True)


def test_real_chrome_trace_replay_and_locator_repair(tmp_path):
    with isolated_chrome(tmp_path) as (page_websocket, fixture_url):
        asyncio.run(_record_compile_replay(page_websocket, fixture_url, tmp_path))

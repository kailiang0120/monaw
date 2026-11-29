"""Opt-in contract against the actual extension and an isolated Chromium profile."""
from __future__ import annotations

import asyncio
import json
import os
from pathlib import Path
import secrets
import shutil
import subprocess
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import pytest

from app.skills.browser_use.extension.bridge import ExtensionBridge
from app.skills.browser_use.extension.toolset import BrowserTools


class FixturePage(BaseHTTPRequestHandler):
    def do_GET(self):
        body = (b'<!doctype html><title>Foreground editor</title><input id="editor" aria-label="Editor">'
                if self.path == "/editor" else
                b'''<!doctype html><title>Extension fixture</title><body style="height:5000px">
            <button onclick="window.sent=(window.sent||0)+1;history.pushState({},'', '/done')">Save draft</button></body>''')
        self.send_response(200)
        self.send_header("Content-Type", "text/html")
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, *_args):
        pass


@pytest.mark.skipif(os.environ.get("MONAW_TEST_REAL_EXTENSION") != "1", reason="Opt in to the isolated extension acceptance test")
def test_real_extension_phantom_actions_use_an_isolated_profile(tmp_path):
    executable = Path(os.environ.get("MONAW_TEST_EXTENSION_CHROMIUM", ""))
    if not executable.is_file():
        pytest.fail("MONAW_TEST_EXTENSION_CHROMIUM must point to a Chromium test executable that supports --load-extension")
    source = Path(__file__).resolve().parents[4] / "browser-extension"
    extension = tmp_path / "extension"
    shutil.copytree(source, extension, ignore=shutil.ignore_patterns("pairing.json", "*.test.*"))
    page_server = ThreadingHTTPServer(("127.0.0.1", 0), FixturePage)
    thread = threading.Thread(target=page_server.serve_forever, daemon=True)
    thread.start()
    log_path = tmp_path / "browser.log"

    async def exercise():
        token = secrets.token_urlsafe(32)
        bridge = ExtensionBridge(0, token_provider=lambda: token)
        await bridge.start()
        port = bridge._server.sockets[0].getsockname()[1]
        (extension / "pairing.json").write_text(json.dumps({"port": port, "token": token}), encoding="utf-8")
        with log_path.open("wb") as log:
            process = subprocess.Popen([
                str(executable), "--headless=new", "--no-first-run", "--no-default-browser-check",
                "--disable-background-networking", f"--user-data-dir={tmp_path / 'profile'}",
                f"--disable-extensions-except={extension}", f"--load-extension={extension}", "about:blank",
            ], stdout=subprocess.DEVNULL, stderr=log)
            typing_task = None
            try:
                assert await bridge.wait_connected(30), "The isolated extension did not connect to its local bridge"
                tools = BrowserTools(bridge)
                before = await bridge.request("tabs.list")
                focused_before = [tab["windowId"] for tab in before if tab["focusedWindow"]]
                assert len(focused_before) == 1, "The isolated browser must have one focused control window"
                url = f"http://127.0.0.1:{page_server.server_port}/"
                foreground_tab = next(tab["id"] for tab in before if tab["focusedWindow"] and tab["active"])
                await bridge.request("cdp", {"tabId": foreground_tab, "method": "Page.navigate", "params": {"url": url + "editor"}})
                for _ in range(100):
                    editor = await bridge.request("cdp", {"tabId": foreground_tab, "method": "Runtime.evaluate", "params": {
                        "expression": "!!document.querySelector('#editor')", "returnByValue": True}})
                    if editor.get("result", {}).get("value") is True:
                        break
                    await asyncio.sleep(.05)
                else:
                    pytest.fail("The isolated foreground editor did not load")
                await bridge.request("cdp", {"tabId": foreground_tab, "method": "Runtime.evaluate", "params": {
                    "expression": "document.querySelector('#editor').focus()", "returnByValue": True}})
                opened = await tools.call("new_page", {"url": url, "phantom": True, "includeSnapshot": False})
                page_id = opened.structured_content["page_id"]
                origin = opened.structured_content["page_origin"]
                tabs = await bridge.request("tabs.list")
                phantom = next(tab for tab in tabs if tab["id"] == tools.pages.tab_for_page(page_id))
                assert phantom["phantom"] is True
                assert [tab["windowId"] for tab in tabs if tab["focusedWindow"] and not tab["phantom"]] == focused_before
                assert phantom["focusedWindow"] is False
                stop_typing = asyncio.Event()
                typing_started = asyncio.Event()
                typing_count = [0]
                async def type_in_foreground():
                    while not stop_typing.is_set():
                        await bridge.request("cdp", {"tabId": foreground_tab, "method": "Input.insertText", "params": {"text": "x"}})
                        typing_count[0] += 1
                        typing_started.set()
                        await asyncio.sleep(.05)
                    return typing_count[0]
                typing_task = asyncio.create_task(type_in_foreground())
                await typing_started.wait()
                count_before_background = typing_count[0]
                tools.require_authorization = True
                args = {"pageId": page_id, "pageOrigin": origin, "locator": {"origin": origin, "role": "button", "name": "Save draft"}, "includeSnapshot": False}
                context = (await tools.call("__monaw_action_context", {"tool_name": "click", "arguments": args})).structured_content["browser_action_context"]
                clicked = await tools.call("click", {**args, "__monaw_authorization": {**context, "action_id": "extension-click"}})
                assert clicked.action_outcome["action_executed"] is True
                tab_id = tools.pages.tab_for_page(page_id)
                observed = await bridge.request("cdp", {"tabId": tab_id, "method": "Runtime.evaluate", "params": {
                    "expression": "window.sent", "returnByValue": True}})
                assert observed["result"]["value"] == 1
                scroll_args = {"pageId": page_id, "deltaY": 600, "includeSnapshot": False}
                scroll_context = (await tools.call("__monaw_action_context", {"tool_name": "scroll", "arguments": scroll_args})).structured_content["browser_action_context"]
                scrolled = await tools.call("scroll", {**scroll_args, "__monaw_authorization": {**scroll_context, "action_id": "extension-scroll"}})
                assert scrolled.action_outcome["action_executed"] is True
                for _ in range(20):
                    observed_scroll = await bridge.request("cdp", {"tabId": tab_id, "method": "Runtime.evaluate", "params": {
                        "expression": "window.scrollY", "returnByValue": True}})
                    if observed_scroll["result"]["value"] > 0:
                        break
                    await asyncio.sleep(.05)
                assert observed_scroll["result"]["value"] > 0
                frame_args = {"pageId": page_id}
                frame_context = (await tools.call("__monaw_action_context", {"tool_name": "capture_live_frame", "arguments": frame_args})).structured_content["browser_action_context"]
                frame = await tools.call("capture_live_frame", {**frame_args, "__monaw_authorization": {**frame_context, "action_id": "extension-frame"}})
                assert len(frame.structured_content["image_base64"]) > 100
                stop_typing.set()
                count = await typing_task
                assert count > count_before_background, "Foreground input did not progress during background work"
                typed = await bridge.request("cdp", {"tabId": foreground_tab, "method": "Runtime.evaluate", "params": {
                    "expression": "document.querySelector('#editor').value", "returnByValue": True}})
                assert typed["result"]["value"] == "x" * count
                after = await bridge.request("tabs.list")
                assert [tab["windowId"] for tab in after if tab["focusedWindow"] and not tab["phantom"]] == focused_before
            finally:
                if typing_task is not None and not typing_task.done():
                    typing_task.cancel()
                    await asyncio.gather(typing_task, return_exceptions=True)
                process.terminate()
                try:
                    process.wait(timeout=10)
                except subprocess.TimeoutExpired:
                    process.kill()
                    process.wait(timeout=5)
                await bridge.close()
    try:
        asyncio.run(exercise())
    finally:
        page_server.shutdown()
        page_server.server_close()
        thread.join(timeout=3)

"""Capture a disposable extension run with concurrent synthetic foreground typing.

Run from the repository root after installing frontend dependencies and a
Playwright Chromium browser: uv run --project backend python scripts/capture-phantom-demo.py
The browser is headless and isolated; no real user desktop or profile is read.
"""
from __future__ import annotations

import asyncio
import base64
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from io import BytesIO
import json
import os
from pathlib import Path
import secrets
import shutil
import subprocess
import sys
import tempfile
import threading

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "backend"))

from PIL import Image
from app.skills.browser_use.extension.bridge import ExtensionBridge
from app.skills.browser_use.extension.toolset import BrowserTools

EDITOR = b'''<!doctype html><meta charset=utf-8><title>Isolated editor</title>
<style>*{box-sizing:border-box}body{margin:0;padding:24px;background:#171f2b;color:#c5e5d5;font:18px Segoe UI}
header{color:#9db1c1;font-size:16px;margin-bottom:20px}textarea{width:100%;height:calc(100vh - 110px);border:0;outline:0;
background:transparent;color:#c5e5d5;resize:none;font:18px/1.8 Consolas,monospace}</style>
<header>report.js &nbsp; &bull; &nbsp; Synthetic typing in isolated Chromium</header><textarea id=editor></textarea>'''
PAGE = b'''<!doctype html><meta charset=utf-8><title>Phantom demo</title>
<style>*{box-sizing:border-box}body{margin:0;background:#10141c;color:#eef4f2;font:20px Segoe UI,sans-serif}
main{margin:4vh auto;width:90%;max-width:660px;background:#1b2330;border:1px solid #344052;border-radius:18px;padding:24px}
small{color:#78ddb0;letter-spacing:2px}h1{margin:8px 0 0;font-size:32px}p{color:#adbdc7;margin:6px 0}
label{display:block;margin:18px 0 6px}input{width:100%;background:#101720;border:1px solid #526575;
border-radius:8px;color:white;padding:10px;font:20px Segoe UI}button{margin-top:14px;background:#77deb0;
border:0;border-radius:8px;padding:10px 18px;font:600 18px Segoe UI;color:#0c2820}#status{display:inline;margin-left:16px;color:#90efbe}
</style><main><small>ISOLATED LOCAL DEMO</small><h1>Prepare a report</h1>
<p>Monaw controls this Chrome page in a Phantom window.</p><label for=report>Report name</label>
<input id=report aria-label="Report name"><button id=prepare onclick="document.querySelector('#status').textContent='Report ready: '+document.querySelector('#report').value">Prepare report</button>
<p id=status role=status></p></main>'''


class DemoPage(BaseHTTPRequestHandler):
    def do_GET(self):
        self.send_response(200)
        self.send_header("Content-Type", "text/html; charset=utf-8")
        self.end_headers()
        self.wfile.write(EDITOR if self.path == "/editor" else PAGE)

    def log_message(self, *_args):
        pass


class DemoServer(ThreadingHTTPServer):
    def handle_error(self, request, client_address):
        if isinstance(sys.exception(), ConnectionResetError):
            return
        super().handle_error(request, client_address)


async def capture(directory: Path, executable: str, url: str) -> int:
    extension = directory / "extension"
    shutil.copytree(ROOT / "browser-extension", extension, ignore=shutil.ignore_patterns("pairing.json", "*.test.*"))
    token = secrets.token_urlsafe(32)
    bridge = ExtensionBridge(0, token_provider=lambda: token)
    await bridge.start()
    port = bridge._server.sockets[0].getsockname()[1]
    (extension / "pairing.json").write_text(json.dumps({"port": port, "token": token}), encoding="utf-8")
    process = subprocess.Popen([executable, "--headless=new", "--no-first-run", "--no-default-browser-check",
        "--disable-background-networking", f"--user-data-dir={directory / 'profile'}",
        f"--disable-extensions-except={extension}", f"--load-extension={extension}", "about:blank"],
        stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    typing_task = None
    try:
        if not await bridge.wait_connected(30):
            raise RuntimeError("The isolated extension did not connect to its local bridge")
        tabs = await bridge.request("tabs.list")
        focused = next(tab for tab in tabs if tab["focusedWindow"] and tab["active"])
        foreground = focused["id"]
        focused_window = focused["windowId"]
        async def cdp(tab, method, params):
            return await bridge.request("cdp", {"tabId": tab, "method": method, "params": params})
        await cdp(foreground, "Page.navigate", {"url": url + "editor"})
        for _ in range(100):
            result = await cdp(foreground, "Runtime.evaluate", {"expression": "!!document.querySelector('#editor')", "returnByValue": True})
            if result.get("result", {}).get("value") is True:
                break
            await asyncio.sleep(.05)
        else:
            raise RuntimeError("The isolated editor did not load")
        await cdp(foreground, "Runtime.evaluate", {"expression": "document.querySelector('#editor').focus()", "returnByValue": True})
        browser = BrowserTools(bridge)
        opened = await browser.call("new_page", {"url": url, "phantom": True, "includeSnapshot": False})
        page_id, origin = opened.structured_content["page_id"], opened.structured_content["page_origin"]
        after_open = await bridge.request("tabs.list")
        if not any(tab["windowId"] == focused_window and tab["focusedWindow"] for tab in after_open):
            raise RuntimeError("The isolated foreground browser window did not retain focus")
        browser.require_authorization = True

        async def call(name, args):
            context = (await browser.call("__monaw_action_context", {"tool_name": name, "arguments": args})).structured_content["browser_action_context"]
            return await browser.call(name, {**args, "__monaw_authorization": {**context, "action_id": secrets.token_hex(12)}})

        async def pair(index):
            editor = await cdp(foreground, "Page.captureScreenshot", {"format": "png"})
            frame = await call("capture_live_frame", {"pageId": page_id})
            (directory / f"editor-{index}.png").write_bytes(base64.b64decode(editor["data"]))
            data = base64.b64decode(frame.structured_content["image_base64"])
            with Image.open(BytesIO(data)) as image:
                image.save(directory / f"browser-{index}.png")

        await pair(0)
        started = asyncio.Event()
        typing_count = [0]
        text = "// Working on the weekly report\nconst summary = collectData();\nrenderReport(summary);\n"
        async def type_text():
            for character in text:
                await cdp(foreground, "Input.insertText", {"text": character})
                typing_count[0] += 1
                started.set()
                await asyncio.sleep(.035)
        typing_task = asyncio.create_task(type_text())
        await started.wait()
        initial_count = typing_count[0]
        await call("fill", {"pageId": page_id, "pageOrigin": origin,
            "locator": {"cssSelector": "#report", "origin": origin}, "value": "Weekly report", "includeSnapshot": False})
        await pair(1)
        await call("click", {"pageId": page_id, "pageOrigin": origin,
            "locator": {"cssSelector": "#prepare", "origin": origin}, "includeSnapshot": False})
        if typing_count[0] <= initial_count:
            raise RuntimeError("Foreground input did not progress during the Phantom workflow")
        await typing_task
        result = await cdp(foreground, "Runtime.evaluate", {"expression": "document.querySelector('#editor').value", "returnByValue": True})
        if result.get("result", {}).get("value") != text:
            raise RuntimeError("The isolated foreground editor did not retain the complete synthetic input")
        after_actions = await bridge.request("tabs.list")
        if not any(tab["windowId"] == focused_window and tab["focusedWindow"] for tab in after_actions):
            raise RuntimeError("The Phantom actions changed the isolated focused browser window")
        await pair(2)
        return 3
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


def main() -> None:
    executable = os.environ.get("MONAW_DEMO_CHROMIUM") or subprocess.check_output(
        ["node", "-e", "console.log(require('@playwright/test').chromium.executablePath())"],
        cwd=ROOT / "frontend", text=True).strip()
    if not Path(executable).is_file():
        raise RuntimeError("Install the Playwright Chromium browser or set MONAW_DEMO_CHROMIUM to a Chromium for Testing executable")
    server = DemoServer(("127.0.0.1", 0), DemoPage)
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    try:
        with tempfile.TemporaryDirectory(prefix="monaw-phantom-demo-") as directory:
            count = asyncio.run(capture(Path(directory), executable, f"http://127.0.0.1:{server.server_port}/"))
            env = {**os.environ, "MONAW_TEST_CHROME": executable}
            subprocess.run(["node", str(ROOT / "scripts" / "render-phantom-demo.mjs"), directory],
                           cwd=ROOT / "frontend", env=env, check=True, timeout=120)
            scenes = []
            for index in range(count):
                with Image.open(Path(directory) / f"scene-{index}.png") as image:
                    scenes.append(image.convert("RGB"))
        output = ROOT / "docs" / "assets" / "phantom-demo.gif"
        scenes[0].save(output, save_all=True, append_images=scenes[1:], duration=[1200, 1300, 2200], loop=0, optimize=True)
        print(f"Rendered {count} concurrent isolated extension and synthetic editor frames: {output}")
    finally:
        server.shutdown()
        server.server_close()
        thread.join(timeout=3)


if __name__ == "__main__":
    main()

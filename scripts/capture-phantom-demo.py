"""Record an isolated real-Chrome Phantom workflow for the README.

Run from the repository root: uv run --project backend python scripts/capture-phantom-demo.py
No existing Chrome profile, account, desktop, or private page is captured.
"""
from __future__ import annotations

import asyncio
import base64
from http.server import BaseHTTPRequestHandler
from io import BytesIO
from pathlib import Path
import sys
import tempfile

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "backend"))

import websockets
from PIL import Image

from app.agent.tests.test_browser_playbook_real_chrome import _browser_websocket, _ChromeExtensionBridge
from app.agent.tests.test_browser_real_chrome import isolated_chrome
from app.skills.browser_use.extension.toolset import BrowserTools


PAGE = b"""<!doctype html><meta charset=utf-8><title>Phantom demo</title>
<style>
*{box-sizing:border-box}body{margin:0;background:#10141c;color:#eef4f2;font:20px Segoe UI,sans-serif}
main{margin:60px auto;width:620px;background:#1b2330;border:1px solid #344052;border-radius:18px;padding:34px}
small{color:#78ddb0;letter-spacing:2px}h1{margin:12px 0 8px;font-size:32px}p{color:#adbdc7}
label{display:block;margin:32px 0 9px}input{width:100%;background:#101720;border:1px solid #526575;
border-radius:8px;color:white;padding:14px;font:20px Segoe UI}button{margin-top:22px;background:#77deb0;
border:0;border-radius:8px;padding:13px 20px;font:600 18px Segoe UI;color:#0c2820}#status{min-height:28px;color:#90efbe}
</style><main><small>ISOLATED LOCAL DEMO</small><h1>Prepare a report</h1>
<p>Monaw controls this Chrome page in a Phantom window.</p>
<label for=report>Report name</label><input id=report aria-label="Report name">
<button id=prepare onclick="document.querySelector('#status').textContent='Report ready: '+document.querySelector('#report').value">Prepare report</button>
<p id=status role=status></p></main>"""


class DemoPage(BaseHTTPRequestHandler):
    def do_GET(self):
        self.send_response(200)
        self.send_header("Content-Type", "text/html; charset=utf-8")
        self.end_headers()
        self.wfile.write(PAGE)

    def log_message(self, *_args):
        pass


async def capture(page_websocket: str, fixture_url: str) -> list[Image.Image]:
    async with websockets.connect(_browser_websocket(page_websocket), origin="http://localhost") as socket:
        bridge = _ChromeExtensionBridge(socket)
        try:
            browser = BrowserTools(bridge)
            opened = await browser.call("new_page", {"url": fixture_url, "phantom": True, "includeSnapshot": False})
            page_id = opened.structured_content["page_id"]
            origin = opened.structured_content["page_origin"]

            async def frame() -> Image.Image:
                result = await browser.call("capture_live_frame", {"pageId": page_id})
                data = base64.b64decode(result.structured_content["image_base64"])
                return Image.open(BytesIO(data)).convert("RGB")

            frames = [await frame()]
            await browser.call("fill", {"pageId": page_id, "pageOrigin": origin,
                "locator": {"cssSelector": "#report", "origin": origin}, "value": "Weekly report", "includeSnapshot": False})
            frames.append(await frame())
            await browser.call("click", {"pageId": page_id, "pageOrigin": origin,
                "locator": {"cssSelector": "#prepare", "origin": origin}, "includeSnapshot": False})
            frames.append(await frame())
            return frames
        finally:
            bridge.reader.cancel()
            await asyncio.gather(bridge.reader, return_exceptions=True)


def main() -> None:
    with tempfile.TemporaryDirectory(prefix="monaw-phantom-demo-") as directory:
        with isolated_chrome(Path(directory), DemoPage) as (socket, url):
            frames = asyncio.run(capture(socket, url))
    output = ROOT / "docs" / "assets" / "phantom-demo.gif"
    frames[0].save(output, save_all=True, append_images=frames[1:], duration=[1200, 1300, 2200], loop=0, optimize=True)
    print(f"Recorded {len(frames)} real Chrome frames to {output}")


if __name__ == "__main__":
    main()

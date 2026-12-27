"""Pictures of a finished local file, so the model can look at what it made.

A web page is shown by a separate, hidden Chrome or Edge with an empty profile.
It gets the page from a loopback server that only serves files the agent may
read, and it has no other network access, so a page cannot send anything away
or show a file that Monaw would refuse to read.
"""

from __future__ import annotations

import asyncio
import base64
import http.server
import io
import json
import logging
import mimetypes
import os
import shutil
import subprocess
import tempfile
import threading
import time
from datetime import datetime, timezone
from pathlib import Path
from urllib.parse import quote, unquote, urlsplit

import psutil
from PIL import Image, ImageOps

from app.agent.controller_policy import ActionType, resolve_permission
from app.agent.image_budget import WINDOW_PIXELS, shrink, size_facts
from app.agent.output_workspace import configured_screenshots_dir
from app.skills.browser_use.chrome_launch import find_chrome_executable
from app.skills.filesystem import file_ops

logger = logging.getLogger(__name__)

PAGE_TYPES = {".html", ".htm", ".svg"}
SLIDE_TYPES = {".pptx"}
IMAGE_TYPES = {".png", ".jpg", ".jpeg", ".webp", ".gif", ".bmp"}
PREVIEW_TYPES = PAGE_TYPES | SLIDE_TYPES | IMAGE_TYPES

_DESKTOP = (1280, 800)
_PHONE = (390, 844)
_PAGE_SECONDS = 45.0
_SLIDES_SECONDS = 100.0
_MAX_PAGE_HEIGHT = 6_000
# A long page is sent in parts of this height, so ordinary text stays readable in each.
_PART_HEIGHT = 1_250
# The phone page is cut into columns that stand side by side, at most this many in one picture.
_PHONE_COLUMN = 1_150
_PHONE_COLUMNS = 3
_MAX_PHONE_SHEETS = 2
_SLIDES_PER_SHEET = 6
_MAX_SHEETS = 3
_MAX_MESSAGES = 10
_SETTLE_SECONDS = 0.8


class PreviewError(RuntimeError):
    def __init__(self, reason_code: str, message: str) -> None:
        super().__init__(message)
        self.reason_code = reason_code


def _json(payload: dict) -> str:
    return json.dumps(payload, ensure_ascii=False)


def _save(image: Image.Image, label: str, max_pixels: int = WINDOW_PIXELS) -> dict:
    smaller = shrink(image, max_pixels)
    stamp = datetime.now(timezone.utc).strftime("%Y%m%d_%H%M%S_%f")
    path = configured_screenshots_dir() / f"screenshot_preview_{stamp}.png"
    smaller.save(path, format="PNG")
    return {"path": str(path), "mime_type": "image/png", "shows": label, **size_facts(image.size, smaller.size)}


# --- web pages -------------------------------------------------------------


def _find_browser() -> str:
    chrome = find_chrome_executable()
    if chrome:
        return chrome
    for variable in ("PROGRAMFILES(X86)", "PROGRAMFILES"):
        base = os.environ.get(variable, "").strip()
        edge = Path(base) / "Microsoft" / "Edge" / "Application" / "msedge.exe" if base else None
        if edge is not None and edge.is_file():
            return str(edge)
    raise PreviewError("browser_not_found", "Previewing a page needs Google Chrome or Microsoft Edge.")


def _may_read(path: Path) -> bool:
    """A file next to the page, checked like any other read. Nothing here may ask or use up a permission."""
    if file_ops._sensitive_path_blocked(path):
        return False
    decision = resolve_permission(ActionType.READ, target_path=str(path), consume_once_grants=False)
    return bool(decision.allowed) and not (
        decision.blocked or decision.requires_confirmation or decision.requires_access_grant
    )


class _FolderServer(http.server.ThreadingHTTPServer):
    daemon_threads = True

    def __init__(self, folder: Path, page: Path, may_read) -> None:
        super().__init__(("127.0.0.1", 0), _FolderHandler)
        self.folder, self.page, self.may_read = folder, page, may_read
        self.host = f"127.0.0.1:{self.server_address[1]}"

    def handle_error(self, request, client_address) -> None:
        return  # The browser drops idle connections when it closes.


class _FolderHandler(http.server.BaseHTTPRequestHandler):
    server: _FolderServer

    def do_GET(self) -> None:  # noqa: N802 - the name http.server calls
        # The Host check stops a website from reaching this server through its own name.
        if self.headers.get("Host") != self.server.host:
            self.send_error(403)
            return
        relative = unquote(urlsplit(self.path).path).lstrip("/")
        target = self.server.folder / relative
        try:
            if target.is_dir():
                target = target / "index.html"
            allowed = (
                target.is_file()
                and file_ops._within_base(target, self.server.folder)
                # Reading the page itself was already permitted, perhaps only once.
                and (target.resolve() == self.server.page or self.server.may_read(target))
            )
            body = target.read_bytes() if allowed else b""
        except (OSError, ValueError):
            allowed = False
        if not allowed:
            self.send_error(404)
            return
        kind = mimetypes.guess_type(target.name)[0] or "application/octet-stream"
        # Windows may map .js to text/plain, which browsers refuse for modules.
        kind = {".js": "text/javascript", ".mjs": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml"}.get(
            target.suffix.lower(), kind)
        self.send_response(200)
        self.send_header("Content-Type", kind)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        try:
            self.wfile.write(body)
        except OSError:
            pass  # The browser closed first.

    def log_message(self, *_args) -> None:
        return


def _stop_browser(process: subprocess.Popen) -> None:
    try:
        family = [*psutil.Process(process.pid).children(recursive=True), psutil.Process(process.pid)]
    except psutil.Error:
        family = []
    for member in family:
        try:
            member.kill()
        except psutil.Error:
            continue
    psutil.wait_procs(family, timeout=5)


class _Page:
    """The few DevTools commands a preview needs, over one WebSocket."""

    def __init__(self, socket) -> None:
        self._socket = socket
        self._id = 0
        self._waiting: dict[int, asyncio.Future] = {}
        self.loaded = asyncio.Event()
        self.problems: list[str] = []
        self.layout_problems: list[str] = []
        self.blocked: list[str] = []
        self.host = ""
        self._urls: dict[str, str] = {}
        self._reader = asyncio.create_task(self._read())

    async def _read(self) -> None:
        try:
            async for raw in self._socket:
                message = json.loads(raw)
                waiting = self._waiting.pop(message.get("id"), None)
                if waiting is not None:
                    if not waiting.done():
                        waiting.set_result(message)
                    continue
                self._note(str(message.get("method") or ""), message.get("params") or {})
        finally:
            for waiting in self._waiting.values():
                if not waiting.done():
                    waiting.set_exception(PreviewError("preview_failed", "The preview browser closed early."))

    def _add(self, text: str) -> None:
        text = " ".join(str(text).split())[:300]
        if text and text not in self.problems and len(self.problems) < _MAX_MESSAGES:
            self.problems.append(text)

    def _note(self, method: str, params: dict) -> None:
        if method == "Page.loadEventFired":
            self.loaded.set()
        elif method == "Runtime.exceptionThrown":
            details = params.get("exceptionDetails") or {}
            self._add("Script error: " + str((details.get("exception") or {}).get("description") or details.get("text") or ""))
        elif method == "Runtime.consoleAPICalled" and params.get("type") == "error":
            self._add("console.error: " + " ".join(
                str(item.get("value") or item.get("description") or "") for item in params.get("args") or []))
        elif method == "Network.requestWillBeSent":
            self._urls[str(params.get("requestId"))] = str((params.get("request") or {}).get("url") or "")
        elif method == "Network.responseReceived":
            response = params.get("response") or {}
            url = str(response.get("url") or "")
            if int(response.get("status") or 0) >= 400 and not url.endswith("/favicon.ico"):
                self._add(f"Not found: {unquote(urlsplit(url).path)}")
        elif method == "Network.loadingFailed" and not params.get("canceled"):
            parts = urlsplit(self._urls.get(str(params.get("requestId")), ""))
            if parts.scheme in {"http", "https", "ws", "wss"} and parts.netloc != self.host:
                origin = f"{parts.scheme}://{parts.netloc}"
                if origin not in self.blocked and len(self.blocked) < _MAX_MESSAGES:
                    self.blocked.append(origin)

    async def call(self, method: str, **params) -> dict:
        self._id += 1
        waiting = self._waiting[self._id] = asyncio.get_running_loop().create_future()
        await self._socket.send(json.dumps({"id": self._id, "method": method, "params": params}))
        answer = await waiting
        if "error" in answer:
            raise PreviewError("preview_failed", f"{method}: {answer['error'].get('message')}")
        return answer.get("result") or {}

    async def evaluate(self, expression: str):
        result = await self.call("Runtime.evaluate", expression=expression, returnByValue=True, awaitPromise=True)
        return (result.get("result") or {}).get("value")

    async def open(self, url: str, size: tuple[int, int], *, phone: bool) -> None:
        await self.call("Emulation.setDeviceMetricsOverride", width=size[0], height=size[1],
                        deviceScaleFactor=1, mobile=phone)
        self.loaded.clear()
        await self.call("Page.navigate", url=url)
        try:
            await asyncio.wait_for(self.loaded.wait(), 15)
        except asyncio.TimeoutError:
            self._add("The page did not finish loading within 15 seconds.")
        await asyncio.sleep(_SETTLE_SECONDS)

    async def capture(self, clip: dict | None = None) -> Image.Image:
        shot = await self.call("Page.captureScreenshot", format="png",
                               **({"clip": {**clip, "scale": 1}, "captureBeyondViewport": True} if clip else {}))
        image = Image.open(io.BytesIO(base64.b64decode(shot["data"])))
        image.load()
        return image


# Content that appears on scrolling must be there in the picture of the whole page.
_SCROLL_THROUGH = """(async () => {
  const step = Math.max(200, innerHeight * 0.8), end = Math.min(document.documentElement.scrollHeight, %d);
  for (let y = 0; y < end; y += step) { scrollTo(0, y); await new Promise((done) => setTimeout(done, 90)); }
  scrollTo(0, 0); await new Promise((done) => setTimeout(done, 400));
})()""" % _MAX_PAGE_HEIGHT

# What a design review would measure rather than guess. Drawings (svg) and hidden text do not count.
_TYPOGRAPHY = """((phone) => {
  const found = {small: new Map(), faint: new Map(), cut: new Map(), long: new Map(), overlap: new Map()}, boxes = [];
  const add = (kind, words, note) => { const text = words.trim().replace(/\\s+/g, ' ').slice(0, 40);
    if (!found[kind].has(text)) found[kind].set(text, note); };
  const rgba = (value) => { const parts = (value.match(/^rgba?\\(([^)]+)\\)$/) || [])[1];
    if (!parts) return null; const n = parts.split(/[ ,/]+/).map(Number); return [n[0], n[1], n[2], n.length > 3 ? n[3] : 1]; };
  const light = ([r, g, b]) => [r, g, b].map((c) => (c /= 255) <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4)
    .reduce((sum, c, i) => sum + c * [0.2126, 0.7152, 0.0722][i], 0);
  const behind = (element) => { for (let e = element; e; e = e.parentElement) { const s = getComputedStyle(e);
      if (s.backgroundImage !== 'none' || Number(s.opacity) < 1 || s.mixBlendMode !== 'normal' || s.filter !== 'none') return null;
      const c = rgba(s.backgroundColor); if (!c) return null;
      if (c[3] === 1) return c; if (c[3] > 0) return null;
      if (s.position === 'absolute' || s.position === 'fixed') return null; }
    return [255, 255, 255, 1]; };
  const walker = document.createTreeWalker(document.body || document.documentElement, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(), seen = 0; node && seen < 3000; node = walker.nextNode(), seen++) {
    const element = node.parentElement, words = node.nodeValue.trim();
    if (!words || !element || element.closest('svg,script,style,noscript,template')) continue;
    if (element.checkVisibility && !element.checkVisibility({opacityProperty: true, visibilityProperty: true})) continue;
    const range = document.createRange(); range.selectNodeContents(node);
    const lines = [...range.getClientRects()].filter((r) => r.width > 1 && r.height > 1), own = element.getBoundingClientRect();
    if (!lines.length || own.width <= 1 || own.height <= 1) continue;
    const style = getComputedStyle(element), size = parseFloat(style.fontSize);
    if (size < 12) add('small', words, Math.round(size * 10) / 10 + 'px');
    const ink = rgba(style.color), paper = behind(element);
    if (ink && ink[3] === 1 && paper) {
      const [a, b] = [light(ink), light(paper)].sort((x, y) => y - x), ratio = (a + 0.05) / (b + 0.05);
      const large = size >= 24 || (size >= 18.66 && Number(style.fontWeight) >= 700);
      if (ratio < (large ? 3 : 4.5)) add('faint', words, ratio.toFixed(1) + ':1');
    }
    if (style.textOverflow !== 'ellipsis' && ((['hidden', 'clip'].includes(style.overflowX) && element.scrollWidth > element.clientWidth + 2)
        || (['hidden', 'clip'].includes(style.overflowY) && element.scrollHeight > element.clientHeight + 4))) add('cut', words, 'cut off');
    if (!phone && lines.length >= 3 && words.length / lines.length > 95) add('long', words, Math.round(words.length / lines.length) + ' characters a line');
    let floats = false; for (let e = element; e; e = e.parentElement) if (['fixed', 'sticky'].includes(getComputedStyle(e).position)) floats = true;
    if (!floats && !element.closest('[aria-hidden=true]') && boxes.length < 700) for (const r of lines) boxes.push([r, element, words]);
  }
  for (let i = 0; i < boxes.length; i++) for (let j = i + 1; j < boxes.length; j++) {
    const [a, one, first] = boxes[i], [b, two, second] = boxes[j];
    if (one === two || one.contains(two) || two.contains(one)) continue;
    const wide = Math.min(a.right, b.right) - Math.max(a.left, b.left), high = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
    if (wide > 4 && high > 4 && wide * high > 0.3 * Math.min(a.width * a.height, b.width * b.height)) add('overlap', first, 'over "' + second.replace(/\\s+/g, ' ').slice(0, 30) + '"');
  }
  return Object.fromEntries(Object.entries(found).map(([kind, items]) => [kind, {count: items.size, examples: [...items].slice(0, 4)}]));
})(%s)"""

_TYPOGRAPHY_WORDS = {
    "small": "text smaller than 12 px",
    "faint": "text with too little contrast to its background (4.5:1 is needed, 3:1 for large text)",
    "cut": "text that does not fit its box",
    "long": "paragraphs with lines too long to read comfortably",
    "overlap": "text that overlaps other text",
}


def _typography_notes(screen: str, found: object) -> list[str]:
    notes = []
    for kind, words in _TYPOGRAPHY_WORDS.items():
        item = found.get(kind) if isinstance(found, dict) else None
        if item and item.get("count"):
            examples = "; ".join(f'"{text}" ({note})' for text, note in item["examples"])
            more = item["count"] - len(item["examples"])
            notes.append(f"{screen}: {words}: {examples}" + (f"; and {more} more" if more > 0 else ""))
    return notes


def _side_by_side(page: Image.Image) -> list[Image.Image]:
    """A long, narrow phone page as columns, so it can be read without shrinking it to a thread."""
    sheets, width, gap = [], page.width, 16
    columns = [page.crop((0, top, width, min(top + _PHONE_COLUMN, page.height))) for top in range(0, page.height, _PHONE_COLUMN)]
    for start in range(0, len(columns), _PHONE_COLUMNS):
        group = columns[start:start + _PHONE_COLUMNS]
        sheet = Image.new("RGB", (len(group) * width + (len(group) - 1) * gap, max(column.height for column in group)), "#808080")
        for index, column in enumerate(group):
            sheet.paste(column, (index * (width + gap), 0))
        sheets.append(sheet)
    return sheets


# A phone zooms out to fit a page that is too wide, so innerWidth cannot be trusted here.
_LAYOUT = """((screenWidth) => {
  const root = document.documentElement, wide = [];
  if (root.scrollWidth > screenWidth + 1) {
    for (const element of document.body ? document.body.querySelectorAll('*') : []) {
      const box = element.getBoundingClientRect();
      if (box.width && box.right > screenWidth + 1) {
        wide.push(element.tagName.toLowerCase() + (element.id ? '#' + element.id : '')
          + (typeof element.className === 'string' && element.className.trim() ? '.' + element.className.trim().split(/\\s+/)[0] : ''));
      }
      if (wide.length >= 5) break;
    }
  }
  // A page that is too wide makes innerHeight grow with the zoom, so a phone goes by its content alone.
  return {width: root.scrollWidth, height: screenWidth < 600 ? root.scrollHeight : Math.max(root.scrollHeight, innerHeight), wide,
          text: (document.body ? document.body.innerText : root.textContent || '').trim().length};
})(%d)"""


async def _connect(process: subprocess.Popen, profile: Path) -> str:
    port_file = profile / "DevToolsActivePort"
    while process.poll() is None:
        try:
            port = int(port_file.read_text(encoding="utf-8").splitlines()[0])
            break
        except (OSError, ValueError, IndexError):
            await asyncio.sleep(0.05)
    else:
        raise PreviewError("preview_failed", "The preview browser could not start.")

    import urllib.request

    def targets() -> list[dict]:
        opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
        with opener.open(f"http://127.0.0.1:{port}/json/list", timeout=5) as response:
            return json.loads(response.read())

    while True:
        for target in await asyncio.to_thread(targets):
            if target.get("type") == "page":
                return str(target["webSocketDebuggerUrl"])
        await asyncio.sleep(0.05)


async def _capture_page(browser: str, profile: Path, url: str, host: str) -> dict:
    import websockets

    process = subprocess.Popen(
        [
            browser, "--headless=new", "--remote-debugging-port=0", f"--user-data-dir={profile}",
            "--no-first-run", "--no-default-browser-check", "--disable-extensions", "--disable-sync",
            "--disable-background-networking", "--disable-component-update", "--mute-audio", "--hide-scrollbars",
            # Everything except the loopback server fails to resolve or connect.
            "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1", f"--proxy-bypass-list={host}",
            "--proxy-server=http://127.0.0.1:9", "--force-webrtc-ip-handling-policy=disable_non_proxied_udp",
            "about:blank",
        ],
        stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
        creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
    )
    page = None
    try:
        async with websockets.connect(await _connect(process, profile), max_size=64 * 1024 * 1024, proxy=None) as socket:
            page = _Page(socket)
            page.host = host
            await page.call("Page.enable")
            await page.call("Runtime.enable")
            await page.call("Network.enable")
            await page.open(url, _DESKTOP, phone=False)
            layout = await page.evaluate(_LAYOUT % _DESKTOP[0]) or {}
            first = await page.capture()
            height = int(layout.get("height") or _DESKTOP[1])
            cut = height > _MAX_PAGE_HEIGHT
            images = []
            if height > _DESKTOP[1] * 1.15:
                await page.evaluate(_SCROLL_THROUGH)
                shown = min(height, _MAX_PAGE_HEIGHT)
                whole = await page.capture({"x": 0, "y": 0, "width": _DESKTOP[0], "height": shown})
                # Equal parts, so none is a thin leftover.
                parts = -(-shown // _PART_HEIGHT)
                for index in range(parts):
                    top, bottom = index * shown // parts, (index + 1) * shown // parts
                    label = f"Desktop, part {index + 1} of {parts} ({top}-{bottom} px of {height} px)"
                    if index == 0:
                        label += f", people first see the top {_DESKTOP[1]} px"
                    images.append(_save(whole.crop((0, top, whole.width, bottom)), label))
            else:
                images.append(_save(first, "Desktop, whole page (1280x800)"))
            notes = _typography_notes("Desktop", await page.evaluate(_TYPOGRAPHY % "false"))
            await page.open(url, _PHONE, phone=True)
            phone = await page.evaluate(_LAYOUT % _PHONE[0]) or {}
            phone_height = int(phone.get("height") or _PHONE[1])
            if phone_height > _PHONE[1] * 1.15:
                await page.evaluate(_SCROLL_THROUGH)
                shown = min(phone_height, _PHONE_COLUMN * _PHONE_COLUMNS * _MAX_PHONE_SHEETS)
                strip = await page.capture({"x": 0, "y": 0, "width": _PHONE[0], "height": shown})
                sheets = _side_by_side(strip)
                for index, sheet in enumerate(sheets):
                    images.append(_save(sheet, f"Phone (390 px wide), picture {index + 1} of {len(sheets)}, the page continues from "
                                        f"one column to the next ({shown} px of {phone_height} px shown)"))
            else:
                images.append(_save(await page.capture(), "Phone, whole page (390x844)"))
            notes += _typography_notes("Phone", await page.evaluate(_TYPOGRAPHY % "true"))
            if int(phone.get("width") or 0) > _PHONE[0] + 1:
                page.layout_problems.append(f"On a phone the page is {phone['width']} px wide and scrolls sideways. Too wide: "
                          + (", ".join(phone.get("wide") or []) or "unknown"))
            if not layout.get("text"):
                page.layout_problems.append("The page shows no text. Check that it is not blank.")
            if int(layout.get("width") or 0) > _DESKTOP[0] + 1:
                page.layout_problems.append(f"On desktop the page is {layout['width']} px wide and scrolls sideways. Too wide: "
                          + (", ".join(layout.get("wide") or []) or "unknown"))
            return {"images": images, "page_height": height, "problems": [*page.layout_problems, *page.problems],
                    "typography": notes, "blocked_sites": page.blocked}
    finally:
        await asyncio.to_thread(_stop_browser, process)
        if page is not None:
            page._reader.cancel()
            await asyncio.gather(page._reader, return_exceptions=True)


async def _preview_page(path: Path) -> dict:
    browser = _find_browser()
    from contextvars import copy_context

    # Requests arrive on other threads, which must apply this conversation's workspace and permissions.
    context = copy_context()
    server = _FolderServer(path.parent, path, lambda target: context.copy().run(_may_read, target))
    threading.Thread(target=server.serve_forever, name="monaw-preview", daemon=True).start()
    profile = Path(tempfile.mkdtemp(prefix="monaw-preview-"))
    try:
        result = await asyncio.wait_for(
            _capture_page(browser, profile, f"http://{server.host}/{quote(path.name)}", server.host), _PAGE_SECONDS)
    except (asyncio.TimeoutError, TimeoutError) as exc:
        raise PreviewError("preview_timeout", "The page took too long to show. It may be stuck in a script.") from exc
    finally:
        await asyncio.to_thread(server.shutdown)
        server.server_close()
        await asyncio.to_thread(shutil.rmtree, profile, True)
    if result["blocked_sites"]:
        result["note"] = (
            "The preview has no internet access, so files from blocked_sites are missing in these pictures. "
            "Keep that in mind when judging them; a page meant to work offline should not need those sites."
        )
    return result


# --- slides ----------------------------------------------------------------


def _contact_sheets(slides: list[Image.Image]) -> list[Image.Image]:
    """Two columns of slides, large enough to judge layout and read headings."""
    sheets = []
    for start in range(0, len(slides), _SLIDES_PER_SHEET):
        group = slides[start:start + _SLIDES_PER_SHEET]
        columns = 1 if len(group) == 1 else 2
        width, height = group[0].size
        rows = -(-len(group) // columns)
        sheet = Image.new("RGB", (columns * width + (columns + 1) * 12, rows * height + (rows + 1) * 12), "#808080")
        for index, slide in enumerate(group):
            sheet.paste(slide, (12 + index % columns * (width + 12), 12 + index // columns * (height + 12)))
        sheets.append(sheet)
    return sheets


_EXPORT_SLIDES = r"""
$ErrorActionPreference = 'Stop'
$running = [bool](Get-Process POWERPNT -ErrorAction SilentlyContinue)
$app = New-Object -ComObject PowerPoint.Application
$deck = $null
try {
  $app.AutomationSecurity = 3
  $deck = $app.Presentations.Open($env:MONAW_PREVIEW_SOURCE, -1, 0, 0)
  $height = [int](960 * $deck.PageSetup.SlideHeight / $deck.PageSetup.SlideWidth)
  $total = $deck.Slides.Count
  $last = [Math]::Min($total, [int]$env:MONAW_PREVIEW_LIMIT)
  for ($i = 1; $i -le $last; $i++) {
    $deck.Slides.Item($i).Export((Join-Path $env:MONAW_PREVIEW_OUTPUT ('{0:d3}.png' -f $i)), 'PNG', 960, $height)
  }
  Write-Output $total
} finally {
  if ($deck) { $deck.Close() }
  # PowerPoint has one process; the user's own windows must stay open.
  if (-not $running -and $app.Presentations.Count -eq 0) { $app.Quit() }
  [void][Runtime.InteropServices.Marshal]::ReleaseComObject($app)
}
"""


def _preview_slides(path: Path) -> dict:
    if os.name != "nt":
        raise PreviewError("powerpoint_not_found", "Previewing slides needs Microsoft PowerPoint on Windows.")
    import winreg

    try:
        winreg.CloseKey(winreg.OpenKey(winreg.HKEY_CLASSES_ROOT, "PowerPoint.Application"))
    except OSError as exc:
        raise PreviewError("powerpoint_not_found", "Previewing slides needs Microsoft PowerPoint on this PC.") from exc
    folder = Path(tempfile.mkdtemp(prefix="monaw-preview-"))
    try:
        # A copy, so an unsaved or locked original is never touched.
        source = folder / "deck.pptx"
        shutil.copyfile(path, source)
        limit = _SLIDES_PER_SHEET * _MAX_SHEETS
        script = base64.b64encode(_EXPORT_SLIDES.encode("utf-16-le")).decode("ascii")
        try:
            done = subprocess.run(
                [shutil.which("powershell") or "powershell", "-NoProfile", "-NonInteractive", "-EncodedCommand", script],
                env={**os.environ, "MONAW_PREVIEW_SOURCE": str(source), "MONAW_PREVIEW_OUTPUT": str(folder),
                     "MONAW_PREVIEW_LIMIT": str(limit)},
                stdin=subprocess.DEVNULL, capture_output=True, timeout=_SLIDES_SECONDS,
                creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
            )
        except subprocess.TimeoutExpired as exc:
            raise PreviewError("preview_timeout", "PowerPoint took too long to show the slides.") from exc
        slides = []
        for picture in sorted(folder.glob("[0-9][0-9][0-9].png")):
            with Image.open(picture) as opened:
                slides.append(opened.convert("RGB"))
        if not slides:
            logger.warning("slide preview failed with exit code %s", done.returncode)
            raise PreviewError("preview_failed", "PowerPoint could not open this file. It may be damaged or empty.")
        total = int((done.stdout.decode("ascii", "ignore").split() or [str(len(slides))])[-1])
        images = []
        for index, sheet in enumerate(_contact_sheets(slides)):
            first = index * _SLIDES_PER_SHEET + 1
            last = min(first + _SLIDES_PER_SHEET - 1, len(slides))
            images.append(_save(sheet, f"Slides {first} to {last}, left to right, then down"))
        result = {"images": images, "slides": total}
        if total > len(slides):
            result["note"] = f"Only the first {len(slides)} of {total} slides are shown."
        return result
    finally:
        shutil.rmtree(folder, ignore_errors=True)


def _preview_image(path: Path) -> dict:
    try:
        with Image.open(path) as opened:
            picture = ImageOps.exif_transpose(opened)
            picture.load()
            if picture.mode not in {"RGB", "RGBA", "L"}:
                picture = picture.convert("RGBA")
            return {"images": [_save(picture, "The picture")]}
    except (OSError, ValueError, Image.DecompressionBombError) as exc:
        raise PreviewError("preview_failed", "This picture could not be opened.") from exc


async def preview_file(path: str) -> str:
    if not path:
        return _json({"status": "error", "error": "path is required"})
    shape_error = file_ops._validate_path_shape(path, operation="filesystem")
    if shape_error:
        return shape_error
    pending = file_ops._gate_path(
        ActionType.READ, path=path, tool_name="preview_file",
        action_description=f"Look at file: {path}", payload_args={"path": path},
    )
    if pending:
        return pending
    if file_ops._sensitive_path_blocked(path):
        return _json({"status": "blocked", "reason_code": "sensitive_file_blocked",
                      "error": "Known credential files require a dedicated trusted flow."})
    target = file_ops._resolve_path(path)
    if not target.is_file():
        return _json({"status": "error", "reason_code": "file_not_found", "error": f"File does not exist: {target}"})
    kind = target.suffix.lower()
    if kind not in PREVIEW_TYPES:
        return _json({"status": "error", "reason_code": "preview_unsupported",
                      "error": "Only web pages (.html, .svg), PowerPoint (.pptx) and pictures can be previewed."})
    started = time.monotonic()
    try:
        if kind in PAGE_TYPES:
            result = await _preview_page(target.resolve())
        elif kind in SLIDE_TYPES:
            result = await asyncio.to_thread(_preview_slides, target)
        else:
            result = await asyncio.to_thread(_preview_image, target)
    except PreviewError as exc:
        return _json({"status": "error", "path": str(target), "reason_code": exc.reason_code, "error": str(exc),
                      "next_step": "Tell the user the result has not been looked at, unless you can view it another way."})
    except Exception as exc:
        logger.exception("preview failed")
        return _json({"status": "error", "path": str(target), "reason_code": "preview_failed", "error": f"The preview failed: {type(exc).__name__}."})
    return _json({
        "status": "ok", "operation": "preview", "path": str(target), **result,
        "seconds": round(time.monotonic() - started, 1),
        "next_step": (
            "Judge the pictures as a demanding designer would: composition, hierarchy, spacing, contrast, text that is cut "
            "off or overlaps, empty or generic areas, and whether it fits what the user asked for. Name the weakest parts, "
            "and go through the review checklist of a design skill if you use one. Fix them and everything measured under "
            "problems and typography, then look again. Keep a measured item only when it is meant to be that way."
        ),
    })

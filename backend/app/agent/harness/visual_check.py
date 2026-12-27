"""Ask the model to look at a page or slide deck it made before it says it is done."""

from __future__ import annotations

import json
import os
import time
from pathlib import Path

from app.agent.tool_observations import parse_tool_json

PREVIEW_TOOL = "preview_file"
_PAGES = {".html", ".htm"}
_SLIDES = {".pptx"}
_PAGE_PARTS = {".css", ".js", ".mjs"}
_LOOKING_TOOLS = {
    "mcp__chrome-devtools__take_screenshot", "computer_functions_get_window_state", "computer_functions_act",
}
# For a result nobody looked at, or changed since, and once for measured problems that are still there.
_MAX_REMINDERS = 3
_MAX_UNSEEN_REMINDERS = 2


def _paths(value: object) -> list[str]:
    """Local paths a tool result reports, without reading file contents."""
    if isinstance(value, dict):
        found = [item for key, item in value.items() if key in {"path", "destination"} and isinstance(item, str)]
        for key in ("results", "items"):
            found += _paths(value.get(key))
        return found
    if isinstance(value, list):
        return [path for item in value for path in _paths(item)]
    return []


class VisualCheck:
    def __init__(self) -> None:
        self._started = time.time()
        # When each page or deck was last changed and last looked at, by this turn.
        self._results: dict[str, Path] = {}
        self._parts: dict[str, Path] = {}
        self._seen: dict[str, float] = {}
        self._seen_anything = 0.0
        self._reminders = 0
        self._unseen_reminders = 0
        # What the last preview measured, such as tiny text. Asked about once: it may be meant.
        self._measured: dict[str, list[str]] = {}
        self._asked_measured = False

    @staticmethod
    def _key(path: Path) -> str:
        return os.path.normcase(os.path.abspath(path))

    def _add(self, raw: str) -> None:
        path = Path(raw)
        if not path.is_absolute() or raw.startswith(("\\\\", "//")):
            return  # Never reach for another computer because an answer names it.
        kind = path.suffix.lower()
        if kind in _PAGES | _SLIDES:
            self._results[self._key(path)] = path
        elif kind in _PAGE_PARTS:
            self._parts[self._key(path)] = path
            page = path.parent / "index.html"
            if kind == ".css" and page.is_file():
                self._results.setdefault(self._key(page), page)

    def observe(self, tool: str, output: str, *, mutates: bool, images: bool) -> None:
        payload = parse_tool_json(output)
        if tool == PREVIEW_TOOL:
            path = str(payload.get("path") or "")
            # A failed preview counts too: its result already says to tell the user.
            if payload.get("status") in {"ok", "error"} and path:
                key = self._key(Path(path))
                self._seen[key] = time.time()
                self._measured[key] = [
                    str(item) for name in ("problems", "typography") for item in payload.get(name) or [] if item]
            return
        if tool in _LOOKING_TOOLS:
            if images:
                self._seen_anything = time.time()
            return
        if mutates and payload.get("status") == "ok":
            for path in _paths(payload):
                self._add(path)

    def _changed_at(self, key: str, path: Path) -> float:
        """The last change of a result, or of a style sheet or script next to it. 0 if it was not made this turn."""
        times = []
        parts = [part for part in self._parts.values() if path.suffix.lower() in _PAGES and path.parent in part.parents]
        for item in (path, *parts):
            try:
                times.append(item.stat().st_mtime)
            except OSError:
                if item is path:
                    return 0.0
        # File times can be slightly older than the clock used here.
        latest = max(times)
        return latest if latest >= self._started - 2 else 0.0

    def reminder(self, answer: str, attachments: list[str], *, can_see: bool) -> str:
        """What to tell a model that is about to finish, or '' when nothing is left to look at."""
        if self._reminders >= _MAX_REMINDERS:
            return ""
        # A script may have made the file, so what the answer hands over counts too.
        from app.agent.response_attachments import local_paths_in_text

        for path in [*attachments, *local_paths_in_text(answer)]:
            self._add(path)
        waiting, measured = [], []
        for key, path in self._results.items():
            if path.suffix.lower() in _SLIDES and not can_see:
                continue
            # The entry page of an app with a build step shows nothing on its own.
            if path.suffix.lower() in _PAGES and (path.parent / "package.json").is_file():
                continue
            changed = self._changed_at(key, path)
            if changed and changed > max(self._seen.get(key, 0.0), self._seen_anything):
                waiting.append(path)
            elif changed:
                measured += self._measured.get(key, [])
        if not waiting:
            if not measured or self._asked_measured:
                return ""
            self._asked_measured = True
            self._reminders += 1
            return (
                f"Before you finish: the last {PREVIEW_TOOL} still measured this: {json.dumps(measured[:8], ensure_ascii=False)}. "
                "Fix it, look again, and improve the weakest part of the layout you see while you are there. Leave an item only "
                "when it is meant to be that way, and tell the user which and why. Then give your complete final answer again; "
                "the user has not received the last one."
            )
        if self._unseen_reminders >= _MAX_UNSEEN_REMINDERS:
            return ""
        self._unseen_reminders += 1
        self._reminders += 1
        files = json.dumps([str(path) for path in waiting[:4]], ensure_ascii=False)
        if not can_see:
            return (
                f"Before you finish: check {files} with {PREVIEW_TOOL} for script errors, missing files and a layout that is "
                "too wide, and fix what it reports. You cannot see pictures, so tell the user that its appearance has not "
                "been checked. Then give your complete final answer again; the user has not received the last one."
            )
        return (
            f"Before you finish: nobody has looked at the current version of {files}. Call {PREVIEW_TOOL}, judge the pictures "
            "against the request, and fix visible problems and anything bland or unfinished. Keep changes within what the user "
            "asked for. If a file is not meant to be looked at, or cannot be shown, say so to the user instead. Then give your "
            "complete final answer again; the user has not received the last one."
        )

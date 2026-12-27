"""Run-scoped, short-lived previews of screenshots captured during a turn."""

from __future__ import annotations

import base64
import io
import json
import threading
import time
from datetime import datetime, timezone
from pathlib import Path

from PIL import Image, UnidentifiedImageError

from app.agent.output_workspace import configured_screenshots_dir

_LOCK = threading.RLock()
_FRAMES: dict[str, tuple[float, dict]] = {}
_DESKTOP_TARGETS: dict[str, tuple[float, dict]] = {}
_LIVE_SOURCES: dict[str, str] = {}
_CAPTURE_LOCKS: dict[str, threading.Lock] = {}
_LAST_REFRESH: dict[str, float] = {}
_TTL_SECONDS = 120
_MIN_REFRESH_INTERVAL = 0.75


def _save_frame(run_id: str, frame: dict) -> None:
    now = time.monotonic()
    with _LOCK:
        _expire(now)
        if len(_FRAMES) >= 32 and run_id not in _FRAMES:
            del _FRAMES[min(_FRAMES, key=lambda key: _FRAMES[key][0])]
        _FRAMES[run_id] = (now, frame)


def _expire(now: float) -> None:
    for key, (created, _) in list(_FRAMES.items()):
        if now - created > _TTL_SECONDS:
            del _FRAMES[key]
    for key, (created, _) in list(_DESKTOP_TARGETS.items()):
        if now - created > _TTL_SECONDS:
            del _DESKTOP_TARGETS[key]
            frame = _FRAMES.get(key)
            if frame is not None and frame[1].get("capture_mode") == "desktop_live":
                _FRAMES.pop(key, None)
            _LAST_REFRESH.pop(key, None)
            _CAPTURE_LOCKS.pop(key, None)
            _LIVE_SOURCES.pop(key, None)


def clear_run_view(run_id: str) -> None:
    with _LOCK:
        _FRAMES.pop(run_id, None)
        _DESKTOP_TARGETS.pop(run_id, None)
        _LAST_REFRESH.pop(run_id, None)
        _CAPTURE_LOCKS.pop(run_id, None)
        _LIVE_SOURCES.pop(run_id, None)


def remember_frame(run_id: str, attachments: list[dict], activity: str) -> None:
    """Retain a screenshot already captured by a tool; never copy it to disk."""
    if not run_id or not attachments:
        return
    try:
        path = Path(str(attachments[0].get("path") or "")).resolve(strict=True)
        if path.parent != configured_screenshots_dir().resolve() or path.stat().st_size > 20_000_000:
            return
        with Image.open(path) as source:
            if source.width * source.height > 50_000_000:
                return
            image = source.copy()
            image.thumbnail((480, 300))
            image = image.convert("RGB")
            output = io.BytesIO()
            image.save(output, format="JPEG", quality=70)
        frame = {
            "available": True,
            "activity": activity,
            "captured_at": datetime.now(timezone.utc).isoformat(),
            "mime_type": "image/jpeg",
            "image_base64": base64.b64encode(output.getvalue()).decode("ascii"),
            "capture_mode": "tool_capture",
            "freshness": "latest_tool_capture",
        }
        _save_frame(run_id, frame)
        with _LOCK:
            _LIVE_SOURCES[run_id] = "browser" if activity.startswith("mcp__chrome-devtools__") else "desktop"
    except (OSError, ValueError, UnidentifiedImageError, Image.DecompressionBombError):
        return


def remember_frame_bytes(
    run_id: str,
    image_data: bytes | str,
    mime_type: str,
    activity: str,
    capture_mode: str = "browser_live",
) -> dict | None:
    """Return only the frame decoded from this capture, never a cached frame."""
    if not run_id:
        return None
    try:
        raw = base64.b64decode(image_data, validate=True) if isinstance(image_data, str) else bytes(image_data)
        if not raw or len(raw) > 20_000_000 or not str(mime_type).startswith("image/"):
            return None
        with Image.open(io.BytesIO(raw)) as source:
            if source.width * source.height > 50_000_000:
                return None
            image = source.copy().convert("RGB")
            image.thumbnail((480, 300))
            output = io.BytesIO()
            image.save(output, format="JPEG", quality=70)
        frame = {
            "available": True,
            "activity": activity,
            "captured_at": datetime.now(timezone.utc).isoformat(),
            "mime_type": "image/jpeg",
            "image_base64": base64.b64encode(output.getvalue()).decode("ascii"),
            "capture_mode": capture_mode,
            "freshness": "live",
        }
        _save_frame(run_id, frame)
        with _LOCK:
            _LIVE_SOURCES[run_id] = "browser"
        return frame
    except (OSError, ValueError, UnidentifiedImageError, Image.DecompressionBombError):
        return None


def remember_desktop_target(run_id: str, tool_name: str, tool_output: str) -> None:
    """Remember only the exact window identity observed by a desktop tool call."""
    if not run_id or tool_name not in {"computer_functions_get_window_state", "computer_functions_act"}:
        return
    try:
        payload = json.loads(tool_output)
        if not isinstance(payload, dict):
            return
        candidates = [payload.get("window")]
        after_state = payload.get("after_state")
        if isinstance(after_state, dict):
            candidates.append(after_state.get("window"))
        window = next((item for item in candidates if isinstance(item, dict)), None)
        if not window or payload.get("status") not in {"ok", "error", "blocked"}:
            return
        hwnd = int(window.get("hwnd") or window.get("handle") or 0)
        pid = int(window.get("pid") or 0)
        process_name = str(window.get("process_name") or window.get("app") or "")
        if not hwnd or not pid:
            return
        target = {
            "hwnd": hwnd,
            "pid": pid,
            "process_name": process_name,
            "process_create_time": window.get("process_create_time"),
            "title": str(window.get("title") or ""),
            "activity": tool_name,
        }
        with _LOCK:
            _expire(time.monotonic())
            _DESKTOP_TARGETS[run_id] = (time.monotonic(), target)
            _LIVE_SOURCES[run_id] = "desktop"
    except (TypeError, ValueError, json.JSONDecodeError):
        return


def refresh_desktop_frame(run_id: str) -> dict:
    """Refresh from the run's verified window using in-memory PrintWindow pixels.

    The target is revalidated by HWND, PID and process creation time on every
    capture. This path does not activate the window, move input, or persist an
    additional screenshot file.
    """
    with _LOCK:
        now = time.monotonic()
        _expire(now)
        target_entry = _DESKTOP_TARGETS.get(run_id)
        if _LIVE_SOURCES.get(run_id) == "browser":
            return _copy_frame_locked(run_id)
        if target_entry is None:
            return _copy_frame_locked(run_id)
        # A frontend poll while the run is visible renews only the in-memory
        # target lease; inactive runs still expire after the normal TTL.
        _DESKTOP_TARGETS[run_id] = (now, target_entry[1])
        refresh_lock = _CAPTURE_LOCKS.setdefault(run_id, threading.Lock())
    if not refresh_lock.acquire(blocking=False):
        return {"available": False}
    try:
        now = time.monotonic()
        with _LOCK:
            if now - _LAST_REFRESH.get(run_id, 0) < _MIN_REFRESH_INTERVAL:
                return {"available": False}
            _LAST_REFRESH[run_id] = now
            target_entry = _DESKTOP_TARGETS.get(run_id)
        if target_entry is None:
            return latest_frame(run_id)
        target = dict(target_entry[1])
        frame = _capture_desktop_target(target)
        with _LOCK:
            if _LIVE_SOURCES.get(run_id) == "browser":
                return _copy_frame_locked(run_id)
            current_target = _DESKTOP_TARGETS.get(run_id)
            if current_target is None or current_target[1] != target_entry[1]:
                _FRAMES.pop(run_id, None)
                return {"available": False}
            if frame is None:
                clear_run_view(run_id)
                return {"available": False}
            _expire(time.monotonic())
            _FRAMES[run_id] = (time.monotonic(), frame)
            _LIVE_SOURCES[run_id] = "desktop"
            return dict(frame)
    finally:
        refresh_lock.release()


def _capture_desktop_target(target: dict) -> dict | None:
    try:
        from app.agent.controller_policy import ActionType, is_blocked_process_alias, resolve_permission
        from app.skills.computer_use.background_capture import capture_background_window_image
        from app.skills.computer_use.screen_geometry import get_window_rect
        from app.skills.computer_use.screen_redaction import redact_capture_image

        window = _validated_desktop_window(target, get_window_rect, ActionType, is_blocked_process_alias, resolve_permission)
        if window is None:
            return None
        image, rect = capture_background_window_image(int(target["hwnd"]))
        redact_capture_image(image, origin_x=int(rect["x"]), origin_y=int(rect["y"]), above_hwnd=int(target["hwnd"]))
        if image.width * image.height > 50_000_000:
            return None
        # The native handle can be destroyed/reused while PrintWindow runs.
        # Verify the exact process identity again before returning any pixels.
        if _validated_desktop_window(target, get_window_rect, ActionType, is_blocked_process_alias, resolve_permission) is None:
            return None
        image.thumbnail((480, 300))
        output = io.BytesIO()
        image.convert("RGB").save(output, format="JPEG", quality=70)
        return {
            "available": True,
            "activity": str(target.get("activity") or "Desktop window"),
            "captured_at": datetime.now(timezone.utc).isoformat(),
            "mime_type": "image/jpeg",
            "image_base64": base64.b64encode(output.getvalue()).decode("ascii"),
            "capture_mode": "desktop_live",
            "freshness": "live",
        }
    except Exception:
        return None


def _validated_desktop_window(target: dict, get_window_rect, ActionType, is_blocked_process_alias, resolve_permission) -> dict | None:
    process_name = str(target.get("process_name") or "")
    title = str(target.get("title") or "").casefold()
    if not int(target.get("hwnd") or 0) or not int(target.get("pid") or 0):
        return None
    if target.get("process_create_time") is None or is_blocked_process_alias(process_name):
        return None
    from app.skills.computer_use.screen_redaction import _BLOCKED_TITLE_PATTERNS

    if not process_name and any(blocked in title for blocked in _BLOCKED_TITLE_PATTERNS):
        return None
    decision = resolve_permission(ActionType.READ, target_app=process_name, consume_once_grants=False)
    if decision.blocked or decision.requires_access_grant or decision.requires_confirmation:
        return None
    current = get_window_rect(hwnd=int(target["hwnd"]))
    window = current.get("window") if current.get("status") == "ok" else None
    if not isinstance(window, dict) or int(window.get("pid") or 0) != int(target["pid"]):
        return None
    original_created = target.get("process_create_time")
    current_created = window.get("process_create_time")
    if current_created is None:
        return None
    try:
        if abs(float(original_created) - float(current_created)) > 0.01:
            return None
    except (TypeError, ValueError):
        return None
    current_process = str(window.get("process_name") or "")
    if process_name and (not current_process or process_name.casefold() != current_process.casefold()):
        return None
    if is_blocked_process_alias(current_process):
        return None
    current_title = str(window.get("title") or "").casefold()
    if not current_process and any(blocked in current_title for blocked in _BLOCKED_TITLE_PATTERNS):
        return None
    return window


def latest_frame(run_id: str) -> dict:
    with _LOCK:
        now = time.monotonic()
        _expire(now)
        return _copy_frame_locked(run_id)


def _copy_frame_locked(run_id: str) -> dict:
    entry = _FRAMES.get(run_id)
    if entry is None or time.monotonic() - entry[0] > _TTL_SECONDS:
        _FRAMES.pop(run_id, None)
        return {"available": False}
    return dict(entry[1])

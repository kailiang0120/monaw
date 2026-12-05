import base64
import json
import time
from io import BytesIO

from PIL import Image

from app.agent import live_view


def _clear_live_view():
    live_view._FRAMES.clear()
    live_view._DESKTOP_TARGETS.clear()
    live_view._LAST_REFRESH.clear()
    live_view._CAPTURE_LOCKS.clear()


def test_preview_is_bounded_and_scoped_to_run(tmp_path, monkeypatch):
    monkeypatch.setattr(live_view, "configured_screenshots_dir", lambda: tmp_path)
    _clear_live_view()
    path = tmp_path / "capture.png"
    Image.new("RGB", (1200, 800), "red").save(path)
    live_view.remember_frame("run-a", [{"path": str(path)}], "capture")
    frame = live_view.latest_frame("run-a")
    assert frame["available"] is True
    assert frame["activity"] == "capture"
    assert frame["freshness"] == "latest_tool_capture"
    with Image.open(BytesIO(base64.b64decode(frame["image_base64"]))) as image:
        assert image.width <= 480 and image.height <= 300
    assert live_view.latest_frame("run-b") == {"available": False}


def test_preview_rejects_paths_outside_screenshot_directory(tmp_path, monkeypatch):
    screenshot_dir = tmp_path / "screenshots"
    screenshot_dir.mkdir()
    monkeypatch.setattr(live_view, "configured_screenshots_dir", lambda: screenshot_dir)
    _clear_live_view()
    path = tmp_path / "other.png"
    Image.new("RGB", (10, 10)).save(path)
    live_view.remember_frame("run-a", [{"path": str(path)}], "capture")
    assert live_view.latest_frame("run-a") == {"available": False}


def test_desktop_refresh_uses_only_run_observed_target_and_marks_freshness(monkeypatch):
    _clear_live_view()
    target = {"hwnd": 123, "pid": 456, "process_name": "notepad.exe", "process_create_time": 10.5, "title": "Notes"}
    output = json.dumps({"status": "ok", "window": target})
    live_view.remember_desktop_target("run-a", "computer_functions_get_window_state", output)
    frame = {"available": True, "capture_mode": "desktop_live", "freshness": "live", "image_base64": "pixels"}
    monkeypatch.setattr(live_view, "_capture_desktop_target", lambda captured_target: frame if captured_target["hwnd"] == 123 else None)

    assert live_view.refresh_desktop_frame("run-a") == frame
    assert live_view.refresh_desktop_frame("run-b") == {"available": False}


def test_act_after_state_capture_is_retained_even_when_batch_status_failed(monkeypatch, tmp_path):
    _clear_live_view()
    monkeypatch.setattr(live_view, "configured_screenshots_dir", lambda: tmp_path)
    path = tmp_path / "after-action.png"
    Image.new("RGB", (12, 8), "blue").save(path)
    live_view.remember_frame("run-act", [{"path": str(path)}], "computer_functions_act")
    frame = live_view.latest_frame("run-act")
    assert frame["available"] is True
    assert frame["activity"] == "computer_functions_act"


def test_identity_change_after_capture_discards_pixels(monkeypatch):
    from app.agent import controller_policy
    from app.skills.computer_use import background_capture, screen_geometry, screen_redaction

    target = {"hwnd": 12, "pid": 34, "process_name": "app.exe", "process_create_time": 100.0, "title": "App"}
    windows = [
        {"status": "ok", "window": {**target}},
        {"status": "ok", "window": {**target, "pid": 99, "process_create_time": 101.0}},
    ]
    monkeypatch.setattr(screen_geometry, "get_window_rect", lambda **_kwargs: windows.pop(0))
    monkeypatch.setattr(controller_policy, "is_blocked_process_alias", lambda _name: False)
    monkeypatch.setattr(controller_policy, "resolve_permission", lambda *_args, **_kwargs: type("Decision", (), {
        "blocked": False, "requires_access_grant": False, "requires_confirmation": False,
    })())
    captures = []
    monkeypatch.setattr(background_capture, "capture_background_window_image", lambda _hwnd: (captures.append(True) or Image.new("RGB", (2, 2), "red"), {"x": 0, "y": 0}))
    monkeypatch.setattr(screen_redaction, "redact_capture_image", lambda *_args, **_kwargs: 0)

    assert live_view._capture_desktop_target(target) is None
    assert captures == [True]


def test_missing_process_creation_time_fails_closed(monkeypatch):
    from app.agent import controller_policy
    from app.skills.computer_use import background_capture, screen_geometry

    target = {"hwnd": 12, "pid": 34, "process_name": "app.exe", "title": "App"}
    monkeypatch.setattr(screen_geometry, "get_window_rect", lambda **_kwargs: {"status": "ok", "window": target})
    monkeypatch.setattr(controller_policy, "is_blocked_process_alias", lambda _name: False)
    captures = []
    monkeypatch.setattr(background_capture, "capture_background_window_image", lambda _hwnd: captures.append(True))

    assert live_view._capture_desktop_target(target) is None
    assert captures == []


def test_failed_identity_or_permission_refresh_discards_cached_pixels(monkeypatch):
    _clear_live_view()
    target = {"hwnd": 123, "pid": 456, "process_name": "notepad.exe", "process_create_time": 10.5, "title": "Notes"}
    live_view._DESKTOP_TARGETS["run-a"] = (time.monotonic(), target)
    live_view._FRAMES["run-a"] = (time.monotonic(), {"available": True, "image_base64": "old"})
    monkeypatch.setattr(live_view, "_capture_desktop_target", lambda _target: None)
    assert live_view.refresh_desktop_frame("run-a") == {"available": False}
    assert live_view.latest_frame("run-a") == {"available": False}

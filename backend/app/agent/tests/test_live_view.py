import asyncio
import base64
import json
import time
from io import BytesIO
from types import SimpleNamespace
from unittest.mock import AsyncMock, Mock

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


def test_browser_preview_matches_registered_page_and_never_reuses_stale_pixels(monkeypatch):
    from app.agent.harness.tool_policy import ToolPolicyDecision
    from app.agent.harness.tool_protocol import ToolCallResult
    from app.agent.harness.tool_runner import PreparedToolCall, ToolBatchRunner
    from app.agent.run_events import RunEventPublisher
    from app.agent.steering import SteeringInbox
    from app.agent.tool_registry import ToolRegistry

    run_id = "preview-run"
    events = asyncio.Queue()
    lifecycle = SimpleNamespace(
        conversation_id="preview-chat", durable_run=SimpleNamespace(run_id=run_id),
        outcome=None, pause_requested=False, publisher=RunEventPublisher(events, [0]),
    )
    registry = ToolRegistry([{
        "name": "mcp__chrome-devtools__capture_live_frame", "visible_to_model": False,
        "mcp_bridge": {"server_name": "chrome-devtools", "original_tool_name": "capture_live_frame", "skill": "browser-use"},
        "parameters": {"type": "object", "properties": {"pageId": {"type": "integer"}}},
    }])
    executor = AsyncMock()
    inbox = SteeringInbox("preview-chat", "session", run_id=run_id)
    runner = ToolBatchRunner(
        registry=registry, executor=executor, execution_gate=Mock(), memory=Mock(), client=Mock(), budget=Mock(),
        transcript=Mock(), lifecycle=lifecycle, observer=Mock(), steering=inbox, user_request=lambda: "open page",
        progress=str, max_parallel=1, max_identical_calls=10, stuck_rounds_limit=3, guard_blocks_limit=3,
    )
    monkeypatch.setattr("app.agent.durable.operation_execution.prepare_tool_operation", lambda *a, **kw: None)
    monkeypatch.setattr("app.agent.playbooks.record_tool_attempt", lambda *a: None)
    page = {"page_id": 7, "page_origin": "https://example.test", "page_phantom": True}
    preview = {"page_id": "7", "origin": "https://example.test"}
    pixels = BytesIO()
    Image.new("RGB", (8, 8), "blue").save(pixels, "PNG")

    async def finish(name="new_page", content=page, **fields):
        tool = "mcp__chrome-devtools__" + name
        prepared = PreparedToolCall("key", "call", tool, "step", None, {}, {}, ToolPolicyDecision(True))
        result = ToolCallResult.from_output(call_id="call", name=tool, output=json.dumps({
            "status": "ok", "structured_content": content, **fields,
        }))
        await runner._process_tool_result(prepared, result)
        event = events.get_nowait()
        assert event["event"] == "tool_end"
        return event["data"]

    async def capture(*, is_error=False, **overrides):
        content = {**page, "image_base64": base64.b64encode(pixels.getvalue()).decode(), **overrides}
        payload = {"structuredContent": content, "isError": is_error}
        executor.execute.return_value = SimpleNamespace(status="ok", output=json.dumps(payload))
        return await lifecycle.capture_browser_frame()

    async def scenario():
        assert (await finish())["browser_preview"] == preview
        assert "browser_preview" not in await finish("take_snapshot")
        assert "browser_preview" not in await finish(content={**page, "page_phantom": False})
        assert "browser_preview" not in await finish(content={**page, "page_origin": "https://example.test/private"})
        assert "browser_preview" not in await finish(status="error")
        assert "browser_preview" not in await finish(is_error=True)
        inbox.input_request_id = "waiting"
        assert await capture() == {"available": False}
        executor.execute.assert_not_awaited()
        inbox.input_request_id = None
        frame = await capture()
        assert frame["browser_preview"] == preview
        assert frame["available"] and frame["capture_mode"] == "browser_live"
        assert live_view.latest_frame(run_id)["available"]
        assert await capture(image_base64=base64.b64encode(b"invalid image").decode()) == {"available": False}
        assert await capture(image_base64="bad base64") == {"available": False}
        assert await capture(is_error=True) == {"available": False}
        assert await capture(page_id=8) == {"available": False}
        assert await capture(page_origin="https://other.test") == {"available": False}

    try:
        asyncio.run(scenario())
    finally:
        live_view.clear_run_view(run_id)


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

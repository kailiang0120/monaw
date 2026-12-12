from __future__ import annotations

import ctypes
import asyncio
import json
import os
import subprocess
import sys
import time
from pathlib import Path
from types import SimpleNamespace

import pytest
from PIL import Image

from app.skills.computer_use import background_capture


@pytest.fixture
def capture_win32(monkeypatch):
    released = []

    class DC:
        def __init__(self, label):
            self.label = label

        def CreateCompatibleDC(self):
            return DC("memory")

        def SelectObject(self, _bitmap):
            released.append(("select", self.label, _bitmap))
            return "previous_bitmap"

        def GetSafeHdc(self):
            return 456

        def DeleteDC(self):
            released.append(self.label)

    class Bitmap:
        def CreateCompatibleBitmap(self, _dc, _width, _height):
            pass

        def GetInfo(self):
            return {"bmWidth": 2, "bmHeight": 2}

        def GetBitmapBits(self, _all):
            return bytes((0, 0, 255, 0)) * 4  # opaque red pixels in BGRX

        def GetHandle(self):
            return 789

    gui = SimpleNamespace(
        IsWindow=lambda hwnd: hwnd == 123,
        IsIconic=lambda _hwnd: False,
        GetWindowRect=lambda _hwnd: (10, 20, 12, 22),
        GetWindowDC=lambda _hwnd: 321,
        ReleaseDC=lambda hwnd, dc: released.append(("release_dc", hwnd, dc)),
        DeleteObject=lambda handle: released.append(("delete_bitmap", handle)),
    )
    ui = SimpleNamespace(
        CreateDCFromHandle=lambda _handle: DC("source"),
        CreateBitmap=Bitmap,
    )
    monkeypatch.setitem(sys.modules, "win32gui", gui)
    monkeypatch.setitem(sys.modules, "win32ui", ui)
    return released


def test_capture_background_window_uses_printwindow_and_releases_resources(
    capture_win32, monkeypatch, tmp_path
):
    calls = []

    def print_window(hwnd, hdc, flags):
        calls.append((hwnd, hdc, flags))
        return 1

    monkeypatch.setattr(background_capture.ctypes, "windll", SimpleNamespace(
        user32=SimpleNamespace(PrintWindow=print_window)), raising=False)
    output = tmp_path / "capture.png"
    rect = background_capture.capture_background_window(123, output)

    assert rect == {"x": 10, "y": 20, "width": 2, "height": 2}
    assert calls == [(123, 456, 0x00000002)]
    with Image.open(output) as image:
        assert image.size == (2, 2)
        assert image.getpixel((0, 0)) == (255, 0, 0)
    assert capture_win32[0][:2] == ("select", "memory")
    assert capture_win32[0][2] != "previous_bitmap"
    assert capture_win32[1:] == [
        ("select", "memory", "previous_bitmap"), ("delete_bitmap", 789), "memory", "source",
        ("release_dc", 123, 321),
    ]


def test_printwindow_failure_releases_all_acquired_resources(capture_win32, monkeypatch, tmp_path):
    def print_window(_hwnd, _hdc, _flags):
        return 0

    monkeypatch.setattr(background_capture.ctypes, "windll", SimpleNamespace(
        user32=SimpleNamespace(PrintWindow=print_window)), raising=False)
    output = tmp_path / "capture.png"
    with pytest.raises(RuntimeError, match="PrintWindow could not capture"):
        background_capture.capture_background_window(123, output)

    assert not output.exists()
    assert capture_win32[0][:2] == ("select", "memory")
    assert capture_win32[1:] == [
        ("select", "memory", "previous_bitmap"), ("delete_bitmap", 789), "memory", "source",
        ("release_dc", 123, 321),
    ]


def test_in_memory_capture_returns_pixels_without_creating_a_file(capture_win32, monkeypatch, tmp_path):
    monkeypatch.setattr(background_capture.ctypes, "windll", SimpleNamespace(
        user32=SimpleNamespace(PrintWindow=lambda _hwnd, _hdc, _flags: 1)), raising=False)
    image, rect = background_capture.capture_background_window_image(123)
    assert rect == {"x": 10, "y": 20, "width": 2, "height": 2}
    assert image.getpixel((0, 0)) == (255, 0, 0)
    assert list(tmp_path.iterdir()) == []


def test_compatible_dc_allocation_failure_releases_window_and_source_dc(capture_win32, monkeypatch, tmp_path):
    ui = sys.modules["win32ui"]
    monkeypatch.setattr(ui, "CreateDCFromHandle", lambda _handle: (_ for _ in ()).throw(OSError("DC unavailable")))
    with pytest.raises(OSError, match="DC unavailable"):
        background_capture.capture_background_window(123, tmp_path / "capture.png")
    assert capture_win32 == [("release_dc", 123, 321)]


def test_minimized_window_is_rejected_without_allocating_gdi_resources(capture_win32, monkeypatch):
    gui = sys.modules["win32gui"]
    monkeypatch.setattr(gui, "IsIconic", lambda _hwnd: True)
    with pytest.raises(ValueError, match="minimized"):
        background_capture.capture_background_window_image(123)
    assert capture_win32 == []


@pytest.mark.skipif(sys.platform != "win32" or os.environ.get("MONAW_TEST_REAL_UIA") != "1",
                    reason="Opt in to the real Windows UIA acceptance test")
def test_real_background_window_trace_and_replay_without_foreground_change(monkeypatch, tmp_path):
    """Exercise a disposable native Edit control; policy grants are test-local."""
    import win32gui
    from app.agent.controller_policy import PermissionDecision
    from app.agent.playbooks import get_successful_trace, record_tool_attempt, replay_in_turn
    from app.skills.computer_use import tools, window_ops

    helper = tmp_path / "uia_fixture.py"
    ready = tmp_path / "hwnd.txt"
    title = f"Monaw UIA fixture {os.getpid()}"
    helper.write_text('''import sys
import win32api, win32con, win32gui
wc = win32gui.WNDCLASS()
wc.hInstance = win32api.GetModuleHandle(None)
wc.lpszClassName = 'MonawUiaFixture'
wc.lpfnWndProc = win32gui.DefWindowProc
win32gui.RegisterClass(wc)
hwnd = win32gui.CreateWindowEx(win32con.WS_EX_NOACTIVATE,
    wc.lpszClassName, sys.argv[2], win32con.WS_OVERLAPPEDWINDOW, -4000, -4000, 500, 250,
    0, 0, wc.hInstance, None)
win32gui.CreateWindowEx(0, 'Edit', '', win32con.WS_CHILD | win32con.WS_VISIBLE | win32con.WS_BORDER,
    20, 20, 300, 30, hwnd, 101, wc.hInstance, None)
win32gui.ShowWindow(hwnd, win32con.SW_SHOWNOACTIVATE)
open(sys.argv[1], 'w').write(str(hwnd))
win32gui.PumpMessages()
''', encoding="utf-8")
    foreground = win32gui.GetForegroundWindow()
    process = subprocess.Popen([sys.executable, str(helper), str(ready), title],
                               creationflags=subprocess.CREATE_NO_WINDOW)
    try:
        deadline = time.monotonic() + 15
        while not ready.exists() and process.poll() is None and time.monotonic() < deadline:
            time.sleep(0.05)
        assert ready.exists(), "fixture window did not start"
        hwnd = int(ready.read_text())
        assert win32gui.GetForegroundWindow() == foreground
        monkeypatch.setattr(window_ops, "_gate", lambda *_args, **_kwargs: PermissionDecision(allowed=True))
        monkeypatch.setattr(window_ops, "get_effective_app_rule", lambda *_args: None)
        monkeypatch.setattr(tools, "resolve_permission", lambda *_args, **_kwargs: PermissionDecision(allowed=True))
        monkeypatch.setattr("app.agent.action_security.authorize_action", lambda *_args, **_kwargs: None)
        screenshot_window = window_ops._ctrl_screenshot_window
        # The default path must reach the real control without asking for pixels.
        monkeypatch.setattr(window_ops, "_ctrl_screenshot_window", lambda **kw: pytest.fail("Unexpected window capture"))
        state = json.loads(tools._computer_functions_get_window_state(hwnd=hwnd))
        assert state["status"] == "ok", state
        assert state["screenshot"]["status"] == "skipped"
        element = next(item for item in state["uia"]["elements"] if item.get("control_type") == "Edit")
        assert element.get("automation_id")
        action = {"type": "set_value", "element_index": element["index"], "value": "first"}
        args = {"state_id": state["state_id"], "actions": [action]}
        result = json.loads(tools._computer_functions_act(**args))
        assert result["status"] == "ok", result
        assert result["after_state"]["screenshot"]["status"] == "skipped"
        first_image, _ = background_capture.capture_background_window_image(hwnd)
        record_tool_attempt("real-uia-acceptance", "write fixture", "computer_functions_act", args, json.dumps(result), "ok")
        trace = get_successful_trace("real-uia-acceptance")
        assert not trace["compile_blocker"] and len(trace["steps"]) == 1
        trace["steps"][0]["args_template"]["action"]["value"] = "replayed"
        book = {"name": "Fixture", "trigger_intent": "write fixture", "steps": trace["steps"]}

        class Runner:
            lifecycle = SimpleNamespace(review_requested=False)
            outputs = []
            async def replay_playbook_steps(self, calls):
                call = calls[0]
                fn = tools._computer_functions_get_window_state if call["name"] == "computer_functions_get_window_state" else tools._computer_functions_act
                output = fn(**call["arguments"])
                self.outputs.append(output)
                return [{"status": "complete", "output": output}]

        runner = Runner()
        replay = asyncio.run(replay_in_turn(book, {}, runner))
        assert replay["status"] == "ok", (replay, runner.outputs)
        after = json.loads(tools._computer_functions_get_window_state(hwnd=hwnd, include_text=True, include_screenshot=False))
        assert next(item for item in after["uia"]["elements"] if item.get("control_type") == "Edit")["value"] == "replayed"
        from PIL import ImageChops
        replay_image, _ = background_capture.capture_background_window_image(hwnd)
        assert ImageChops.difference(first_image, replay_image).getbbox() is not None, "Background capture did not reflect the edited control"

        class RepairModel:
            calls = 0
            _supports_vision = True
            async def chat(self, **kwargs):
                self.calls += 1
                images = kwargs["messages"][0]["images"]
                assert len(images) == 1 and Path(images[0]["path"]).parent == tmp_path
                return json.dumps({"locator": {"automation_id": element["automation_id"], "control_type": "Edit"}})

        monkeypatch.setattr(window_ops, "_ctrl_screenshot_window", screenshot_window)
        monkeypatch.setattr(window_ops, "configured_screenshots_dir", lambda: tmp_path)
        monkeypatch.setattr("app.agent.output_workspace.configured_screenshots_dir", lambda: tmp_path)
        book["steps"][0]["args_template"]["element_locator"]["automation_id"] = "old-id"
        book["steps"][0]["args_template"]["action"]["value"] = "repaired"
        runner.llm_client = RepairModel()
        repaired = asyncio.run(replay_in_turn(book, {}, runner))
        assert repaired["status"] == "ok" and runner.llm_client.calls == 1, repaired
        after = json.loads(tools._computer_functions_get_window_state(hwnd=hwnd, include_text=True, include_screenshot=False))
        assert next(item for item in after["uia"]["elements"] if item.get("control_type") == "Edit")["value"] == "repaired"

        edit = next(item for item in after["uia"]["elements"] if item.get("control_type") == "Edit")
        batch_args = {"state_id": after["state_id"], "actions": [
            {"type": "set_value", "element_index": edit["index"], "value": "batch one"},
            {"type": "set_value", "element_index": edit["index"], "value": "batch two"},
        ]}
        batch_result = json.loads(tools._computer_functions_act(**batch_args))
        assert batch_result["status"] == "ok", batch_result
        record_tool_attempt("real-uia-batch", "write batch", "computer_functions_act", batch_args, json.dumps(batch_result), "ok")
        batch_trace = get_successful_trace("real-uia-batch")
        assert not batch_trace["compile_blocker"] and len(batch_trace["steps"]) == 2
        batch_book = {"name": "Batch", "trigger_intent": "write batch", "steps": batch_trace["steps"]}
        batch_replay = asyncio.run(replay_in_turn(batch_book, {}, runner))
        assert batch_replay["status"] == "ok", batch_replay
        after_batch = json.loads(tools._computer_functions_get_window_state(hwnd=hwnd, include_text=True, include_screenshot=False))
        assert next(item for item in after_batch["uia"]["elements"] if item.get("control_type") == "Edit")["value"] == "batch two"
        image, _rect = background_capture.capture_background_window_image(hwnd)
        assert image.width > 0 and image.height > 0
        assert image.getbbox() is not None, "PrintWindow returned a completely black image"
        assert win32gui.GetForegroundWindow() == foreground
    finally:
        process.terminate()
        process.wait(timeout=10)

from __future__ import annotations

import json
from types import SimpleNamespace

import pytest

from app.agent.controller_policy import PermissionDecision
from app.skills.computer_use import tools as computer_tools
from app.skills.computer_use.session import store_state


def _state_for_window(monkeypatch, window):
    from app.agent import controller_policy
    from app.agent.settings_store import AgentSettings
    settings = AgentSettings()
    settings.permissions.mode = "full_access"
    settings.permissions.allow_screen_fallback = True
    monkeypatch.setattr(controller_policy, "_load_runtime_settings", lambda: settings)
    uia = {"status": "ok", "elements": [{"index": 0, "name": "Editor"}], "limit": 100}
    monkeypatch.setattr(computer_tools.window_ops, "_uia_interact_app", lambda *a, **k: json.dumps(uia))
    monkeypatch.setattr(computer_tools, "_computer_functions_get_window_state", lambda **k: '{"status":"error","reason_code":"observation_failed"}')
    monkeypatch.setattr(computer_tools.window_ops, "_focused_control", lambda: None)
    monkeypatch.setattr(computer_tools.window_ops, "_focused_text_entry_error", lambda _: None)
    return store_state(window=window, screenshot={"status": "skipped"}, uia=uia)


@pytest.fixture
def observe_window(monkeypatch, tmp_path):
    from PIL import Image
    shot = tmp_path / "shot.png"
    Image.new("RGB", (50, 50)).save(shot)
    window = {
        "hwnd": 123,
        "title": "Untitled - Notepad",
        "process_name": "notepad.exe",
        "rect": {"x": 10, "y": 20, "width": 400, "height": 300},
    }
    monkeypatch.setattr(computer_tools, "_resolve_window", lambda **_kwargs: {"status": "ok", "window": window})
    calls = []
    controls = {"status": "ok", "elements": [{"index": 1, "name": "File"}]}

    def read(app, action, params, **kwargs):
        assert app == "notepad.exe" and action == "get_elements" and params["hwnd"] == 123
        calls.append("tree")
        return json.dumps(controls)

    def capture(**kwargs):
        calls.append("image")
        return json.dumps({"status": "ok", "path": str(shot), "region": {"x": 10, "y": 20}})

    monkeypatch.setattr(computer_tools.window_ops, "_ctrl_screenshot_window", capture)
    monkeypatch.setattr(computer_tools.window_ops, "_uia_interact_app", read)
    monkeypatch.setattr(computer_tools.desktop_runtime, "screen_info", lambda: json.dumps({"status": "ok"}))
    monkeypatch.setattr(computer_tools, "_active_window", lambda: {"hwnd": 123})

    return calls, controls, shot


def test_computer_functions_get_window_state_returns_state_id(observe_window):
    calls, _, shot = observe_window
    result = json.loads(computer_tools._computer_functions_get_window_state(include_screenshot=True))

    assert calls == ["tree", "image"]
    assert result["status"] == "ok"
    assert result["state_id"].startswith("cfs_")
    assert result["window"]["hwnd"] == 123
    assert result["screenshot"]["path"] == str(shot)
    assert result["uia"]["elements"][0]["name"] == "File"


def test_registered_window_tool_defaults_to_automatic_fallback():
    tools = []
    computer_tools.register_tools(tools)
    tool = next(tool for tool in tools if tool["name"] == "computer_functions_get_window_state")
    params = tool["parameters"]["properties"]
    assert params["include_text"]["default"] is True
    assert "default" not in params["include_screenshot"]


def test_default_observation_and_action_use_only_the_control_tree(observe_window, monkeypatch):
    calls, _, _ = observe_window
    monkeypatch.setattr(computer_tools, "_permission_for_batch", lambda *a, **kw: None)
    monkeypatch.setattr(computer_tools, "_dispatch_batch_action", lambda *a: {"status": "ok"})
    state = json.loads(computer_tools._computer_functions_get_window_state(hwnd=123, app="alias"))
    assert state["screenshot"]["status"] == "skipped" and calls == ["tree"]
    result = json.loads(computer_tools._computer_functions_act(
        actions=[{"type": "invoke", "element_index": 1}], state_id=state["state_id"]))
    assert result["status"] == "ok"
    assert result["after_state"]["uia"]["elements"][0]["name"] == "File"
    assert result["after_state"]["screenshot"]["status"] == "skipped"
    assert calls == ["tree", "tree", "tree"]


def test_observation_after_an_action_can_fall_back_to_an_image(observe_window, monkeypatch):
    calls, controls, shot = observe_window
    state = json.loads(computer_tools._computer_functions_get_window_state(hwnd=123))

    def open_canvas(*args):
        controls["elements"] = []
        return {"status": "ok"}

    monkeypatch.setattr(computer_tools, "_permission_for_batch", lambda *a, **kw: None)
    monkeypatch.setattr(computer_tools, "_dispatch_batch_action", open_canvas)
    result = json.loads(computer_tools._computer_functions_act(
        actions=[{"type": "invoke", "element_index": 1}], state_id=state["state_id"]))
    assert result["after_state"]["screenshot"]["path"] == str(shot)
    assert calls == ["tree", "tree", "tree", "image"]


@pytest.mark.parametrize("response", [
    {"status": "error", "reason_code": "uia_unavailable"},
    {"status": "ok", "elements": []},
    {"status": "ok", "elements": [{"control_type": "Pane", "bounds": {"width": 50}}]},
    {"status": "ok", "elements": None},
])
def test_default_capture_falls_back_only_when_controls_are_unusable(observe_window, response):
    calls, controls, shot = observe_window
    controls.clear()
    controls.update(response)
    state = json.loads(computer_tools._computer_functions_get_window_state())
    assert state["status"] == "ok" and state["screenshot"]["path"] == str(shot)
    assert calls == ["tree", "image"]


@pytest.mark.parametrize("status", ["blocked", "denied", "cancelled", "pending_access_grant", "pending_approval"])
def test_control_gate_cannot_trigger_a_screenshot(observe_window, status):
    calls, controls, _ = observe_window
    controls["status"] = status
    state = json.loads(computer_tools._computer_functions_get_window_state())
    assert state["status"] == status and calls == ["tree"]


def test_explicit_tree_only_does_not_fall_back_or_allow_blind_clicks(observe_window, monkeypatch):
    calls, controls, _ = observe_window
    controls["elements"] = []
    state = json.loads(computer_tools._computer_functions_get_window_state(include_screenshot=False))
    assert state["screenshot"]["status"] == "skipped" and calls == ["tree"]
    monkeypatch.setattr(computer_tools, "_permission_for_batch", lambda *a, **kw: None)
    result = json.loads(computer_tools._computer_functions_act(
        actions=[{"type": "click", "x": 2, "y": 3}], state_id=state["state_id"]))
    assert result["reason_code"] == "state_required" and result["completed_actions"] == 0


def test_explicit_screenshot_only_for_visual_repair(observe_window):
    calls, _, shot = observe_window
    state = json.loads(computer_tools._computer_functions_get_window_state(include_screenshot=True, include_text=False))
    assert calls == ["image"] and state["screenshot"]["path"] == str(shot)


def test_computer_functions_get_window_blocks_sensitive_hwnd(monkeypatch):
    monkeypatch.setattr(
        computer_tools,
        "get_window_rect",
        lambda **_kwargs: {
            "status": "ok",
            "window": {
                "hwnd": 123,
                "title": "Command Prompt",
                "process_name": "cmd.exe",
                "rect": {"x": 0, "y": 0, "width": 600, "height": 400},
            },
        },
    )

    result = json.loads(computer_tools._computer_functions_get_window(hwnd=123))

    assert result["status"] == "blocked"
    assert result["reason_code"] == "blocked_app"


def test_computer_functions_act_batches_after_one_focus(monkeypatch):
    window = {
        "hwnd": 123,
        "title": "Untitled - Notepad",
        "process_name": "notepad.exe",
        "rect": {"x": 100, "y": 200, "width": 400, "height": 300},
    }
    events: list[tuple] = []
    monkeypatch.setattr(computer_tools, "_resolve_window", lambda **_kwargs: {"status": "ok", "window": window})
    monkeypatch.setattr(
        computer_tools.desktop_runtime,
        "focus_window",
        lambda **_kwargs: events.append(("focus", _kwargs.get("hwnd"))) or json.dumps({"status": "focused"}),
    )
    monkeypatch.setattr(
        computer_tools.window_ops,
        "_precision_click",
        lambda x, y, *_args, **_kwargs: events.append(("click", x, y)) or json.dumps({"status": "ok"}),
    )
    monkeypatch.setattr(
        computer_tools.window_ops,
        "_screen_type",
        lambda text, **_kwargs: events.append(("type", text)) or json.dumps({"status": "ok"}),
    )
    monkeypatch.setattr(computer_tools, "_active_window", lambda: {"hwnd": 123})

    result = json.loads(
        computer_tools._computer_functions_act(
            window=window,
            state_id=_state_for_window(monkeypatch, window),
            actions=[
                {"type": "click", "x": 20, "y": 30},
                {"type": "type_text", "text": "hello"},
            ],
            _bypass_gate=True,
        )
    )

    assert result["status"] == "ok"
    assert events == [("focus", 123), ("click", 20.0, 30.0), ("type", "hello")]


def test_computer_functions_act_blocks_coordinate_action_when_screen_fallback_disabled(monkeypatch):
    window = {"hwnd": 123, "title": "Notepad", "process_name": "notepad.exe"}
    monkeypatch.setattr(computer_tools, "_resolve_window", lambda **_kwargs: {"status": "ok", "window": window})
    monkeypatch.setattr(computer_tools, "is_screen_fallback_allowed", lambda *_a, **_k: False)
    # The coordinate primitive is dispatched with _bypass_gate=True, so if the batch
    # gate failed to re-check screen fallback this click would execute.
    monkeypatch.setattr(
        computer_tools.window_ops,
        "_precision_click",
        lambda *a, **k: (_ for _ in ()).throw(AssertionError("click must be gated by screen fallback")),
    )

    result = json.loads(
        computer_tools._computer_functions_act(
            window=window,
            actions=[{"type": "click", "x": 1, "y": 2}],
        )
    )

    assert result["status"] == "blocked"
    assert result["reason_code"] == "screen_fallback_disabled"


def test_is_blocked_window_uses_title_when_process_name_missing():
    # Elevated/admin windows surface with an empty process_name; the terminal must
    # still be blocked via its title rather than escaping the blocklist.
    assert computer_tools._is_blocked_window("", "Administrator: Command Prompt") is True
    assert computer_tools._is_blocked_window("", "Windows PowerShell") is True
    assert computer_tools._is_blocked_window("", "Untitled - Notepad") is False
    assert computer_tools._is_blocked_window("cmd.exe", "") is True
    assert computer_tools._is_blocked_window("notepad.exe", "Command Prompt") is False


def test_computer_functions_act_rejects_stale_state_id():
    result = json.loads(
        computer_tools._computer_functions_act(
            state_id="cfs_missing",
            actions=[{"type": "set_value", "element_index": 1, "value": "x"}],
            _bypass_gate=True,
        )
    )

    assert result["status"] == "error"
    assert result["reason_code"] == "stale_state"


def test_computer_functions_act_blocks_terminal_launch():
    result = json.loads(
        computer_tools._computer_functions_act(
            actions=[{"type": "launch_app", "app": "cmd.exe"}],
            _bypass_gate=True,
        )
    )

    assert result["status"] == "blocked"
    assert result["reason_code"] == "blocked_app"


def test_window_discovery_hydrates_geometry_and_identity(monkeypatch):
    monkeypatch.setattr(computer_tools, "_list_visible_windows", lambda: [
        {"hwnd": 123, "title": "Notes", "process_name": "notepad.exe"}])
    canonical = {"hwnd": 123, "title": "Notes", "process_name": "notepad.exe", "pid": 10,
                 "dpi": 144, "process_create_time": 1.5, "rect": {"x": -500, "y": 20, "width": 400, "height": 300}}
    monkeypatch.setattr(computer_tools, "get_window_rect", lambda **k: {"status": "ok", "window": canonical})
    result = json.loads(computer_tools._computer_functions_get_window(title="Notes"))
    assert result["window"] == {**canonical, "app": "notepad.exe"}


def test_computer_functions_act_approval_payload_contains_batch(monkeypatch):
    from app.agent.settings_store import AgentSettings
    import app.agent.approval_broker as broker
    real_create = broker.create_ticket
    monkeypatch.setattr("app.agent.controller_policy._load_runtime_settings", lambda: AgentSettings())
    window = {"hwnd": 123, "title": "Notepad", "process_name": "notepad.exe"}
    captured = {}
    monkeypatch.setattr(computer_tools, "_resolve_window", lambda **_kwargs: {"status": "ok", "window": window})
    monkeypatch.setattr(computer_tools, "is_screen_fallback_allowed", lambda *_a, **_k: True)
    monkeypatch.setattr(
        computer_tools,
        "resolve_permission",
        lambda *_args, **_kwargs: PermissionDecision(
            allowed=True,
            requires_confirmation=True,
            reason="confirm",
            reason_code="confirmation_required",
        ),
    )

    def fake_create_ticket(**kwargs):
        captured.update(kwargs)
        return real_create(**kwargs)

    monkeypatch.setattr(broker, "create_ticket", fake_create_ticket)

    result = json.loads(
        computer_tools._computer_functions_act(
            window=window,
            actions=[{"type": "click", "x": 1, "y": 2}],
        )
    )

    assert result["status"] == "pending_approval"
    assert captured["tool_name"] == "computer_functions_act"
    assert captured["payload"]["args"]["window"]["hwnd"] == 123
    assert captured["payload"]["args"]["actions"] == [{"type": "click", "x": 1, "y": 2}]


def test_computer_functions_act_launch_uses_batch_approval(monkeypatch):
    from app.agent.settings_store import AgentSettings
    import app.agent.approval_broker as broker
    real_create = broker.create_ticket
    monkeypatch.setattr("app.agent.controller_policy._load_runtime_settings", lambda: AgentSettings())
    captured = {}
    launch_calls = []
    monkeypatch.setattr(
        computer_tools,
        "resolve_permission",
        lambda *_args, **_kwargs: PermissionDecision(
            allowed=True,
            requires_confirmation=True,
            reason="confirm",
            reason_code="confirmation_required",
        ),
    )
    monkeypatch.setattr(
        computer_tools.desktop_runtime,
        "launch_app",
        lambda *args, **kwargs: launch_calls.append((args, kwargs)) or json.dumps({"status": "launched"}),
    )

    def fake_create_ticket(**kwargs):
        captured.update(kwargs)
        return real_create(**kwargs)

    monkeypatch.setattr(broker, "create_ticket", fake_create_ticket)

    result = json.loads(
        computer_tools._computer_functions_act(
            actions=[{"type": "launch_app", "app": "notepad"}],
        )
    )

    assert result["status"] == "pending_approval"
    assert captured["tool_name"] == "computer_functions_act"
    assert captured["target_app"] == "notepad"
    assert captured["payload"]["args"]["actions"] == [{"type": "launch_app", "app": "notepad"}]
    assert launch_calls == []



def test_computer_functions_act_enforces_batch_limit(monkeypatch):
    actions = [{"type": "press_key", "key": "tab"} for _ in range(computer_tools._MAX_ACTIONS_PER_BATCH + 1)]

    result = json.loads(computer_tools._computer_functions_act(actions=actions, _bypass_gate=True))

    assert result["status"] == "error"
    assert result["reason_code"] == "action_batch_limit_exceeded"


def test_computer_functions_act_blocks_credential_like_text_entry():
    result = json.loads(
        computer_tools._computer_functions_act(
            actions=[{"type": "type_text", "text": "secret", "label": "Password"}],
            _bypass_gate=True,
        )
    )

    assert result["status"] == "blocked"
    assert result["reason_code"] == "credential_entry_restricted"


def test_computer_functions_clipboard_blocks_non_interactive(monkeypatch):
    monkeypatch.setattr(computer_tools, "current_interactive", lambda: False)
    monkeypatch.setattr(
        computer_tools.window_ops,
        "_ctrl_clipboard",
        lambda *a, **k: (_ for _ in ()).throw(AssertionError("clipboard should be blocked")),
    )

    result = json.loads(computer_tools._computer_functions_clipboard("read"))

    assert result["status"] == "blocked"
    assert result["reason_code"] == "clipboard_non_interactive_restricted"


def test_computer_functions_act_invalidates_on_focus_change(monkeypatch):
    window = {"hwnd": 123, "title": "Notepad", "process_name": "notepad.exe"}
    monkeypatch.setattr(computer_tools, "_resolve_window", lambda **_kwargs: {"status": "ok", "window": window})
    monkeypatch.setattr(
        computer_tools.desktop_runtime,
        "focus_window",
        lambda **_kwargs: json.dumps({"status": "focused"}),
    )
    monkeypatch.setattr(computer_tools, "_active_window", lambda: {"hwnd": 999})

    result = json.loads(
        computer_tools._computer_functions_act(
            window=window,
            state_id=_state_for_window(monkeypatch, window),
            actions=[{"type": "click", "x": 1, "y": 2}],
            _bypass_gate=True,
        )
    )

    assert result["status"] == "blocked"
    assert result["results"][0]["reason_code"] == "target_focus_changed"


def test_computer_functions_clipboard_writes_plain_text_and_refuses_credentials(monkeypatch):
    # A stale constant name made every write fail with a NameError.
    written = []
    monkeypatch.setattr(computer_tools, "current_interactive", lambda: True)
    monkeypatch.setattr(computer_tools.window_ops, "_ctrl_clipboard",
                        lambda action="read", text="": written.append((action, text)) or json.dumps({"status": "ok"}))

    assert json.loads(computer_tools._computer_functions_clipboard("write", "monaw clipboard test"))["status"] == "ok"
    blocked = json.loads(computer_tools._computer_functions_clipboard("write", "my API key is sk-123"))

    assert written == [("write", "monaw clipboard test")]
    assert blocked["reason_code"] == "credential_clipboard_restricted"


@pytest.mark.parametrize("minimized,shown", [(False, []), (True, [(77, 9)])])
def test_focusing_restores_only_minimized_windows(monkeypatch, minimized, shown):
    import sys
    calls = []
    gui = SimpleNamespace(
        IsWindow=lambda _h: True, IsWindowVisible=lambda _h: True, IsIconic=lambda _h: minimized,
        GetWindowText=lambda _h: "Report", GetForegroundWindow=lambda: 77, SetForegroundWindow=lambda _h: None,
        ShowWindow=lambda hwnd, command: calls.append((hwnd, command)),
    )
    monkeypatch.setitem(sys.modules, "win32gui", gui)
    monkeypatch.setitem(sys.modules, "win32con", SimpleNamespace(SW_RESTORE=9))
    monkeypatch.setitem(sys.modules, "win32process", SimpleNamespace(GetWindowThreadProcessId=lambda _h: (1, 42)))
    monkeypatch.setattr(computer_tools.desktop_runtime, "_window_meta", lambda *_a: {"hwnd": 77, "title": "Report"})
    monkeypatch.setattr(computer_tools.desktop_runtime._audit, "log", lambda *_a, **_k: None)
    result = json.loads(computer_tools.desktop_runtime.focus_window(hwnd=77, _bypass_gate=True))
    assert result["status"] == "focused"
    assert calls == shown


@pytest.fixture
def default_permissions(monkeypatch):
    from app.agent.settings_store import AgentSettings
    monkeypatch.setattr("app.agent.controller_policy._load_runtime_settings", lambda: AgentSettings())


def test_launch_arguments_are_approved_before_the_batch_starts(monkeypatch, default_permissions):
    launched = []
    monkeypatch.setattr(computer_tools.desktop_runtime, "launch_app",
                        lambda *args, **kwargs: launched.append(args) or json.dumps({"status": "launched"}))
    plain = {"type": "launch_app", "app": "notepad"}
    assert json.loads(computer_tools._computer_functions_act(actions=[plain]))["status"] == "ok"
    assert len(launched) == 1

    result = json.loads(computer_tools._computer_functions_act(actions=[plain, {**plain, "args": "C:/notes/a.txt"}]))
    assert result["status"] == "pending_approval"
    assert len(launched) == 1

    from app.agent.approval_broker import approve_ticket
    from app.agent.execution_resume import resume_approved_ticket
    resumed = resume_approved_ticket(approve_ticket(result["ticket_id"]))
    assert resumed.status.value == "applied", resumed.execution_result
    assert len(launched) == 3


def test_diagnose_does_not_offer_to_launch_a_blocked_app(default_permissions):
    result = json.loads(computer_tools._computer_functions_diagnose("powershell"))
    assert result["policy"]["blocked"] is True
    assert "not allowed" in result["next_step"]


def test_process_list_applies_sort_and_limit_to_every_process(monkeypatch):
    import psutil
    monkeypatch.setattr(psutil, "process_iter", lambda _attrs: [
        SimpleNamespace(info={"pid": n, "name": f"app{n:03}.exe", "status": "running",
                              "memory_info": SimpleNamespace(rss=n * 1024 * 1024)}) for n in range(120)])
    result = json.loads(computer_tools._computer_functions_list_processes(sort_by="name", limit=100))
    assert (result["count"], result["total"]) == (100, 120)
    assert result["processes"][0]["name"] == "app000.exe"


@pytest.mark.parametrize("failure,reason", [("AccessDenied", "process_access_denied"), ("NoSuchProcess", "process_not_found")])
def test_terminating_nothing_is_an_error(monkeypatch, failure, reason):
    import psutil

    def terminate():
        raise getattr(psutil, failure)(4242)

    monkeypatch.setattr(psutil, "process_iter", lambda _attrs: [
        SimpleNamespace(info={"pid": 4242, "name": "sample.exe"}, terminate=terminate)])
    monkeypatch.setattr(computer_tools._audit, "log", lambda *_a, **_k: None)
    result = json.loads(computer_tools._terminate_process("sample"))
    assert (result["status"], result["reason_code"]) == ("error", reason)

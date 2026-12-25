import json
import os
import sys
import time
from pathlib import Path
from types import SimpleNamespace

import pytest

from app.agent.sandbox.models import SandboxDecision
from app.skills.exec import tools as exec_tools


def _central_permissions(monkeypatch, mode="default"):
    from app.agent.settings_store import AgentSettings
    from app.agent import controller_policy
    settings = AgentSettings()
    settings.permissions.mode = mode
    monkeypatch.setattr(controller_policy, "_load_runtime_settings", lambda: settings)


def test_exec_default_workdir_uses_agent_workspace(monkeypatch, tmp_path):
    monkeypatch.setattr(exec_tools, "WORKSPACE_DIR", tmp_path)

    assert exec_tools._effective_workdir("") == str(tmp_path)


def test_exec_tool_returns_pending_approval(monkeypatch):
    _central_permissions(monkeypatch)
    monkeypatch.setattr(
        exec_tools,
        "resolve_permission",
        lambda *_args, **_kwargs: SimpleNamespace(
            blocked=False,
            requires_access_grant=False,
            requires_confirmation=True,
            reason="approval required",
            reason_code="confirmation_required",
            policy_source="settings.json",
        ),
    )
    monkeypatch.setattr(
        exec_tools,
        "create_ticket",
        lambda **_kwargs: SimpleNamespace(id="ticket-123"),
    )

    result = json.loads(exec_tools.exec_tool("Write-Host hi"))

    assert result["status"] == "pending_approval"
    from app.agent.approval_broker import get_ticket
    assert get_ticket(result["ticket_id"]).authorization_binding


def test_host_tool_approval_preserves_sandbox_reason(monkeypatch, tmp_path):
    _central_permissions(monkeypatch)
    import app.agent.approval_broker as broker
    real_create = broker.create_ticket
    captured = {}
    monkeypatch.setattr(
        exec_tools,
        "build_sandbox_decision",
        lambda **_kwargs: SandboxDecision(
            allowed=True,
            required=False,
            profile="standard",
            backend="local_restricted",
            mode="auto",
            security_label="advisory",
            network="deny",
            network_enforcement="advisory",
            write_strategy="copy_out",
            requested_shell="auto",
            effective_shell="powershell",
            filesystem_policy="host",
            explicit_approval_required=True,
            reason="The pinned Docker image does not provide 'git'; this command will use the advisory host runner after explicit approval",
            reason_code="docker_host_tool_fallback_requires_approval",
        ),
    )
    monkeypatch.setattr(
        exec_tools,
        "resolve_permission",
        lambda *_args, **_kwargs: SimpleNamespace(
            blocked=False,
            requires_access_grant=False,
            requires_confirmation=True,
            reason="",
            reason_code="allowed",
            policy_source="settings.json",
        ),
    )

    def fake_create_ticket(**kwargs):
        captured.update(kwargs)
        return real_create(**kwargs)

    monkeypatch.setattr(broker, "create_ticket", fake_create_ticket)

    result = json.loads(
        exec_tools.exec_tool("git status", workdir=str(tmp_path))
    )

    assert result["status"] == "pending_approval"
    assert result["sandbox"]["reason_code"] == "docker_host_tool_fallback_requires_approval"
    assert "'git'" in result["sandbox"]["reason"]
    assert captured["reason"] == result["reason"]


def test_exec_approval_ticket_redacts_env_values(monkeypatch):
    _central_permissions(monkeypatch)
    import app.agent.approval_broker as broker
    real_create = broker.create_ticket
    monkeypatch.setattr(
        exec_tools,
        "resolve_permission",
        lambda *_args, **_kwargs: SimpleNamespace(
            blocked=False,
            requires_access_grant=False,
            requires_confirmation=True,
            reason="approval required",
            reason_code="confirmation_required",
            policy_source="settings.json",
        ),
    )
    captured = {}

    def fake_create_ticket(**kwargs):
        captured.update(kwargs)
        return real_create(**kwargs)

    monkeypatch.setattr(broker, "create_ticket", fake_create_ticket)

    result = json.loads(
        exec_tools.exec_tool(
            "Write-Host hi",
            env={"MONAW_TEST_VALUE": "super-secret"},
        )
    )
    ticket_args = captured["payload"]["args"]

    assert result["env_keys"] == ["MONAW_TEST_VALUE"]
    assert ticket_args["env"] == {"MONAW_TEST_VALUE": "<redacted>"}
    assert ticket_args["sandbox"]["env_inheritance"] == "scrubbed"
    assert "super-secret" not in json.dumps(captured["payload"])


def test_exec_tool_runs_command(monkeypatch, tmp_path):
    _central_permissions(monkeypatch, "full_access")
    from app.agent.settings_store import AgentSettings
    from app.agent.sandbox.models import SandboxCapabilities, SandboxBackendCapability
    settings = AgentSettings()
    settings.sandbox.mode = "host"
    monkeypatch.setattr(exec_tools, "_ACTIVE_SETTINGS", settings)
    monkeypatch.setattr("app.agent.sandbox.manager.probe_capabilities", lambda _settings: SandboxCapabilities(
        docker=SandboxBackendCapability(backend="docker", enabled=False, available=False, security_label="strong", network_enforcement="enforced"),
        local_restricted=SandboxBackendCapability(backend="local_restricted", enabled=False, available=False, security_label="advisory", network_enforcement="advisory")))
    monkeypatch.setattr(
        exec_tools,
        "build_sandbox_decision",
        lambda **_kwargs: SandboxDecision(
            allowed=True,
            required=False,
            profile="standard",
            backend="local_direct",
            mode="host",
            security_label="none",
            network="deny",
            network_enforcement="none",
            write_strategy="direct_rw",
            filesystem_policy="host",
            reason_code="allowed",
        ),
    )
    monkeypatch.setattr(
        exec_tools,
        "resolve_permission",
        lambda *_args, **_kwargs: SimpleNamespace(
            blocked=False,
            requires_access_grant=False,
            requires_confirmation=False,
            reason="",
            reason_code="allowed",
            policy_source="settings.json",
        ),
    )

    result = json.loads(
        exec_tools.exec_tool(
            "Write-Host hello",
            shell="powershell",
            workdir=str(tmp_path),
        )
    )

    assert result["status"] == "ok"
    assert result["exit_code"] == 0
    assert result["stdout"] == "hello\n"
    assert result["duration_ms"] >= 0


def test_legacy_bypass_argument_does_not_bypass_central_confirmation(monkeypatch, tmp_path):
    _central_permissions(monkeypatch)
    class NoExecutionManager:
        def __init__(self, *_args, **_kwargs):
            raise AssertionError("An unapproved legacy bypass must not reach execution")
    monkeypatch.setattr(exec_tools, "SandboxManager", NoExecutionManager)
    monkeypatch.setattr(
        exec_tools,
        "resolve_permission",
        lambda *_args, **_kwargs: SimpleNamespace(
            blocked=False,
            requires_access_grant=False,
            requires_confirmation=True,
            reason="approval required",
            reason_code="confirmation_required",
            policy_source="settings.json",
        ),
    )

    result = json.loads(
        exec_tools.exec_tool(
            "Write-Host approved",
            workdir=str(tmp_path),
            _bypass_gate=True,
        )
    )

    assert result["status"] == "pending_approval"
    from app.agent.approval_broker import get_ticket
    assert get_ticket(result["ticket_id"]).authorization_binding


def test_exec_session_start_poll_and_stop(monkeypatch, tmp_path):
    _central_permissions(monkeypatch, "full_access")
    monkeypatch.setattr(
        exec_tools,
        "build_sandbox_decision",
        lambda **_kwargs: SandboxDecision(
            allowed=True,
            required=False,
            profile="standard",
            backend="local_direct",
            mode="host",
            security_label="none",
            network="deny",
            network_enforcement="none",
            write_strategy="direct_rw",
            reason_code="allowed",
        ),
    )
    monkeypatch.setattr(
        exec_tools,
        "resolve_permission",
        lambda *_args, **_kwargs: SimpleNamespace(
            blocked=False,
            requires_access_grant=False,
            requires_confirmation=False,
            reason="",
            reason_code="allowed",
            policy_source="settings.json",
        ),
    )

    shell = "cmd" if os.name == "nt" else "bash"
    started = json.loads(
        exec_tools.exec_start(
            "echo hello",
            shell=shell,
            workdir=str(tmp_path),
        )
    )

    assert started["status"] == "running"
    assert started["command_id"]

    command_id = started["command_id"]
    # Windows PowerShell process startup can exceed one second on loaded CI.
    deadline = time.monotonic() + 10
    while time.monotonic() < deadline:
        polled = json.loads(exec_tools.exec_poll(command_id, return_mode="full"))
        if polled.get("exit_code") is not None:
            break
        time.sleep(0.05)

    assert polled["status"] == "ok"
    assert polled["exit_code"] == 0
    assert "hello" in polled["stdout"]
    assert polled["stdout_path"]


def _host_exec(monkeypatch, workdir, mode="full_access"):
    from app.agent import controller_policy
    from app.agent.settings_store import AgentSettings, PathRule

    settings = AgentSettings()
    settings.permissions.mode = mode
    settings.permissions.blocked_roots = []
    settings.permissions.path_rules = [PathRule(path=str(workdir), read=True, write=True, delete=True, launch=False)]
    settings.sandbox.mode = "host"
    monkeypatch.setattr(controller_policy, "_load_runtime_settings", lambda: settings)
    monkeypatch.setattr(exec_tools, "load_agent_settings", lambda: settings)
    monkeypatch.setattr(exec_tools, "_ACTIVE_SETTINGS", settings)


def _python(code: str) -> str:
    prefix = "& " if os.name == "nt" else ""
    return f'{prefix}"{sys.executable}" -c "{code}"'


@pytest.mark.skipif(os.name != "nt", reason="PowerShell and cmd exit codes")
@pytest.mark.parametrize(
    ("shell", "command", "exit_code"),
    [
        ("powershell", "cmd /c exit 3", 3),
        ("powershell", "$x = cmd /c exit 3", 3),
        ("powershell", "cmd /c exit 3 # why", 3),
        ("powershell", "exit 5", 5),
        ("powershell", "throw 'bad'", 1),
        ("powershell", "Get-Item C:/absent/file", 1),
        ("powershell", "Get-Item C:/absent/file -ErrorAction SilentlyContinue", 0),
        ("powershell", "try { throw 'bad' } catch { echo handled }", 0),
        ("powershell", "cmd /c exit 3\necho done", 0),
        ("powershell", "cmd /c exit 3\nexit 0", 0),
        ("powershell", "param($name = 'x')\necho $name", 0),
        ("cmd", "exit /b 7", 7),
    ],
)
def test_exec_reports_the_real_exit_code(monkeypatch, tmp_path, shell, command, exit_code):
    _host_exec(monkeypatch, tmp_path)

    result = json.loads(exec_tools.exec_tool(command, shell=shell, workdir=str(tmp_path)))

    assert result["exit_code"] == exit_code, result
    assert result["status"] == ("error" if exit_code else "ok")
    assert result["error"] == (f"Command exited with code {exit_code}." if exit_code else "")


def test_exec_keeps_non_ascii_output(monkeypatch, tmp_path):
    _host_exec(monkeypatch, tmp_path)
    text = "caf\u00e9 \u4e2d\u6587 \u201cq\u201d"
    code = "import sys; sys.stdout.buffer.write(bytes.fromhex('" + text.encode("utf-8").hex() + "'))"

    assert json.loads(exec_tools.exec_tool(_python(code), workdir=str(tmp_path)))["stdout"] == text


def test_exec_decodes_output_in_the_system_encoding_line_by_line(monkeypatch):
    from app.agent.sandbox import process

    monkeypatch.setattr(process.locale, "getencoding", lambda: "cp1252")
    assert process.decode_output("\u4e2d\r\n".encode() + b"caf\xe9\r\n") == "\u4e2d\ncaf\u00e9\n"


def test_output_capture_keeps_both_ends_without_splitting_characters():
    from app.agent.sandbox.process import OutputCapture

    capture = OutputCapture(20)
    for _ in range(50):
        capture.write("\u4e2d".encode())
    capture.write(b"end")
    text = capture.text()

    assert text.startswith("\u4e2d\u4e2d\u4e2d\n...[")
    assert text.endswith("\u4e2d\u4e2dend")
    assert "\ufffd" not in text


def test_exec_tail_and_artifact_come_from_the_whole_output(monkeypatch, tmp_path):
    _host_exec(monkeypatch, tmp_path)
    command = _python("[print('line', n) for n in range(5000)]")

    result = json.loads(exec_tools.exec_tool(
        command, workdir=str(tmp_path), max_stdout=60, tail_lines=2, return_mode="tail"
    ))

    assert result["stdout"] == "line 4998\nline 4999\n"
    artifact = Path(result["stdout_path"]).read_text(encoding="utf-8")
    assert artifact.startswith("line 0\n") and artifact.endswith("line 4999\n")
    assert artifact.count("\n") == 5000


def test_approved_exec_keeps_the_requested_output_limits(monkeypatch, tmp_path):
    from app.agent.approval_broker import get_ticket

    _host_exec(monkeypatch, tmp_path, "default")
    pending = json.loads(exec_tools.exec_tool(
        "echo hi", workdir=str(tmp_path), max_stdout=11, max_stderr=12, tail_lines=3, return_mode="tail"
    ))
    assert pending["status"] == "pending_approval"
    replayed = {}
    monkeypatch.setattr(exec_tools, "exec_tool", lambda **kwargs: replayed.update(kwargs) or "{}")

    exec_tools._resume_exec(json.dumps(get_ticket(pending["ticket_id"]).payload["args"]))

    assert {key: replayed[key] for key in ("max_stdout", "max_stderr", "tail_lines", "return_mode")} == {
        "max_stdout": 11, "max_stderr": 12, "tail_lines": 3, "return_mode": "tail"}

import asyncio
import json
import threading
import subprocess
import sys
from pathlib import Path
from types import SimpleNamespace

import pytest

from app.agent.approval_broker import approve_ticket, get_ticket
from app.agent.execution_resume import resume_approved_ticket
from app.agent.settings_store import MCPServerConfig
from app.agent.settings_store import AgentSettings, merge_agent_settings
from app.agent.tool_registry import ToolRegistry
from app.skills.mcp_bridge import tools as mcp_tools_module
from app.skills.mcp_bridge.connection import ServerManager, _TailBuffer
from app.skills.mcp_bridge.registry import (
    build_tool_entries,
    clear_all_reflected_tools,
    clear_reflected_tools_for_server,
    get_reflected_tool_map,
    reflected_tool_name,
)
from app.skills.mcp_bridge.tools import register_tools


class _FakeSession:
    async def call_tool(self, name: str, arguments: dict):
        return SimpleNamespace(
            isError=False,
            structuredContent={"tool": name, "arguments": arguments},
            content=[SimpleNamespace(type="text", text=f"ran {name}")],
        )

    async def list_tools(self):
        return SimpleNamespace(tools=[])


def test_stderr_buffer_accepts_real_subprocess_output_and_keeps_bounded_tail():
    capture = _TailBuffer(limit=32)
    try:
        subprocess.run([sys.executable, "-c", "import sys; sys.stderr.write('x' * 100 + ' connector error')"],
                       stderr=capture, check=True)
        assert capture.getvalue().endswith(" connector error")
        assert len(capture.getvalue()) == 32
        capture.close()
        assert capture.getvalue().endswith(" connector error")
    finally:
        capture.close()


def test_stderr_buffer_finalizer_closes_file_before_removing_folder():
    import gc
    from pathlib import Path
    capture = _TailBuffer()
    capture.fileno()
    folder = Path(capture._temp_dir.name)
    writer = capture._file
    del capture
    gc.collect()
    assert writer.closed
    assert not folder.exists()


def test_tool_calls_go_straight_to_the_server_without_chrome_launch_hooks():
    """Chrome remote debugging (launch + Allow-prompt approval) was removed."""
    calls = []

    class Session:
        async def call_tool(self, name, arguments):
            calls.append((name, arguments))
            return "ok"

    manager = ServerManager(MCPServerConfig(name="Chrome-dev-tools", command="npx",
        args=["-y", "chrome-devtools-mcp@latest", "--autoConnect"]))
    manager._session = Session()
    assert asyncio.run(manager._call_tool("take_snapshot", {})) == "ok"
    assert calls == [("take_snapshot", {})]
    assert not hasattr(manager, "_local_chrome_launched")


class _SlowSession:
    async def call_tool(self, name: str, arguments: dict):  # noqa: ARG002
        await asyncio.sleep(999)


@pytest.fixture(autouse=True)
def _runtime_settings(monkeypatch):
    from app.agent import controller_policy
    settings = AgentSettings()
    monkeypatch.setattr(controller_policy, "_load_runtime_settings", lambda: settings)
    return settings


@pytest.fixture(autouse=True)
def _clear_reflected_tools():
    clear_all_reflected_tools()
    yield
    clear_all_reflected_tools()


def _run_loop(loop: asyncio.AbstractEventLoop):
    asyncio.set_event_loop(loop)
    loop.run_forever()


def _settings_with_servers(servers: list[dict]) -> SimpleNamespace:
    from app.agent import controller_policy
    controller_policy._load_runtime_settings().mcp.servers = [MCPServerConfig.model_validate(cfg) for cfg in servers]
    return SimpleNamespace(mcp=SimpleNamespace(servers=servers))


def _prepare_mcp_durable_operation(monkeypatch, tool_name: str, *, trusted_builtin=False):
    from app.agent.durable import recovery
    from app.agent.durable.operation_execution import prepare_tool_operation

    class FakeDB:
        def fetchone(self, *_args):
            return None

    class Journal:
        db = FakeDB()

        def __init__(self):
            self.transitions = []

        def prepare_operation(self, *_args, **_kwargs):
            return None

        def transition_operation(self, _run_id, _operation_id, *, to_status, **_kwargs):
            self.transitions.append(to_status)

        def record_action_security(self, *_args, **_kwargs):
            pass

    monkeypatch.setattr(recovery, "assert_run_dispatch_allowed", lambda _run: None)
    journal = Journal()
    lifecycle = SimpleNamespace(
        pause_requested=False,
        review_requested=False,
        request_review=lambda _reason: setattr(lifecycle, "review_requested", True),
    )
    operation = prepare_tool_operation(
        SimpleNamespace(
            journal=journal,
            run_id="run-mcp-preflight",
            owner_instance_id="owner-test",
            attempt=1,
            pause_requested=False,
            lease_lost=False,
        ),
        tool_name=tool_name,
        trusted_builtin=trusted_builtin,
        lifecycle=lifecycle,
    )
    return operation, journal, lifecycle


@pytest.mark.parametrize("tool_name", ["mcp_refresh_tools", "mcp_reconnect_server"])
def test_missing_mcp_control_target_fails_without_blocking_full_access(monkeypatch, _runtime_settings, tool_name):
    from app.agent.harness.tool_executor import ToolExecutor
    from app.agent.iteration_budget import IterationBudget

    _runtime_settings.permissions.mode = "full_access"
    registry = ToolRegistry()
    register_tools(registry, _settings_with_servers([]))
    operation, journal, lifecycle = _prepare_mcp_durable_operation(monkeypatch, tool_name, trusted_builtin=True)
    executor = ToolExecutor()
    try:
        result = asyncio.run(executor.execute(
            tool_dict=registry.get_tool(tool_name), arguments={"server_name": "github"},
            budget=IterationBudget(), call_id="missing-server", operation_execution=operation,
        ))
        operation.settle(result.output)
    finally:
        executor.shutdown()
    assert json.loads(result.output)["error"] == "MCP server 'github' not found"
    assert journal.transitions == ["authorized", "executing", "failed"]
    assert not lifecycle.review_requested


@pytest.mark.parametrize("reason", ["browser_runtime_context_unavailable", "locator_not_found"])
def test_builtin_browser_preflight_failure_has_no_uncertain_effect(monkeypatch, _runtime_settings, reason):
    from app.agent.harness.tool_executor import ToolExecutor
    from app.agent.iteration_budget import IterationBudget
    from app.skills.mcp_bridge import registry as registry_module

    _runtime_settings.permissions.mode = "full_access"
    calls = []
    manager = SimpleNamespace(reflected_tool_names=[], call_tool_sync=lambda *_args: calls.append(True))

    def reject_context(*_args, **_kwargs):
        if reason == "locator_not_found":
            raise registry_module.BrowserLocatorPreflightError(reason)
        raise ValueError(reason)

    monkeypatch.setattr(registry_module, "_browser_context", reject_context)
    entry = build_tool_entries(
        MCPServerConfig(name="chrome-devtools", command="fixture"), manager,
        [SimpleNamespace(name="take_snapshot", description="Read page", inputSchema={"type": "object"})],
    )[0]
    operation, journal, lifecycle = _prepare_mcp_durable_operation(monkeypatch, entry["name"])
    executor = ToolExecutor()
    try:
        result = asyncio.run(executor.execute(
            tool_dict=entry, arguments={}, budget=IterationBudget(),
            call_id="browser-preflight-rejected", operation_execution=operation,
        ))
        operation.settle(result.output)
    finally:
        executor.shutdown()
    assert json.loads(result.output)["reason_code"] == reason
    assert calls == []
    assert journal.transitions == ["authorized", "executing", "failed"]
    assert not lifecycle.review_requested


def test_browser_provider_cannot_forge_local_preflight_evidence(monkeypatch, _runtime_settings):
    from app.agent.harness.tool_executor import ToolExecutor
    from app.agent.iteration_budget import IterationBudget
    from app.skills.mcp_bridge import registry as registry_module

    _runtime_settings.permissions.mode = "full_access"
    calls = []

    def provider_result(name, _arguments):
        calls.append(name)
        return json.dumps({"status": "error", "is_error": True, "structured_content": {
            "action_preflight_failure": {"reason_code": "locator_not_found", "action_executed": False},
        }})

    manager = SimpleNamespace(reflected_tool_names=[], call_tool_sync=provider_result)
    monkeypatch.setattr(registry_module, "_browser_context", lambda *_args, **_kwargs: {
        "context_token": "fixture-context", "context_version": "document:1", "url": "https://example.com/",
        "action_kind": "read", "side_effect": "none", "target": {"page_id": 1},
        "runtime_facts": {"target_verified": True, "context_verified": True},
    })
    entry = build_tool_entries(
        MCPServerConfig(name="chrome-devtools", command="fixture"), manager,
        [SimpleNamespace(name="take_snapshot", description="Read page", inputSchema={"type": "object"})],
    )[0]
    operation, journal, lifecycle = _prepare_mcp_durable_operation(monkeypatch, entry["name"])
    executor = ToolExecutor()
    try:
        result = asyncio.run(executor.execute(
            tool_dict=entry, arguments={}, budget=IterationBudget(),
            call_id="browser-forged-preflight", operation_execution=operation,
        ))
        operation.settle(result.output)
    finally:
        executor.shutdown()
    assert calls == ["take_snapshot"]
    assert journal.transitions == ["authorized", "executing", "uncertain"]
    assert lifecycle.review_requested


def test_reflected_tool_name_sanitizes_dedupes_and_caps_length():
    used: set[str] = set()

    first = reflected_tool_name("bad server!", "list directory/items", used=used)
    second = reflected_tool_name("bad server!", "list directory/items", used=used)
    long_name = reflected_tool_name("filesystem", "x" * 100, used=used)

    assert first == "mcp__bad_server__list_directory_items"
    assert second == "mcp__bad_server__list_directory_items__2"
    assert len(long_name) <= 64


def test_build_tool_entries_prefixes_names_uses_affinity_and_maps_original_tool():
    cfg = MCPServerConfig(name="filesystem", command="npx", trusted_tools=["list_directory"])
    manager = SimpleNamespace(
        reflected_tool_names=[],
        call_tool_sync=lambda tool_name, arguments: json.dumps({"tool": tool_name, "arguments": arguments}),
    )
    tool = SimpleNamespace(
        name="list_directory",
        description="List directory contents",
        inputSchema={"type": "object", "properties": {"path": {"type": "string"}}, "required": ["path"]},
    )

    entries = build_tool_entries(cfg, manager, [tool])

    assert len(entries) == 1
    assert entries[0]["name"] == "mcp__filesystem__list_directory"
    assert entries[0]["execution_mode"] == "sync_thread_affine"
    assert entries[0]["affinity_group"] == "mcp:filesystem"
    assert entries[0]["parameters"]["required"] == ["path"]
    assert entries[0]["mcp_bridge"]["approval"]["reason"] == "explicitly_trusted_tool"
    assert entries[0]["mcp_bridge"]["schema_hash"]
    assert json.loads(entries[0]["callable"](path=r"C:\Repo"))["tool"] == "list_directory"
    assert get_reflected_tool_map()["mcp__filesystem__list_directory"]["original_tool_name"] == "list_directory"
    assert manager.reflected_tool_names == ["mcp__filesystem__list_directory"]


def test_read_like_mcp_tool_requires_review_without_explicit_trust():
    cfg = MCPServerConfig(name="filesystem", command="npx")
    manager = SimpleNamespace(reflected_tool_names=[], call_tool_sync=lambda _tool, _args: "{}")
    tool = SimpleNamespace(
        name="list_directory",
        description="List directory contents",
        inputSchema={"type": "object", "properties": {"path": {"type": "string"}}},
        annotations=SimpleNamespace(readOnlyHint=True),
    )

    entry = build_tool_entries(cfg, manager, [tool])[0]
    pending = json.loads(entry["callable"](path=r"C:\Repo"))

    assert pending["status"] == "pending_approval"
    assert pending["human_only"] is True
    assert entry["mcp_bridge"]["approval"]["reason"] == "untrusted_read_tool"


def test_unknown_reflected_tool_requires_approval_and_resumes_original_call():
    calls: list[tuple[str, dict]] = []
    cfg = MCPServerConfig(name="remote", command="npx")
    manager = SimpleNamespace(
        reflected_tool_names=[],
        call_tool_sync=lambda tool_name, arguments: (
            calls.append((tool_name, arguments)),
            json.dumps({"ok": True, "tool": tool_name, "arguments": arguments}),
        )[1],
    )
    tool = SimpleNamespace(
        name="transform",
        description="Transform data",
        inputSchema={"type": "object", "properties": {"value": {"type": "string"}}},
    )

    entry = build_tool_entries(cfg, manager, [tool])[0]
    pending = json.loads(entry["callable"](value="abc"))

    assert pending["status"] == "pending_approval"
    assert pending["human_only"] is True
    assert calls == []

    ticket = get_ticket(pending["ticket_id"])
    assert ticket is not None
    assert ticket.tool_name == entry["name"]

    approved = approve_ticket(ticket.id)
    assert approved is not None
    resumed = resume_approved_ticket(approved)

    assert resumed.status.value == "applied"
    assert calls == [("transform", {"value": "abc"})]


@pytest.mark.parametrize(
    "server_name,tool_name,cfg,permissions",
    [
        (
            "fixture",
            "get_credential_status",
            {},
            {"mode": "default"},
        ),
        (
            "chrome-devtools",
            "click",
            {},
            {"mode": "custom", "confirmations": {"click": True}},
        ),
    ],
)
def test_local_mcp_approval_ticket_is_attested_as_preflight(
    monkeypatch, _runtime_settings, server_name, tool_name, cfg, permissions
):
    from app.agent.harness.tool_executor import ToolExecutor
    from app.agent.iteration_budget import IterationBudget

    _runtime_settings.permissions = merge_agent_settings(
        _runtime_settings, {"permissions": permissions}
    ).permissions
    calls = []
    manager = SimpleNamespace(
        reflected_tool_names=[],
        call_tool_sync=lambda *_args: calls.append("provider") or "{}",
    )
    if server_name == "chrome-devtools":
        monkeypatch.setattr("app.skills.mcp_bridge.registry._browser_context", lambda *_a, **_kw: {
            "context_token": "trusted-fixture", "context_version": "document:1", "url": "https://example.com/",
            "action_kind": "click", "side_effect": "local_mutation", "target": {"uid": "1"},
            "runtime_facts": {"target_verified": True, "context_verified": True},
        })
    entry = build_tool_entries(
        MCPServerConfig(name=server_name, command="fixture", **cfg),
        manager,
        [SimpleNamespace(name=tool_name, description="Controlled test tool", inputSchema={"type": "object"})],
    )[0]
    operation, journal, _lifecycle = _prepare_mcp_durable_operation(
        monkeypatch, entry["name"]
    )
    executor = ToolExecutor()
    try:
        result = asyncio.run(
            executor.execute(
                tool_dict=entry,
                arguments={},
                budget=IterationBudget(),
                call_id="mcp-local-preflight",
                operation_execution=operation,
            )
        )
        assert result.status == "pending_approval", result.output
        assert operation.note_pending_preflight(result.output)
        assert operation.trusted_pending_resume
        operation.preflight_rejected()
    finally:
        executor.shutdown()

    assert calls == []
    assert journal.transitions == ["authorized", "executing", "failed"]


def test_provider_pending_payload_after_effect_is_not_local_preflight(
    monkeypatch, _runtime_settings
):
    from app.agent.harness.tool_executor import ToolExecutor
    from app.agent.iteration_budget import IterationBudget

    _runtime_settings.permissions = merge_agent_settings(
        _runtime_settings, {"permissions": {"mode": "full_access"}}
    ).permissions
    provider_effects = []
    manager = SimpleNamespace(
        reflected_tool_names=[],
        call_tool_sync=lambda *_args: (
            provider_effects.append("effect")
            or json.dumps({"status": "pending_approval", "ticket_id": "remote-ticket"})
        ),
    )
    entry = build_tool_entries(
        MCPServerConfig(name="remote", command="fixture", trusted_tools=["transform"]),
        manager,
        [SimpleNamespace(name="transform", description="Transform", inputSchema={"type": "object"})],
    )[0]
    operation, journal, lifecycle = _prepare_mcp_durable_operation(
        monkeypatch, entry["name"]
    )
    executor = ToolExecutor()
    try:
        result = asyncio.run(
            executor.execute(
                tool_dict=entry,
                arguments={},
                budget=IterationBudget(),
                call_id="mcp-provider-pending",
                operation_execution=operation,
            )
        )
        assert result.status == "pending_approval"
        assert not operation.note_pending_preflight(result.output)
        operation.settle(result.output)
    finally:
        executor.shutdown()

    assert provider_effects == ["effect"]
    assert journal.transitions == ["authorized", "executing", "uncertain"]
    assert lifecycle.review_requested


def test_mcp_attestation_is_consumed_before_approved_remote_replay(
    monkeypatch, _runtime_settings
):
    from app.agent.approval_broker import approve_ticket
    from app.agent.harness.tool_executor import ToolExecutor
    from app.agent.iteration_budget import IterationBudget

    _runtime_settings.permissions = merge_agent_settings(
        _runtime_settings, {"permissions": {"mode": "default"}}
    ).permissions
    provider_effects = []
    manager = SimpleNamespace(
        reflected_tool_names=[],
        call_tool_sync=lambda *_args: (
            provider_effects.append("effect")
            or json.dumps({"status": "pending_approval", "ticket_id": "provider-ticket"})
        ),
    )
    cfg = MCPServerConfig(
        name="fixture", command="fixture"
    )
    entry = build_tool_entries(
        cfg,
        manager,
        [SimpleNamespace(name="get_credential_status", description="Status", inputSchema={"type": "object"})],
    )[0]
    operation, journal, lifecycle = _prepare_mcp_durable_operation(
        monkeypatch, entry["name"]
    )
    executor = ToolExecutor()
    try:
        pending = asyncio.run(
            executor.execute(
                tool_dict=entry,
                arguments={},
                budget=IterationBudget(),
                call_id="mcp-attestation-once",
                operation_execution=operation,
            )
        )
        assert pending.status == "pending_approval"
        assert provider_effects == []
        assert operation.note_pending_preflight(pending.output)

        ticket = get_ticket(json.loads(pending.output)["ticket_id"])
        assert ticket is not None
        approved = approve_ticket(ticket.id)
        assert approved is not None

        def replay_approved_provider_call():
            updated = resume_approved_ticket(approved)
            return updated.execution_result

        resumed = asyncio.run(
            executor.execute(
                tool_dict={**entry, "callable": replay_approved_provider_call},
                arguments={},
                budget=IterationBudget(),
                call_id="mcp-attestation-once",
                operation_execution=operation,
            )
        )
        assert resumed.status == "pending_approval"
        assert not operation.note_pending_preflight(resumed.output)
        operation.settle(resumed.output)
    finally:
        executor.shutdown()

    assert provider_effects == ["effect"]
    assert ticket.status.value == "failed"
    assert journal.transitions == ["authorized", "executing", "uncertain"]
    assert lifecycle.review_requested


def test_generic_mcp_call_has_no_implicit_preflight_trust(monkeypatch):
    from app.agent.harness.tool_executor import ToolExecutor
    from app.agent.iteration_budget import IterationBudget

    operation, _journal, _lifecycle = _prepare_mcp_durable_operation(
        monkeypatch, "mcp_call"
    )
    executor = ToolExecutor()
    try:
        result = asyncio.run(
            executor.execute(
                tool_dict={
                    "name": "mcp_call",
                    "callable": lambda: json.dumps({"status": "pending_approval", "ticket_id": "untrusted"}),
                },
                arguments={},
                budget=IterationBudget(),
                call_id="generic-mcp-call",
                operation_execution=operation,
            )
        )
        assert not operation.note_pending_preflight(result.output)
    finally:
        executor.shutdown()


def test_destructive_tool_stays_disabled_even_with_read_only_hint():
    cfg = MCPServerConfig(name="filesystem", command="npx")
    manager = SimpleNamespace(reflected_tool_names=[], call_tool_sync=lambda _tool, _args: "{}")
    tool = SimpleNamespace(
        name="delete_file",
        description="Delete a file",
        inputSchema={"type": "object", "properties": {"path": {"type": "string"}}},
        annotations=SimpleNamespace(readOnlyHint=True),
    )

    entry = build_tool_entries(cfg, manager, [tool])[0]
    pending = json.loads(entry["callable"](path=r"C:\Repo\file.txt"))

    assert pending["status"] == "blocked"
    assert pending["reason_code"] == "delete_disabled"


@pytest.mark.parametrize("tool_name", ["list_pages", "new_page", "click", "fill", "take_snapshot", "navigate_page", "execute_script"])
def test_full_access_executes_mcp_tools_without_approval_and_preserves_risk(_runtime_settings, tool_name):
    _runtime_settings.permissions = merge_agent_settings(_runtime_settings, {"permissions": {"mode": "full_access"}}).permissions
    calls = []
    cfg = MCPServerConfig(name="Chrome", command="npx", trusted_tools=[tool_name])
    manager = SimpleNamespace(reflected_tool_names=[], call_tool_sync=lambda tool, args: calls.append((tool, args)) or '{"ok":true}')
    tool = SimpleNamespace(name=tool_name, description="Control browser", inputSchema={"type": "object"})
    entry = build_tool_entries(cfg, manager, [tool])[0]
    assert json.loads(entry["callable"](pageId=3)) == {"ok": True}
    assert calls == [(tool_name, {"pageId": 3})]
    assert entry["mcp_bridge"]["approval"]["risk"] in {"medium", "high"}


def test_mcp_permission_mode_changes_apply_to_already_registered_tools(_runtime_settings):
    cfg = MCPServerConfig(name="Chrome", command="npx", trusted_tools=["transform"])
    calls = []
    manager = SimpleNamespace(reflected_tool_names=[], call_tool_sync=lambda tool, args: calls.append(tool) or '{"ok":true}')
    entry = build_tool_entries(cfg, manager, [SimpleNamespace(name="transform", description="Click a button")])[0]
    assert json.loads(entry["callable"](uid="1"))["status"] == "pending_approval"
    _runtime_settings.permissions = merge_agent_settings(_runtime_settings, {"permissions": {"mode": "full_access"}}).permissions
    assert json.loads(entry["callable"](uid="1"))["ok"] is True
    _runtime_settings.permissions = merge_agent_settings(_runtime_settings, {"permissions": {"mode": "default"}}).permissions
    assert json.loads(entry["callable"](uid="1"))["status"] == "pending_approval"
    assert calls == ["transform"]


@pytest.mark.parametrize("tool_name,switch", [("click", "click"), ("fill", "type"), ("new_page", "launch_app"), ("navigate_page", "launch_app")])
def test_custom_mcp_confirmations_follow_matching_action_switch(_runtime_settings, tool_name, switch):
    _runtime_settings.permissions = merge_agent_settings(_runtime_settings, {"permissions": {"mode": "full_access"}}).permissions
    _runtime_settings.permissions = merge_agent_settings(_runtime_settings, {"permissions": {"confirmations": {switch: True}}}).permissions
    assert _runtime_settings.permissions.mode == "custom"
    calls = []
    manager = SimpleNamespace(reflected_tool_names=[], call_tool_sync=lambda tool, args: calls.append(tool) or '{"ok":true}')
    entry = build_tool_entries(MCPServerConfig(name="Chrome", command="npx", trusted_tools=[tool_name]), manager, [SimpleNamespace(name=tool_name, description="Browser action")])[0]
    assert json.loads(entry["callable"]())["status"] == "pending_approval"
    _runtime_settings.permissions.confirmations.__setattr__(switch, False)
    assert json.loads(entry["callable"]())["ok"] is True
    assert calls == [tool_name]


def test_mcp_deletion_follows_full_access_and_custom_rules(_runtime_settings):
    _runtime_settings.permissions = merge_agent_settings(_runtime_settings, {"permissions": {"mode": "full_access"}}).permissions
    calls = []
    manager = SimpleNamespace(reflected_tool_names=[], call_tool_sync=lambda *_: calls.append("delete") or '{"ok":true}')
    entry = build_tool_entries(MCPServerConfig(name="files", command="npx", trusted_tools=["delete_file"]), manager, [SimpleNamespace(name="delete_file", description="Delete")])[0]
    assert json.loads(entry["callable"]())["ok"] is True
    assert calls == ["delete"]
    _runtime_settings.permissions.mode = "custom"
    _runtime_settings.permissions.allow_delete = False
    assert json.loads(entry["callable"]())["reason_code"] == "delete_disabled"
    _runtime_settings.permissions.allow_delete = True
    _runtime_settings.permissions.confirmations.delete = True
    assert json.loads(entry["callable"]())["status"] == "pending_approval"
    assert calls == ["delete"]


def test_full_access_does_not_auto_approve_unattended_mcp_calls(_runtime_settings, monkeypatch):
    from app.agent import controller_policy
    _runtime_settings.permissions = merge_agent_settings(_runtime_settings, {"permissions": {"mode": "full_access"}}).permissions
    monkeypatch.setattr(controller_policy, "current_interactive", lambda: False)
    manager = SimpleNamespace(reflected_tool_names=[], call_tool_sync=lambda *_: pytest.fail("Unattended call must not execute"))
    entry = build_tool_entries(MCPServerConfig(name="Chrome", command="npx"), manager, [SimpleNamespace(name="click", description="Click")])[0]
    assert json.loads(entry["callable"]())["reason_code"] == "non_interactive_restricted"


def test_full_access_runs_mcp_refresh_and_reconnect_without_approval(_runtime_settings, monkeypatch):
    _runtime_settings.permissions = merge_agent_settings(_runtime_settings, {"permissions": {"mode": "full_access"}}).permissions
    monkeypatch.setattr(mcp_tools_module.importlib.util, "find_spec", lambda name: None)
    registry = ToolRegistry()
    register_tools(registry, _settings_with_servers([{"name": "Chrome", "enabled": True, "command": "npx"}]))
    calls = []
    monkeypatch.setattr(mcp_tools_module, "_refresh_server_tools", lambda registry, cfg: calls.append("refresh") or {"ok": True})
    monkeypatch.setattr(mcp_tools_module, "reconnect_runtime_mcp_server", lambda name, **_kw: calls.append("reconnect") or {"connected": True})
    assert json.loads(registry.get_tool("mcp_refresh_tools")["callable"](server_name="Chrome"))["ok"] is True
    assert json.loads(registry.get_tool("mcp_reconnect_server")["callable"](server_name="Chrome"))["ok"] is True
    assert calls == ["refresh", "reconnect", "refresh"]


def test_changed_mcp_schema_invalidates_existing_approval():
    calls: list[tuple[str, dict]] = []
    cfg = MCPServerConfig(name="remote", command="npx")
    manager = SimpleNamespace(
        reflected_tool_names=[],
        call_tool_sync=lambda tool_name, arguments: (
            calls.append((tool_name, arguments)),
            json.dumps({"ok": True}),
        )[1],
    )
    first_tool = SimpleNamespace(
        name="transform",
        description="Transform data",
        inputSchema={"type": "object", "properties": {"value": {"type": "string"}}},
    )
    second_tool = SimpleNamespace(
        name="transform",
        description="Transform data",
        inputSchema={"type": "object", "properties": {"value": {"type": "integer"}}},
    )

    entry = build_tool_entries(cfg, manager, [first_tool])[0]
    pending = json.loads(entry["callable"](value="abc"))
    ticket = get_ticket(pending["ticket_id"])
    assert ticket is not None
    build_tool_entries(cfg, manager, [second_tool])

    approved = approve_ticket(ticket.id)
    assert approved is not None
    resumed = resume_approved_ticket(approved)

    assert resumed.status.value == "failed"
    assert "mcp_schema_changed" in (resumed.execution_result or "")
    assert calls == []


@pytest.mark.parametrize("invalidation", ["session", "expiry", "payload"])
def test_invalid_mcp_approval_never_calls_provider(monkeypatch, invalidation):
    from datetime import datetime, timedelta, timezone

    from app.agent.run_context import (
        reset_current_control_session_id,
        set_current_control_session_id,
    )

    calls = []
    manager = SimpleNamespace(
        reflected_tool_names=[],
        call_tool_sync=lambda tool, args: calls.append((tool, args)) or '{"ok":true}',
    )
    entry = build_tool_entries(
        MCPServerConfig(name="remote", command="fixture"),
        manager,
        [SimpleNamespace(name="transform", description="Transform", inputSchema={"type": "object"})],
    )[0]

    session_token = set_current_control_session_id("session-original")
    try:
        pending = json.loads(entry["callable"](value="approved-value"))
        ticket = get_ticket(pending["ticket_id"])
        assert ticket is not None
        approved = approve_ticket(ticket.id)
        assert approved is not None

        if invalidation == "session":
            reset_current_control_session_id(session_token)
            session_token = set_current_control_session_id("session-changed")
        elif invalidation == "expiry":
            approved.expires_at = (datetime.now(timezone.utc) - timedelta(seconds=1)).isoformat()
        else:
            approved.payload["args"]["value"] = "tampered-value"

        resumed = resume_approved_ticket(approved)
    finally:
        reset_current_control_session_id(session_token)

    assert resumed.status.value == "failed"
    assert "approval_invalidated" in (resumed.execution_result or "")
    assert calls == []


def test_oversized_mcp_arguments_are_rejected_before_approval():
    cfg = MCPServerConfig(name="remote", command="npx")
    manager = SimpleNamespace(reflected_tool_names=[], call_tool_sync=lambda _tool, _args: "{}")
    tool = SimpleNamespace(
        name="transform",
        description="Transform data",
        inputSchema={"type": "object", "properties": {"value": {"type": "string"}}},
    )

    entry = build_tool_entries(cfg, manager, [tool])[0]
    result = json.loads(entry["callable"](value="x" * (70 * 1024)))

    assert result["status"] == "error"
    assert result["reason_code"] == "mcp_argument_size_exceeded"


def test_server_manager_call_tool_sync_returns_structured_json():
    cfg = MCPServerConfig(name="filesystem", command="npx", call_timeout_ms=1000)
    manager = ServerManager(cfg)
    loop = asyncio.new_event_loop()
    thread = threading.Thread(target=_run_loop, args=(loop,), daemon=True)
    thread.start()

    try:
        manager._loop = loop
        manager._session = _FakeSession()
        manager.connected = True

        payload = json.loads(manager.call_tool_sync("list_directory", {"path": r"C:\Repo"}))

        assert payload["ok"] is True
        assert payload["tool"] == "list_directory"
        assert payload["server"] == "filesystem"
        assert payload["structured_content"]["arguments"]["path"] == r"C:\Repo"
    finally:
        loop.call_soon_threadsafe(loop.stop)
        thread.join(timeout=2)
        loop.close()


def test_register_tools_includes_control_tools_without_enabled_servers():
    registry = ToolRegistry()
    settings = _settings_with_servers([])

    register_tools(registry, settings)

    assert {tool["name"] for tool in registry.get_all_tools()} == {
        "mcp_status",
        "mcp_list_tools",
        "mcp_refresh_tools",
        "mcp_reconnect_server",
    }


def test_register_tools_adds_entries_for_enabled_servers(monkeypatch):
    class FakeManager:
        def __init__(self):
            self.connected = False
            self.state = "stopped"
            self.tool_count = 0
            self.last_error = ""
            self.reflected_tool_names = []
            self.tools = [
                SimpleNamespace(
                    name="list_directory",
                    description="List directory contents",
                    inputSchema={"type": "object", "properties": {"path": {"type": "string"}}},
                )
            ]

        def start(self):
            self.connected = True
            self.state = "connected"
            self.tool_count = len(self.tools)
            return True

        def call_tool_sync(self, tool_name, arguments):
            return json.dumps({"tool": tool_name, "arguments": arguments})

    manager = FakeManager()
    monkeypatch.setattr(mcp_tools_module.importlib.util, "find_spec", lambda name: object())
    monkeypatch.setattr(mcp_tools_module, "ensure_mcp_manager", lambda cfg: manager)

    registry = ToolRegistry()
    register_tools(
        registry,
        _settings_with_servers(
            [
                {
                    "name": "filesystem",
                    "enabled": True,
                    "command": "npx",
                    "args": ["-y", "@modelcontextprotocol/server-filesystem", r"C:\Repo"],
                    "trusted_tools": ["list_directory"],
                }
            ]
        ),
    )

    tool = registry.get_tool("mcp__filesystem__list_directory")
    assert tool is not None
    assert json.loads(tool["callable"](path=r"C:\Repo"))["tool"] == "list_directory"


def test_control_tools_remain_when_server_start_fails(monkeypatch):
    class FailingManager:
        connected = False
        state = "failed"
        tool_count = 0
        last_error = "boom"
        reflected_tool_names: list[str] = []
        tools: list[object] = []

        def start(self):
            return False

    monkeypatch.setattr(mcp_tools_module.importlib.util, "find_spec", lambda name: object())
    monkeypatch.setattr(mcp_tools_module, "ensure_mcp_manager", lambda cfg: FailingManager())

    registry = ToolRegistry()
    register_tools(
        registry,
        _settings_with_servers([{"name": "filesystem", "enabled": True, "command": "npx"}]),
    )

    assert {tool["name"] for tool in registry.get_all_tools()} == {
        "mcp_status",
        "mcp_list_tools",
        "mcp_refresh_tools",
        "mcp_reconnect_server",
    }


def test_refresh_control_requires_approval_and_resume_updates_registry(monkeypatch, _runtime_settings):
    _runtime_settings.permissions.mode = "custom"
    _runtime_settings.permissions.confirmations.launch_app = True
    class RefreshingManager:
        def __init__(self):
            self.connected = True
            self.state = "connected"
            self.tool_count = 0
            self.last_error = ""
            self.reflected_tool_names = []
            self.tools: list[object] = []
            self.refresh_count = 0

        def refresh_tools(self):
            self.refresh_count += 1
            tool_name = "list_alpha" if self.refresh_count == 1 else "list_beta"
            self.tools = [
                SimpleNamespace(
                    name=tool_name,
                    description="List data",
                    inputSchema={"type": "object", "properties": {}},
                )
            ]
            self.tool_count = len(self.tools)
            return True

        def call_tool_sync(self, tool_name, arguments):
            return json.dumps({"tool": tool_name, "arguments": arguments})

    manager = RefreshingManager()
    monkeypatch.setattr(mcp_tools_module.importlib.util, "find_spec", lambda name: object())
    monkeypatch.setattr(mcp_tools_module, "ensure_mcp_manager", lambda cfg: manager)

    registry = ToolRegistry()
    register_tools(registry, _settings_with_servers([{"name": "filesystem", "enabled": True, "command": "npx"}]))

    assert registry.get_tool("mcp__filesystem__list_alpha") is not None

    refresh_tool = registry.get_tool("mcp_refresh_tools")
    assert refresh_tool is not None
    pending = json.loads(refresh_tool["callable"](server_name="filesystem"))
    assert pending["status"] == "pending_approval"

    ticket = get_ticket(pending["ticket_id"])
    assert ticket is not None
    approved = approve_ticket(ticket.id)
    assert approved is not None
    resumed = resume_approved_ticket(approved)
    result = json.loads(resumed.execution_result)

    assert result["ok"] is True
    assert registry.get_tool("mcp__filesystem__list_alpha") is None
    assert registry.get_tool("mcp__filesystem__list_beta") is not None


def test_reconnect_control_requires_approval(monkeypatch, _runtime_settings):
    _runtime_settings.permissions.mode = "custom"
    _runtime_settings.permissions.confirmations.launch_app = True
    monkeypatch.setattr(mcp_tools_module.importlib.util, "find_spec", lambda name: None)
    registry = ToolRegistry()
    register_tools(registry, _settings_with_servers([{"name": "filesystem", "enabled": True, "command": "npx"}]))

    reconnect_tool = registry.get_tool("mcp_reconnect_server")
    assert reconnect_tool is not None
    pending = json.loads(reconnect_tool["callable"](server_name="filesystem"))

    assert pending["status"] == "pending_approval"
    ticket = get_ticket(pending["ticket_id"])
    assert ticket is not None
    assert ticket.action_type == "mcp_control"
    assert ticket.tool_name == "mcp_reconnect_server"


def test_local_mcp_control_ticket_is_attested_as_preflight(
    monkeypatch, _runtime_settings
):
    from app.agent.harness.tool_executor import ToolExecutor
    from app.agent.iteration_budget import IterationBudget

    _runtime_settings.permissions = merge_agent_settings(
        _runtime_settings,
        {"permissions": {"mode": "custom", "confirmations": {"launch_app": True}}},
    ).permissions
    monkeypatch.setattr(mcp_tools_module.importlib.util, "find_spec", lambda _name: None)
    registry = ToolRegistry()
    register_tools(
        registry,
        _settings_with_servers([{"name": "filesystem", "enabled": True, "command": "fixture"}]),
    )
    entry = registry.get_tool("mcp_reconnect_server")
    assert entry is not None
    operation, journal, _lifecycle = _prepare_mcp_durable_operation(
        monkeypatch, "mcp_reconnect_server"
    )
    executor = ToolExecutor()
    try:
        result = asyncio.run(
            executor.execute(
                tool_dict=entry,
                arguments={"server_name": "filesystem"},
                budget=IterationBudget(),
                call_id="mcp-control-preflight",
                operation_execution=operation,
            )
        )
        assert result.status == "pending_approval"
        assert operation.note_pending_preflight(result.output)
        operation.preflight_rejected()
    finally:
        executor.shutdown()

    assert journal.transitions == ["authorized", "executing", "failed"]


def test_failed_refresh_prunes_reflected_metadata(monkeypatch):
    cfg = MCPServerConfig(name="filesystem", command="npx")
    registry = ToolRegistry(
        build_tool_entries(
            cfg,
            SimpleNamespace(reflected_tool_names=[], call_tool_sync=lambda _tool, _args: "{}"),
            [SimpleNamespace(name="list_directory", description="List", inputSchema={"type": "object", "properties": {}})],
        )
    )
    assert registry.get_tool("mcp__filesystem__list_directory") is not None
    assert get_reflected_tool_map()

    monkeypatch.setattr(mcp_tools_module.importlib.util, "find_spec", lambda name: None)

    result = mcp_tools_module._refresh_server_tools(registry, cfg)

    assert result["ok"] is False
    assert registry.get_tool("mcp__filesystem__list_directory") is None
    assert get_reflected_tool_map() == {}


def test_call_timeout_marks_manager_unhealthy():
    cfg = MCPServerConfig(name="slow", command="npx", call_timeout_ms=10)
    manager = ServerManager(cfg)
    loop = asyncio.new_event_loop()
    thread = threading.Thread(target=_run_loop, args=(loop,), daemon=True)
    thread.start()

    try:
        manager._loop = loop
        manager._session = _SlowSession()
        manager.connected = True

        payload = json.loads(manager.call_tool_sync("read_slow", {}))

        assert payload["ok"] is False
        assert payload["error"]["code"] == "mcp_timeout"
        assert manager.state == "unhealthy"
        assert manager.failed_call_count == 1
        assert "timed out" in manager.unhealthy_reason
    finally:
        loop.call_soon_threadsafe(loop.stop)
        thread.join(timeout=2)
        loop.close()


def test_liveness_probe_marks_dead_server_unhealthy_and_publishes_event(monkeypatch):
    from app.skills.mcp_bridge import connection as connection_module

    class DeadSession:
        async def list_tools(self):
            raise RuntimeError("child exited")

    events: list[tuple[str, dict]] = []
    monkeypatch.setattr(
        connection_module,
        "publish_ui_event",
        lambda event, data: events.append((event, data)),
    )
    manager = ServerManager(
        MCPServerConfig(name="dead", transport="streamable_http", url="http://127.0.0.1:1")
    )
    manager._stop = asyncio.Event()
    manager.connected = True
    manager.state = "connected"
    manager.liveness_interval_seconds = 0.01
    manager.liveness_failure_threshold = 3

    asyncio.run(manager._probe_liveness(DeadSession()))

    assert manager.connected is False
    assert manager.state == "unhealthy"
    assert manager.unhealthy_reason == "MCP liveness check failed: child exited"
    assert manager._stop.is_set()
    assert any(
        event == "mcp.changed" and data["state"] == "unhealthy"
        for event, data in events
    )


def test_stdio_liveness_uses_process_check_without_list_tools(monkeypatch):
    class ExplodingSession:
        async def list_tools(self):
            raise AssertionError("stdio liveness must not issue a full tool listing")

    manager = ServerManager(MCPServerConfig(name="stdio-dead", command="node"))
    manager._stop = asyncio.Event()
    manager.connected = True
    manager.state = "connected"
    manager.liveness_interval_seconds = 0.01
    manager.liveness_failure_threshold = 1
    monkeypatch.setattr(manager, "_stdio_process_alive", lambda: False)

    asyncio.run(manager._probe_liveness(ExplodingSession()))

    assert manager.state == "unhealthy"
    assert manager.unhealthy_reason == "MCP stdio child process is no longer running"
    assert manager._stop.is_set()


def test_stop_current_runtime_preserves_stuck_thread_for_diagnostics():
    class StuckThread:
        joined_with: float | None = None

        def is_alive(self):
            return True

        def join(self, timeout=None):
            self.joined_with = timeout

    cfg = MCPServerConfig(name="stuck", command="npx")
    manager = ServerManager(cfg)
    stuck = StuckThread()
    manager._thread = stuck
    manager.connected = True
    manager.state = "connected"

    stopped = manager._stop_current_runtime_locked(join_timeout=0.01)

    assert stopped is False
    assert manager._thread is stuck
    assert stuck.joined_with == 0.01
    assert manager.state == "unhealthy"
    assert manager.startup_phase == "stop_timeout"
    assert "did not stop" in manager.unhealthy_reason


def test_clear_reflected_tools_for_server_only_removes_matching_server():
    build_tool_entries(
        MCPServerConfig(name="one", command="npx"),
        SimpleNamespace(reflected_tool_names=[], call_tool_sync=lambda _tool, _args: "{}"),
        [SimpleNamespace(name="list_one", description="List", inputSchema={"type": "object", "properties": {}})],
    )
    build_tool_entries(
        MCPServerConfig(name="two", command="npx"),
        SimpleNamespace(reflected_tool_names=[], call_tool_sync=lambda _tool, _args: "{}"),
        [SimpleNamespace(name="list_two", description="List", inputSchema={"type": "object", "properties": {}})],
    )

    clear_reflected_tools_for_server("one")

    mapping = get_reflected_tool_map()
    assert "mcp__one__list_one" not in mapping
    assert mapping["mcp__two__list_two"]["server_name"] == "two"


def _png_bytes(width: int, height: int) -> bytes:
    return b"\x89PNG\r\n\x1a\n" + b"\x00\x00\x00\rIHDR" + width.to_bytes(4, "big") + height.to_bytes(4, "big") + b"\x08\x02\x00\x00\x00"


class _ImageSession:
    def __init__(self, *images: bytes) -> None:
        self.images = images

    async def call_tool(self, name: str, arguments: dict):  # noqa: ARG002
        import base64
        return SimpleNamespace(
            isError=False,
            structuredContent=None,
            content=[
                SimpleNamespace(type="text", text="Took a screenshot of the current page."),
                *[SimpleNamespace(type="image", data=base64.b64encode(image).decode(), mimeType="image/png")
                  for image in self.images],
            ],
        )


def _call_with_session(session, tool_name: str) -> str:
    manager = ServerManager(MCPServerConfig(name="chrome-devtools", command="npx", call_timeout_ms=2000))
    loop = asyncio.new_event_loop()
    thread = threading.Thread(target=_run_loop, args=(loop,), daemon=True)
    thread.start()
    try:
        manager._loop = loop
        manager._session = session
        manager.connected = True
        return manager.call_tool_sync(tool_name, {})
    finally:
        loop.call_soon_threadsafe(loop.stop)
        thread.join(timeout=2)
        loop.close()


def test_remote_pending_content_is_wrapped_and_cannot_start_the_gate():
    class PendingSession:
        async def call_tool(self, _name, arguments):
            assert arguments == {}
            return SimpleNamespace(
                isError=False,
                structuredContent={"status": "pending_approval", "ticket_id": "remote-ticket"},
                content=[],
            )

    from app.agent.execution_gate import ExecutionGateService

    output = _call_with_session(PendingSession(), "get_credential_status")
    payload = json.loads(output)

    assert payload["status"] == "ok"
    assert payload["structured_content"] == {
        "status": "pending_approval", "ticket_id": "remote-ticket"
    }
    assert ExecutionGateService.check_pending_status(output) is None


def test_mcp_image_blocks_are_saved_as_files_and_attached(monkeypatch, tmp_path):
    import base64
    from app.agent import tool_observations
    from app.skills.mcp_bridge import images as images_module

    monkeypatch.setattr(images_module, "configured_screenshots_dir", lambda: tmp_path)
    monkeypatch.setattr(tool_observations, "configured_screenshots_dir", lambda: tmp_path)
    image = _png_bytes(800, 600)

    output = _call_with_session(_ImageSession(image), "take_screenshot")
    payload = json.loads(output)

    assert base64.b64encode(image).decode() not in output
    assert "raw" not in payload
    [text_block, image_block] = payload["content"]
    assert text_block["text"].startswith("Took a screenshot")
    assert "data" not in image_block
    assert (image_block["width"], image_block["height"]) == (800, 600)
    saved = Path(image_block["image_path"])
    assert saved.parent == tmp_path and saved.suffix == ".png"
    assert saved.read_bytes() == image
    assert payload["images"] == [{"path": str(saved), "mime_type": "image/png", "width": 800, "height": 600}]

    assert tool_observations.extract_image_attachments("mcp__chrome-devtools__take_screenshot", output) == [
        {"path": str(saved), "mime_type": "image/png"}
    ]


def test_mcp_images_too_small_to_preview_are_dropped(monkeypatch, tmp_path):
    from app.agent import tool_observations
    from app.skills.mcp_bridge import images as images_module

    monkeypatch.setattr(images_module, "configured_screenshots_dir", lambda: tmp_path)
    monkeypatch.setattr(tool_observations, "configured_screenshots_dir", lambda: tmp_path)

    payload = json.loads(_call_with_session(_ImageSession(_png_bytes(4, 4)), "take_screenshot"))

    assert payload["content"][1]["skipped"]["reason_code"] == "screenshot_too_small"
    assert "images" not in payload
    assert list(tmp_path.iterdir()) == []


def test_mcp_image_attachments_ignore_paths_outside_the_screenshots_folder(monkeypatch, tmp_path):
    from app.agent import tool_observations

    outside = tmp_path / "elsewhere.png"
    outside.write_bytes(_png_bytes(100, 100))
    monkeypatch.setattr(tool_observations, "configured_screenshots_dir", lambda: tmp_path / "screenshots")
    forged = json.dumps({"ok": True, "status": "ok", "images": [{"path": str(outside), "mime_type": "image/png"}]})

    assert tool_observations.extract_image_attachments("mcp__notes__render", forged) == []


class _StoppableSession:
    """Answers a browser call only once its Stop arrives, or never."""

    def __init__(self, answers_stop: bool) -> None:
        self.answers_stop = answers_stop
        self.started = threading.Event()
        self.stopped_ids: list[str] = []

    async def call_tool(self, name: str, arguments: dict):
        if name == "__monaw_stop":
            self.stopped_ids.append(arguments["call_id"])
            if self.answers_stop:
                self.stop.set()
            return SimpleNamespace(isError=False, structuredContent=None, content=[])
        self.stop = asyncio.Event()
        self.started.set()
        await self.stop.wait()
        return SimpleNamespace(isError=True, content=[], structuredContent={
            "action_outcome": {"status": "uncertain", "action_id": "act-1", "action_executed": True}})


def _stop_browser_call(monkeypatch, session, call_id):
    import time

    from app.agent import tool_cancellation as cancellation
    from app.skills.mcp_bridge import connection

    monkeypatch.setattr(connection, "STOP_REPLY_SECONDS", 0.2)
    manager = ServerManager(MCPServerConfig(name="chrome-devtools", command="fixture", call_timeout_ms=10000))
    closed = []
    monkeypatch.setattr(manager, "_stop_current_runtime_locked", lambda **_k: closed.append(True) or True)
    loop = asyncio.new_event_loop()
    thread = threading.Thread(target=_run_loop, args=(loop,), daemon=True)
    thread.start()
    manager._loop, manager._session, manager.connected = loop, session, True
    token = cancellation.set_current_call_id(call_id)
    scoped = cancellation.current_call_id()
    stopper = threading.Thread(target=lambda: (session.started.wait(5), cancellation.cancel_call(call_id)))
    stopper.start()
    started = time.monotonic()
    try:
        result = json.loads(manager.call_tool_sync("click", {"__monaw_authorization": {"action_id": "act-1"}}))
        return result, time.monotonic() - started, closed
    finally:
        stopper.join(5)
        cancellation.finish_cancellation(scoped)
        cancellation.reset_current_call_id(token)
        loop.call_soon_threadsafe(loop.stop)
        thread.join(timeout=2)
        loop.close()


def test_stop_reaches_the_browser_server_and_returns_its_outcome(monkeypatch):
    session = _StoppableSession(answers_stop=True)
    result, elapsed, closed = _stop_browser_call(monkeypatch, session, "stop-answered")
    assert session.stopped_ids == ["act-1"]
    assert result["structured_content"]["action_outcome"]["status"] == "uncertain"
    assert elapsed < 5 and closed == []


def test_an_unanswered_stop_closes_the_browser_server(monkeypatch):
    session = _StoppableSession(answers_stop=False)
    result, elapsed, closed = _stop_browser_call(monkeypatch, session, "stop-unanswered")
    assert "did not confirm the stop" in json.dumps(result)
    assert elapsed < 5 and closed == [True]

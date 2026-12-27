"""Native filesystem integration regressions for durable approval and grants."""

from __future__ import annotations

import asyncio
import json
import os
from pathlib import Path

import pytest

from app.agent import access_grant_broker, approval_broker
from app.agent.access_grant_broker import resolve_grant
from app.agent.approval_broker import approve_ticket
from app.agent.database import Database
from app.agent.durable.operation_execution import (
    prepare_tool_operation,
    reset_current_operation_execution,
    set_current_operation_execution,
)
from app.agent.durable.turn_run import create_durable_run
from app.agent.file_mutation.snapshot_store import SnapshotStore
from app.agent.run_context import (
    reset_current_control_session_id,
    reset_current_conversation_id,
    reset_current_principal_id,
    set_current_control_session_id,
    set_current_conversation_id,
    set_current_principal_id,
)
from app.agent.settings_store import AgentSettings, PathRule, save_agent_settings
from app.skills.filesystem import file_ops


@pytest.fixture
def native_context(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    import app.agent.controller_policy as controller_policy

    root = tmp_path / "workspace"
    root.mkdir()
    policy_dir = tmp_path / "policy"
    policy_dir.mkdir()
    monkeypatch.setattr(controller_policy, "_POLICY_DIR", policy_dir)
    monkeypatch.setattr(controller_policy, "_POLICY_FILE", policy_dir / "controller_policy.md")
    monkeypatch.setattr(controller_policy, "_ALLOWLIST_FILE", policy_dir / "allowlisted_apps.md")

    db = Database(tmp_path / "agent.db")
    db.init_db()
    monkeypatch.setattr(access_grant_broker, "get_db", lambda: db)
    chat_id = "chat-native-file-integration"
    db.create_conversation(chat_id, "Native file integration", str(root))

    approval_dir = tmp_path / "approvals"
    monkeypatch.setattr(approval_broker, "_APPROVALS_DIR", approval_dir)
    monkeypatch.setattr(approval_broker, "_TICKETS_FILE", approval_dir / "tickets.jsonl")
    monkeypatch.setattr(approval_broker, "_APPROVAL_LOG", tmp_path / "approval_log.md")
    approval_broker._pending_index.clear()
    approval_broker._all_tickets.clear()
    access_grant_broker._pending.clear()
    access_grant_broker._all.clear()
    access_grant_broker._resume_events.clear()
    access_grant_broker._resume_decisions.clear()

    snapshot_store = SnapshotStore(tmp_path / "snapshots")
    monkeypatch.setattr(file_ops, "_p3_snapshot_store", lambda: snapshot_store)

    session_id = "session-native-file-integration"
    principal_id = "principal-native-file-integration"
    conversation_token = set_current_conversation_id(chat_id)
    session_token = set_current_control_session_id(session_id)
    principal_token = set_current_principal_id(principal_id)

    def set_policy(*, mode: str, rule: PathRule | None = None) -> None:
        settings = AgentSettings()
        settings.permissions.mode = mode
        settings.permissions.blocked_roots = []
        settings.permissions.path_rules = [rule] if rule else []
        settings.permissions.allow_delete = True
        settings.permissions.confirmations.mutate = True
        save_agent_settings(settings, settings_path=policy_dir.parent / "settings.json")

    run = create_durable_run(
        conversation_id=chat_id,
        execution_source="desktop",
        principal_id=principal_id,
        control_session_id=session_id,
        workspace_dir=str(root),
        run_id="run-native-file-integration",
        turn_id="turn-native-file-integration",
        db=db,
    )

    try:
        yield {
            "db": db,
            "root": root,
            "run": run,
            "session_id": session_id,
            "set_policy": set_policy,
            "snapshot_store": snapshot_store,
        }
    finally:
        reset_current_principal_id(principal_token)
        reset_current_control_session_id(session_token)
        reset_current_conversation_id(conversation_token)
        approval_broker._pending_index.clear()
        approval_broker._all_tickets.clear()
        access_grant_broker._pending.clear()
        access_grant_broker._all.clear()
        access_grant_broker._resume_events.clear()
        access_grant_broker._resume_decisions.clear()
        db.close()


def _invoke_file_write(operation, *, path: Path, content: str, overwrite: bool, bypass: bool = False):
    operation.begin_effect()
    token = set_current_operation_execution(operation)
    try:
        output = file_ops.file_write(
            str(path), content, overwrite=overwrite, _bypass_gate=bypass
        )
    finally:
        reset_current_operation_execution(token)
    operation.note_pending_preflight(output)
    return json.loads(output)


def _start_operation(run):
    return prepare_tool_operation(
        run,
        tool_name="fs_write",
        trusted_builtin=True,
    )


def test_stale_approved_native_write_returns_fresh_review_without_overwriting(
    native_context,
):
    root = native_context["root"]
    native_context["set_policy"](
        mode="default",
        rule=PathRule(path=str(root), read=True, write=True, delete=True, launch=False),
    )
    target = root / "notes.txt"
    target.write_text("original", encoding="utf-8")
    operation = _start_operation(native_context["run"])

    pending = _invoke_file_write(
        operation, path=target, content="approved text", overwrite=True
    )
    assert pending["status"] == "pending_approval"
    ticket = approval_broker.get_ticket(pending["ticket_id"])
    assert ticket is not None
    assert "original" not in repr(ticket.model_dump())
    approve_ticket(ticket.id)

    target.write_text("external edit", encoding="utf-8")
    replay = _invoke_file_write(
        operation, path=target, content="approved text", overwrite=True, bypass=True
    )

    assert replay["status"] == "error"
    assert replay["reason_code"] == "stale_preview"
    assert target.read_text(encoding="utf-8") == "external edit"
    operation_row = native_context["run"].journal.load_operation(
        native_context["run"].run_id, operation.operation_id
    )
    assert operation_row["status"] == "failed"
    assert operation_row.get("snapshot_ref") is None


def test_once_grant_then_mutation_approval_replays_legacy_write_once(native_context):
    root = native_context["root"]
    native_context["set_policy"](mode="custom")
    target = root / "once.txt"
    target.write_text("original", encoding="utf-8")
    operation = _start_operation(native_context["run"])

    access_pending = _invoke_file_write(
        operation, path=target, content="authorized once", overwrite=True
    )
    assert access_pending["status"] == "pending_access_grant"
    resolved = resolve_grant(
        access_pending["ticket_id"],
        "once",
        expected_session_id=native_context["session_id"],
    )
    assert resolved is not None and resolved.status == "granted"

    approval_pending = _invoke_file_write(
        operation, path=target, content="authorized once", overwrite=True
    )
    assert approval_pending["status"] == "pending_approval"
    assert "preview" not in approval_pending
    assert access_grant_broker.session_grant_kind("path", str(target), "write") is None
    approval = approval_broker.get_ticket(approval_pending["ticket_id"])
    assert approval is not None
    approve_ticket(approval.id)

    completed = _invoke_file_write(
        operation,
        path=target,
        content="authorized once",
        overwrite=True,
        bypass=True,
    )
    operation.settle(json.dumps(completed))

    assert completed["status"] == "ok"
    assert target.read_text(encoding="utf-8") == "authorized once"
    assert list(native_context["snapshot_store"].root.glob("*.snap")) == []
    operation_row = native_context["run"].journal.load_operation(
        native_context["run"].run_id, operation.operation_id
    )
    assert operation_row["status"] == "returned"
    assert operation_row["effect_class"] == "opaque_effect"


@pytest.mark.parametrize("operation", ["append", "patch"])
def test_append_and_patch_dry_run_include_authorized_unified_diff(
    native_context, monkeypatch, operation
):
    root = native_context["root"]
    native_context["set_policy"](
        mode="full_access",
        rule=PathRule(path=str(root), read=True, write=True, delete=True, launch=False),
    )
    target = root / f"{operation}.txt"
    original = b"before line\n"
    target.write_bytes(original)
    monkeypatch.setattr(
        SnapshotStore,
        "capture",
        lambda *_args, **_kwargs: pytest.fail("Dry Run must not snapshot"),
    )

    if operation == "append":
        result = json.loads(file_ops.file_append(str(target), "after line\n", dry_run=True))
    else:
        result = json.loads(
            file_ops.file_patch(str(target), "before", "after", dry_run=True)
        )

    preview = result["preview"]["preview"]
    assert result["status"] == "ok"
    assert result["dry_run"] is True
    assert preview["kind"] == "unified_diff"
    assert (
        " before line" in preview["text"]
        if operation == "append"
        else "-before line" in preview["text"]
    )
    assert "+after line" in preview["text"]
    assert target.read_bytes() == original


@pytest.mark.parametrize("operation", ["append", "patch"])
def test_append_and_patch_dry_run_never_read_without_read_permission(
    native_context, monkeypatch, operation
):
    root = native_context["root"]
    native_context["set_policy"](
        mode="full_access",
        rule=PathRule(path=str(root), read=False, write=True, delete=True, launch=False),
    )
    target = root / f"private-{operation}.txt"
    original = b"private original line\n"
    target.write_bytes(original)
    target_key = os.path.normcase(os.path.abspath(target))
    original_path_open = Path.open
    original_os_open = os.open

    def is_target(path) -> bool:
        try:
            return os.path.normcase(os.path.abspath(os.fspath(path))) == target_key
        except (TypeError, ValueError, OSError):
            return False

    def guarded_path_open(path, mode="r", *args, **kwargs):
        if is_target(path):
            pytest.fail("Dry Run read target contents without READ permission")
        return original_path_open(path, mode, *args, **kwargs)

    def guarded_os_open(path, flags, *args, **kwargs):
        if is_target(path) and (flags & os.O_ACCMODE) == os.O_RDONLY:
            pytest.fail("Dry Run fingerprinted target contents without READ permission")
        return original_os_open(path, flags, *args, **kwargs)

    with monkeypatch.context() as deny_reads:
        deny_reads.setattr(Path, "open", guarded_path_open)
        deny_reads.setattr(os, "open", guarded_os_open)
        if operation == "append":
            raw = file_ops.file_append(str(target), "replacement text\n", dry_run=True)
        else:
            raw = file_ops.file_patch(
                str(target), "private", "replacement", dry_run=True
            )
    result = json.loads(raw)

    assert result["status"] == "ok"
    assert result["dry_run"] is True
    assert result["preview"]["preview"] == {
        "kind": "summary",
        "reason": "read_permission_required",
    }
    assert "private original line" not in repr(result)
    assert "replacement" not in repr(result)
    assert target.read_bytes() == original


def _native_registry(monkeypatch):
    """The real file and command tools, marked as built in like the skill loader does."""
    from app.agent.tool_registry import ToolRegistry
    from app.skills.exec import tools as exec_tools
    from app.skills.filesystem import tools as filesystem_tools

    settings = AgentSettings()
    settings.permissions.mode = "full_access"
    settings.sandbox.mode = "host"
    monkeypatch.setattr(exec_tools, "load_agent_settings", lambda: settings)
    monkeypatch.setattr(exec_tools, "_ACTIVE_SETTINGS", settings)
    registry = ToolRegistry()
    filesystem_tools.register_tools(registry)
    exec_tools.register_tools(registry, settings)
    for tool in registry._tools.values():
        tool["metadata"]["durable_builtin"] = True
    return registry


def _run_turn_with_one_tool_call(native_context, registry, tool_name: str, arguments: dict):
    from app.agent.llm_client import LLMResponse, ToolCallRequest
    from app.agent.turn_loop import TurnLoop

    from .test_turn_loop import FakeObservability, PersistingFakeMemory, final_answer_response

    model_calls = []

    class Model:
        async def chat_with_tools(self, messages, tools, **_kwargs):
            model_calls.append(json.dumps(messages, default=str))
            if len(model_calls) == 1:
                call = ToolCallRequest(call_id="call-1", tool_name=tool_name, arguments=arguments)
                return LLMResponse(content="", tool_calls=[call], finish_reason="tool_calls")
            return final_answer_response("I saw the error and carried on.")

    loop = TurnLoop(
        llm_client=Model(), registry=registry, memory=PersistingFakeMemory(), observability=FakeObservability()
    )

    async def collect():
        return [event async for event in loop.run(
            "work", "chat-native-file-integration", system_prompt="", durable_run=native_context["run"]
        )]

    try:
        events = asyncio.run(collect())
    finally:
        loop.shutdown()
    output = next(event["data"]["output"] for event in events if event["event"] == "tool_end")
    return model_calls, output, [event["data"] for event in events if event["event"] == "done"][-1]


@pytest.mark.parametrize(
    ("tool_name", "arguments", "expected", "operation_status"),
    [
        ("fs_patch", {"path": "{root}/notes.txt", "old": "absent", "new": "x"}, "patch_text_not_found", "failed"),
        ("fs_copy", {"source": "{root}/absent.txt", "destination": "{root}/b.txt"}, "Source not found", "failed"),
        ("fs_mkdir", {"path": "{root}/notes.txt"}, "not a directory", "failed"),
        ("exec", {"command": "exit 3"}, "exited with code 3", "returned"),
        ("exec", {"command": "echo hi", "workdir": "{root}/absent"}, "workdir_not_found", "failed"),
        ("exec_stop", {"command_id": "absent"}, "unknown_command", "failed"),
    ],
)
def test_turn_continues_after_a_tool_error_that_left_nothing_uncertain(
    native_context, monkeypatch, tool_name, arguments, expected, operation_status
):
    root = native_context["root"]
    native_context["set_policy"](mode="full_access")
    (root / "notes.txt").write_text("text", encoding="utf-8")
    arguments = {key: value.replace("{root}", root.as_posix()) for key, value in arguments.items()}
    arguments.setdefault("workdir", str(root)) if tool_name == "exec" else None

    model_calls, output, done = _run_turn_with_one_tool_call(
        native_context, _native_registry(monkeypatch), tool_name, arguments
    )

    assert expected in str(output)
    assert len(model_calls) == 2, done
    assert expected in model_calls[1]
    run = native_context["run"]
    assert [row["status"] for row in run.journal.list_operations(run.run_id)] == [operation_status]
    # The chat accepts the next message instead of waiting for a review.
    following = create_durable_run(
        conversation_id="chat-native-file-integration", execution_source="desktop",
        principal_id="principal-native-file-integration", control_session_id=native_context["session_id"],
        workspace_dir=str(root), run_id="run-following", turn_id="turn-following", db=native_context["db"],
    )
    assert prepare_tool_operation(following, tool_name="fs_write", trusted_builtin=True) is not None


def test_turn_still_stops_for_review_when_a_command_times_out(native_context, monkeypatch):
    native_context["set_policy"](mode="full_access")
    command = "Start-Sleep -Seconds 20" if os.name == "nt" else "sleep 20"

    model_calls, _output, _done = _run_turn_with_one_tool_call(
        native_context, _native_registry(monkeypatch), "exec",
        {"command": command, "timeout": 1, "workdir": str(native_context["root"])},
    )

    run = native_context["run"]
    assert len(model_calls) == 1
    assert [row["status"] for row in run.journal.list_operations(run.run_id)] == ["uncertain"]


def test_only_a_builtin_tool_can_attest_that_nothing_changed(native_context):
    output = json.dumps({"status": "error", "error": "nothing changed, promise"})
    for trusted, expected in ((True, "failed"), (False, "uncertain")):
        operation = prepare_tool_operation(
            native_context["run"], tool_name="fs_patch", trusted_builtin=trusted
        )
        operation.begin_effect()
        operation.attest_builtin_outcome("no_effect")
        operation.settle(output)
        row = native_context["run"].journal.load_operation(native_context["run"].run_id, operation.operation_id)
        assert row["status"] == expected


def test_approved_write_creates_missing_parents_only_after_approval(native_context):
    root = native_context["root"]
    native_context["set_policy"](
        mode="default", rule=PathRule(path=str(root), read=True, write=True, delete=True, launch=False)
    )
    target = root / "new" / "deep" / "notes.txt"
    operation = _start_operation(native_context["run"])

    pending = _invoke_file_write(operation, path=target, content="hello", overwrite=False)
    assert pending["status"] == "pending_approval"
    assert not (root / "new").exists()
    approve_ticket(pending["ticket_id"])
    completed = _invoke_file_write(operation, path=target, content="hello", overwrite=False, bypass=True)
    operation.settle(json.dumps(completed))

    assert completed["status"] == "ok"
    assert completed["created_folders"] == [str(root / "new"), str(root / "new" / "deep")]
    assert target.read_text(encoding="utf-8") == "hello"
    row = native_context["run"].journal.load_operation(native_context["run"].run_id, operation.operation_id)
    assert (row["status"], row["effect_class"]) == ("verified", "verifiable_write")


def test_failed_write_removes_the_parents_it_created(native_context, monkeypatch):
    root = native_context["root"]
    native_context["set_policy"](
        mode="full_access", rule=PathRule(path=str(root), read=True, write=True, delete=True, launch=False)
    )

    def refuse(*_args, **_kwargs):
        raise OSError("disk full")

    monkeypatch.setattr(file_ops, "_p3_stage_new_file", refuse)
    operation = _start_operation(native_context["run"])
    result = _invoke_file_write(operation, path=root / "new" / "deep" / "a.txt", content="x", overwrite=False)

    assert result["reason_code"] == "staging_failed"
    assert not (root / "new").exists()


def _call_through_gate(native_context, registry, tool_name: str, arguments: dict, decision: str = "approved"):
    """Dispatch like the app does and answer the approval prompt."""
    from app.agent.action_identity import action_invocation
    from app.agent.execution_gate import ExecutionGateService
    from app.agent.harness.tool_executor import ToolExecutor

    executor = ToolExecutor()
    prompts = []

    async def run():
        call = registry.dispatch(tool_name, arguments)
        assert not call["validation_errors"], call["validation_errors"]
        operation = prepare_tool_operation(native_context["run"], tool_name=tool_name, trusted_builtin=True)

        async def execute(tool, values):
            return (await executor.execute(
                tool_dict=tool, arguments=values, budget=None, call_id="call-1", operation_execution=operation
            )).output

        def answer(event):
            if event["event"] == "approval_required":
                ticket_id = event["data"]["ticket_id"]
                prompts.append(approval_broker.get_ticket(ticket_id))
                (approve_ticket if decision == "approved" else approval_broker.reject_ticket)(ticket_id)
                approval_broker.signal_resume(ticket_id, decision)

        with action_invocation(tool_name, call["arguments"]):
            output = await execute(call["tool"], call["arguments"])
            if gate.check_pending_status(output):
                output = await gate.resolve_pending_output(
                    tool_output=output, tool_dict=call["tool"], arguments=call["arguments"], budget=None,
                    execute_tool=lambda _budget, tool, values: execute(tool, values), emit=answer,
                    call_id="call-1", operation_execution=operation,
                )
            operation.settle(output)
        return json.loads(output), operation

    gate = ExecutionGateService(executor=executor)
    try:
        return (*asyncio.run(run()), prompts)
    finally:
        executor.shutdown()


@pytest.mark.parametrize("decision", ["approved", "rejected"])
@pytest.mark.parametrize("tool_name", ["fs_copy_many", "fs_move_many", "fs_delete_many"])
def test_batch_uses_one_approval_for_exactly_the_listed_items(native_context, monkeypatch, tool_name, decision):
    root = native_context["root"]
    native_context["set_policy"](
        mode="default", rule=PathRule(path=str(root), read=True, write=True, delete=True, launch=False)
    )
    sources = [root / "a.txt", root / "b.txt"]
    for source in sources:
        source.write_text(source.name, encoding="utf-8")
    targets = [root / "out" / source.name for source in sources]
    arguments = (
        {"paths": [str(source) for source in sources]}
        if tool_name == "fs_delete_many"
        else {"items": [{"source": str(s), "destination": str(t)} for s, t in zip(sources, targets, strict=True)]}
    )

    result, operation, prompts = _call_through_gate(
        native_context, _native_registry(monkeypatch), tool_name, arguments, decision
    )

    assert len(prompts) == 1
    assert prompts[0].tool_name == tool_name
    assert all(str(source) in prompts[0].action_description for source in sources)
    row = native_context["run"].journal.load_operation(native_context["run"].run_id, operation.operation_id)
    if decision == "rejected":
        assert all(source.exists() for source in sources) and not (root / "out").exists()
        assert row["status"] == "failed"
        return
    assert result["status"] == "ok" and result["count"] == 2, result
    assert row["status"] == "returned"
    assert all(source.exists() for source in sources) is (tool_name == "fs_copy_many")
    if tool_name != "fs_delete_many":
        assert [target.read_text(encoding="utf-8") for target in targets] == ["a.txt", "b.txt"]


def test_batch_checks_every_item_before_changing_anything(native_context, monkeypatch):
    root = native_context["root"]
    native_context["set_policy"](mode="full_access")
    (root / "a.txt").write_text("a", encoding="utf-8")

    result, operation, _prompts = _call_through_gate(
        native_context, _native_registry(monkeypatch), "fs_copy_many",
        {"items": [
            {"source": str(root / "a.txt"), "destination": str(root / "copied.txt")},
            {"source": str(root / "absent.txt"), "destination": str(root / "b.txt")},
        ]},
    )

    assert result["reason_code"] == "invalid_batch"
    assert "absent.txt" in result["error"]
    assert not (root / "copied.txt").exists()
    row = native_context["run"].journal.load_operation(native_context["run"].run_id, operation.operation_id)
    assert row["status"] == "failed"

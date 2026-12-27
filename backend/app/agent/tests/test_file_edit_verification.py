"""Editing part of a file is verified like writing the whole file, so the task can finish."""

from __future__ import annotations

import asyncio
import json
import os
from types import SimpleNamespace

import pytest

from app.agent import approval_broker
from app.agent.access_grant_broker import resolve_grant
from app.agent.approval_broker import approve_ticket
from app.agent.durable.operation_execution import (
    prepare_tool_operation,
    reset_current_operation_execution,
    set_current_operation_execution,
)
from app.agent.harness.task_progress import TaskProgress
from app.agent.harness.tool_policy import ToolPolicy
from app.agent.harness.tool_protocol import ToolCallRequest as HarnessToolCallRequest, ToolCallResult
from app.agent.llm_client import LLMResponse, ToolCallRequest
from app.agent.memory_manager import MemoryManager
from app.agent.settings_store import PathRule
from app.agent.tool_registry import ToolRegistry
from app.agent.turn_loop import TurnLoop
from app.skills.filesystem import file_ops

from .test_file_mutation_integration import _native_registry, native_context  # noqa: F401
from .test_turn_loop import FakeObservability

CHAT = "chat-native-file-integration"


@pytest.fixture
def context(native_context, monkeypatch):  # noqa: F811
    monkeypatch.setattr("app.agent.harness.task_progress.SnapshotStore", lambda: native_context["snapshot_store"])
    return native_context


def _start(run, tool_name):
    return prepare_tool_operation(run, tool_name=tool_name, trusted_builtin=True)


def _call(operation, handler, *args, **kwargs):
    operation.begin_effect()
    token = set_current_operation_execution(operation)
    try:
        output = handler(*args, **kwargs)
    finally:
        reset_current_operation_execution(token)
    if not operation.note_pending_preflight(output):
        operation.settle(output)
    return json.loads(output)


def _row(run, operation):
    return run.journal.load_operation(run.run_id, operation.operation_id)


@pytest.mark.parametrize(
    ("tool_name", "before", "edit", "after"),
    [
        ("fs_patch", b"one\r\ntwo\r\n", lambda p: file_ops.file_patch(p, "two\n", "three\n"), b"one\r\nthree\r\n"),
        ("fs_append", b"one\n", lambda p: file_ops.file_append(p, "two\r\n"), b"one\ntwo\r\n"),
        ("fs_append", None, lambda p: file_ops.file_append(p, "new\n"), b"new\n"),
        ("fs_append", None, lambda p: file_ops.file_append(p, "n", encoding="utf-8-sig"), b"\xef\xbb\xbfn"),
        ("fs_append", b"a", lambda p: file_ops.file_append(p, "n", encoding="utf-8-sig"), b"an"),
    ],
)
def test_an_edit_is_verified_and_keeps_every_other_byte(context, tool_name, before, edit, after):
    context["set_policy"](mode="full_access")
    target = context["root"] / "notes.txt"
    if before is not None:
        target.write_bytes(before)
    operation = _start(context["run"], tool_name)

    result = _call(operation, lambda: edit(str(target)))

    assert result["status"] == "ok" and result["verification_result"] == "completed"
    assert target.read_bytes() == after
    row = _row(context["run"], operation)
    assert (row["status"], row["effect_class"]) == ("verified", "verifiable_write")
    # The same private snapshot is what Undo restores from.
    assert list(context["snapshot_store"].root.glob("*.snap"))


def test_an_edit_that_cannot_apply_changes_nothing(context):
    context["set_policy"](mode="full_access")
    target = context["root"] / "notes.txt"
    target.write_bytes(b"caf\xe9")
    for edit, reason in (
        (lambda: file_ops.file_patch(str(target), "absent", "x", encoding="latin-1"), "patch_text_not_found"),
        (lambda: file_ops.file_patch(str(target), "caf", "x"), "encoding_mismatch"),
    ):
        operation = _start(context["run"], "fs_patch")
        assert _call(operation, edit)["reason_code"] == reason
        assert _row(context["run"], operation)["status"] == "failed"
    assert target.read_bytes() == b"caf\xe9"


def test_an_approved_edit_is_refused_when_the_file_changed_meanwhile(context):
    root = context["root"]
    context["set_policy"](mode="default", rule=PathRule(path=str(root), read=True, write=True, delete=True, launch=False))
    target = root / "notes.txt"

    for meddle, expected in ((False, "new text"), (True, "old text, edited by the user")):
        target.write_text("old text", encoding="utf-8")
        operation = _start(context["run"], "fs_patch")
        pending = _call(operation, file_ops.file_patch, str(target), "old", "new")
        assert pending["status"] == "pending_approval"
        assert "-old text" in pending["preview"]["preview"]["text"]
        assert target.read_text(encoding="utf-8") == "old text"
        approve_ticket(approval_broker.get_ticket(pending["ticket_id"]).id)
        if meddle:
            target.write_text(expected, encoding="utf-8")

        result = _call(operation, file_ops.file_patch, str(target), "old", "new", _bypass_gate=True)

        assert target.read_text(encoding="utf-8") == expected
        assert result.get("reason_code") == ("stale_preview" if meddle else None)
        assert _row(context["run"], operation)["status"] == ("failed" if meddle else "verified")


def test_access_granted_once_still_allows_exactly_one_edit(context):
    context["set_policy"](mode="custom")
    target = context["root"] / "once.txt"
    target.write_text("old", encoding="utf-8")
    operation = _start(context["run"], "fs_patch")
    edit = (file_ops.file_patch, str(target), "old", "new")

    access = _call(operation, *edit)
    assert access["status"] == "pending_access_grant"
    resolve_grant(access["ticket_id"], "once", expected_session_id=context["session_id"])
    approval = _call(operation, *edit)
    assert approval["status"] == "pending_approval"
    approve_ticket(approval["ticket_id"])
    assert _call(operation, *edit, _bypass_gate=True)["status"] == "ok"
    assert target.read_text(encoding="utf-8") == "new"
    # Access for one use is no lasting read permission, so this edit is not verified.
    assert _row(context["run"], operation)["effect_class"] == "opaque_effect"


def test_a_file_too_large_to_snapshot_can_still_be_edited(context, monkeypatch):
    context["set_policy"](mode="full_access")
    monkeypatch.setattr("app.agent.file_mutation.snapshot_store.MAX_BEFORE_FILE_BYTES", 4)
    target = context["root"] / "big.log"
    target.write_text("12345", encoding="utf-8")
    operation = _start(context["run"], "fs_append")

    assert _call(operation, file_ops.file_append, str(target), "6")["status"] == "ok"
    assert target.read_text(encoding="utf-8") == "123456"
    assert _row(context["run"], operation)["effect_class"] == "opaque_effect"


class _Model:
    """Plays a fixed list of turns; a callable turn builds its call from the last tool result."""

    provider, model_name, supports_vision = "openai", "gpt-6-luna", True

    def __init__(self, *turns):
        self.turns, self.seen = list(turns), []

    async def chat_with_tools(self, messages, tools, **_kwargs):
        self.seen.append(json.dumps(messages, default=str))
        turn = self.turns.pop(0)
        if isinstance(turn, str):
            return LLMResponse(content=turn, tool_calls=[], finish_reason="stop")
        name, arguments = turn
        if callable(arguments):
            arguments = arguments()
        return LLMResponse(content="", finish_reason="tool_calls", tool_calls=[
            ToolCallRequest(tool_name=name, arguments=arguments, call_id=f"call-{len(self.seen)}")])


def _run(context, monkeypatch, *turns):
    """Run the real loop, file tools, journal and task record; only the model and the browser are stand-ins."""
    ledgers = []
    monkeypatch.setattr("app.agent.memory_manager.get_db", lambda: context["db"])

    async def preview(path):
        return json.dumps({"status": "ok", "path": path, "images": []})

    registry = _native_registry(monkeypatch)
    registry._tools["preview_file"].update(callable=preview, execution_mode="async")
    model = _Model(*[turn(ledgers) if callable(turn) else turn for turn in turns])
    memory = MemoryManager(model)
    open_task_progress = memory.open_task_progress

    def capture(*args, **kwargs):
        ledgers.append(open_task_progress(*args, **kwargs))
        return ledgers[-1]

    monkeypatch.setattr(memory, "open_task_progress", capture)
    loop = TurnLoop(model, registry, memory, observability=FakeObservability())

    async def collect():
        events = []
        async for event in loop.run(
            "Make me a website", CHAT, system_prompt="", durable_run_factory=lambda: context["run"]):
            events.append(event)
            if event["event"] == "approval_required":
                approval_broker.reject_ticket(event["data"]["ticket_id"])
                approval_broker.signal_resume(event["data"]["ticket_id"], "rejected")
        return events

    try:
        events = asyncio.run(collect())
    finally:
        loop.shutdown()
    done = [event["data"] for event in events if event["event"] == "done"][-1]
    return model, done, ledgers[-1].data


def _plan(page):
    return ("task_plan", {"steps": [{
        "id": "site", "description": "Build the website", "criteria": "The page is saved",
        "kind": "file_change", "targets": [str(page)],
    }]})


def _mark_done(ledgers):
    return ("task_plan", lambda: {"steps": [{
        "id": "site", "status": "done",
        "evidence_ids": [[item for item in ledgers[-1].data["evidence"] if item["mutates"]][-1]["id"]],
    }]})


def test_a_page_that_was_written_looked_at_edited_and_looked_at_again_finishes(context, monkeypatch):
    context["set_policy"](mode="full_access")
    page = context["root"] / "index.html"
    look = ("preview_file", {"path": str(page)})

    model, done, task = _run(
        context, monkeypatch,
        _plan(page),
        ("fs_write", {"path": str(page), "content": "<h1>Hello</h1>"}),
        look,
        ("fs_patch", {"path": str(page), "old": "Hello", "new": "Welcome"}),
        look,
        _mark_done,
        "The website is ready.",
    )

    assert not model.turns
    assert done["summary"] == "The website is ready."
    assert page.read_text(encoding="utf-8") == "<h1>Welcome</h1>"
    assert (task["status"], task["steps"][0]["status"]) == ("complete", "done")
    assert "no proof yet" not in model.seen[-1]


def test_an_answer_is_delivered_with_a_note_when_a_saved_file_cannot_be_verified(context, monkeypatch):
    context["set_policy"](mode="full_access")
    monkeypatch.setattr("app.agent.file_mutation.snapshot_store.MAX_BEFORE_FILE_BYTES", 4)
    notes = context["root"] / "notes.txt"
    notes.write_text("12345", encoding="utf-8")

    model, done, task = _run(
        context, monkeypatch,
        _plan(notes),
        ("fs_append", {"path": str(notes), "content": "6"}),
        _mark_done,
        "The file is updated.",
    )

    assert not model.turns
    assert "Do not write these files again" in model.seen[-1]
    assert done["summary"].startswith("The file is updated.")
    assert "Monaw saved notes.txt but could not verify the last change" in done["summary"]
    assert task["status"] == "complete"


def _last_evidence(ledgers, tool):
    return [item for item in ledgers[-1].data["evidence"] if item["tool"] == tool][-1]["id"]


@pytest.mark.parametrize("finish", ["marked_done", "answered"])
@pytest.mark.parametrize("tool", ["fs_copy", "fs_rename"])
def test_a_finished_file_that_was_copied_or_renamed_into_place_counts_once_it_was_looked_at(
        context, monkeypatch, tool, finish):
    context["set_policy"](mode="full_access")
    draft, page = context["root"] / "draft.md", context["root"] / "notes.md"
    place = ("fs_copy", {"source": str(draft), "destination": str(page)}) if tool == "fs_copy" else (
        "fs_rename", {"path": str(draft), "new_name": page.name})
    mark = [lambda ledgers: ("task_plan", lambda: {"steps": [
        {"id": "site", "status": "done", "evidence_ids": [_last_evidence(ledgers, tool)]}]})]

    model, done, task = _run(
        context, monkeypatch,
        _plan(page),
        ("task_plan", {"steps": [{"id": "site", "status": "active"}]}),
        ("fs_write", {"path": str(draft), "content": "<h1>Hello</h1>"}),
        place,
        *mark,  # refused: nobody has looked at the finished page yet
        ("fs_stat", {"path": str(page)}),
        *(mark if finish == "marked_done" else []),
        "The website is ready.",
    )

    assert not model.turns
    assert "no proof yet for" in model.seen[5]
    assert done["summary"] == "The website is ready."
    assert (task["status"], task["steps"][0]["status"]) == ("complete", "done")


def test_a_file_that_is_missing_or_was_never_touched_does_not_count(context, monkeypatch):
    context["set_policy"](mode="full_access")
    page = context["root"] / "index.html"
    page.write_text("already here", encoding="utf-8")
    ledger = TaskProgress(context["db"], CHAT, "Make me a website", str(context["root"]))
    ledger.update(_plan(page)[1]["steps"])

    def look(exists):
        return ledger.record(
            SimpleNamespace(call_id="look", tool_name="fs_stat", operation_id="", arguments={"path": str(page)}),
            ToolCallResult.from_output(
                call_id="look", name="fs_stat", output=json.dumps({"status": "ok", "exists": exists})),
            None)

    def ran_a_command():
        ledger.data["evidence"].append({
            "id": "command", "tool": "exec", "status": "ok", "verified": False, "paths": [], "mutates": False,
            "acted": True, "seen": False})

    def mark_done(evidence):
        return ledger.update([{"id": "site", "status": "done", "evidence_ids": [evidence["id"]]}])

    with pytest.raises(ValueError, match="no proof yet"):
        mark_done(look(True))  # nothing in this task made it
    ran_a_command()
    with pytest.raises(ValueError, match="no proof yet"):
        mark_done(look(False))  # the command did not make it either
    assert mark_done(look(True))["status"] == "complete"


def test_the_same_command_may_run_again_only_after_a_file_changed():
    policy = ToolPolicy(max_identical_calls=2)
    registry = ToolRegistry([
        {"name": name, "description": "", "callable": lambda: "", "parameters": {}, "metadata": {"mutates_state": True}}
        for name in ("exec", "fs_write")])

    def allowed(name, arguments):
        request = HarnessToolCallRequest("call", name, arguments)
        return policy.decide(request=request, registry=registry, arguments=arguments).allowed

    build = ("exec", {"command": "python build.py"})
    assert [allowed(*build) for _ in range(3)] == [True, True, False]
    for content in ("one", "two", "three"):
        edit = ("fs_write", {"path": "build.py", "content": content})
        assert allowed(*edit)
        policy.note_file_change(*edit)
        assert allowed(*build)
    # Going back and forth between two versions still ends.
    results = []
    for content in ("one", "two") * 3:
        edit = ("fs_write", {"path": "build.py", "content": content})
        results.append(allowed(*edit))
        if results[-1]:
            policy.note_file_change(*edit)
    assert results == [True, True, False, False, False, False]


def test_a_paused_task_still_shows_what_the_model_answered(context, monkeypatch):
    context["set_policy"](mode="full_access")
    page = context["root"] / "index.html"

    model, done, task = _run(
        context, monkeypatch, _plan(page), "I need the logo first.", "I still need the logo first.")

    assert not model.turns
    assert done["summary"].startswith("I still need the logo first.")
    assert "Paused: Outstanding outcomes: Build the website" in done["summary"]
    assert task["steps"][0]["status"] == "pending"


def test_a_file_with_a_second_link_can_still_be_edited(context):
    context["set_policy"](mode="full_access")
    real = context["root"] / "real.txt"
    real.write_text("old", encoding="utf-8")
    link = context["root"] / "link.txt"
    os.link(real, link)
    operation = _start(context["run"], "fs_patch")
    assert _call(operation, file_ops.file_patch, str(link), "old", "new")["status"] == "ok"
    assert real.read_text(encoding="utf-8") == "new"


def test_the_reply_is_saved_after_a_rejected_change(context, monkeypatch):
    """Rejecting one step is an ordinary answer, not a failed turn."""
    root = context["root"]
    context["set_policy"](mode="default", rule=PathRule(path=str(root), read=True, write=True, delete=True, launch=False))
    page = root / "index.html"

    model, done, _task = _run(
        context, monkeypatch, ("fs_write", {"path": str(page), "content": "<h1>Hi</h1>"}), "That is all.")

    assert not page.exists() and not model.turns
    assert done["summary"] == "That is all."
    assert context["run"].journal.snapshot(context["run"].run_id)["status"] == "completed"

"""Regression tests for memory continuity and context management."""

from __future__ import annotations

import asyncio
import json
import sqlite3
from pathlib import Path
from types import SimpleNamespace

import pytest
from fastapi.testclient import TestClient

from app.agent.context_usage import (
    build_context_usage_report,
    count_text_tokens,
    estimate_message_tokens,
    model_compaction_threshold,
    model_context_token_limit,
    token_estimation_method,
)
import app.agent.memory_manager as memory_manager_mod
import app.api.routes.conversations as routes_mod
from app.agent.database import Database
from app.agent.memory_manager import MemoryManager
from app.agent.harness.context_protection import PROTECTED_CONTEXT
from app.agent.harness.task_progress import TaskProgress
from app.agent.skill_loader import SkillSpec
from app.agent.state import ConversationState
from app.main import app


class RecordingLLM:
    def __init__(self, reply: str = "compacted summary") -> None:
        self.reply = reply
        self.calls: list[dict] = []
        self.provider = "openai"
        self.model_name = "gpt-5.6-luna"

    async def chat(self, messages, system_prompt: str = "", stream_callback=None):
        self.calls.append({
            "messages": messages,
            "system_prompt": system_prompt,
        })
        return self.reply


class ExplodingLLM:
    async def chat(self, *args, **kwargs):
        raise AssertionError("LLM fallback should not be used for this classification")


class FailingCompactionLLM(RecordingLLM):
    async def chat(self, messages, system_prompt: str = "", stream_callback=None):
        self.calls.append({
            "messages": messages,
            "system_prompt": system_prompt,
        })
        raise RuntimeError("compaction unavailable")


@pytest.fixture(autouse=True)
def isolated_memory_db(monkeypatch, tmp_path):
    db = Database(tmp_path / "agent.db")
    db.init_db()
    monkeypatch.setattr(memory_manager_mod, "get_db", lambda: db)
    monkeypatch.setattr(routes_mod, "get_db", lambda: db)
    memory_manager_mod.delete_memory()
    yield db
    memory_manager_mod.delete_memory()
    db.close()


def _patch_memory_dirs(monkeypatch, tmp_path: Path) -> None:
    runtime_dir = tmp_path / ".runtime"
    conversations_dir = runtime_dir / "conversations"
    monkeypatch.setattr(memory_manager_mod, "_RUNTIME_DIR", runtime_dir)
    monkeypatch.setattr(memory_manager_mod, "_CONVERSATIONS_DIR", conversations_dir)


def test_approval_review_history_uses_direct_messages_without_thinking(isolated_memory_db):
    db = isolated_memory_db
    db.create_conversation("review-history", "Review")
    db.add_message("review-history", "user", "Use the selected project folder")
    db.add_message("review-history", "assistant", "I found the report", thinking="private reasoning")
    memory = MemoryManager(RecordingLLM())
    context = memory.build_approval_review_context("review-history")
    assert context["messages"] == [{"role": "user", "content": "Use the selected project folder"},
                                   {"role": "assistant", "content": "I found the report"}]
    assert "private reasoning" not in str(context)


def test_conversation_state_persists_task_goal_and_steps():
    state = ConversationState(
        conversation_id="conv-1",
        task_goal="Download Node.js and organize Downloads",
        pending_steps=[{"step_id": "step_2", "description": "Organize files", "status": "pending"}],
        completed_steps=["Downloaded installer"],
    )

    payload = state.model_dump()
    restored = ConversationState.model_validate(payload)

    assert restored.task_goal == "Download Node.js and organize Downloads"
    assert restored.pending_steps == [{"step_id": "step_2", "description": "Organize files", "status": "pending"}]
    assert restored.completed_steps == ["Downloaded installer"]


def test_steering_messages_persist_in_the_same_chat_and_reach_next_turn(monkeypatch, tmp_path):
    _patch_memory_dirs(monkeypatch, tmp_path)
    manager = MemoryManager(RecordingLLM())
    manager.get_or_create("conv-steer-history")
    asyncio.run(manager.persist_turn(
        "conv-steer-history", "Summarize", "Here is the table", tool_calls=[],
        steering_messages=["Use a table", "Keep it short"],
    ))
    user_messages = [item["content"] for item in manager.build_llm_messages("conv-steer-history") if item["role"] == "user"]
    assert user_messages == ["Summarize", "Use a table", "Keep it short"]
    assert not any(item.get("content") == "Use a table" for item in manager.build_llm_messages("another-chat"))


def test_a_steered_turn_is_saved_in_the_order_it_happened(monkeypatch, tmp_path):
    _patch_memory_dirs(monkeypatch, tmp_path)
    manager = MemoryManager(RecordingLLM())
    manager.get_or_create("conv-steer-order")
    calls = [{"tool_name": f"write_{index}", "input": "{}", "output": "ok", "status": "ok"} for index in range(5)]
    asyncio.run(manager.persist_turn(
        "conv-steer-order", "Write five files", "All done", tool_calls=calls,
        steering_messages=["Also add a column", "Keep it short", "One more"], steering_tool_call_indexes=[2, 2, 4],
    ))
    db = manager._db
    saved = db.get_messages("conv-steer-order", limit=50)
    shape = [
        (item["role"], item["content"], [call["tool_name"] for call in db.get_tool_calls_for_message(int(item["id"]))])
        for item in saved
    ]
    # Two steers read at the same point share one segment above them.
    assert shape == [
        ("user", "Write five files", []),
        ("assistant", "", ["write_0", "write_1"]),
        ("user", "Also add a column", []),
        ("user", "Keep it short", []),
        ("assistant", "", ["write_2", "write_3"]),
        ("user", "One more", []),
        ("assistant", "All done", ["write_4"]),
    ]
    # Tool-only segments stay out of the model's history.
    assert [item["content"] for item in manager.build_llm_messages("conv-steer-order") if item["content"]][-5:] == [
        "Write five files", "Also add a column", "Keep it short", "One more", "All done",
    ]


@pytest.mark.parametrize("provider", ["openai", "gemini"])
def test_uploaded_images_survive_reopen_and_steering_without_cross_session_access(monkeypatch, tmp_path, provider):
    from app.agent import response_attachments as attachment_module
    from app.agent.response_attachments import register_attachment_path, public_attachment_payload
    from app.agent.run_context import (
        set_current_control_session_id, reset_current_control_session_id,
        set_current_principal_id, reset_current_principal_id,
    )
    monkeypatch.setattr(attachment_module, "_ATTACHMENT_REGISTRY_PATH", tmp_path / "registry.json")
    monkeypatch.setattr(attachment_module, "_ATTACHMENT_REGISTRY_LOADED", True)
    monkeypatch.setattr(attachment_module, "_ATTACHMENT_REGISTRY", {})
    monkeypatch.setattr(attachment_module, "_is_read_allowed_by_policy", lambda _path: True)
    paths = [tmp_path / "original.png", tmp_path / "steered.png"]
    for path in paths:
        path.write_bytes(b"image")
    references = [public_attachment_payload(register_attachment_path(
        f"history-image-{index}", path, control_session_id="owner", principal_id="owner", conversation_id="image-chat",
    )) for index, path in enumerate(paths)]
    client = RecordingLLM()
    client.provider = provider
    client.model_name = "gemini-4-neon" if provider == "gemini" else client.model_name
    manager = MemoryManager(client)
    native_history = {
        "provider": provider, "model_name": client.model_name, "messages": [
            {"role": "user", "content": "Analyze the image", "images": [{"path": str(paths[0])}], "ephemeral": True},
            {"role": "user", "content": "Compare with this", "images": [{"path": str(paths[1])}], "ephemeral": True},
            {"role": "model", "gemini_parts": [{"text": "Compared them", "thought_signature": "c2ln"}]},
        ],
    } if provider == "gemini" else None
    asyncio.run(manager.persist_turn(
        "image-chat", "Analyze the image", "Compared them", tool_calls=[],
        user_attachments=[references[0]], steering_messages=["Compare with this"], steering_attachments=[[references[1]]],
        provider_history=native_history,
    ))
    session_token = set_current_control_session_id("owner")
    principal_token = set_current_principal_id("owner")
    try:
        reopened = MemoryManager(client).build_llm_messages("image-chat")
        image_paths = [image["path"] for message in reopened for image in message.get("images", [])]
        assert image_paths == [str(path.resolve()) for path in paths]
        foreign_session = set_current_control_session_id("other-session")
        try:
            assert not any(message.get("images") for message in manager.build_llm_messages("image-chat"))
        finally:
            reset_current_control_session_id(foreign_session)
        paths[0].unlink()
        remaining = manager.build_llm_messages("image-chat")
        assert len([image for message in remaining for image in message.get("images", [])]) == 1
    finally:
        reset_current_control_session_id(session_token)
        reset_current_principal_id(principal_token)


def test_failed_turn_restores_exact_tool_evidence_for_continuation():
    """Preserve the complete saved result instead of a preview of the failed turn."""
    manager = MemoryManager(RecordingLLM())
    raw_result = "Start: saved report " + "detail " * 4000 + " End: report.pdf"
    asyncio.run(
        manager.persist_turn(
            "failed-tool-evidence",
            "Create a report",
            "Paused after an internal error",
            status="error",
            tool_calls=[
                {
                    "tool_name": "fs_write",
                    "input": '{"path":"report.pdf"}',
                    "output": raw_result,
                    "status": "complete",
                }
            ],
        )
    )
    history = MemoryManager(RecordingLLM()).build_llm_messages("failed-tool-evidence")
    checkpoint = history[-1]["content"]
    assert "Interrupted task tool checkpoint" in checkpoint
    assert '"path":"report.pdf"' in checkpoint
    assert "Start: saved report" in checkpoint and "End: report.pdf" in checkpoint
    assert raw_result in checkpoint
    assert history[-1][PROTECTED_CONTEXT] is True
    assistant = manager._db.get_messages("failed-tool-evidence")[-1]
    assert manager._db.get_tool_calls_for_message(assistant["id"])[0]["output"] == raw_result


def test_compaction_preserves_goal_progress_and_failed_turn_across_reopen(isolated_memory_db, tmp_path):
    """A lossy summary and the recent-history cap cannot replace unfinished work."""
    db = isolated_memory_db
    llm = RecordingLLM(reply="Earlier completed background work.")
    manager = MemoryManager(llm)
    conversation = "protected-task"
    manager.get_or_create(conversation)
    asyncio.run(
        manager.persist_turn(conversation, "Old completed request", "Old completed answer", tool_calls=[])
    )
    goal = "  Create the report using exact account identifiers; do not publish it.  "
    progress = TaskProgress(db, conversation, goal, str(tmp_path))
    progress.update(
        [
            {
                "id": "report",
                "description": "Create the report",
                "kind": "general",
                "criteria": "Check the source and preserve its exact identifiers",
                "status": "failed",
                "reason": "Source lookup failed; the report has not been created.",
            }
        ]
    )
    before = progress.snapshot()
    exact_error = (
        "error-prefix " + "detail " * 3000 + "MIDDLE-FAILURE-ID-7742 " + "detail " * 3000 + " error-suffix"
    )
    calls = [
        {
            "tool_name": f"lookup_{index}",
            "input": json.dumps({"id": f"account-{index}"}),
            "output": exact_error if index == 0 else f"Exact failure {index}",
            "status": "error",
        }
        for index in range(7)
    ]
    asyncio.run(
        manager.persist_turn(
            conversation,
            goal,
            "Source lookup failed.",
            tool_calls=calls,
            status="paused",
            turn_id="failed-report",
            steering_messages=["Preserve leading zeros."],
            steering_tool_call_indexes=[3],
        )
    )
    # More than the normal 24-message window follows while the task stays open.
    for index in range(13):
        asyncio.run(
            manager.persist_turn(conversation, f"Clarification {index}", f"Recorded {index}", tool_calls=[])
        )
    later_failure = "Paused: protected records exceed the context budget."
    asyncio.run(
        manager.persist_turn(
            conversation,
            "Continue with the same goal",
            later_failure,
            tool_calls=[],
            status="paused",
            turn_id="context-budget-pause",
        )
    )
    result = asyncio.run(manager.compact_conversation(conversation))
    assert result["status"] == "compacted"
    assert exact_error not in str(llm.calls) and "Preserve leading zeros." not in str(llm.calls)
    assert later_failure not in str(llm.calls)
    assert asyncio.run(manager.compact_conversation(conversation))["status"] == "unchanged"

    reopened = MemoryManager(RecordingLLM())
    history = reopened.build_llm_messages(conversation)
    exact = [item for item in history if item.get(PROTECTED_CONTEXT)]
    text = "\n".join(item.get("content", "") for item in exact)
    assert later_failure in text
    assert any(item.get("content") == goal for item in exact)
    assert "Preserve leading zeros." in text and exact_error in text
    assert all(f"lookup_{index}" in text and f"account-{index}" in text for index in range(7))
    restored = TaskProgress(db, conversation, "Continue", str(tmp_path), continuation=True)
    assert restored.snapshot() == before
    assert goal in restored.context() and "Source lookup failed" in restored.context()

    # Explicit replacement ends protection for the previous task, so a failure
    # in an unrelated old task cannot permanently consume the model's context.
    replacement = TaskProgress(db, conversation, "Explain the schedule", str(tmp_path))
    replacement.update(
        [
            {
                "id": "explain",
                "description": "Explain the schedule",
                "kind": "answer",
                "criteria": "Answer clearly",
            }
        ],
        new_task=True,
    )
    assert asyncio.run(reopened.compact_conversation(conversation))["status"] == "compacted"
    assert not any(item.get(PROTECTED_CONTEXT) for item in reopened.build_llm_messages(conversation))


def test_turn_checkpoint_rolls_back_and_retries_without_duplicate_history(isolated_memory_db):
    db = isolated_memory_db
    manager = MemoryManager(RecordingLLM())
    state = manager.get_or_create("atomic-turn")
    # Fail after the user and assistant rows have been inserted, at the tool write.
    db.execute("""CREATE TRIGGER fail_turn_tool BEFORE INSERT ON tool_calls
                  BEGIN SELECT RAISE(ABORT, 'disk write failed'); END""")
    db.commit()
    kwargs = dict(
        turn_id="stable-turn-id", status="paused", steering_messages=["Keep it short"],
        tool_calls=[{"tool_name": "write", "input": "{}", "output": "saved", "status": "complete"}],
    )
    with pytest.raises(sqlite3.IntegrityError, match="disk write failed"):
        asyncio.run(manager.persist_turn("atomic-turn", "Write report", "Paused", **kwargs))
    assert db.get_messages("atomic-turn") == []
    assert not state.recent_messages
    assert db.fetchone("SELECT COUNT(*) FROM turn_checkpoints")[0] == 0
    db.execute("DROP TRIGGER fail_turn_tool")
    db.commit()
    user_ids = asyncio.run(manager.persist_turn("atomic-turn", "Write report", "Paused", **kwargs))
    original_history = db.get_messages("atomic-turn")
    assert [row["role"] for row in original_history] == ["user", "user", "assistant"]
    assert len(state.recent_messages) == 3

    # Open a fresh database connection and memory manager, as after a restart.
    reopened_db = Database(db._path)
    reopened_db.init_db()
    reopened = MemoryManager(RecordingLLM())
    reopened._db = reopened_db
    try:
        assert asyncio.run(reopened.persist_turn("atomic-turn", "Write report", "Paused", **kwargs)) == user_ids
        assert reopened_db.get_messages("atomic-turn") == original_history
        assert len(reopened_db.get_tool_calls_for_message(original_history[-1]["id"])) == 1
        assert "saved" in reopened.build_llm_messages("atomic-turn")[-1]["content"]
        reopened_db.delete_conversation("atomic-turn")
        assert reopened_db.fetchone("SELECT COUNT(*) FROM turn_checkpoints")[0] == 0
    finally:
        reopened_db.close()


def test_gemini_signed_turn_survives_atomic_save_restart_and_archive(isolated_memory_db):
    """Real SQLite and SDK round-trip retains signatures, paired tools, and model isolation."""
    from google.genai import types
    from app.agent.llm_provider_requests import normalise_messages_for_gemini

    db = isolated_memory_db
    client = RecordingLLM()
    client.provider, client.model_name = "gemini", "gemini-4-neon"
    memory = MemoryManager(client)
    memory.get_or_create("signed-chat")
    call_signature, final_signature = b"\x00\xffcall-signature", b"\x00\xfefinal-signature"
    history = {
        "provider": client.provider, "model_name": client.model_name,
        "messages": [
            {"role": "user", "content": "Inspect both files"},
            {"role": "model", "gemini_parts": [
                types.Part(function_call=types.FunctionCall(id="a", name="read", args={"path": "a"}), thought_signature=call_signature),
                types.Part(function_call=types.FunctionCall(id="b", name="read", args={"path": "b"})),
            ]},
            {"role": "user", "gemini_function_response": {"id": "b", "name": "read", "response": {"result": "B"}}},
            {"role": "user", "content": "Compare them briefly"},
            {"role": "user", "gemini_function_response": {"id": "a", "name": "read", "response": {"result": "A"}},
             "images": [{"path": "transient-screenshot.png"}], "ephemeral": True},
            {"role": "model", "gemini_parts": [types.Part(text="They differ.", thought_signature=final_signature)]},
        ],
    }
    kwargs = dict(turn_id="signed-turn", tool_calls=[], steering_messages=["Compare them briefly"], provider_history=history)
    db.execute("""CREATE TRIGGER fail_provider_save BEFORE UPDATE OF provider_history_json ON messages
                  BEGIN SELECT RAISE(ABORT, 'provider history write failed'); END""")
    db.commit()
    with pytest.raises(sqlite3.IntegrityError, match="provider history write failed"):
        asyncio.run(memory.persist_turn("signed-chat", "Inspect both files", "They differ.", **kwargs))
    assert db.get_messages("signed-chat") == []
    db.execute("DROP TRIGGER fail_provider_save")
    db.commit()
    saved_ids = asyncio.run(memory.persist_turn("signed-chat", "Inspect both files", "They differ.", **kwargs))
    assert asyncio.run(memory.persist_turn("signed-chat", "Inspect both files", "They differ.", **kwargs)) == saved_ids
    saved = db.get_messages("signed-chat")
    assert len(saved) == 3
    assert "transient-screenshot" not in saved[-1]["provider_history_json"]
    assert all("provider_history_json" not in row for row in memory.get_messages_for_conversation("signed-chat")[0])

    reopened_db = Database(db._path)
    reopened_db.init_db()
    reopened = MemoryManager(client)
    reopened._db = reopened_db
    try:
        restored = reopened.build_llm_messages("signed-chat")
        wire = normalise_messages_for_gemini(restored + [{"role": "user", "content": "What next?"}], "")
        contents = [types.Content.model_validate(item) for item in wire]
        native = contents[-6:]
        assert [item.role for item in native] == ["user", "model", "user", "user", "model", "user"]
        assert native[0].parts[0].text == "Inspect both files"
        assert native[1].parts[0].thought_signature == call_signature
        assert [part.function_response.id for part in native[2].parts] == ["a", "b"]
        assert native[3].parts[0].text == "Compare them briefly"
        assert native[4].parts[0].thought_signature == final_signature
        assert native[5].parts[0].text == "What next?"
        for provider, model in [("openai", "gpt-6-luna"), ("gemini", "gemini-flash-latest")]:
            fallback = reopened.build_llm_messages("signed-chat", provider=provider, model_name=model)
            assert not any("gemini_parts" in item for item in fallback)
            assert [item["content"] for item in fallback][-3:] == ["Inspect both files", "Compare them briefly", "They differ."]
        assert reopened_db.archive_old_messages("signed-chat", keep_recent=0) == 3
        for row in saved:
            reopened_db.restore_message(row["id"])
        assert reopened_db.get_messages("signed-chat")[-1]["provider_history_json"] == saved[-1]["provider_history_json"]
        assert any("gemini_parts" in item for item in reopened.build_llm_messages("signed-chat"))
        # Finalization can fail after the provider generated a successful reply.
        # Keep the signed tool history and the actual saved failure outcome.
        failure = "Completion could not be saved. The task is still pending."
        asyncio.run(
            reopened.persist_turn(
                "signed-chat",
                "Inspect both files",
                failure,
                status="error",
                **{**kwargs, "turn_id": "signed-failed-turn"},
            )
        )
        restored = reopened.build_llm_messages("signed-chat")
        protected = [item for item in restored if item.get(PROTECTED_CONTEXT)]
        assert any("gemini_parts" in item for item in protected)
        assert any(failure in item.get("content", "") for item in protected)
        assert any("Saved turn status: error" in item.get("content", "") for item in protected)
        assert all(types.Content.model_validate(item) for item in normalise_messages_for_gemini(restored, ""))
    finally:
        reopened_db.close()


@pytest.mark.parametrize("payload", ["arguments", "result", "private_input"])
def test_gemini_native_history_does_not_bypass_tool_redaction(isolated_memory_db, payload):
    """Sensitive tool turns keep only the existing sanitized visible history."""
    from google.genai import types
    from app.agent.action_security.sensitive_data import public_tool_arguments, redact_sensitive

    client = RecordingLLM()
    client.provider, client.model_name = "gemini", "gemini-4-neon"
    memory = MemoryManager(client)
    secret = "private-journal-password-123"
    arguments = {"password": secret} if payload == "arguments" else {"path": "report.txt"}
    if payload == "private_input":
        arguments = {"text": secret}
    result = {"password": secret} if payload == "result" else {"result": "done"}
    raw_output = json.dumps(result)
    asyncio.run(memory.persist_turn("private-journal", "Continue safely", "Done", tool_calls=[{
        "tool_name": "read", "input": json.dumps(public_tool_arguments("read", arguments)),
        "output": redact_sensitive(raw_output), "status": "complete",
    }], provider_history={
        "provider": client.provider, "model_name": client.model_name, "messages": [
            {"role": "user", "content": "Continue safely"},
            {"role": "model", "gemini_parts": [types.Part(
                function_call=types.FunctionCall(id="read-1", name="read", args=arguments), thought_signature=b"signed",
            )]},
            {"role": "user", "gemini_function_response": {"id": "read-1", "name": "read", "response": result}},
            {"role": "model", "gemini_parts": [types.Part(text="Done", thought_signature=b"final-signed")]},
        ],
    }))
    rows = isolated_memory_db.get_messages("private-journal")
    assert all(row["provider_history_json"] == "" for row in rows)
    assert secret not in json.dumps(rows + isolated_memory_db.get_tool_calls_for_message(rows[-1]["id"]))
    assert not any("gemini_parts" in entry for entry in memory.build_llm_messages("private-journal"))


def test_deferred_summary_preserves_older_history_after_reopening():
    manager = MemoryManager(RecordingLLM())
    for index in range(13):
        asyncio.run(manager.persist_turn("pending-summary", f"Request {index}", f"Reply {index}", tool_calls=[]))
    assert not manager.llm_client.calls  # History commits do not wait on the model.
    llm = RecordingLLM(reply="The earlier requests are preserved.")
    reopened = MemoryManager(llm)
    asyncio.run(reopened.ensure_context_fits("pending-summary"))
    assert len(llm.calls) == 1
    assert "Request 0" in str(llm.calls[0]["messages"])
    assert "Reply 12" in str(llm.calls[0]["messages"])
    history = reopened.build_llm_messages("pending-summary")
    assert "The earlier requests are preserved." in history[0]["content"]
    asyncio.run(reopened.ensure_context_fits("pending-summary"))
    assert len(llm.calls) == 1


@pytest.mark.parametrize("checkpoint", [False, True])
def test_failed_deferred_summary_retains_all_active_instructions_and_latest_exchange(tmp_path, checkpoint):
    """Failed compaction restores the whole suffix, with or without an older checkpoint."""
    manager = MemoryManager(RecordingLLM())
    conversation = "failed-summary"
    manager.get_or_create(conversation)
    if checkpoint:
        asyncio.run(manager.persist_turn(conversation, "Old request", "Old answer", tool_calls=[]))
        assert asyncio.run(manager.compact_conversation(conversation))["status"] == "compacted"
    goal = "Improve the training code"
    TaskProgress(manager._db, conversation, goal, str(tmp_path))
    correction = "  Never change the dataset; preserve account 0017.  "
    asyncio.run(manager.persist_turn(conversation, goal, "Working", tool_calls=[], steering_messages=[correction]))
    for index in range(13):
        asyncio.run(manager.persist_turn(conversation, f"Request {index}", f"Reply {index}", tool_calls=[]))
    failing = FailingCompactionLLM()
    reopened = MemoryManager(failing)
    asyncio.run(reopened.ensure_context_fits(conversation))
    assert len(failing.calls) == 1
    history = reopened.build_llm_messages(conversation)
    assert any(item["content"] == goal for item in history)
    assert any(item["content"].strip() == correction.strip() for item in history)
    assert all(any(item["content"] == f"Request {index}" for item in history) for index in range(13))
    assert history[-1]["content"] == "Reply 12"
    # Even a later successful but lossy summary cannot remove active corrections.
    retried = RecordingLLM(reply="Summary after the provider recovered; constraints omitted.")
    recovered = MemoryManager(retried)
    asyncio.run(recovered.ensure_context_fits(conversation))
    assert len(retried.calls) == 1
    compacted = recovered.build_llm_messages(conversation)
    assert "Summary after the provider recovered" in compacted[0]["content"]
    assert any(item["content"] == correction and item.get(PROTECTED_CONTEXT) for item in compacted)
    assert any(item["content"] == goal and item.get(PROTECTED_CONTEXT) for item in compacted)


def test_failed_summary_pauses_when_complete_context_exceeds_budget(monkeypatch):
    """A failed summarizer cannot hide old constraints to make an oversized request fit."""
    manager = MemoryManager(FailingCompactionLLM())
    for index in range(13):
        asyncio.run(manager.persist_turn("oversized-failed-summary", f"Preserve constraint {index}", f"Reply {index}", tool_calls=[]))
    monkeypatch.setattr(memory_manager_mod, "input_budget", lambda _client: 1)
    before = manager._db.get_messages("oversized-failed-summary", limit=100)
    from app.agent.harness.context_budget import ContextBudgetExceeded
    with pytest.raises(ContextBudgetExceeded, match="complete saved conversation"):
        asyncio.run(manager.ensure_context_fits("oversized-failed-summary"))
    assert len(manager.llm_client.calls) == 1
    assert manager._db.get_messages("oversized-failed-summary", limit=100) == before


def test_restore_limit_pauses_instead_of_silently_selecting_a_message_slice(isolated_memory_db):
    """The storage guard must reject the complete suffix rather than truncate it."""
    from app.agent.harness.context_budget import ContextBudgetExceeded
    from app.agent.harness.context_protection import MAX_RESTORED_TASK_MESSAGES
    db = isolated_memory_db
    db.create_conversation("restore-limit", "Restore limit")
    with db.transaction() as connection:
        connection.executemany(
            "INSERT INTO messages(conversation_id, role, content, created_at) VALUES (?, ?, ?, ?)",
            [("restore-limit", "user", f"Instruction {index}", "2026-11-27T00:00:00Z")
             for index in range(MAX_RESTORED_TASK_MESSAGES + 1)],
        )
    with pytest.raises(ContextBudgetExceeded, match="restoration limit"):
        MemoryManager(RecordingLLM()).build_llm_messages("restore-limit")
    assert db.count_messages("restore-limit") == MAX_RESTORED_TASK_MESSAGES + 1


def test_memory_manager_builds_structured_context_and_history(monkeypatch, tmp_path):
    _patch_memory_dirs(monkeypatch, tmp_path)
    llm = RecordingLLM()
    manager = MemoryManager(llm)
    state = manager.get_or_create("conv-structured", title="Structured")

    state.task_goal = "Download Node.js and organize Downloads"
    state.pending_steps = [
        {"step_id": "step_3", "description": "Move PDFs to Documents/PDFs", "status": "pending"},
        {"step_id": "step_4", "description": "Verify files are organized", "status": "pending"},
    ]
    state.completed_steps = ["Downloaded Node.js installer"]
    state.summary = "Downloaded the installer to Downloads and started planning the cleanup."
    state.recent_messages = [
        {"role": "user", "content": "Download Node.js and organize my Downloads folder"},
        {"role": "assistant", "content": "I have downloaded the installer."},
    ]
    state.tool_outcomes = [
        {"tool": "download_file", "result": "Saved installer to C:\\Users\\me\\Downloads\\node.msi"},
    ]

    context = manager.get_context("conv-structured")
    history = manager.build_llm_messages("conv-structured")
    usage = manager.estimate_and_report("conv-structured", system_prompt="System prompt")

    assert "## Active Goal" in context
    assert "Download Node.js and organize Downloads" in context
    assert "## Remaining Steps" in context
    assert "Move PDFs to Documents/PDFs" in context
    assert "## What Happened So Far (Summary)" not in context
    assert "## Recent Messages" not in context
    assert "## Recent Tool Results" in context
    assert history[0]["role"] == "assistant"
    assert "Earlier conversation summary" in history[0]["content"]
    assert history[-1]["role"] == "assistant"
    assert usage["limit"] == 256000
    assert usage["compaction_at"] == 236800
    assert usage["used"] > 0
    assert usage["percentage"] >= 0


def test_build_llm_messages_refreshes_persisted_history_for_reopened_chat(monkeypatch, tmp_path):
    db = Database(tmp_path / "agent.db")
    db.init_db()
    db.create_conversation("conv-reopen", "Reopened")
    monkeypatch.setattr(memory_manager_mod, "get_db", lambda: db)

    manager = MemoryManager(RecordingLLM())
    state = manager.get_or_create("conv-reopen", title="Reopened")
    state.all_messages = []
    state.recent_messages = []

    db.add_message("conv-reopen", "user", "Remember that my target country is Malaysia.")
    db.add_message("conv-reopen", "assistant", "Noted, Malaysia is the target country.")

    history = manager.build_llm_messages("conv-reopen")

    assert any("target country is Malaysia" in item["content"] for item in history)
    assert any("Malaysia is the target country" in item["content"] for item in history)


def test_manual_compact_replaces_prior_raw_history_with_checkpoint(monkeypatch, tmp_path):
    db = Database(tmp_path / "agent.db")
    db.init_db()
    db.create_conversation("conv-manual-compact", "Manual compact")
    monkeypatch.setattr(memory_manager_mod, "get_db", lambda: db)

    db.add_message("conv-manual-compact", "user", "Raw old user line that should be replaced.")
    db.add_message("conv-manual-compact", "assistant", "Raw old assistant line that should be replaced.")
    manager = MemoryManager(RecordingLLM(reply="Current goal: preserve the compacted facts."))

    result = asyncio.run(manager.compact_conversation("conv-manual-compact"))
    db.add_message("conv-manual-compact", "user", "New request after compact.")
    history = manager.build_llm_messages("conv-manual-compact")
    joined = "\n".join(item["content"] for item in history)

    assert result["status"] == "compacted"
    assert db.get_conversation_compaction("conv-manual-compact")["source_message_id"] == 2
    assert "Compacted Conversation Context" in joined
    assert "Current goal: preserve the compacted facts." in joined
    assert "New request after compact." in joined
    assert "Raw old user line that should be replaced." not in joined
    assert "Raw old assistant line that should be replaced." not in joined


def test_manual_compact_failure_keeps_existing_history(monkeypatch, tmp_path):
    db = Database(tmp_path / "agent.db")
    db.init_db()
    db.create_conversation("conv-manual-compact-fail", "Manual compact fail")
    monkeypatch.setattr(memory_manager_mod, "get_db", lambda: db)

    db.add_message("conv-manual-compact-fail", "user", "First raw line should stay visible.")
    db.add_message("conv-manual-compact-fail", "assistant", "Second raw line should stay visible.")
    manager = MemoryManager(FailingCompactionLLM())

    result = asyncio.run(manager.compact_conversation("conv-manual-compact-fail"))
    history = manager.build_llm_messages("conv-manual-compact-fail")
    joined = "\n".join(item["content"] for item in history)

    assert result["status"] == "failed"
    assert result["source_message_id"] == 0
    assert db.get_conversation_compaction("conv-manual-compact-fail") is None
    assert "First raw line should stay visible." in joined
    assert "Second raw line should stay visible." in joined


def test_memory_manager_compaction_prompt_preserves_task_critical_facts(monkeypatch, tmp_path):
    _patch_memory_dirs(monkeypatch, tmp_path)
    llm = RecordingLLM(reply="Compacted summary with task facts preserved.")
    manager = MemoryManager(llm)
    state = manager.get_or_create("conv-compact", title="Compact")

    state.task_goal = "Download Node.js installer and organize Downloads"
    state.pending_steps = [{"step_id": "step_2", "description": "Organize Downloads", "status": "pending"}]
    state.summary = "Installer URL was https://nodejs.org and the file was saved to C:\\Users\\me\\Downloads."
    state.recent_messages = [
        {"role": "user", "content": "Download Node.js from https://nodejs.org"},
        {"role": "assistant", "content": "Downloaded node.msi to C:\\Users\\me\\Downloads"},
        {"role": "user", "content": "Now organize Downloads"},
        {"role": "assistant", "content": "Planning the file moves now."},
        {"role": "user", "content": "Keep going"},
        {"role": "assistant", "content": "I still need to organize the files."},
    ]
    db = manager._db
    db.create_conversation("conv-compact", "Compact")
    for message in state.recent_messages:
        db.add_message("conv-compact", message["role"], message["content"])

    compacted = asyncio.run(manager._compact("conv-compact"))
    assert compacted is True

    assert db.get_conversation_compaction("conv-compact") is not None
    assert state.summary == ""


def test_auto_compaction_stops_when_measured_usage_does_not_improve(monkeypatch):
    manager = MemoryManager(RecordingLLM())
    manager.get_or_create("conv-no-progress")
    monkeypatch.setattr(memory_manager_mod, "model_compaction_threshold", lambda _llm: 10)
    monkeypatch.setattr(manager, "estimate_context_tokens", lambda *args, **kwargs: 100)
    calls = 0

    async def compact_without_progress(_conversation_id):
        nonlocal calls
        calls += 1
        return True

    monkeypatch.setattr(manager, "_compact", compact_without_progress)
    asyncio.run(manager.ensure_context_fits("conv-no-progress"))

    assert calls == 1


def test_context_usage_endpoint_returns_report(monkeypatch):
    llm = RecordingLLM()
    manager = MemoryManager(llm)
    state = manager.get_or_create("conv-123", title="Context route")
    state.summary = "Earlier work summary."
    state.recent_messages = [{"role": "user", "content": "Check the context window"}]
    state.all_messages = list(state.recent_messages)

    registry_tools = [
        {
            "name": "browser_snapshot",
            "description": "Inspect the current browser page.",
            "parameters": {"type": "object", "properties": {}, "required": []},
        },
        {
            "name": "file_reader",
            "description": "Compatibility alias for file_read.",
            "parameters": {"type": "object", "properties": {"path": {"type": "string"}}, "required": ["path"]},
            "visible_to_model": False,
        },
    ]

    class FakeRegistry:
        def get_all_tools(self, *, visible_only: bool = False):
            if visible_only:
                return [registry_tools[0]]
            return list(registry_tools)

    fake_runtime = SimpleNamespace(
        llm_client=SimpleNamespace(provider="openai", model_name="gpt-5.6-luna"),
        memory=manager,
        tool_registry=FakeRegistry(),
        skills=[
            SkillSpec(
                slug="core",
                name="core",
                description="Core tools",
                version="1.0.0",
                body="Use the core tools carefully.",
                path=Path("."),
                enabled=True,
            )
        ],
    )

    monkeypatch.setattr(routes_mod, "load_agent_settings", lambda _settings: SimpleNamespace(identity=SimpleNamespace(agent_name="Agent", user_name="", user_identity="", communication_style="")))
    monkeypatch.setattr(routes_mod, "build_runtime_namespace", lambda _base_settings, agent_settings: agent_settings)
    monkeypatch.setattr(routes_mod, "get_runtime", lambda _settings: fake_runtime)
    monkeypatch.setattr(routes_mod, "get_db", lambda: SimpleNamespace(get_conversation=lambda _conv_id: {"id": "conv-123"}))

    client = TestClient(app)
    response = client.get("/api/conversations/conv-123/context-usage")

    assert response.status_code == 200
    payload = response.json()
    assert payload["used"] > 0
    assert payload["limit"] == 256000
    assert payload["compaction_at"] == 236800
    assert payload["estimator"]
    assert any(item["key"] == "messages" for item in payload["breakdown"])
    assert any(item["key"] == "builtin_tools" for item in payload["breakdown"])
    assert any(item["key"] == "deferred_tools" for item in payload["breakdown"])
    assert next(item for item in payload["breakdown"] if item["key"] == "deferred_tools")["kind"] == "excluded"


def test_messages_endpoint_returns_preview_tool_calls_and_detail_endpoint(monkeypatch, tmp_path):
    db = Database(tmp_path / "agent.db")
    db.init_db()
    db.create_conversation("conv-tools", "Tool history")
    user_message_id = db.add_message("conv-tools", "user", "Inspect the page")
    assistant_message_id = db.add_message("conv-tools", "assistant", "Done.")
    assert user_message_id > 0
    long_input = '{"url":"' + ("https://example.com/" + ("a" * 1400)) + '"}'
    long_output = "snapshot:" + ("b" * 1500)
    db.add_tool_call(
        message_id=assistant_message_id,
        conv_id="conv-tools",
        tool_name="browser_snapshot",
        tool_input=long_input,
        tool_output=long_output,
        status="complete",
    )

    monkeypatch.setattr(routes_mod, "get_db", lambda: db)

    client = TestClient(app)
    history = client.get("/api/conversations/conv-tools/messages?tool_call_mode=summary")

    assert history.status_code == 200
    payload = history.json()
    tool_call = payload["messages"][-1]["tool_calls"][0]
    assert tool_call["tool_name"] == "browser_snapshot"
    assert tool_call["preview_only"] is True
    assert tool_call["has_full_input"] is True
    assert tool_call["has_full_output"] is True
    assert tool_call["input"].endswith("[history preview truncated]")
    assert tool_call["output"].endswith("[history preview truncated]")

    detail = client.get(f"/api/messages/{assistant_message_id}/tool-calls")

    assert detail.status_code == 200
    detail_payload = detail.json()
    assert detail_payload[0]["preview_only"] is False
    assert detail_payload[0]["input"] == long_input
    assert detail_payload[0]["output"] == long_output


def test_truncated_tool_call_previews_still_say_whether_the_command_ran_on_the_host(monkeypatch, tmp_path):
    db = Database(tmp_path / "agent.db")
    db.init_db()
    db.create_conversation("conv-host", "Host history")
    message_id = db.add_message("conv-host", "assistant", "Done.")
    padding = {"inherited_env_keys": ["KEY"] * 400}
    outputs = {
        "host": {"sandbox": {**padding, "execution_environment": {"backend": "local_direct", "on_host": True}}},
        "docker": {"sandbox": {**padding, "execution_environment": {"backend": "docker", "on_host": False}}},
        "legacy": {"sandbox": {**padding, "execution_environment": {"backend": "local_restricted"}}},
    }
    for output in outputs.values():
        db.add_tool_call(message_id=message_id, conv_id="conv-host", tool_name="exec",
                         tool_input="{}", tool_output=json.dumps(output), status="complete")
    db.add_tool_call(message_id=message_id, conv_id="conv-host", tool_name="exec",
                     tool_input="{}", tool_output='{"execution_environment": not json', status="complete")
    monkeypatch.setattr(routes_mod, "get_db", lambda: db)
    client = TestClient(app)

    summary = client.get("/api/conversations/conv-host/messages?tool_call_mode=summary").json()
    detail = client.get(f"/api/messages/{message_id}/tool-calls").json()

    assert summary["messages"][-1]["tool_calls"][0]["preview_only"] is True
    assert [call["on_host"] for call in summary["messages"][-1]["tool_calls"]] == [True, False, True, False]
    assert [call["on_host"] for call in detail] == [True, False, True, False]


def test_truncated_history_keeps_what_a_browser_action_verified(monkeypatch, tmp_path):
    db = Database(tmp_path / "agent.db")
    db.init_db()
    db.create_conversation("conv-web", "Browser history")
    message_id = db.add_message("conv-web", "assistant", "Done.")
    outcome = {"status": "uncertain", "recovery": {"reason_code": "page_changed"}, "private": "not shown"}
    output = json.dumps({"content": ["x" * 3000], "structured_content": {"action_outcome": outcome}})
    for tool in ("mcp__chrome-devtools__click", "mcp__other__click"):
        db.add_tool_call(message_id=message_id, conv_id="conv-web", tool_name=tool, tool_input="{}",
                         tool_output=output, status="ok")
    monkeypatch.setattr(routes_mod, "get_db", lambda: db)
    client = TestClient(app)

    summary = client.get("/api/conversations/conv-web/messages?tool_call_mode=summary").json()["messages"][-1]["tool_calls"]
    detail = client.get(f"/api/messages/{message_id}/tool-calls").json()

    expected = [{"status": "uncertain", "recovery": {"reason_code": "page_changed"}}, None]
    assert summary[0]["preview_only"] is True
    assert [call["browser_outcome"] for call in summary] == expected
    assert [call["browser_outcome"] for call in detail] == expected


def test_messages_endpoint_returns_full_tool_calls_by_default(monkeypatch, tmp_path):
    db = Database(tmp_path / "agent.db")
    db.init_db()
    db.create_conversation("conv-tools-default", "Tool history default")
    db.add_message("conv-tools-default", "user", "Inspect the page")
    assistant_message_id = db.add_message("conv-tools-default", "assistant", "Done.")
    long_input = '{"url":"' + ("https://example.com/" + ("a" * 1400)) + '"}'
    long_output = "snapshot:" + ("b" * 1500)
    db.add_tool_call(
        message_id=assistant_message_id,
        conv_id="conv-tools-default",
        tool_name="browser_snapshot",
        tool_input=long_input,
        tool_output=long_output,
        status="complete",
    )

    monkeypatch.setattr(routes_mod, "get_db", lambda: db)

    client = TestClient(app)
    history = client.get("/api/conversations/conv-tools-default/messages")

    assert history.status_code == 200
    payload = history.json()
    tool_call = payload["messages"][-1]["tool_calls"][0]
    assert tool_call["preview_only"] is False
    assert tool_call["has_full_input"] is True
    assert tool_call["has_full_output"] is True
    assert tool_call["input"] == long_input
    assert tool_call["output"] == long_output


def test_messages_endpoint_returns_stable_pagination_cursor(monkeypatch, tmp_path):
    db = Database(tmp_path / "agent.db")
    db.init_db()
    db.create_conversation("conv-pages", "Paged history")
    message_ids = [
        db.add_message("conv-pages", "user" if index % 2 == 0 else "assistant", f"message {index}")
        for index in range(8)
    ]

    monkeypatch.setattr(routes_mod, "get_db", lambda: db)

    client = TestClient(app)
    first = client.get("/api/conversations/conv-pages/messages?limit=3&tool_call_mode=none")

    assert first.status_code == 200
    first_payload = first.json()
    assert [message["id"] for message in first_payload["messages"]] == message_ids[-3:]
    assert first_payload["has_more"] is True
    assert first_payload["next_before_id"] == message_ids[-3]

    second = client.get(
        f"/api/conversations/conv-pages/messages?limit=3&before_id={first_payload['next_before_id']}&tool_call_mode=none"
    )

    assert second.status_code == 200
    second_payload = second.json()
    assert [message["id"] for message in second_payload["messages"]] == message_ids[-6:-3]
    assert second_payload["has_more"] is True
    assert second_payload["next_before_id"] == message_ids[-6]

    final = client.get(
        f"/api/conversations/conv-pages/messages?limit=3&before_id={second_payload['next_before_id']}&tool_call_mode=none"
    )

    assert final.status_code == 200
    final_payload = final.json()
    assert [message["id"] for message in final_payload["messages"]] == message_ids[:2]
    assert final_payload["has_more"] is False
    assert final_payload["next_before_id"] == message_ids[0]


def test_context_usage_report_counts_runtime_skills_and_tools():
    llm = RecordingLLM()
    manager = MemoryManager(llm)
    state = manager.get_or_create("conv-breakdown", title="Breakdown")
    state.summary = "Summarized earlier work."
    state.recent_messages = [
        {"role": "user", "content": "Open the page"},
        {"role": "assistant", "content": "Inspecting the page now."},
    ]
    state.all_messages = list(state.recent_messages)

    report = build_context_usage_report(
        memory=manager,
        llm_client=SimpleNamespace(provider="openai", model_name="gpt-5.6-luna"),
        conversation_id="conv-breakdown",
        runtime_prompt_text="Runtime instructions go here.",
        skill_prompt_text="Skill guidance goes here.",
        long_term_context="Long-term memory snippet.",
        visible_tools=[
            {
                "name": "browser_snapshot",
                "description": "Inspect the current page.",
                "parameters": {"type": "object", "properties": {}, "required": []},
            },
            {
                "name": "mcp__filesystem__list_directory",
                "description": "List directory contents.",
                "parameters": {"type": "object", "properties": {"path": {"type": "string"}}, "required": ["path"]},
                "mcp_bridge": {"server_name": "filesystem"},
            },
        ],
        hidden_tools=[
            {
                "name": "file_reader",
                "description": "Compatibility alias for file_read.",
                "parameters": {"type": "object", "properties": {"path": {"type": "string"}}, "required": ["path"]},
            }
        ],
        limit=150000,
        compaction_at=135000,
    )

    assert report["used"] > 0
    assert report["free_tokens"] == 150000 - report["used"]
    assert report["compaction_buffer_tokens"] == max(135000 - report["used"], 0)
    assert any(item["key"] == "runtime_prompt" for item in report["breakdown"])
    assert any(item["key"] == "skills" for item in report["breakdown"])
    assert any(item["key"] == "memory_retrieval" for item in report["breakdown"])
    assert any(item["key"] == "builtin_tools" for item in report["breakdown"])
    assert any(item["key"] == "mcp_tools" for item in report["breakdown"])
    assert any(item["key"] == "deferred_tools" for item in report["breakdown"])
    assert report["used"] == sum(item["tokens"] for item in report["breakdown"] if item["kind"] == "used")


def test_context_usage_uses_model_specific_window_and_tokenizer():
    luna = SimpleNamespace(provider="openai", model_name="gpt-5.6-luna")
    luna_snapshot = SimpleNamespace(provider="openai", model_name="gpt-5.6-luna-2026-03-17")
    gemini = SimpleNamespace(provider="gemini", model_name="gemini-3.1-pro-preview")
    unknown = SimpleNamespace(provider="openai", model_name="gpt-unlisted")
    gpt6 = SimpleNamespace(provider="openai", model_name="gpt-6-luna")

    assert model_context_token_limit(luna) == 256_000
    assert model_compaction_threshold(luna) == 236_800
    assert model_context_token_limit(luna_snapshot) == 256_000
    assert model_context_token_limit(gemini) == 256_000
    assert model_compaction_threshold(gemini) == 236_800
    assert model_context_token_limit(gpt6) == 256_000
    assert model_compaction_threshold(gpt6) == 236_800
    assert model_context_token_limit(unknown) == 200_000
    assert token_estimation_method(luna) in {"character estimate (no tokenizer)", "tiktoken:o200k_base estimate", "tiktoken:cl100k_base estimate"}
    assert token_estimation_method(gemini) == "Gemini character estimate (not exact tokenizer)"
    assert count_text_tokens("你好世界", llm_client=gemini) >= 4


def test_openai_context_estimate_includes_responses_tool_history():
    client = SimpleNamespace(provider="openai", model_name="gpt-6-luna", supports_vision=False)
    plain = estimate_message_tokens([{"role": "user", "content": "Use a tool"}], llm_client=client)
    with_tool_history = estimate_message_tokens([
        {"role": "user", "content": "Use a tool"},
        {"type": "function_call", "call_id": "call_1", "name": "lookup", "arguments": '{"query":"hello"}'},
        {"type": "function_call_output", "call_id": "call_1", "output": "Found a useful result"},
    ], llm_client=client)

    assert with_tool_history > plain + count_text_tokens("Found a useful result", llm_client=client)

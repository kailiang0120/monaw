"""A desktop turn outlives its HTTP stream; only an explicit Stop ends it."""

from __future__ import annotations

import asyncio
from pathlib import Path
from types import SimpleNamespace

import pytest

from app.agent.steering import RunStream, _inboxes, conversation_is_running, sse_chunk
from app.api.routes import chat as chat_routes
from app.schemas import ChatRequest, ChatSteerRequest, ChatStopRequest
from app.security.control_plane import ALL_SCOPES, TOKEN_ISSUER, ControlSession


def _request(session_id: str = "session-1", *, profile_id: str | None = None):
    control_session = ControlSession(
        session_id=session_id,
        scopes=ALL_SCOPES,
        expires_at=4_000_000_000,
        issuer=TOKEN_ISSUER,
        profile_id=profile_id,
    )
    return SimpleNamespace(state=SimpleNamespace(control_session=control_session))


@pytest.fixture
def turn(monkeypatch):
    """A scripted turn that waits on `release` before finishing."""
    from app.agent import runtime

    state = SimpleNamespace(release=asyncio.Event(), finished=False, cancelled=False, arguments={})

    async def fake_stream(**kwargs):
        state.arguments.update(kwargs)
        yield {"event": "token", "data": {"content": "working"}}
        try:
            await state.release.wait()
        except asyncio.CancelledError:
            state.cancelled = True
            raise
        state.finished = True
        yield {"event": "done", "data": {"conversation_id": kwargs["conversation_id"]}}

    monkeypatch.setattr(runtime, "run_agent_stream", fake_stream)
    monkeypatch.setattr(chat_routes, "_prepare_conversation_workspace", lambda req, conv_id: None)
    monkeypatch.setattr(chat_routes, "publish_ui_event", lambda *args, **kwargs: None)
    return state


def test_chat_route_forwards_selected_playbook_id_and_parameters(turn):
    async def scenario():
        response = await chat_routes.chat(
            ChatRequest(message="run selected", conversation_id="chat-playbook", run_id="run-playbook",
                        playbook_id="book-123", playbook_parameters={"term": "tea"}),
            _request(),
        )
        body = response.body_iterator
        await body.__anext__()
        await body.__anext__()
        assert turn.arguments["playbook_id"] == "book-123"
        assert turn.arguments["playbook_parameters"] == {"term": "tea"}
        turn.release.set()
        await asyncio.gather(*[_inboxes["run-playbook"].task])
    asyncio.run(scenario())


def test_conversation_changes_identify_the_streamed_run(turn, monkeypatch):
    changes = []
    monkeypatch.setattr(chat_routes, "publish_ui_event", lambda event, data:
                        changes.append(data) if event == "conversation.changed" else None)

    async def scenario():
        response = await chat_routes.chat(ChatRequest(message="hi", conversation_id="chat-a", run_id="run-a"), _request())
        turn.release.set()
        async for _chunk in response.body_iterator:
            pass

    asyncio.run(scenario())
    assert changes == [
        {"conversation_id": "chat-a", "run_id": "run-a", "action": action}
        for action in ("run_started", "messages_changed", "run_finished")
    ]


def test_input_reply_is_scoped_to_its_question_and_can_be_retried(turn):
    from fastapi import HTTPException

    async def scenario():
        await chat_routes.chat(ChatRequest(message="hi", conversation_id="chat-a", run_id="run-a"), _request())
        inbox = _inboxes["run-a"]
        inbox.input_request_id = "question-1"
        body = ChatSteerRequest(run_id="run-a", message_id="answer-1", input_request_id="question-1", message="Paris")
        try:
            with pytest.raises(HTTPException) as wrong_session:
                await chat_routes.steer_chat(body, _request("someone-else"))
            assert wrong_session.value.status_code == 409
            assert not inbox.pending
            assert (await chat_routes.steer_chat(body, _request()))["status"] == "queued"
            second = body.model_copy(update={"message_id": "answer-2"})
            with pytest.raises(HTTPException) as taken:
                await chat_routes.steer_chat(second, _request())
            assert taken.value.status_code == 409
            assert [item.message for item in inbox.drain()] == ["Paris"]
            inbox.input_request_id = "question-2"
            assert (await chat_routes.steer_chat(body, _request()))["status"] == "applied"
            with pytest.raises(HTTPException) as stale:
                await chat_routes.steer_chat(second, _request())
            assert stale.value.status_code == 409
            assert not inbox.pending
        finally:
            turn.release.set()
            await inbox.task

    asyncio.run(scenario())


def test_steering_cannot_skip_a_question_or_send_private_handoff_data(turn, monkeypatch):
    from fastapi import HTTPException
    from app.schemas import AttachmentRef

    async def scenario():
        await chat_routes.chat(ChatRequest(message="hi", conversation_id="chat-a", run_id="run-a"), _request())
        inbox = _inboxes["run-a"]
        generic = ChatSteerRequest(run_id="run-a", message_id="earlier", message="Earlier instruction")
        try:
            assert (await chat_routes.steer_chat(generic, _request()))["status"] == "queued"
            inbox.drain()
            inbox.input_request_id = "q1"
            inbox.input_request_kind = "answer"
            assert (await chat_routes.steer_chat(generic, _request()))["status"] == "applied"
            with pytest.raises(HTTPException) as missing:
                await chat_routes.steer_chat(generic.model_copy(update={"message_id": "late"}), _request())
            assert missing.value.status_code == 422 and "question" in missing.value.detail
            inbox.input_request_kind = "handoff"
            ack = ChatSteerRequest(run_id="run-a", message_id="ack", input_request_id="q1", message="Done in Chrome")
            with monkeypatch.context() as patch:
                patch.setattr(chat_routes, "_runtime_attachments", lambda *a, **kw: pytest.fail("unexpected file binding"))
                for update in ({"input_request_id": None}, {"message": "other text"},
                               {"attachments": [AttachmentRef(id="private", name="private.png")]}):
                    with pytest.raises(HTTPException) as blocked:
                        await chat_routes.steer_chat(ack.model_copy(update=update), _request())
                    assert blocked.value.status_code == 422
                    assert not inbox.pending
            assert (await chat_routes.steer_chat(ack, _request()))["status"] == "queued"
            assert (await chat_routes.steer_chat(ack, _request()))["status"] == "queued"
            assert [item.message for item in inbox.drain()] == ["Done in Chrome"]
        finally:
            turn.release.set()
            await inbox.task

    asyncio.run(scenario())


def test_closing_the_stream_leaves_the_turn_running(turn):
    async def scenario():
        response = await chat_routes.chat(ChatRequest(message="hi", conversation_id="chat-a", run_id="run-a"), _request())
        body = response.body_iterator
        assert b"turn_started" in await body.__anext__()
        assert b"working" in await body.__anext__()
        await body.aclose()  # the window switched chats or closed

        assert conversation_is_running("chat-a")
        turn.release.set()
        await _inboxes.get("run-a").task if "run-a" in _inboxes else None
        await asyncio.sleep(0)
        assert turn.finished and not turn.cancelled
        assert not conversation_is_running("chat-a")

    asyncio.run(scenario())


def test_stop_ends_the_turn_even_when_nobody_is_watching(turn):
    async def scenario():
        response = await chat_routes.chat(ChatRequest(message="hi", conversation_id="chat-b", run_id="run-b"), _request())
        body = response.body_iterator
        await body.__anext__()
        await body.aclose()

        assert await chat_routes.stop_chat(ChatStopRequest(run_id="run-b"), _request()) == {"ok": True}
        assert turn.cancelled and not turn.finished
        assert not conversation_is_running("chat-b")
        assert await chat_routes.stop_chat(ChatStopRequest(run_id="run-b"), _request()) == {"ok": False}

    asyncio.run(scenario())


def test_only_the_session_that_started_a_turn_can_stop_it(turn):
    async def scenario():
        response = await chat_routes.chat(ChatRequest(message="hi", conversation_id="chat-c", run_id="run-c"), _request())
        assert await chat_routes.stop_chat(ChatStopRequest(run_id="run-c"), _request("other-session")) == {"ok": False}
        assert conversation_is_running("chat-c")
        turn.release.set()
        async for _chunk in response.body_iterator:
            pass
        assert turn.finished

    asyncio.run(scenario())


def test_a_reopened_chat_replays_the_running_turn_and_follows_it(turn):
    from fastapi import HTTPException

    async def scenario():
        response = await chat_routes.chat(ChatRequest(message="Summarize", conversation_id="chat-f", run_id="run-f"), _request())
        body = response.body_iterator
        await body.__anext__()
        await body.__anext__()
        await body.aclose()  # switched to another chat

        runs = await chat_routes.list_chat_runs(_request())
        assert [(run["run_id"], run["conversation_id"], run["message"]) for run in runs] == [("run-f", "chat-f", "Summarize")]
        assert await chat_routes.list_chat_runs(_request("other-session")) == []
        with pytest.raises(HTTPException) as caught:
            await chat_routes.follow_chat_run("run-f", _request("other-session"))
        assert caught.value.status_code == 404

        # Back in the chat: everything so far, then the rest live.
        followed = await chat_routes.follow_chat_run("run-f", _request())
        chunks = followed.body_iterator
        assert b"turn_started" in await chunks.__anext__()
        assert b"working" in await chunks.__anext__()
        turn.release.set()
        rest = [chunk async for chunk in chunks]
        assert any(b"event: done" in chunk for chunk in rest)
        assert await chat_routes.list_chat_runs(_request()) == []
        with pytest.raises(HTTPException):
            await chat_routes.follow_chat_run("run-f", _request())

    asyncio.run(scenario())


def _drain(subscription) -> list[bytes]:
    async def collect():
        chunks = []
        while not subscription._queue.empty():
            chunks.append(await subscription.get())
        return chunks

    return asyncio.run(collect())


@pytest.mark.parametrize("event_name", ["token", "response_preview"])
def test_the_replay_merges_text_deltas_into_one_event(event_name):
    stream = RunStream()
    stream.publish("turn_started", {"run_id": "r"})
    for piece in ("Hel", "lo", " there"):
        stream.publish(event_name, {"content": piece})
    stream.publish("tool_start", {"tool": "read_file", "call_id": "c1"})
    stream.publish("token", {"content": "Done"})
    stream.close()

    chunks = _drain(stream.subscribe())
    assert chunks == [
        sse_chunk("turn_started", {"run_id": "r"}),
        sse_chunk(event_name, {"content": "Hello there"}),
        sse_chunk("tool_start", {"tool": "read_file", "call_id": "c1"}),
        sse_chunk("token", {"content": "Done"}),
        None,
    ]


def test_the_replay_keeps_the_start_and_the_newest_events_within_its_limit():
    stream = RunStream(max_replay_bytes=600)
    stream.publish("turn_started", {"run_id": "r"})
    for index in range(40):
        stream.publish("tool_end", {"call_id": f"c{index}", "output": "x" * 50})

    assert stream.replay_bytes <= 600
    assert stream.dropped_events > 0
    chunks = _drain(stream.subscribe())
    assert chunks[0] == sse_chunk("turn_started", {"run_id": "r"})
    assert b"Earlier steps of this task are not shown" in chunks[1]
    assert b'"c39"' in chunks[-1]
    assert not any(b'"c0"' in chunk for chunk in chunks)


def test_a_viewer_that_falls_behind_is_disconnected_with_an_error():
    stream = RunStream(max_replay_bytes=10_000, max_backlog_bytes=500)
    stream.publish("turn_started", {"run_id": "r"})
    slow = stream.subscribe()
    for index in range(20):
        stream.publish("tool_end", {"call_id": f"c{index}", "output": "x" * 50})

    chunks = _drain(slow)
    assert chunks[-1] is None
    assert b"stream_lagging" in chunks[-2]
    assert len(chunks) == 2
    # A new viewer must obey the same backlog limit during replay.
    fresh = stream.subscribe()
    assert fresh.pending_bytes <= 500
    assert b"stream_lagging" in _drain(fresh)[0]


def test_replay_bounds_merged_unicode_text_and_single_oversized_events():
    """Account for JSON escaping and never keep an unbounded newest entry."""
    stream = RunStream(max_replay_bytes=1024)
    for _ in range(100):
        stream.publish("thinking", {"content": "\u4f60\u597d\n" * 10})
    assert stream.replay_bytes <= 1024
    assert stream.dropped_events > 0
    chunks = _drain(stream.subscribe())
    assert sum(len(chunk) for chunk in chunks if chunk) <= 1200
    stream.publish("tool_end", {"output": "x" * 20_000})
    assert stream.replay_bytes <= 1024


def test_a_run_id_already_in_use_is_refused(turn):
    from fastapi import HTTPException

    async def scenario():
        first = await chat_routes.chat(ChatRequest(message="hi", conversation_id="chat-d", run_id="run-d"), _request())
        with pytest.raises(HTTPException) as caught:
            await chat_routes.chat(ChatRequest(message="again", conversation_id="chat-e", run_id="run-d"), _request())
        assert caught.value.status_code == 409
        turn.release.set()
        async for _chunk in first.body_iterator:
            pass

    asyncio.run(scenario())


def test_runtime_creates_default_conversation_before_durable_run(tmp_path, monkeypatch):
    from app.agent import runtime
    from app.agent.database import Database
    from app.agent.durable import turn_run

    database = Database(tmp_path / "runtime.sqlite")
    database.init_db()

    class FakeRuntime:
        async def run(
            self, message, conversation_id, *, attachments=None, steering=None,
            durable_run=None, durable_run_factory=None,
        ):  # noqa: ARG002
            if durable_run is None and callable(durable_run_factory):
                durable_run = durable_run_factory()
            assert durable_run is not None
            yield {"event": "done", "data": {"conversation_id": conversation_id, "summary": message}}

    monkeypatch.setattr(runtime, "get_db", lambda: database)
    monkeypatch.setattr(runtime, "get_runtime", lambda _settings: FakeRuntime())
    monkeypatch.setattr(turn_run, "get_db", lambda: database)
    monkeypatch.setattr(turn_run, "_owner_instance_id", lambda: "owner-test")

    async def collect():
        return [event async for event in runtime.run_agent_stream(
            message="Summarize this task",
            conversation_id="new-default-chat",
            settings=object(),
            control_session_id="session-1",
            principal_id="session-1",
            execution_source="desktop",
            durable_run_id="new-default-run",
        )]

    events = asyncio.run(collect())
    conversation = database.get_conversation("new-default-chat")
    run = database.fetchone("SELECT * FROM agent_runs WHERE run_id = ?", ("new-default-run",))

    assert events[-1]["event"] == "done"
    assert conversation is not None
    assert Path(conversation["workspace_dir"]).is_dir()
    assert conversation["title"] == "Summarize this task"
    assert run is not None
    assert run["conversation_id"] == "new-default-chat"
    assert run["workspace_dir"] == conversation["workspace_dir"]
    assert run["owner_principal_id"] == "session-1"
    assert run["control_session_id"] == "session-1"


def test_resume_claim_keeps_original_input_across_empty_synthetic_checkpoint(tmp_path, monkeypatch):
    from app.agent.database import Database
    from app.agent.durable import turn_run
    from types import SimpleNamespace
    from app.agent.memory_manager import MemoryManager

    database = Database(tmp_path / "resume.sqlite")
    database.init_db()
    database.create_conversation("resume-chat", "Original task", "")
    monkeypatch.setattr(turn_run, "_owner_instance_id", lambda: "owner-test")

    scope = {
        "conversation_id": "resume-chat",
        "execution_source": "desktop",
        "principal_id": "session-1",
        "control_session_id": "session-1",
        "workspace_dir": "",
    }
    resume_scope = {key: value for key, value in scope.items() if key != "conversation_id"}
    first = turn_run.create_durable_run(**scope, run_id="resume-run", db=database)
    original_ids, _ = database.persist_turn_messages(first.turn_id, "resume-chat", [
        {"role": "user", "content": "Original instruction", "attachments": []},
        {"role": "assistant", "content": "Stopped before finishing", "status": "paused", "attachments": []},
    ])
    assert first.finalize("paused", "iteration_budget_exhausted")
    statuses = [event["payload"].get("status") for event in first.journal.read_events("resume-run")["events"]]
    assert statuses[-2:] == ["pausing", "paused"]

    second, original_checkpoint = turn_run.resume_run("resume-run", **resume_scope, db=database)
    assert second.attempt == 2
    assert second.turn_id != first.turn_id
    assert original_checkpoint["user_message_ids"] == original_ids

    # Continuation text goes to the transcript only. Its checkpoint can have an
    # empty user-ID list while the recovery reference still resolves the
    # original saved instruction.
    memory = MemoryManager.__new__(MemoryManager)
    memory._db = database
    memory.memory_store = None
    state = SimpleNamespace(recent_messages=[], all_messages=[], updated_at=None)
    memory.get_or_create = lambda _conversation_id: state
    memory.estimate_context_tokens = lambda _conversation_id: 10
    continuation_ids = asyncio.run(memory.persist_turn(
        "resume-chat",
        "synthetic continuation prompt",
        "Continued safely",
        tool_calls=[],
        status="paused",
        turn_id=second.turn_id,
        persist_user_message=False,
    ))
    assert continuation_ids == []
    second.begin_pause()
    assert second.finalize("paused", "user_pause")
    third, checkpoint = turn_run.resume_run("resume-run", **resume_scope, db=database)

    user_rows = [row for row in database.get_messages("resume-chat", limit=20) if row["role"] == "user"]
    assert third.attempt == 3
    assert checkpoint["user_message_ids"] == original_ids
    assert len(user_rows) == 1
    assert user_rows[0]["content"] == "Original instruction"


@pytest.mark.parametrize("checkpoint_after_return", [False, True])
def test_opaque_returned_effect_requires_a_final_checkpoint_before_resume(tmp_path, monkeypatch, checkpoint_after_return):
    from app.agent.database import Database
    from app.agent.durable import turn_run
    from app.agent.durable.models import InvalidTransitionError

    database = Database(tmp_path / "opaque.sqlite")
    database.init_db()
    database.create_conversation("opaque-chat", "Opaque task", "")
    monkeypatch.setattr(turn_run, "_owner_instance_id", lambda: "owner-test")
    handle = turn_run.create_durable_run(
        conversation_id="opaque-chat",
        execution_source="desktop",
        principal_id="session-1",
        control_session_id="session-1",
        workspace_dir="",
        run_id="opaque-run",
        db=database,
    )
    messages = [
        {"role": "user", "content": "Run a command", "attachments": []},
        {"role": "assistant", "content": "Command returned", "status": "paused", "attachments": [],
         "tool_calls": [{"tool_name": "shell_command", "input": "{}", "output": "Done", "status": "complete"}]},
    ]
    if not checkpoint_after_return:
        database.persist_turn_messages(handle.turn_id, "opaque-chat", messages)
    handle.journal.prepare_operation(
        handle.run_id,
        operation_id="opaque-op",
        owner_instance_id=handle.owner_instance_id,
        attempt=handle.attempt,
        operation_kind="shell_command",
        effect_class="opaque_effect",
        tool_name="shell_command",
    )
    for status in ("authorized", "executing", "returned"):
        handle.journal.transition_operation(
            handle.run_id,
            "opaque-op",
            to_status=status,
            owner_instance_id=handle.owner_instance_id,
            attempt=handle.attempt,
            reason_code="unknown" if status == "returned" else None,
        )
    if checkpoint_after_return:
        database.persist_turn_messages(handle.turn_id, "opaque-chat", messages)
    # Contradict wall-clock order deliberately: only transaction sequence proves
    # that the transcript contains the returned operation, even after clock skew.
    with database.transaction() as conn:
        conn.execute("UPDATE messages SET created_at = ?", ("2000" if checkpoint_after_return else "2099",))
        conn.execute("UPDATE run_operations SET updated_at = ?", ("2099" if checkpoint_after_return else "2000",))
    handle.begin_pause()
    assert handle.finalize("paused", "user_pause")

    snapshot = handle.journal.snapshot(handle.run_id)
    assert snapshot is not None
    if checkpoint_after_return:
        assert "resume" in snapshot["available_actions"]
        continued, _ = turn_run.resume_run(
            handle.run_id,
            execution_source="desktop",
            principal_id="session-1",
            control_session_id="session-1",
            workspace_dir="",
            db=database,
        )
        assert continued.attempt == 2
        # Continuing claims a new attempt without replaying or reclassifying the action.
        operations = database.fetchall("SELECT status FROM run_operations WHERE run_id = ?", (handle.run_id,))
        assert [row["status"] for row in operations] == ["returned"]
        return
    assert "resume" not in snapshot["available_actions"]
    with pytest.raises(InvalidTransitionError):
        turn_run.resume_run(
            handle.run_id,
            execution_source="desktop",
            principal_id="session-1",
            control_session_id="session-1",
            workspace_dir="",
            db=database,
        )


def test_resume_rejects_workspace_change_and_newer_conversation_turn(tmp_path, monkeypatch):
    from app.agent.database import Database
    from app.agent.durable import turn_run
    from app.agent.durable.models import InvalidTransitionError

    database = Database(tmp_path / "stale-resume.sqlite")
    database.init_db()
    database.create_conversation("stale-chat", "Old task", "C:/workspace")
    monkeypatch.setattr(turn_run, "_owner_instance_id", lambda: "owner-test")
    handle = turn_run.create_durable_run(
        conversation_id="stale-chat",
        execution_source="desktop",
        principal_id="session-1",
        control_session_id="session-1",
        workspace_dir="C:/workspace",
        run_id="stale-run",
        db=database,
    )
    database.persist_turn_messages(handle.turn_id, "stale-chat", [
        {"role": "user", "content": "Old instruction", "attachments": []},
        {"role": "assistant", "content": "Stopped", "status": "paused", "attachments": []},
    ])
    handle.begin_pause()
    assert handle.finalize("paused", "user_pause")

    database.update_conversation("stale-chat", workspace_dir="C:/new-workspace")
    stale_snapshot = handle.journal.snapshot("stale-run")
    assert stale_snapshot is not None
    assert "resume" not in stale_snapshot["available_actions"]
    with pytest.raises(InvalidTransitionError):
        turn_run.resume_run(
            "stale-run",
            execution_source="desktop",
            principal_id="session-1",
            control_session_id="session-1",
            workspace_dir="C:/new-workspace",
            db=database,
        )

    # A workspace restored to its original value is still stale once a newer
    # user turn has been added to the conversation.
    database.update_conversation("stale-chat", workspace_dir="C:/workspace")
    database.add_message("stale-chat", "user", "A newer unrelated request")
    newer_snapshot = handle.journal.snapshot("stale-run")
    assert newer_snapshot is not None
    assert "resume" not in newer_snapshot["available_actions"]
    with pytest.raises(InvalidTransitionError):
        turn_run.resume_run(
            "stale-run",
            execution_source="desktop",
            principal_id="session-1",
            control_session_id="session-1",
            workspace_dir="C:/workspace",
            db=database,
        )
    database.close()


def test_active_scope_conflict_is_rejected_before_a_second_run_row(tmp_path, monkeypatch):
    from app.agent.database import Database
    from app.agent.durable import turn_run
    from app.agent.durable.models import LeaseConflictError

    database = Database(tmp_path / "active-conflict.sqlite")
    database.init_db()
    database.create_conversation("active-chat", "Active", "C:/shared")
    database.create_conversation("other-chat", "Other", "C:/shared")
    owner = ["owner-one"]
    monkeypatch.setattr(turn_run, "_owner_instance_id", lambda: owner[0])
    first = turn_run.create_durable_run(
        conversation_id="active-chat",
        execution_source="desktop",
        principal_id="session-1",
        control_session_id="session-1",
        workspace_dir="C:/shared",
        run_id="active-first",
        db=database,
    )

    owner[0] = "owner-two"
    with pytest.raises(LeaseConflictError):
        turn_run.create_durable_run(
            conversation_id="active-chat",
            execution_source="desktop",
            principal_id="session-2",
            control_session_id="session-2",
            workspace_dir="C:/shared",
            run_id="active-same-conversation",
            db=database,
        )
    with pytest.raises(LeaseConflictError):
        turn_run.create_durable_run(
            conversation_id="other-chat",
            execution_source="desktop",
            principal_id="session-2",
            control_session_id="session-2",
            workspace_dir="C:/shared",
            run_id="active-same-workspace",
            db=database,
        )

    assert first.journal.snapshot("active-first")["status"] == "running"
    assert database.fetchone("SELECT COUNT(*) FROM agent_runs")[0] == 1
    database.close()

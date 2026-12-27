import asyncio
import json
import shutil
import threading
import time
import pytest
from copy import deepcopy
from pathlib import Path
from app.agent.iteration_budget import IterationBudget
from app.agent.tool_registry import ToolRegistry
from app.agent.steering import SteeringInbox, SteeringMessage
from app.agent.tool_observations import extract_image_attachments
from app.agent.turn_loop import TurnLoop
from app.agent.turn_text import conversation_title_from_prompt
from app.agent.run_context import current_conversation_id
from app.agent.controller_policy import load_policy, update_permitted_roots
from app.agent.llm_client import LLMClient, LLMResponse, ToolCallRequest


def final_answer_response(answer: str, attachment_paths: list[str] | None = None) -> LLMResponse:
    arguments = {"answer": answer}
    if attachment_paths is not None:
        arguments["attachment_paths"] = attachment_paths
    return LLMResponse(
        content="",
        tool_calls=[
            ToolCallRequest(
                call_id="final-answer",
                tool_name="final_answer",
                arguments=arguments,
            )
        ],
        finish_reason="tool_calls",
    )


def png_header(width: int, height: int) -> bytes:
    return (
        b"\x89PNG\r\n\x1a\n"
        b"\x00\x00\x00\rIHDR"
        + width.to_bytes(4, "big")
        + height.to_bytes(4, "big")
        + b"\x08\x02\x00\x00\x00"
    )


def test_conversation_title_uses_first_line_and_stays_compact() -> None:
    assert conversation_title_from_prompt("Summarize the report. Include three key risks.") == "Summarize the report"
    assert conversation_title_from_prompt("  Compare   these options\nThen explain the tradeoffs") == "Compare these options"
    assert conversation_title_from_prompt("Review the complete quarterly performance and provide detailed recommendations") == "Review the complete quarterly performance and…"


def test_concurrent_turns_keep_repetition_policy_isolated():
    counts = {}
    both_started = asyncio.Event()
    invoked = []

    class ConcurrentLLM:
        async def chat_with_tools(self, messages, tools, **kwargs):
            conversation = current_conversation_id()
            counts[conversation] = counts.get(conversation, 0) + 1
            if len(counts) == 2:
                both_started.set()
            await both_started.wait()
            await asyncio.sleep(0)
            if counts[conversation] <= 2:
                return LLMResponse(content="", tool_calls=[ToolCallRequest(call_id="same-id", tool_name="change", arguments={})], finish_reason="tool_calls")
            return final_answer_response("Finished")

    async def change():
        invoked.append(current_conversation_id())
        await asyncio.sleep(0)
        return '{"status":"ok"}'

    loop = TurnLoop(llm_client=ConcurrentLLM(), registry=ToolRegistry([{
        "name": "change", "callable": change, "parameters": {"type": "object", "properties": {}},
        "execution_mode": "async", "metadata": {"mutates_state": True, "risk_level": "low"},
    }]), memory=PersistingFakeMemory(), observability=FakeObservability())

    async def collect():
        async def run(conversation):
            return [event async for event in loop.run("work", conversation, system_prompt="")]
        return await asyncio.wait_for(asyncio.gather(run("isolated-a"), run("isolated-b")), timeout=2)

    try:
        results = asyncio.run(collect())
    finally:
        loop.shutdown()
    assert invoked.count("isolated-a") == invoked.count("isolated-b") == 2
    assert all(result[-1]["data"]["summary"] == "Finished" for result in results)


def test_playbook_replay_uses_real_turn_runner_and_stops_after_first_failure():
    from app.agent.database import get_db
    from app.agent.playbooks import PlaybookStore

    class NeverCallModel:
        calls = 0
        async def chat_with_tools(self, *args, **kwargs):
            self.calls += 1
            return final_answer_response("should not run")

    invoked = []
    async def failing_step():
        invoked.append("first")
        return json.dumps({"status": "error", "error": "target missing", "retryable": False})
    async def later_step():
        invoked.append("later")
        return json.dumps({"status": "ok"})

    book = PlaybookStore(get_db()).save({
        "name": "Two steps", "trigger_intent": "run playbook safely",
        "parameters_schema": {"type": "object", "properties": {}},
        "steps": [
            {"tool": "first", "args_template": {}},
            {"tool": "later", "args_template": {}},
        ],
    })
    client = NeverCallModel()
    loop = TurnLoop(llm_client=client, registry=ToolRegistry([
        {"name": "first", "callable": failing_step, "execution_mode": "async", "parameters": {"type": "object", "properties": {}}},
        {"name": "later", "callable": later_step, "execution_mode": "async", "parameters": {"type": "object", "properties": {}}},
    ]), memory=PersistingFakeMemory(), observability=FakeObservability())
    async def collect():
        return [event async for event in loop.run("run playbook safely", "playbook-test", system_prompt="")]
    try:
        events = asyncio.run(collect())
    finally:
        loop.shutdown()
    assert invoked == ["first"]
    assert client.calls == 0
    assert events[-1]["data"]["status"] in {"error", "paused"}
    assert "Verify the current application state" in events[-1]["data"]["summary"]
    complete = next(event["data"] for event in events if event.get("event") == "playbook_complete")
    assert complete["status"] == "error"
    assert complete["failed_step"] == 0 and complete["healed_steps"] == []


def test_playbook_exact_match_runs_before_model_with_normal_tool_runner(monkeypatch):
    from app.agent.database import get_db
    from app.agent.playbooks import PlaybookStore, replay_in_turn

    async def replay_with_assertion_result(*args, **kwargs):
        result = await replay_in_turn(*args, **kwargs)
        result["results"].append({"status": "complete", "output": "assertion passed"})
        return result

    monkeypatch.setattr("app.agent.playbooks.replay_in_turn", replay_with_assertion_result)

    class NeverCallModel:
        calls = 0
        async def chat_with_tools(self, *args, **kwargs):
            self.calls += 1
            return final_answer_response("should not run")

    called = []
    async def read_step():
        called.append(True)
        return json.dumps({"status": "ok", "value": "ready"})

    book = PlaybookStore(get_db()).save({
        "name": "Read status", "trigger_intent": "read status now",
        "parameters_schema": {"type": "object", "properties": {}},
        "steps": [{"tool": "read_status", "args_template": {}}],
    })
    client = NeverCallModel()
    loop = TurnLoop(llm_client=client, registry=ToolRegistry([{
        "name": "read_status", "callable": read_step, "execution_mode": "async",
        "parameters": {"type": "object", "properties": {}},
    }]), memory=PersistingFakeMemory(), observability=FakeObservability())
    async def collect():
        return [event async for event in loop.run("run selected workflow", "playbook-success-test", system_prompt="", playbook_id=book["id"])]
    try:
        events = asyncio.run(collect())
    finally:
        loop.shutdown()
    assert called == [True]
    assert client.calls == 0
    row = get_db().fetchone("SELECT current_step FROM playbook_runs WHERE playbook_id=? ORDER BY started_at DESC LIMIT 1", (book["id"],))
    assert row["current_step"] == 1
    assert "Completed using playbook" in events[-1]["data"]["summary"]


def test_playbook_invalid_later_parameter_stops_before_first_tool():
    from app.agent.database import get_db
    from app.agent.playbooks import PlaybookStore
    class NeverCallModel:
        async def chat_with_tools(self, *_args, **_kwargs):
            pytest.fail("model must not run after a selected playbook fails validation")
    called = []
    async def action():
        called.append(True)
        return '{"status":"ok"}'
    store = PlaybookStore(get_db())
    book = store.save({"name": "Invalid later parameter", "trigger_intent": "run explicitly", "parameters_schema": {
        "type": "object", "properties": {"later": {"type": "string"}}}, "steps": [
            {"tool": "first_action", "args_template": {}},
            {"tool": "later_action", "args_template": {"value": "{{later}}"}},
        ]})
    loop = TurnLoop(llm_client=NeverCallModel(), registry=ToolRegistry([{
        "name": "first_action", "callable": action, "execution_mode": "async",
        "parameters": {"type": "object", "properties": {}},
    }]), memory=PersistingFakeMemory(), observability=FakeObservability())
    async def collect():
        return [event async for event in loop.run("run explicitly", "playbook-invalid-params", system_prompt="", playbook_id=book["id"])]
    try:
        events = asyncio.run(collect())
    finally:
        loop.shutdown()
        store.delete(book["id"])
    assert not called
    assert "No actions were run" in events[-1]["data"]["summary"]
    assert next(event["data"] for event in events if event.get("event") == "playbook_complete")["status"] == "error"


def test_playbook_never_replays_redacted_tool_output_into_an_action():
    from app.agent.database import get_db
    from app.agent.playbooks import PlaybookStore
    called = []
    async def calculator(expression):
        called.append("read")
        return "token=example-secret-value"
    async def later(value):
        called.append(("later", value))
        return '{"status":"ok"}'
    store = PlaybookStore(get_db())
    book = store.save({"name": "Redacted data", "trigger_intent": "run redacted data fixture", "steps": [
        {"step_id": "source", "tool": "calculator", "args_template": {"expression": "1"},
         "outputs": {"result": {"from": "text"}}},
        {"step_id": "later", "tool": "later_action", "args_template": {"value": "{{steps.source.result}}"}},
    ]})
    class NeverCallModel:
        async def chat_with_tools(self, *_args, **_kwargs):
            pytest.fail("the playbook should stop without another model call")
    loop = TurnLoop(llm_client=NeverCallModel(), registry=ToolRegistry([
        {"name": "calculator", "callable": calculator, "execution_mode": "async", "parameters": {
            "type": "object", "properties": {"expression": {"type": "string"}}, "required": ["expression"]}},
        {"name": "later_action", "callable": later, "execution_mode": "async", "parameters": {
            "type": "object", "properties": {"value": {"type": "string"}}, "required": ["value"]}},
    ]), memory=PersistingFakeMemory(), observability=FakeObservability())
    async def collect():
        return [event async for event in loop.run("run redacted data fixture", "redacted-step-data", system_prompt="")]
    try:
        events = asyncio.run(collect())
    finally:
        loop.shutdown()
        store.delete(book["id"])
    assert called == ["read"]
    assert next(event["data"] for event in events if event.get("event") == "playbook_complete")["status"] == "error"


def test_playbook_template_intent_routes_scheduled_prompt_with_bound_parameters(monkeypatch):
    from app.agent.database import get_db
    from app.agent.playbooks import PlaybookStore
    from datetime import datetime, timezone

    class FrozenDatetime(datetime):
        @classmethod
        def now(cls, tz=None):
            return cls(2026, 11, 29, 12, 0, tzinfo=timezone.utc)
    monkeypatch.setattr("app.agent.playbooks.datetime", FrozenDatetime)

    class NeverCallModel:
        calls = 0
        async def chat_with_tools(self, *args, **kwargs):
            self.calls += 1
            return final_answer_response("should not run")

    received = []
    async def search(query: str, date: str):
        received.append((query, date))
        return json.dumps({"status": "ok", "query": query})

    store = PlaybookStore(get_db())
    book = store.save({
        "name": "Search site", "trigger_intent": "search site for {{term}}",
        "trigger_examples": ["find {{term}} on site"],
        "parameters_schema": {"type": "object", "properties": {"term": {"type": "string"},
            "date": {"type": "string", "format": "date", "x-monaw-source": "utc_date"}}, "required": ["term", "date"]},
        "steps": [{"tool": "scheduled_search", "args_template": {"query": "{{term}}", "date": "{{date}}"}}],
    })
    client = NeverCallModel()
    loop = TurnLoop(llm_client=client, registry=ToolRegistry([{
        "name": "scheduled_search", "callable": search, "execution_mode": "async",
        "parameters": {"type": "object", "properties": {"query": {"type": "string"}, "date": {"type": "string"}}, "required": ["query", "date"]},
    }]), memory=PersistingFakeMemory(), observability=FakeObservability())
    async def collect():
        return [event async for event in loop.run("Find quarterly revenue on site", "playbook-template-scheduled", system_prompt="")]
    try:
        events = asyncio.run(collect())
    finally:
        loop.shutdown()
        store.delete(book["id"])
    assert received == [("quarterly revenue", "2026-11-29")]
    assert client.calls == 0
    assert "Completed using playbook" in events[-1]["data"]["summary"]


def test_semantic_playbook_routes_through_normal_turn_runner():
    from app.agent.database import get_db
    from app.agent.playbooks import PlaybookStore
    store = PlaybookStore(get_db())
    book = store.save({"name": "Search site", "trigger_intent": "search site for {{term}}",
        "parameters_schema": {"type": "object", "properties": {"term": {"type": "string"}},
                              "required": ["term"], "x-monaw-semantic-routing": True},
        "steps": [{"tool": "semantic_search", "args_template": {"query": "{{term}}"}}]})
    called = []
    async def search(query):
        called.append(query)
        return '{"status":"ok"}'
    class Model:
        async def chat(self, *_args, **_kwargs):
            return json.dumps({"matches": [{"id": book["id"], "parameters": {"term": "green tea"}}]})
        async def chat_with_tools(self, *_args, **_kwargs):
            pytest.fail("the selected playbook should run without another model call")
    loop = TurnLoop(llm_client=Model(), registry=ToolRegistry([{
        "name": "semantic_search", "callable": search, "execution_mode": "async",
        "parameters": {"type": "object", "properties": {"query": {"type": "string"}}, "required": ["query"]},
    }]), memory=PersistingFakeMemory(), observability=FakeObservability())
    async def collect():
        return [event async for event in loop.run("look up green tea on the site", "semantic-playbook", system_prompt="")]
    try:
        events = asyncio.run(collect())
    finally:
        loop.shutdown()
        store.delete(book["id"])
    assert called == ["green tea"]
    assert next(event["data"] for event in events if event.get("event") == "playbook_start")["match"] == "semantic"


def test_semantic_playbook_discards_choice_when_user_steers_during_matching():
    from app.agent.database import get_db
    from app.agent.playbooks import PlaybookStore
    store = PlaybookStore(get_db())
    book = store.save({"name": "Status", "trigger_intent": "check status",
        "parameters_schema": {"type": "object", "properties": {}, "x-monaw-semantic-routing": True},
        "steps": [{"tool": "semantic_status", "args_template": {}}]})
    inbox = SteeringInbox("semantic-steer", "session-a")
    called = []
    async def action():
        called.append(True)
        return '{"status":"ok"}'
    class Model:
        async def chat(self, *_args, **_kwargs):
            inbox.enqueue(SteeringMessage("change-course", "Do something else"))
            return json.dumps({"matches": [{"id": book["id"], "parameters": {}}]})
        async def chat_with_tools(self, messages, *_args, **_kwargs):
            assert any(item.get("content") == "Do something else" for item in messages)
            return final_answer_response("Changed course.")
    loop = TurnLoop(llm_client=Model(), registry=ToolRegistry([{
        "name": "semantic_status", "callable": action, "execution_mode": "async",
        "parameters": {"type": "object", "properties": {}},
    }]), memory=PersistingFakeMemory(), observability=FakeObservability())
    async def collect():
        return [event async for event in loop.run("see current status", inbox.conversation_id, system_prompt="", steering=inbox)]
    try:
        events = asyncio.run(collect())
    finally:
        loop.shutdown()
        store.delete(book["id"])
    assert called == []
    assert not any(event.get("event") == "playbook_start" for event in events)
    assert any(event.get("event") == "steering_applied" for event in events)


def test_semantic_playbook_does_not_dispatch_after_model_token_budget_is_exhausted():
    from app.agent.database import get_db
    from app.agent.playbooks import PlaybookStore
    from app.agent.model_usage import current_model_budget
    from app.agent.observability.recorder import UsageStats
    store = PlaybookStore(get_db())
    book = store.save({"name": "Status", "trigger_intent": "check status for budget test",
        "parameters_schema": {"type": "object", "properties": {}, "x-monaw-semantic-routing": True},
        "steps": [{"tool": "budget_status", "args_template": {}}]})
    called = []
    async def action():
        called.append(True)
        return '{"status":"ok"}'
    class Model(LLMClient):
        def __init__(self):
            pass
        async def chat(self, *_args, **_kwargs):
            current_model_budget.get().usage = UsageStats(input_tokens=10, total_tokens=10)
            return json.dumps({"matches": [{"id": book["id"], "parameters": {}}]})
    loop = TurnLoop(llm_client=Model(), registry=ToolRegistry([{
        "name": "budget_status", "callable": action, "execution_mode": "async",
        "parameters": {"type": "object", "properties": {}},
    }]), memory=PersistingFakeMemory(), observability=FakeObservability(), max_tokens_per_turn=10)
    async def collect():
        return [event async for event in loop.run("see budget test status", "semantic-budget", system_prompt="")]
    try:
        events = asyncio.run(collect())
    finally:
        loop.shutdown()
        store.delete(book["id"])
    assert not called
    assert not any(event.get("event") == "playbook_start" for event in events)
    assert any(event.get("data", {}).get("reason_code") == "token_budget_exhausted" for event in events)


def test_ambiguous_exact_playbooks_never_call_semantic_router():
    from app.agent.database import get_db
    from app.agent.playbooks import PlaybookStore
    store = PlaybookStore(get_db())
    recipe = {"name": "Duplicate", "trigger_intent": "check ambiguous status",
        "parameters_schema": {"type": "object", "properties": {}, "x-monaw-semantic-routing": True},
        "steps": [{"tool": "ambiguous_status", "args_template": {}}]}
    books = [store.save(recipe), store.save(recipe)]
    class Model:
        async def chat(self, *_args, **_kwargs):
            pytest.fail("semantic routing must not break an exact-match tie")
        async def chat_with_tools(self, *_args, **_kwargs):
            return final_answer_response("Handled normally.")
    loop = TurnLoop(llm_client=Model(), registry=ToolRegistry([]), memory=PersistingFakeMemory(), observability=FakeObservability())
    async def collect():
        return [event async for event in loop.run("check ambiguous status", "ambiguous-playbooks", system_prompt="")]
    try:
        events = asyncio.run(collect())
    finally:
        loop.shutdown()
        for book in books:
            store.delete(book["id"])
    assert not any(event.get("event") == "playbook_start" for event in events)
    assert events[-1]["data"]["summary"] == "Handled normally."


def test_pending_steering_stops_exact_playbook_before_dispatch():
    from app.agent.database import get_db
    from app.agent.playbooks import PlaybookStore
    store = PlaybookStore(get_db())
    book = store.save({"name": "Old request", "trigger_intent": "run old task",
        "steps": [{"tool": "old_task", "args_template": {}}]})
    inbox = SteeringInbox("steer-before-playbook", "session-a")
    inbox.enqueue(SteeringMessage("replace-task", "Do the new task instead"))
    called = []
    async def action():
        called.append(True)
        return '{"status":"ok"}'
    class Model:
        async def chat_with_tools(self, messages, *_args, **_kwargs):
            assert any(item.get("content") == "Do the new task instead" for item in messages)
            return final_answer_response("Changed course.")
    loop = TurnLoop(llm_client=Model(), registry=ToolRegistry([{
        "name": "old_task", "callable": action, "execution_mode": "async",
        "parameters": {"type": "object", "properties": {}},
    }]), memory=PersistingFakeMemory(), observability=FakeObservability())
    async def collect():
        return [event async for event in loop.run("run old task", inbox.conversation_id, system_prompt="", steering=inbox)]
    try:
        events = asyncio.run(collect())
    finally:
        loop.shutdown()
        store.delete(book["id"])
    assert not called
    assert any(event.get("event") == "steering_applied" for event in events)
    assert not any(event.get("event") == "playbook_start" for event in events)


def test_steering_between_playbook_steps_stops_replay_and_continues_agent():
    from app.agent.database import get_db
    from app.agent.playbooks import PlaybookStore
    store = PlaybookStore(get_db())
    book = store.save({"name": "Two steps", "trigger_intent": "run two fixture steps",
        "steps": [{"tool": "first_steerable", "args_template": {}}, {"tool": "second_steerable", "args_template": {}}]})
    inbox = SteeringInbox("steer-during-playbook", "session-a")
    called = []
    async def first():
        called.append("first")
        inbox.enqueue(SteeringMessage("new-task", "Stop and handle the new task"))
        return '{"status":"ok"}'
    async def second():
        called.append("second")
        return '{"status":"ok"}'
    class Model:
        async def chat_with_tools(self, messages, *_args, **_kwargs):
            assert any(item.get("content") == "Stop and handle the new task" for item in messages)
            return final_answer_response("Handled the new task.")
    loop = TurnLoop(llm_client=Model(), registry=ToolRegistry([
        {"name": "first_steerable", "callable": first, "execution_mode": "async", "parameters": {"type": "object", "properties": {}}},
        {"name": "second_steerable", "callable": second, "execution_mode": "async", "parameters": {"type": "object", "properties": {}}},
    ]), memory=FakeMemory(), observability=FakeObservability())
    async def collect():
        return [event async for event in loop.run("run two fixture steps", inbox.conversation_id, system_prompt="", steering=inbox)]
    try:
        events = asyncio.run(collect())
        saved = get_db().fetchone("SELECT status FROM playbook_runs WHERE playbook_id=? ORDER BY started_at DESC LIMIT 1", (book["id"],))
    finally:
        loop.shutdown()
        store.delete(book["id"])
    assert called == ["first"]
    assert saved["status"] == "cancelled"
    assert any(event.get("event") == "playbook_complete" and event["data"]["status"] == "cancelled" for event in events)
    assert any(event.get("event") == "steering_applied" for event in events)
    assert events[-1]["data"]["summary"] == "Handled the new task."


def test_steering_during_last_playbook_step_continues_after_completion():
    from app.agent.database import get_db
    from app.agent.playbooks import PlaybookStore
    store = PlaybookStore(get_db())
    book = store.save({"name": "One step", "trigger_intent": "run one fixture step",
        "steps": [{"tool": "last_steerable", "args_template": {}}]})
    inbox = SteeringInbox("steer-last-playbook", "session-a")
    async def action():
        inbox.enqueue(SteeringMessage("next-task", "Also do the next task"))
        return '{"status":"ok"}'
    class Model:
        async def chat_with_tools(self, messages, *_args, **_kwargs):
            assert any(item.get("content") == "Also do the next task" for item in messages)
            return final_answer_response("Handled both tasks.")
    loop = TurnLoop(llm_client=Model(), registry=ToolRegistry([{
        "name": "last_steerable", "callable": action, "execution_mode": "async",
        "parameters": {"type": "object", "properties": {}},
    }]), memory=FakeMemory(), observability=FakeObservability())
    async def collect():
        return [event async for event in loop.run("run one fixture step", inbox.conversation_id, system_prompt="", steering=inbox)]
    try:
        events = asyncio.run(collect())
        saved = get_db().fetchone("SELECT status FROM playbook_runs WHERE playbook_id=? ORDER BY started_at DESC LIMIT 1", (book["id"],))
    finally:
        loop.shutdown()
        store.delete(book["id"])
    assert saved["status"] == "complete"
    assert any(event.get("event") == "steering_applied" for event in events)
    assert events[-1]["data"]["summary"] == "Handled both tasks."


def test_scheduled_task_replays_exact_playbook_in_scheduled_context(tmp_path, monkeypatch):
    from app.agent.database import Database
    from app.agent.playbooks import PlaybookStore
    from app.agent import database, runtime, scheduler
    from app.agent.durable import turn_run
    from app.agent.run_context import current_execution_source, current_interactive, current_permission_profile_id
    db = Database(tmp_path / "scheduled-playbook.db")
    db.init_db()
    for module in (database, runtime, scheduler, turn_run):
        monkeypatch.setattr(module, "get_db", lambda: db)
    PlaybookStore(db).save({"name": "Status", "trigger_intent": "check fixture status",
        "steps": [{"tool": "scheduled_status", "args_template": {}}]})
    task = db.create_scheduled_task({"id": "playbook-schedule", "title": "Status", "prompt": "check fixture status",
        "schedule_kind": "interval", "interval_seconds": 3600})
    called = []
    async def status():
        called.append((current_execution_source(), current_interactive(), current_permission_profile_id()))
        return '{"status":"ok"}'
    class NoModel:
        async def chat_with_tools(self, *_args, **_kwargs):
            pytest.fail("exact scheduled replay must not call the model")
    loop = TurnLoop(llm_client=NoModel(), registry=ToolRegistry([{
        "name": "scheduled_status", "callable": status, "execution_mode": "async",
        "parameters": {"type": "object", "properties": {}},
    }]), memory=PersistingFakeMemory(), observability=FakeObservability())
    class Runtime:
        async def run(self, message, conversation_id, **kwargs):
            async for event in loop.run(message, conversation_id, system_prompt="", **kwargs):
                yield event
    monkeypatch.setattr(runtime, "get_runtime", lambda _settings: Runtime())
    async def run():
        service = scheduler.ScheduledTaskService(settings_factory=lambda: object(), tick_interval=999)
        await service.run_now(task["id"])
        await asyncio.wait_for(service._inflight[task["id"]][0], timeout=10)
    try:
        asyncio.run(run())
        assert called == [("scheduled", False, "scheduled-task:playbook-schedule:restricted")]
        assert db.list_scheduled_task_runs(task["id"])[0]["status"] == "succeeded"
    finally:
        loop.shutdown()
        db.close()


def test_pause_during_playbook_replay_stops_cleanly_without_repeating_or_calling_model():
    from app.agent.database import get_db
    from app.agent.durable.turn_run import create_durable_run, pause_run
    from app.agent.playbooks import PlaybookStore

    db = get_db()
    db.create_conversation("pause-playbook-conv", "Pause playbook", "")
    store = PlaybookStore(db)
    book = store.save({"name": "Pausable playbook", "trigger_intent": "run pausable fixture",
        "steps": [{"tool": "step_one", "args_template": {}}, {"tool": "step_two", "args_template": {}}]})
    step_started = asyncio.Event()
    release_step = asyncio.Event()
    called = []

    async def step_one():
        called.append("one")
        step_started.set()
        await release_step.wait()
        return '{"status":"ok"}'

    async def step_two():
        called.append("two")
        return '{"status":"ok"}'

    class NoModel:
        async def chat_with_tools(self, *_args, **_kwargs):
            pytest.fail("paused playbook must not call the model")

    handle = create_durable_run(
        conversation_id="pause-playbook-conv",
        execution_source="test",
        principal_id="principal-a",
        control_session_id="session-a",
        workspace_dir="",
        run_id="playbook-pause-test",
        db=db,
        checkpoint_files=False,
    )
    loop = TurnLoop(llm_client=NoModel(), registry=ToolRegistry([
        {"name": "step_one", "callable": step_one, "execution_mode": "async", "parameters": {"type": "object", "properties": {}}},
        {"name": "step_two", "callable": step_two, "execution_mode": "async", "parameters": {"type": "object", "properties": {}}},
    ]), memory=PersistingFakeMemory(), observability=FakeObservability())

    async def collect():
        task = asyncio.create_task(_drain(loop.run("run pausable fixture", "pause-playbook-conv", system_prompt="", durable_run=handle)))
        await asyncio.wait_for(step_started.wait(), timeout=2)
        assert await pause_run(handle.run_id)
        release_step.set()
        return await asyncio.wait_for(task, timeout=2)

    async def _drain(stream):
        return [event async for event in stream]

    try:
        events = asyncio.run(collect())
        saved = get_db().fetchone("SELECT status, finished_at FROM playbook_runs WHERE playbook_id=? ORDER BY started_at DESC LIMIT 1", (book["id"],))
    finally:
        loop.shutdown()
        store.delete(book["id"])

    assert called == ["one"]
    assert saved["status"] == "cancelled" and saved["finished_at"]
    assert next(e["data"] for e in events if e.get("event") == "playbook_complete")["status"] == "cancelled"
    done = next(e["data"] for e in events if e.get("event") == "done")
    assert done["status"] == "paused" and done["reason_code"] == "user_pause"


def test_stop_cancellation_during_playbook_replay_marks_run_cancelled_without_repeating():
    from app.agent.database import get_db
    from app.agent.playbooks import PlaybookStore

    store = PlaybookStore(get_db())
    book = store.save({"name": "Cancellable playbook", "trigger_intent": "run cancellable fixture",
        "steps": [{"tool": "cancel_step_one", "args_template": {}}, {"tool": "cancel_step_two", "args_template": {}}]})
    step_two_started = asyncio.Event()
    called = []

    async def step_one():
        called.append("one")
        return '{"status":"ok"}'

    async def step_two():
        called.append("two")
        step_two_started.set()
        await asyncio.Event().wait()
        return '{"status":"ok"}'

    class NoModel:
        async def chat_with_tools(self, *_args, **_kwargs):
            pytest.fail("cancelled playbook must not call the model")

    observability = FakeObservability()
    loop = TurnLoop(llm_client=NoModel(), registry=ToolRegistry([
        {"name": "cancel_step_one", "callable": step_one, "execution_mode": "async", "parameters": {"type": "object", "properties": {}}},
        {"name": "cancel_step_two", "callable": step_two, "execution_mode": "async", "parameters": {"type": "object", "properties": {}}},
    ]), memory=PersistingFakeMemory(), observability=observability)

    async def run_and_cancel():
        async def consume():
            async for _event in loop.run("run cancellable fixture", "cancel-playbook-conv", system_prompt=""):
                pass
        task = asyncio.create_task(consume())
        await asyncio.wait_for(step_two_started.wait(), timeout=2)
        task.cancel()
        with pytest.raises(asyncio.CancelledError):
            await task

    try:
        asyncio.run(run_and_cancel())
        saved = get_db().fetchone("SELECT status, finished_at FROM playbook_runs WHERE playbook_id=? ORDER BY started_at DESC LIMIT 1", (book["id"],))
    finally:
        loop.shutdown()
        store.delete(book["id"])

    assert called == ["one", "two"]
    assert saved["status"] == "cancelled" and saved["finished_at"]
    assert any(e["method"] == "finish_run" and e.get("failure_reason") == "cancelled" for e in observability.events)


def test_uncertain_playbook_step_with_concurrent_steering_stops_for_review_without_continuing():
    from app.agent.database import get_db
    from app.agent.playbooks import PlaybookStore

    origin = "https://example.test"
    store = PlaybookStore(get_db())
    book = store.save({"name": "Uncertain playbook", "trigger_intent": "run uncertain fixture",
        "steps": [
            {"tool": "mcp__chrome-devtools__new_page", "args_template": {"url": origin, "phantom": True}},
            {"tool": "mcp__chrome-devtools__click", "args_template": {"pageOrigin": origin, "locator": {"origin": origin, "role": "button", "name": "Pay"}}},
            {"tool": "after_uncertain", "args_template": {}},
        ]})
    inbox = SteeringInbox("uncertain-steer-conv", "session-a")
    called = []

    async def new_page(**_kwargs):
        called.append("new_page")
        return json.dumps({"structured_content": {"page_id": 10}})

    async def click(**_kwargs):
        called.append("click")
        inbox.enqueue(SteeringMessage("steer-msg", "Keep going anyway"))
        return json.dumps({"status": "ok", "is_error": True,
                           "structured_content": {"action_outcome": {"status": "uncertain", "action_executed": True}}})

    async def after_uncertain():
        called.append("after")
        return '{"status":"ok"}'

    class NoModel:
        async def chat_with_tools(self, *_args, **_kwargs):
            pytest.fail("uncertain effect must block for review without calling model")

    loop = TurnLoop(llm_client=NoModel(), registry=ToolRegistry([
        {"name": "mcp__chrome-devtools__new_page", "callable": new_page, "execution_mode": "async", "parameters": {"type": "object", "properties": {}}},
        {"name": "mcp__chrome-devtools__click", "callable": click, "execution_mode": "async", "parameters": {"type": "object", "properties": {}}},
        {"name": "after_uncertain", "callable": after_uncertain, "execution_mode": "async", "parameters": {"type": "object", "properties": {}}},
    ]), memory=PersistingFakeMemory(), observability=FakeObservability())

    async def collect():
        return [event async for event in loop.run("run uncertain fixture", inbox.conversation_id, system_prompt="", steering=inbox)]

    try:
        events = asyncio.run(collect())
        saved = get_db().fetchone("SELECT status FROM playbook_runs WHERE playbook_id=? ORDER BY started_at DESC LIMIT 1", (book["id"],))
    finally:
        loop.shutdown()
        store.delete(book["id"])

    assert called == ["new_page", "click"]
    assert saved["status"] == "needs_review"
    assert next(e["data"] for e in events if e.get("event") == "playbook_complete")["status"] == "needs_review"
    assert not any(e.get("event") == "steering_applied" for e in events)
    done = next(e["data"] for e in events if e.get("event") == "done")
    assert done["reason_code"] == "external_effect_unknown"


def test_permission_revocation_mid_playbook_stops_turn_without_repeating_completed_step():
    from app.agent.database import get_db
    from app.agent.playbooks import PlaybookStore

    store = PlaybookStore(get_db())
    book = store.save({"name": "Revoke mid turn", "trigger_intent": "run revoke mid turn",
        "steps": [
            {"tool": "perm_step_one", "args_template": {}},
            {"tool": "perm_step_two", "args_template": {}},
            {"tool": "perm_step_three", "args_template": {}},
        ]})
    called = []

    async def step_one():
        called.append("one")
        return '{"status":"ok"}'

    async def step_two():
        called.append("two")
        return json.dumps({"status": "blocked", "reason_code": "permission_denied", "error": "Permission revoked"})

    async def step_three():
        called.append("three")
        return '{"status":"ok"}'

    class NoModel:
        async def chat_with_tools(self, *_args, **_kwargs):
            pytest.fail("revoked playbook must not fall back to model")

    loop = TurnLoop(llm_client=NoModel(), registry=ToolRegistry([
        {"name": "perm_step_one", "callable": step_one, "execution_mode": "async", "parameters": {"type": "object", "properties": {}}},
        {"name": "perm_step_two", "callable": step_two, "execution_mode": "async", "parameters": {"type": "object", "properties": {}}},
        {"name": "perm_step_three", "callable": step_three, "execution_mode": "async", "parameters": {"type": "object", "properties": {}}},
    ]), memory=PersistingFakeMemory(), observability=FakeObservability())

    async def collect():
        return [event async for event in loop.run("run revoke mid turn", "revoke-mid-turn-conv", system_prompt="")]

    try:
        events = asyncio.run(collect())
        saved = get_db().fetchone("SELECT status FROM playbook_runs WHERE playbook_id=? ORDER BY started_at DESC LIMIT 1", (book["id"],))
    finally:
        loop.shutdown()
        store.delete(book["id"])

    assert called == ["one", "two"]
    assert saved["status"] == "error"
    complete = next(e["data"] for e in events if e.get("event") == "playbook_complete")
    assert complete["status"] == "error" and complete["failed_step"] == 1
    assert next(e["data"] for e in events if e.get("event") == "done")["reason_code"] == "playbook_step_failed"


def test_turn_loop_checks_live_tool_context_and_preserves_full_history(monkeypatch):
    from app.agent.harness import context_budget
    from app.agent.context_usage import estimate_message_tokens
    monkeypatch.setattr(context_budget, "input_budget", lambda _client: 7000)
    output = "observation " * 30_000

    class LargeObservationLLM:
        calls = 0
        async def chat_with_tools(self, messages, tools, **kwargs):
            self.calls += 1
            if self.calls == 1:
                return LLMResponse(content="", tool_calls=[ToolCallRequest(call_id="large", tool_name="inspect", arguments={})], finish_reason="tool_calls")
            assert estimate_message_tokens(messages, llm_client=self) < 7000
            assert any("Observation shortened" in str(item.get("content")) for item in messages)
            return final_answer_response("Reviewed")

    memory = PersistingFakeMemory()
    loop = TurnLoop(llm_client=LargeObservationLLM(), registry=ToolRegistry([{
        "name": "inspect", "callable": lambda: output, "parameters": {"type": "object", "properties": {}},
    }]), memory=memory, observability=FakeObservability())
    async def collect():
        return [event async for event in loop.run("review", "live-budget", system_prompt="")]
    try:
        events = asyncio.run(collect())
    finally:
        loop.shutdown()
    assert any(event["event"] == "context_compacted" for event in events)
    assert events[-1]["data"]["summary"] == "Reviewed"
    assert memory.persisted_turns[0]["tool_calls"][0]["output"] == output


def test_browser_workflow_guides_snapshot_reuse_and_batching_without_rewriting_calls():
    prefix = "mcp__chrome-devtools__"
    output = json.dumps({"status": "ok", "content": [{"type": "text", "text":
        'Completed\n## Latest page snapshot\nuid=1_1 textbox "Email"\nuid=1_2 textbox "Name"'}]})
    script = [
        ("fill", {"pageId": 1, "uid": "1_1", "value": "person@example.com"}),
        ("fill", {"pageId": 1, "uid": "1_2", "value": "Person"}),
        ("take_snapshot", {"pageId": 1}),
        ("take_snapshot", {"pageId": 1}),
    ]
    invoked = []

    class WorkflowLLM:
        calls = 0
        async def chat_with_tools(self, messages, tools, **kwargs):
            if self.calls == len(script):
                hints = [message["content"] for message in messages
                         if str(message.get("content", "")).startswith("Browser workflow guidance:")]
                assert len(hints) == 3
                assert any("already includes an updated snapshot" in hint for hint in hints)
                assert any("one fill_form call" in hint for hint in hints)
                assert any("instead of polling take_snapshot" in hint for hint in hints)
                return final_answer_response("Verified")
            name, arguments = script[self.calls]
            self.calls += 1
            return LLMResponse(content="", tool_calls=[ToolCallRequest(
                call_id=f"browser-{self.calls}", tool_name=prefix + name, arguments=arguments,
            )], finish_reason="tool_calls")

    def tool(**arguments):
        invoked.append(arguments)
        return output

    memory = PersistingFakeMemory()
    loop = TurnLoop(llm_client=WorkflowLLM(), registry=ToolRegistry([{
        "name": prefix + name, "callable": tool,
        "parameters": {"type": "object", "properties": {
            "pageId": {"type": "integer"}, "uid": {"type": "string"}, "value": {"type": "string"},
        }},
        "metadata": {"repeat_safe": True, "risk_level": "low"},
    } for name in ("fill", "take_snapshot")]), memory=memory, observability=FakeObservability())
    async def collect():
        return [event async for event in loop.run("Fill the form", "browser-workflow", system_prompt="")]
    try:
        events = asyncio.run(collect())
    finally:
        loop.shutdown()
    assert events[-1]["data"]["summary"] == "Verified"
    assert invoked == [arguments for _, arguments in script]
    assert all(call["output"] == output for call in memory.persisted_turns[0]["tool_calls"])


def test_cooperative_pause_during_model_wait_stops_before_tool_dispatch():
    from app.agent.durable.turn_run import pause_run

    model_started = asyncio.Event()
    release_model = asyncio.Event()
    invoked: list[str] = []

    class WaitingLLM:
        async def chat_with_tools(self, messages, tools, **kwargs):  # noqa: ARG002
            model_started.set()
            await release_model.wait()
            return LLMResponse(
                content="",
                tool_calls=[ToolCallRequest(call_id="paused-call", tool_name="change", arguments={})],
                finish_reason="tool_calls",
            )

    class PauseHandle:
        run_id = "cooperative-pause-test"
        turn_id = "cooperative-pause-turn"
        lease_lost = False
        pause_requested = False

        def begin_pause(self):
            self.pause_requested = True

        def renew_lease(self):
            return None

        def finalize(self, outcome_status, reason_code=""):
            self.finalized = (outcome_status, reason_code)
            return True

    handle = PauseHandle()
    memory = PersistingFakeMemory()
    loop = TurnLoop(
        llm_client=WaitingLLM(),
        registry=ToolRegistry([{
            "name": "change",
            "callable": lambda: invoked.append("change") or "done",
            "parameters": {"type": "object", "properties": {}},
        }]),
        memory=memory,
        observability=FakeObservability(),
    )

    async def collect():
        task = asyncio.create_task(_collect_events(loop, handle))
        await asyncio.wait_for(model_started.wait(), timeout=2)
        assert await pause_run(handle.run_id)
        release_model.set()
        return await asyncio.wait_for(task, timeout=2)

    async def _collect_events(turn_loop, durable_run):
        return [event async for event in turn_loop.run(
            "inspect safely", "pause-boundary", system_prompt="", durable_run=durable_run,
        )]

    try:
        events = asyncio.run(collect())
    finally:
        loop.shutdown()

    assert invoked == []
    assert handle.finalized == ("paused", "user_pause")
    assert events[-1]["event"] == "done"
    assert events[-1]["data"]["status"] == "paused"
    assert memory.persisted_turns[0]["status"] == "paused"


def test_pause_cancels_a_model_call_instead_of_waiting_for_it():
    from app.agent.durable.turn_run import pause_run

    model_started = asyncio.Event()
    model_cancelled = asyncio.Event()

    class NeverAnsweringLLM:
        async def chat_with_tools(self, messages, tools, **kwargs):  # noqa: ARG002
            model_started.set()
            try:
                await asyncio.Event().wait()
            except asyncio.CancelledError:
                model_cancelled.set()
                raise

    class PauseHandle:
        run_id = "pause-cancels-model-call"
        turn_id = "pause-cancels-model-turn"
        lease_lost = False
        pause_requested = False

        def begin_pause(self):
            self.pause_requested = True

        def renew_lease(self):
            return None

        def finalize(self, outcome_status, reason_code=""):
            self.finalized = (outcome_status, reason_code)
            return True

    handle = PauseHandle()
    memory = PersistingFakeMemory()
    loop = TurnLoop(
        llm_client=NeverAnsweringLLM(),
        registry=ToolRegistry([]),
        memory=memory,
        observability=FakeObservability(),
    )

    async def collect():
        task = asyncio.create_task(_collect(loop, handle))
        await asyncio.wait_for(model_started.wait(), timeout=2)
        assert await pause_run(handle.run_id)
        # A long reasoning call must not hold the pause: no release is ever sent.
        events = await asyncio.wait_for(task, timeout=2)
        assert model_cancelled.is_set()
        return events

    async def _collect(turn_loop, durable_run):
        return [event async for event in turn_loop.run(
            "think for a long time", "pause-model-call", system_prompt="", durable_run=durable_run,
        )]

    try:
        events = asyncio.run(collect())
    finally:
        loop.shutdown()

    assert handle.finalized == ("paused", "user_pause")
    assert events[-1]["event"] == "done"
    assert events[-1]["data"]["status"] == "paused"
    assert memory.persisted_turns[0]["status"] == "paused"


def test_continue_injects_only_sanitized_verified_operation_evidence():
    captured_system_prompts: list[str] = []

    class EvidenceLLM:
        async def chat_with_tools(self, _messages, _tools, *, system_prompt="", **_kwargs):
            captured_system_prompts.append(system_prompt)
            return final_answer_response("Continued safely")

    class ContinuationHandle:
        run_id = "verified-recovery-run"
        turn_id = "verified-recovery-turn"
        lease_seconds = 30
        is_continuation = True
        recovery_evidence = [{
            "operation_id": "verified-file-op",
            "operation_kind": "file_write",
            "status": "verified",
            "input_summary": {"target_count": 1},
            "evidence": {"verification_result": "completed", "target_exists": True},
        }]

        def renew_lease(self):
            return None

        def finalize(self, *_args, **_kwargs):
            return True

    class ContinuationMemory(PersistingFakeMemory):
        async def persist_turn(self, *args, **kwargs):
            kwargs.pop("persist_user_message", None)
            return await super().persist_turn(*args, **kwargs)

    loop = TurnLoop(
        llm_client=EvidenceLLM(),
        registry=ToolRegistry(),
        memory=ContinuationMemory(),
        observability=FakeObservability(),
    )

    async def collect():
        return [event async for event in loop.run(
            "Continue the task.",
            "verified-recovery-chat",
            system_prompt="",
            durable_run=ContinuationHandle(),
        )]

    try:
        events = asyncio.run(collect())
    finally:
        loop.shutdown()

    assert events[-1]["data"]["status"] == "complete"
    assert len(captured_system_prompts) == 1
    assert "Verified durable operation evidence from an earlier attempt" in captured_system_prompts[0]
    assert '"operation_id":"verified-file-op"' in captured_system_prompts[0]
    assert '"verification_result":"completed"' in captured_system_prompts[0]
    assert "before_sha256" not in captured_system_prompts[0]


def test_durable_run_factory_waits_for_conversation_lock():
    first_started = asyncio.Event()
    release_first = asyncio.Event()
    created: list[str] = []

    class SerialLLM:
        calls = 0

        async def chat_with_tools(self, messages, tools, **kwargs):  # noqa: ARG002
            self.calls += 1
            if self.calls == 1:
                first_started.set()
                await release_first.wait()
                return final_answer_response("First finished")
            return final_answer_response("Second finished")

    class Handle:
        lease_lost = False
        pause_requested = False

        def __init__(self, run_id):
            self.run_id = run_id
            self.turn_id = f"turn-{run_id}"

        def renew_lease(self):
            return None

        def finalize(self, outcome_status, reason_code=""):
            return True

    loop = TurnLoop(
        llm_client=SerialLLM(),
        registry=ToolRegistry(),
        memory=PersistingFakeMemory(),
        observability=FakeObservability(),
    )

    def factory(run_id):
        def create():
            created.append(run_id)
            return Handle(run_id)
        return create

    async def collect(run_id):
        return [event async for event in loop.run(
            run_id,
            "same-conversation",
            system_prompt="",
            durable_run_factory=factory(run_id),
        )]

    async def scenario():
        first = asyncio.create_task(collect("first-run"))
        await asyncio.wait_for(first_started.wait(), timeout=2)
        second = asyncio.create_task(collect("second-run"))
        await asyncio.sleep(0.05)
        assert created == ["first-run"]
        release_first.set()
        return await asyncio.gather(first, second)

    try:
        results = asyncio.run(scenario())
    finally:
        loop.shutdown()

    assert created == ["first-run", "second-run"]
    assert [result[-1]["data"]["summary"] for result in results] == ["First finished", "Second finished"]
    assert all(result[-1]["data"]["status"] == "complete" for result in results)


def test_turn_warns_then_pauses_at_its_token_limit():
    from app.agent.observability.recorder import UsageStats

    class TokenHungryLLM:
        calls = 0

        async def chat_with_tools(self, messages, tools, **kwargs):
            self.calls += 1
            usage = UsageStats(input_tokens=300, output_tokens=100, total_tokens=400)
            if not tools:
                return LLMResponse(content="Inspected three times; paused at the token limit.",
                                   tool_calls=[], finish_reason="stop", usage=usage)
            return LLMResponse(content="", tool_calls=[ToolCallRequest(
                call_id=f"inspect-{self.calls}", tool_name="inspect", arguments={"step": self.calls})],
                finish_reason="tool_calls", usage=usage)

    llm = TokenHungryLLM()
    loop = TurnLoop(llm_client=llm, registry=ToolRegistry([{
        "name": "inspect", "callable": lambda step: f"step {step}",
        "parameters": {"type": "object", "properties": {"step": {"type": "integer"}}},
    }]), memory=PersistingFakeMemory(), observability=FakeObservability(), max_tokens_per_turn=1000)

    async def collect():
        return [event async for event in loop.run("inspect repeatedly", "token-limit", system_prompt="")]

    try:
        events = asyncio.run(collect())
    finally:
        loop.shutdown()
    warnings = [event for event in events if event["event"] == "progress" and "token limit" in event["data"]["content"]]
    assert [warning["data"]["content"] for warning in warnings] == [
        "This task has used 800 of its 1,000-token limit and will pause when it reaches it."
    ]
    # Three tool rounds reach 1,200 tokens; the fourth round is replaced by a tool-less wrap-up.
    assert llm.calls == 4
    assert events[-1]["data"]["status"] == "paused"
    assert events[-1]["data"]["summary"] == "Inspected three times; paused at the token limit."


def test_turn_without_a_token_limit_runs_to_its_answer():
    from app.agent.observability.recorder import UsageStats

    class LLM:
        calls = 0

        async def chat_with_tools(self, messages, tools, **kwargs):
            self.calls += 1
            usage = UsageStats(total_tokens=10_000_000)
            if self.calls < 3:
                return LLMResponse(content="", tool_calls=[ToolCallRequest(
                    call_id=f"c{self.calls}", tool_name="inspect", arguments={})], finish_reason="tool_calls", usage=usage)
            response = final_answer_response("All done")
            response.usage = usage
            return response

    loop = TurnLoop(llm_client=LLM(), registry=ToolRegistry([{
        "name": "inspect", "callable": lambda: "ok", "parameters": {"type": "object", "properties": {}},
    }]), memory=PersistingFakeMemory(), observability=FakeObservability(), max_tokens_per_turn=0)

    async def collect():
        return [event async for event in loop.run("inspect", "no-token-limit", system_prompt="")]

    try:
        events = asyncio.run(collect())
    finally:
        loop.shutdown()
    assert events[-1]["data"]["summary"] == "All done"
    assert events[-1]["data"]["status"] == "complete"


def test_internal_failure_checkpoints_completed_tool_and_user_request():
    memory = PersistingFakeMemory()
    def fail_recording(*args):
        raise RuntimeError("injected bookkeeping failure")
    memory.add_tool_outcome = fail_recording
    loop = TurnLoop(llm_client=FakeLLM(), registry=ToolRegistry([{
        "name": "echo_tool", "callable": lambda text: text,
        "parameters": {"type": "object", "properties": {"text": {"type": "string"}}},
    }]), memory=memory, observability=FakeObservability())
    async def collect():
        return [event async for event in loop.run("save this task", "internal-checkpoint", system_prompt="")]
    try:
        events = asyncio.run(collect())
    finally:
        loop.shutdown()
    assert events[-1]["data"]["status"] == "error"
    assert len(memory.persisted_turns) == 1
    saved = memory.persisted_turns[0]
    assert saved["user_message"] == "save this task"
    assert saved["status"] == "error"
    assert saved["tool_calls"][0]["status"] == "complete"
    assert saved["tool_calls"][0]["output"]


class FakeMemory:
    def __init__(self) -> None:
        self.added_messages: list[tuple[str, str]] = []
        self.tool_results: list[tuple[str, str]] = []
        self.task_goal = ""
        self.clear_task_progress_calls = 0

    def get_or_create(self, _conversation_id: str, title: str = ""):
        return {"title": title}

    def set_task_goal(self, _conversation_id: str, goal: str) -> None:
        self.task_goal = goal

    def set_active_task(self, _conversation_id: str, _task) -> None:
        return None

    async def ensure_context_fits(
        self,
        _conversation_id: str,
        _system_prompt: str = "",
        **_kwargs,
    ) -> None:
        return None

    def build_llm_messages(self, _conversation_id: str) -> list[dict]:
        return []

    def add_tool_outcome(self, _conversation_id: str, tool_name: str, result: str) -> None:
        self.tool_results.append((tool_name, result))

    async def add_message_and_maybe_summarize(self, _conversation_id: str, role: str, content: str) -> None:
        self.added_messages.append((role, content))

    def clear_task_progress(self, _conversation_id: str) -> None:
        self.clear_task_progress_calls += 1
        self.task_goal = ""


class PersistingFakeMemory(FakeMemory):
    def __init__(self) -> None:
        super().__init__()
        self.persisted_turns: list[dict] = []

    async def persist_turn(
        self,
        conversation_id: str,
        user_message: str,
        assistant_message: str,
        *,
        tool_calls: list[dict],
        thinking: str = "",
        status: str = "complete",
        response_duration_ms: int | None = None,
        response_attachments: list[dict] | None = None,
        turn_id: str | None = None,
        provider_history: dict | None = None,
    ) -> None:
        self.persisted_turns.append(
            {
                "conversation_id": conversation_id,
                "user_message": user_message,
                "assistant_message": assistant_message,
                "tool_calls": tool_calls,
                "thinking": thinking,
                "status": status,
                "response_duration_ms": response_duration_ms,
                "response_attachments": response_attachments or [],
                "provider_history": provider_history,
            }
        )


class FakeObservability:
    def __init__(self) -> None:
        self.events: list[dict] = []

    def start_run(self, **kwargs):
        self.events.append({"method": "start_run", **kwargs})
        return "obs-test"

    def log_event(self, **kwargs):
        self.events.append({"method": "log_event", **kwargs})
        return "event-test"

    def log_error(self, **kwargs):
        self.events.append({"method": "log_error", **kwargs})
        return "error-test"

    def finish_run(self, **kwargs):
        self.events.append({"method": "finish_run", **kwargs})

    def finish_open_run_for_conversation(self, **kwargs):
        self.events.append({"method": "finish_open_run_for_conversation", **kwargs})


class FakeLLM:
    def __init__(self) -> None:
        self.calls = 0

    async def chat_with_tools(self, messages, tools, system_prompt="", stream_callback=None):  # noqa: ARG002
        self.calls += 1
        if stream_callback is not None:
            await stream_callback("thinking delta")
        if self.calls == 1:
            return LLMResponse(
                content="",
                tool_calls=[
                    ToolCallRequest(
                        call_id="call-1",
                        tool_name="echo_tool",
                        arguments={"text": "hello"},
                    )
                ],
                finish_reason="tool_calls",
            )
        return final_answer_response("All done.")


@pytest.mark.parametrize("scenario", ["retry", "safer", "breaker"])
def test_turn_loop_enforces_auto_review_denials_and_preserves_safer_alternatives(monkeypatch, scenario):
    import app.agent.execution_gate as gate
    from app.agent.approval_broker import create_ticket
    from app.agent.settings_store import AgentSettings
    settings = AgentSettings()
    settings.permissions.mode = "auto_review"
    monkeypatch.setattr(gate, "load_agent_settings", lambda: settings)
    invoked = []
    reviewed = []

    async def sensitive(target):
        invoked.append(target)
        ticket = create_ticket(tool_name="sensitive", target_path=target, payload={"target": target})
        return json.dumps({"status": "pending_approval", "ticket_id": ticket.id, "action": "Delete " + target})

    class ReviewLLM:
        calls = 0
        async def chat(self, messages, **kwargs):
            reviewed.append(json.loads(messages[0]["content"]))
            return '{"decision":"deny","reason":"The user instructed us to preserve those files."}'
        async def chat_with_tools(self, messages, tools, system_prompt="", **kwargs):
            self.calls += 1
            if self.calls > 1:
                assert "Do not retry" in system_prompt
            if scenario == "safer" and self.calls == 2:
                return LLMResponse(content="", tool_calls=[ToolCallRequest(call_id="safe", tool_name="inspect", arguments={})], finish_reason="tool_calls")
            if scenario == "safer" and self.calls == 3:
                return final_answer_response("I inspected the files and left them intact.")
            target = "folder" + str(self.calls) if scenario == "breaker" else "folder"
            return LLMResponse(content="", tool_calls=[ToolCallRequest(call_id="change-" + str(self.calls), tool_name="sensitive", arguments={"target": target})], finish_reason="tool_calls")

    memory = PersistingFakeMemory()
    memory.build_approval_review_context = lambda _: {"messages": [{"role": "user", "content": "These files are important"}]}
    loop = TurnLoop(llm_client=ReviewLLM(), registry=ToolRegistry([
        {"name": "sensitive", "callable": sensitive, "execution_mode": "async",
         "parameters": {"type": "object", "properties": {"target": {"type": "string"}}}, "metadata": {"mutates_state": True}},
        {"name": "inspect", "callable": lambda: '{"status":"ok","files":3}',
         "parameters": {"type": "object", "properties": {}}, "metadata": {"observation": True}},
    ]), memory=memory, observability=FakeObservability())
    async def collect():
        return [event async for event in loop.run("Inspect these files and preserve them", "review-" + scenario, system_prompt="")]
    try:
        events = asyncio.run(collect())
    finally:
        loop.shutdown()
    assert reviewed[0]["context"]["messages"][0]["content"] == "These files are important"
    notices = [event for event in events if event["event"] == "approval_resolved"]
    assert all(event["data"]["decision"] == "deny" for event in notices)
    assert not any(event["event"] == "approval_required" for event in events)
    if scenario == "safer":
        assert events[-1]["data"]["status"] == "complete"
        assert len(invoked) == len(reviewed) == 1
        assert memory.persisted_turns[0]["tool_calls"][1]["tool_name"] == "inspect"
    else:
        assert events[-1]["data"]["status"] == "paused"
        assert len(invoked) == len(reviewed) == (3 if scenario == "breaker" else 1)
        expected_code = "auto_review_limit" if scenario == "breaker" else "auto_review_retry_blocked"
        assert expected_code in memory.persisted_turns[0]["tool_calls"][-1]["output"]
        if scenario == "breaker":
            assert reviewed[1]["context"]["prior_denials"][0]["tool"] == "sensitive"


def test_turn_loop_accepts_observability_port():
    registry = ToolRegistry()
    observability = FakeObservability()

    loop = TurnLoop(
        llm_client=FakeLLM(),
        registry=registry,
        memory=FakeMemory(),
        observability=observability,
    )

    assert loop.observability is observability


class SlowLLM:
    """LLM that takes longer than the configured timeout."""

    async def chat_with_tools(self, messages, tools, system_prompt="", stream_callback=None):  # noqa: ARG002
        await asyncio.sleep(999)
        return LLMResponse(content="never", tool_calls=[], finish_reason="stop")


class SingleShotLLM:
    async def chat_with_tools(self, messages, tools, system_prompt="", stream_callback=None):  # noqa: ARG002
        return final_answer_response("Done.")


class LongFinalAnswerLLM:
    answer = "This is a final answer that should stream in fast typewriter chunks."

    async def chat_with_tools(self, messages, tools, system_prompt="", stream_callback=None):  # noqa: ARG002
        return final_answer_response(self.answer)


class SlowToolCallLLM:
    async def chat_with_tools(self, messages, tools, system_prompt="", stream_callback=None):  # noqa: ARG002
        return LLMResponse(
            content="",
            tool_calls=[
                ToolCallRequest(
                    call_id="slow-1",
                    tool_name="slow_tool",
                    arguments={"text": "wait"},
                )
            ],
            finish_reason="tool_calls",
        )


class LengthLimitedLLM:
    async def chat_with_tools(self, messages, tools, system_prompt="", stream_callback=None):  # noqa: ARG002
        return LLMResponse(content="Partial answer", tool_calls=[], finish_reason="length")


class TextOnlyFinalLLM:
    async def chat_with_tools(self, messages, tools, system_prompt="", stream_callback=None):  # noqa: ARG002
        return LLMResponse(content="I'm Monaw, your local AI agent.", tool_calls=[], finish_reason="stop")


class JsonTextFinalLLM:
    def __init__(self) -> None:
        self.calls = 0

    async def chat_with_tools(self, messages, tools, system_prompt="", stream_callback=None):  # noqa: ARG002
        self.calls += 1
        return LLMResponse(
            content=json.dumps({"answer": "Finished from JSON text."}),
            tool_calls=[],
            finish_reason="stop",
        )


class FinalAnswerToolLLM:
    provider = "openai"

    def __init__(self) -> None:
        self.seen_tools: list[list[dict]] = []
        self.seen_system_prompts: list[str] = []

    async def chat_with_tools(self, messages, tools, system_prompt="", stream_callback=None):  # noqa: ARG002
        self.seen_tools.append(tools)
        self.seen_system_prompts.append(system_prompt)
        return LLMResponse(
            content="",
            tool_calls=[
                ToolCallRequest(
                    call_id="call-final",
                    tool_name="final_answer",
                    arguments={"answer": "Finished via final tool."},
                )
            ],
            finish_reason="tool_calls",
        )


class CompletionRepromptLLM:
    provider = "openai"

    def __init__(self) -> None:
        self.calls = 0
        self.seen_messages: list[list[dict]] = []

    async def chat_with_tools(
        self,
        messages,
        tools,
        system_prompt="",
        stream_callback=None,
    ):  # noqa: ARG002
        self.calls += 1
        self.seen_messages.append([dict(message) for message in messages])
        if self.calls == 1:
            return LLMResponse(
                content="Done — saved the evidence screenshots.",
                tool_calls=[],
                finish_reason="stop",
            )
        return final_answer_response("Saved the evidence screenshots.")


class PendingSummaryThenGenericFinalLLM:
    provider = "openai"

    summary = (
        "## FIG summary\n\n"
        "- The move was driven by renewed investor demand after the latest company update.\n"
        "- The bullish case depends on revenue growth, margin expansion, and follow-through volume.\n"
        "- The bearish case is that the move is already crowded and can retrace if news flow fades.\n"
        "- Near term, the key watch points are volume, support around the breakout area, and fresh catalysts."
    )
    generic_final = "OK."

    def __init__(self) -> None:
        self.calls = 0
        self.seen_messages: list[list[dict]] = []

    async def chat_with_tools(
        self,
        messages,
        tools,
        system_prompt="",
        stream_callback=None,
        tool_choice=None,
    ):  # noqa: ARG002
        self.calls += 1
        self.seen_messages.append([dict(message) for message in messages])
        if self.calls == 1:
            return LLMResponse(
                content=self.summary,
                tool_calls=[],
                finish_reason="stop",
            )
        return final_answer_response(self.generic_final)


class TextWithoutToolLLM:
    provider = "openai"

    def __init__(self) -> None:
        self.calls = 0
        self.tool_choices: list[str | dict | None] = []

    async def chat_with_tools(  # noqa: ARG002
        self,
        messages,
        tools,
        system_prompt="",
        stream_callback=None,
        tool_choice=None,
    ):
        self.calls += 1
        self.tool_choices.append(tool_choice)
        return LLMResponse(content="Let me take another screenshot.", tool_calls=[], finish_reason="stop")


class TextOnlyThenClarificationLLM:
    def __init__(self) -> None:
        self.calls = 0
        self.tool_choices: list[str | dict | None] = []

    async def chat_with_tools(  # noqa: ARG002
        self,
        messages,
        tools,
        system_prompt="",
        stream_callback=None,
        tool_choice=None,
    ):
        self.calls += 1
        self.tool_choices.append(tool_choice)
        if self.calls == 2:
            return LLMResponse(content="Which source should I search?")
        return LLMResponse(
            content=f"Searching without a tool call {self.calls}.",
            tool_calls=[],
            finish_reason="stop",
        )


class TextOnlyIgnoresRequiredLLM:
    def __init__(self) -> None:
        self.calls = 0
        self.tool_choices: list[str | dict | None] = []

    async def chat_with_tools(  # noqa: ARG002
        self,
        messages,
        tools,
        system_prompt="",
        stream_callback=None,
        tool_choice=None,
    ):
        self.calls += 1
        self.tool_choices.append(tool_choice)
        return LLMResponse(
            content=f"Still checking the page without a tool call {self.calls}.",
            tool_calls=[],
            finish_reason="stop",
        )


class TextThenToolLLM:
    def __init__(self) -> None:
        self.calls = 0
        self.seen_messages: list[list[dict]] = []

    async def chat_with_tools(self, messages, tools, system_prompt="", stream_callback=None, tool_choice=None):  # noqa: ARG002
        self.calls += 1
        self.seen_messages.append(list(messages))
        if self.calls == 1:
            return LLMResponse(content="I'll open the browser now.", tool_calls=[], finish_reason="stop")
        if self.calls == 2:
            return LLMResponse(
                content="",
                tool_calls=[
                    ToolCallRequest(
                        call_id="browser-open-1",
                        tool_name="mcp__chrome-devtools__new_page",
                        arguments={"url": "https://example.com"},
                    )
                ],
                finish_reason="tool_calls",
            )
        return final_answer_response("Done.")


class GreetingThenFinalAnswerLLM:
    def __init__(self) -> None:
        self.calls = 0

    async def chat_with_tools(self, messages, tools, system_prompt="", stream_callback=None):  # noqa: ARG002
        self.calls += 1
        assert callable(stream_callback)
        if self.calls == 1:
            return LLMResponse(content="I'm doing well, thanks for asking!", tool_calls=[], finish_reason="stop")
        return final_answer_response("I'm ready. What's the task?")


class ToolThenIntentThenToolLLM:
    def __init__(self) -> None:
        self.calls = 0

    async def chat_with_tools(self, messages, tools, system_prompt="", stream_callback=None, tool_choice=None):  # noqa: ARG002
        self.calls += 1
        if self.calls == 1:
            return LLMResponse(
                content="",
                tool_calls=[
                    ToolCallRequest(
                        call_id="echo-1",
                        tool_name="echo_tool",
                        arguments={"text": "first"},
                    )
                ],
                finish_reason="tool_calls",
            )
        if self.calls == 2:
            return LLMResponse(
                content="I don't see a search bar in the current view. Let me inspect the DOM for a search element.",
                tool_calls=[],
                finish_reason="stop",
            )
        if self.calls == 3:
            return LLMResponse(
                content="",
                tool_calls=[
                    ToolCallRequest(
                        call_id="echo-2",
                        tool_name="echo_tool",
                        arguments={"text": "second"},
                    )
                ],
                finish_reason="tool_calls",
            )
        return final_answer_response("Done.")


class ToolThenRepeatedIntentLLM:
    def __init__(self) -> None:
        self.calls = 0
        self.tool_choices: list[str | dict | None] = []

    async def chat_with_tools(  # noqa: ARG002
        self,
        messages,
        tools,
        system_prompt="",
        stream_callback=None,
        tool_choice=None,
    ):
        self.calls += 1
        self.tool_choices.append(tool_choice)
        if self.calls == 1:
            return LLMResponse(
                content="",
                tool_calls=[
                    ToolCallRequest(
                        call_id="echo-1",
                        tool_name="echo_tool",
                        arguments={"text": "first"},
                    )
                ],
                finish_reason="tool_calls",
            )
        return LLMResponse(
            content="Let me power through the rest now. I'll check Malay Mail, NST, The Edge, and Bernama.",
            tool_calls=[],
            finish_reason="stop",
        )


class ToolThenDoneTextLLM:
    def __init__(self) -> None:
        self.calls = 0

    async def chat_with_tools(self, messages, tools, system_prompt="", stream_callback=None):  # noqa: ARG002
        self.calls += 1
        if self.calls == 1:
            return LLMResponse(
                content="",
                tool_calls=[
                    ToolCallRequest(
                        call_id="echo-1",
                        tool_name="echo_tool",
                        arguments={"text": "captured"},
                    )
                ],
                finish_reason="tool_calls",
            )
        return LLMResponse(
            content=(
                "Done — I captured and saved the evidence screenshots. "
                "If you want, I can summarize the key facts next."
            ),
            tool_calls=[],
            finish_reason="stop",
        ) if self.calls == 2 else final_answer_response("Done.")


class ToolThenRepeatedDoneTextLLM:
    def __init__(self) -> None:
        self.calls = 0

    async def chat_with_tools(self, messages, tools, system_prompt="", stream_callback=None):  # noqa: ARG002
        self.calls += 1
        if self.calls == 1:
            return LLMResponse(
                content="",
                tool_calls=[
                    ToolCallRequest(
                        call_id="echo-1",
                        tool_name="echo_tool",
                        arguments={"text": "captured"},
                    )
                ],
                finish_reason="tool_calls",
            )
        return LLMResponse(
            content="Done — I captured and saved the evidence screenshots.",
            tool_calls=[],
            finish_reason="stop",
        )


class ToolThenDoneButPendingActionLLM:
    def __init__(self) -> None:
        self.calls = 0

    async def chat_with_tools(self, messages, tools, system_prompt="", stream_callback=None, tool_choice=None):  # noqa: ARG002
        self.calls += 1
        if self.calls == 1:
            return LLMResponse(
                content="",
                tool_calls=[
                    ToolCallRequest(
                        call_id="echo-1",
                        tool_name="echo_tool",
                        arguments={"text": "typed"},
                    )
                ],
                finish_reason="tool_calls",
            )
        if self.calls == 2:
            return LLMResponse(content="Done typing. Let me send it.", tool_calls=[], finish_reason="stop")
        return final_answer_response("Sent.")


class WebSearchGenericThenConcreteLLM:
    def __init__(self) -> None:
        self.calls = 0
        self.seen_messages: list[list[dict]] = []

    async def chat_with_tools(self, messages, tools, system_prompt="", stream_callback=None):  # noqa: ARG002
        self.calls += 1
        self.seen_messages.append(list(messages))
        if self.calls == 1:
            return LLMResponse(
                content="",
                tool_calls=[
                    ToolCallRequest(
                        call_id="web-search-1",
                        tool_name="web_search",
                        arguments={"query": "latest news United States 2026"},
                    )
                ],
                finish_reason="tool_calls",
            )
        if self.calls == 2:
            return final_answer_response("This is the latest US news result for you.")
        return final_answer_response(
            "Latest US news:\n"
            "- Reuters: Latest U.S. News | Top headlines from the USA - "
            "https://www.reuters.com/world/us/ - May 8, 2026 headlines and updates."
        )


class AlwaysToolLLM:
    def __init__(self, tool_name: str = "echo_tool") -> None:
        self.calls = 0
        self.tool_name = tool_name

    async def chat_with_tools(self, messages, tools, system_prompt="", stream_callback=None):  # noqa: ARG002
        self.calls += 1
        return LLMResponse(
            content="",
            tool_calls=[
                ToolCallRequest(
                    call_id=f"always-tool-{self.calls}",
                    tool_name=self.tool_name,
                    arguments={"text": f"value-{self.calls}"},
                )
            ],
            finish_reason="tool_calls",
        )


class PromptRecordingLLM:
    def __init__(self) -> None:
        self.prompts: list[str] = []

    async def chat_with_tools(self, messages, tools, system_prompt="", stream_callback=None):  # noqa: ARG002
        self.prompts.append(system_prompt)
        if len(self.prompts) == 1:
            return LLMResponse(
                content="",
                tool_calls=[
                    ToolCallRequest(
                        call_id="call-refresh",
                        tool_name="refresh_tools",
                        arguments={},
                    )
                ],
                finish_reason="tool_calls",
            )
        return final_answer_response("Done.")


class ScreenshotToolLLM:
    def __init__(
        self,
        *,
        final_answer: str = "Screenshot inspected.",
        final_attachment_paths: list[str] | None = None,
    ) -> None:
        self.calls = 0
        self.seen_messages: list[list[dict]] = []
        self.final_answer = final_answer
        self.final_attachment_paths = final_attachment_paths

    async def chat_with_tools(self, messages, tools, system_prompt="", stream_callback=None):  # noqa: ARG002
        self.calls += 1
        self.seen_messages.append(messages)
        if self.calls == 1:
            return LLMResponse(
                content="",
                tool_calls=[
                    ToolCallRequest(
                        call_id="shot-1",
                        tool_name="computer_functions_get_window_state",
                        arguments={},
                    )
                ],
                finish_reason="tool_calls",
            )
        return final_answer_response(
            self.final_answer,
            attachment_paths=self.final_attachment_paths,
        )


class RepeatBrowserLLM:
    def __init__(self, tool_name: str = "mcp__chrome-devtools__take_snapshot", arguments: dict | None = None) -> None:
        self.calls = 0
        self.tool_name = tool_name
        self.arguments = arguments or {}

    async def chat_with_tools(self, messages, tools, system_prompt="", stream_callback=None):  # noqa: ARG002
        self.calls += 1
        if self.calls > 2:
            return final_answer_response("Recovered after inspection.")
        return LLMResponse(
            content="",
            tool_calls=[
                ToolCallRequest(
                    call_id=f"repeat-{self.calls}",
                    tool_name=self.tool_name,
                    arguments=self.arguments,
                )
            ],
            finish_reason="tool_calls",
        )


class RepeatGenericToolLLM:
    def __init__(self) -> None:
        self.calls = 0
        self.seen_messages: list[list[dict]] = []

    async def chat_with_tools(self, messages, tools, system_prompt="", stream_callback=None):  # noqa: ARG002
        self.calls += 1
        self.seen_messages.append(messages)
        if self.calls > 3:
            return final_answer_response("Stopped repeating.")
        return LLMResponse(
            content="",
            tool_calls=[
                ToolCallRequest(
                    call_id=f"repeat-tool-{self.calls}",
                    tool_name="echo_tool",
                    arguments={"text": "same"},
                )
            ],
            finish_reason="tool_calls",
        )


class AlwaysRepeatGenericToolLLM:
    def __init__(self) -> None:
        self.calls = 0

    async def chat_with_tools(self, messages, tools, system_prompt="", stream_callback=None):  # noqa: ARG002
        self.calls += 1
        return LLMResponse(
            content="",
            tool_calls=[
                ToolCallRequest(
                    call_id=f"repeat-tool-{self.calls}",
                    tool_name="echo_tool",
                    arguments={"text": "same"},
                )
            ],
            finish_reason="tool_calls",
        )


class RepeatBlockedToolLLM:
    def __init__(self) -> None:
        self.calls = 0

    async def chat_with_tools(self, messages, tools, system_prompt="", stream_callback=None):  # noqa: ARG002
        self.calls += 1
        if not tools:
            return final_answer_response("The target stayed blocked, so I stopped.")
        return LLMResponse(
            content="",
            tool_calls=[
                ToolCallRequest(
                    call_id=f"blocked-tool-{self.calls}",
                    tool_name="blocked_tool",
                    arguments={"target": "same"},
                )
            ],
            finish_reason="tool_calls",
        )


class BrowserInspectThenRetryLLM:
    def __init__(self) -> None:
        self.calls = 0

    async def chat_with_tools(self, messages, tools, system_prompt="", stream_callback=None):  # noqa: ARG002
        self.calls += 1
        if self.calls == 1:
            return LLMResponse(
                content="",
                tool_calls=[
                    ToolCallRequest(
                        call_id="click-1",
                        tool_name="mcp__chrome-devtools__click",
                        arguments={"ref": "b22"},
                    )
                ],
                finish_reason="tool_calls",
            )
        if self.calls == 2:
            return LLMResponse(
                content="",
                tool_calls=[
                    ToolCallRequest(
                        call_id="snapshot-1",
                        tool_name="mcp__chrome-devtools__take_snapshot",
                        arguments={},
                    )
                ],
                finish_reason="tool_calls",
            )
        if self.calls == 3:
            return LLMResponse(
                content="",
                tool_calls=[
                    ToolCallRequest(
                        call_id="click-2",
                        tool_name="mcp__chrome-devtools__click",
                        arguments={"ref": "b22"},
                    )
                ],
                finish_reason="tool_calls",
            )
        return final_answer_response("Retried after inspection.")


class TimeoutBrowserLLM:
    def __init__(self) -> None:
        self.calls = 0

    async def chat_with_tools(self, messages, tools, system_prompt="", stream_callback=None):  # noqa: ARG002
        self.calls += 1
        if self.calls == 1:
            return LLMResponse(
                content="",
                tool_calls=[
                    ToolCallRequest(
                        call_id="timeout-1",
                        tool_name="mcp__chrome-devtools__take_snapshot",
                        arguments={},
                    )
                ],
                finish_reason="tool_calls",
            )
        return final_answer_response("Handled timeout.")


def test_turn_loop_executes_tool_and_finishes():
    registry = ToolRegistry(
        [
            {
                "name": "echo_tool",
                "description": "Echo text",
                "parameters": {
                    "type": "object",
                    "properties": {"text": {"type": "string"}},
                    "required": ["text"],
                },
                "callable": lambda text: f"echo:{text}",
                "domain": "general",
                "execution_mode": "sync_stateless",
                "affinity_group": None,
            }
        ]
    )
    memory = FakeMemory()
    loop = TurnLoop(llm_client=FakeLLM(), registry=registry, memory=memory)

    async def collect():
        return [event async for event in loop.run("say hello", "conv-1", system_prompt="system")]

    events = asyncio.run(collect())
    event_names = [event["event"] for event in events]

    assert "tool_start" in event_names
    assert "tool_end" in event_names
    assert events[-1]["event"] == "done"
    assert memory.tool_results == [("echo_tool", "echo:hello")]
    assert memory.added_messages[-1] == ("assistant", "All done.")


def test_turn_loop_applies_steering_before_dispatching_a_stale_model_response():
    inbox = SteeringInbox("conv-steer", "session-a")
    instruction = "Use a table instead"
    calls = []

    class SteeredLLM:
        async def chat_with_tools(self, messages, tools, **kwargs):
            calls.append([dict(item) for item in messages])
            if len(calls) == 1:
                # A provider works on its request snapshot; even a stale
                # request's in-place changes must not replace the live history.
                messages.clear()
                messages.append({"role": "assistant", "content": "Discard this stale context"})
                inbox.enqueue(SteeringMessage("steer-1", instruction))
                return LLMResponse(content="", tool_calls=[ToolCallRequest(
                    call_id="stale-call", tool_name="echo_tool", arguments={"text": "stale"},
                )], finish_reason="tool_calls")
            return final_answer_response("Here is the table.")

    executed = []
    registry = ToolRegistry([{
        "name": "echo_tool", "description": "Echo", "parameters": {"type": "object", "properties": {"text": {"type": "string"}}},
        "callable": lambda text: executed.append(text), "domain": "general", "execution_mode": "sync_stateless", "affinity_group": None,
    }])
    memory = FakeMemory()
    loop = TurnLoop(llm_client=SteeredLLM(), registry=registry, memory=memory, observability=FakeObservability())

    async def collect():
        return [event async for event in loop.run("Summarize the report", "conv-steer", system_prompt="system", steering=inbox)]

    events = asyncio.run(collect())
    assert executed == []
    assert calls[1][-1] == {"role": "user", "content": instruction}
    assert calls[1][0] == {"role": "user", "content": "Summarize the report"}
    assert not any(item.get("content") == "Discard this stale context" for item in calls[1])
    assert any(event["event"] == "steering_applied" for event in events)
    assert memory.added_messages == [("user", "Summarize the report"), ("user", instruction), ("assistant", "Here is the table.")]
    assert inbox.closed


class _QuestionLLM:
    provider = "openai"
    model_name = "question-fixture"

    def __init__(self, *questions):
        self.questions = questions
        self.requests = []

    async def chat_with_tools(self, messages, tools, system_prompt="", stream_callback=None):
        index = len(self.requests)
        self.requests.append((messages, {tool["name"] for tool in tools}, system_prompt))
        if index == len(self.questions):
            return LLMResponse(content="Finished.", finish_reason="stop")
        await stream_callback("Provisional text")
        return LLMResponse(content="Provisional text", finish_reason="tool_calls", tool_calls=[
            ToolCallRequest("sibling", "echo_tool", {"text": "stale"}),
            ToolCallRequest("ask", "request_user_input", self.questions[index]),
        ])


def test_user_input_waits_for_each_answer_and_saves_the_dialogue_once():
    from app.agent.memory_manager import MemoryManager

    inbox = SteeringInbox("questions", "session")
    questions = [{"kind": "answer", "question": "Which site?"},
                 {"kind": "handoff", "question": "Please sign in directly in Chrome."}]
    llm = _QuestionLLM(*questions)
    memory = MemoryManager(llm)
    executed = []
    registry = ToolRegistry([{"name": "echo_tool", "callable": lambda text: executed.append(text)}])
    loop = TurnLoop(llm, registry, memory, observability=FakeObservability())
    answers = ["Example", "Done in Chrome"]
    request_ids = []
    events = []

    async def collect():
        async for event in loop.run("Help me", inbox.conversation_id, system_prompt="", steering=inbox):
            events.append(event)
            if event["event"] != "user_input_required":
                continue
            index = len(request_ids)
            assert events[-2] == {"event": "response_preview", "data": {"content": "", "reset": True}}
            assert inbox.input_request_id and inbox.input_request_id not in request_ids
            assert event["data"] == {"request_id": inbox.input_request_id, **questions[index]}
            await asyncio.sleep(0.02)
            assert len(llm.requests) == index + 1 and not executed
            if request_ids:
                with pytest.raises(ValueError, match="no longer waiting"):
                    inbox.enqueue(SteeringMessage("late", "stale", input_request_id=request_ids[0]))
            request_ids.append(inbox.input_request_id)
            reply = SteeringMessage(f"reply-{index}", answers[index], input_request_id=inbox.input_request_id)
            inbox.enqueue(reply)
            assert inbox.enqueue(reply) is reply
            with pytest.raises(ValueError, match="no longer waiting"):
                inbox.enqueue(SteeringMessage("duplicate", "stale", input_request_id=inbox.input_request_id))

    try:
        asyncio.run(asyncio.wait_for(collect(), timeout=5))
    finally:
        loop.shutdown()
    assert len(llm.requests) == 3 and not executed and inbox.input_request_id is None
    assert registry.get_tool("request_user_input") is None
    assert all("request_user_input" in tools and "request_user_input" in prompt for _, tools, prompt in llm.requests)
    assert [item["event"] for item in events if item["event"] in {"user_input_required", "steering_applied", "done"}] == [
        "user_input_required", "steering_applied", "user_input_required", "steering_applied", "done",
    ]
    assert events[-1]["data"]["status"] == "complete"
    for index, (messages, _, _) in enumerate(llm.requests[1:]):
        # The current task state follows the conversation in every OpenAI request.
        *messages, state = messages
        assert state["role"] == "developer" and state["content"].startswith("Task progress")
        assert messages[-1] == {"role": "user", "content": answers[index]}
        assert {m["call_id"]: json.loads(m["output"])["status"] for m in messages[-3:-1]} == {
            "ask": "ok", "sibling": "cancelled",
        }
    assert [(row["role"], row["content"]) for row in memory._db.get_messages(inbox.conversation_id)] == [
        ("user", "Help me"), ("assistant", questions[0]["question"]), ("user", "Example"),
        ("assistant", questions[1]["question"]), ("user", "Done in Chrome"), ("assistant", "Finished."),
    ]


@pytest.mark.parametrize("question", [
    "What is your pin code?", "Paste the code sent to your phone.", "请输入验证码。", "Masukkan kata laluan.",
])
def test_private_step_does_not_request_a_chat_answer(question):
    from app.agent.harness.user_input import user_input_prompt

    text, kind = user_input_prompt({"kind": "answer", "question": question})
    assert kind == "handoff"
    assert question not in text and "Chrome" in text


@pytest.mark.parametrize("end", ["stop", "pause", "timeout"])
def test_pending_user_input_releases_wait_and_preserves_question(end, monkeypatch):
    from types import SimpleNamespace
    from app.agent.durable.turn_run import pause_run

    inbox = SteeringInbox("waiting", "session")
    llm = _QuestionLLM({"kind": "answer", "question": "Paste your password here."})
    memory = FakeMemory()
    loop = TurnLoop(llm, ToolRegistry([]), memory, max_turn_seconds=600,
                    observability=FakeObservability())
    run = SimpleNamespace(run_id=inbox.run_id, begin_pause=lambda: None, renew_lease=lambda: None,
                          finalize=lambda *_: True)
    events = []

    async def collect():
        # Fire the real turn deadline after the question arrives. The time to
        # prepare the first model request varies considerably on shared runners.
        deadlines = []
        if end == "timeout":
            event_loop = asyncio.get_running_loop()
            call_later = event_loop.call_later

            def schedule(delay, callback, *args, **kwargs):
                if delay == loop.max_turn_seconds:
                    deadlines.append(callback)
                return call_later(delay, callback, *args, **kwargs)

            monkeypatch.setattr(event_loop, "call_later", schedule)

        stream = loop.run("Sign in", inbox.conversation_id, system_prompt="", steering=inbox, durable_run=run)
        async for event in stream:
            events.append(event)
            if event["event"] == "user_input_required":
                if end == "stop":
                    await stream.aclose()
                    return
                if end == "pause":
                    assert await pause_run(inbox.run_id)
                if end == "timeout":
                    [expire] = deadlines
                    expire()

    try:
        asyncio.run(asyncio.wait_for(collect(), timeout=10))
    finally:
        loop.shutdown()
    assert len(llm.requests) == 1 and inbox.input_request_id is None and inbox.closed
    [request] = [event["data"] for event in events if event["event"] == "user_input_required"]
    assert request["kind"] == "handoff" and "Chrome" in request["question"] and "Paste" not in request["question"]
    assert memory.added_messages[-1][1].count(request["question"]) == 1
    if end != "stop":
        assert events[-1]["data"]["status"] == "paused"
        assert events[-1]["data"]["reason_code"] == ("user_pause" if end == "pause" else "turn_timeout")


@pytest.mark.parametrize("source,interactive,has_inbox", [
    ("telegram", True, True), ("scheduled", False, True), ("desktop", False, True), ("desktop", True, False),
])
def test_user_input_hidden_outside_interactive_desktop(source, interactive, has_inbox):
    from app.agent import run_context

    llm = _QuestionLLM({"kind": "answer", "question": "Which file?"})
    loop = TurnLoop(llm, ToolRegistry([]), FakeMemory(), observability=FakeObservability())
    inbox = SteeringInbox("unattended", "session") if has_inbox else None

    async def collect():
        return [event async for event in loop.run("Inspect", "unattended", system_prompt="", steering=inbox)]

    source_token = run_context.set_current_execution_source(source)
    interactive_token = run_context.set_current_interactive(interactive)
    try:
        events = asyncio.run(asyncio.wait_for(collect(), timeout=3))
    finally:
        run_context.reset_current_interactive(interactive_token)
        run_context.reset_current_execution_source(source_token)
        loop.shutdown()
    assert "request_user_input" not in llm.requests[0][1] and "request_user_input" not in llm.requests[0][2]
    assert not any(event["event"] in {"user_input_required", "tool_start"} for event in events)
    assert events[-1]["data"]["reason_code"] == "user_input_unavailable"


def test_user_input_skips_wait_when_no_round_remains_to_use_the_answer():
    inbox = SteeringInbox("input-budget", "session")
    llm = _QuestionLLM({"kind": "answer", "question": "Which file?"})
    loop = TurnLoop(llm, ToolRegistry([]), FakeMemory(), max_iterations=1, observability=FakeObservability())

    async def collect():
        return [event async for event in loop.run("Inspect", inbox.conversation_id, system_prompt="", steering=inbox)]

    try:
        events = asyncio.run(asyncio.wait_for(collect(), timeout=3))
    finally:
        loop.shutdown()
    assert len(llm.requests) == 2
    assert "request_user_input" in llm.requests[0][1]
    assert not llm.requests[1][1] and "request_user_input" not in llm.requests[1][2]
    assert not any(event["event"] == "user_input_required" for event in events)
    assert events[-1]["data"]["reason_code"] == "iteration_limit_reached_before_more_tools"


def test_turn_loop_does_not_save_a_steering_message_that_arrived_too_late():
    inbox = SteeringInbox("conv-steer-late", "session-a")

    class SteeredDuringWrapUpLLM:
        async def chat_with_tools(self, messages, tools, **kwargs):  # noqa: ARG002
            if tools:
                return LLMResponse(content="", tool_calls=[ToolCallRequest(
                    call_id="echo-1", tool_name="echo_tool", arguments={"text": "one"},
                )], finish_reason="tool_calls")
            # The limit stopped the turn; nothing reads a message sent during the wrap-up.
            inbox.enqueue(SteeringMessage("steer-late", "Also add a chart"))
            return LLMResponse(content="I echoed once.", tool_calls=[], finish_reason="stop")

    memory = FakeMemory()
    loop = TurnLoop(llm_client=SteeredDuringWrapUpLLM(), registry=_echo_registry(), memory=memory,
                    observability=FakeObservability(), max_iterations=1)

    async def collect():
        return [event async for event in loop.run("Echo", inbox.conversation_id, system_prompt="system", steering=inbox)]

    events = asyncio.run(collect())
    assert events[-1]["data"]["summary"] == "I echoed once."
    assert not any(event["event"] == "steering_applied" for event in events)
    # The app queues it as the next turn, which saves it then.
    assert memory.added_messages == [("user", "Echo"), ("assistant", "I echoed once.")]


def test_turn_loop_keeps_completed_tool_work_when_steered_during_execution():
    inbox = SteeringInbox("conv-steer-tool", "session-a")
    seen = []

    async def echo_tool(text):
        inbox.enqueue(SteeringMessage("steer-1", "Include the completed result"))
        return f"echo:{text}"

    class SteeredLLM(FakeLLM):
        async def chat_with_tools(self, messages, tools, **kwargs):
            seen.append([dict(item) for item in messages])
            return await super().chat_with_tools(messages, tools, **kwargs)

    registry = ToolRegistry([{
        "name": "echo_tool", "description": "Echo", "parameters": {"type": "object", "properties": {"text": {"type": "string"}}},
        "callable": echo_tool, "domain": "general", "execution_mode": "async", "affinity_group": None,
    }])
    memory = FakeMemory()
    loop = TurnLoop(llm_client=SteeredLLM(), registry=registry, memory=memory, observability=FakeObservability())

    async def collect():
        return [event async for event in loop.run("Say hello", inbox.conversation_id, system_prompt="system", steering=inbox)]

    asyncio.run(collect())
    assert memory.tool_results == [("echo_tool", "echo:hello")]
    assert seen[1][-1]["content"] == "Include the completed result"
    assert any("echo:hello" in str(item) for item in seen[1])


def test_turn_loop_adds_mid_turn_interruption_context_without_altering_user_message():
    inbox = SteeringInbox("conv-steer-context", "session-a")
    seen_prompts = []
    seen_messages = []

    async def echo_tool(text):
        inbox.enqueue(SteeringMessage("steer-1", "Can you write an email?"))
        return f"echo:{text}"

    class InspectingLLM(FakeLLM):
        async def chat_with_tools(self, messages, tools, system_prompt="", **kwargs):
            seen_prompts.append(system_prompt)
            seen_messages.append([dict(item) for item in messages])
            return await super().chat_with_tools(messages, tools, system_prompt=system_prompt, **kwargs)

    registry = ToolRegistry([{
        "name": "echo_tool", "description": "Echo", "parameters": {"type": "object", "properties": {"text": {"type": "string"}}},
        "callable": echo_tool, "domain": "general", "execution_mode": "async", "affinity_group": None,
    }])
    memory = FakeMemory()
    loop = TurnLoop(llm_client=InspectingLLM(), registry=registry, memory=memory, observability=FakeObservability())

    async def collect():
        return [event async for event in loop.run(
            "Check my Outlook inbox", inbox.conversation_id, system_prompt="system", steering=inbox,
        )]

    asyncio.run(collect())
    assert "## Mid-Turn Interruption State" not in seen_prompts[0]
    assert "## Mid-Turn Interruption State" in seen_prompts[1]
    assert "Earlier unanswered request in this turn: Check my Outlook inbox" in seen_prompts[1]
    assert "1 tool call has already run" in seen_prompts[1]
    assert seen_messages[1][-1] == {"role": "user", "content": "Can you write an email?"}
    assert ("user", "Can you write an email?") in memory.added_messages


def test_solicited_user_input_reply_does_not_add_mid_turn_interruption_context():
    from app.agent.memory_manager import MemoryManager

    inbox = SteeringInbox("conv-solicited-reply", "session-a")
    llm = _QuestionLLM({"kind": "answer", "question": "Which folder?"})
    memory = MemoryManager(llm)
    registry = ToolRegistry([{"name": "echo_tool", "callable": lambda text: text}])
    loop = TurnLoop(llm, registry, memory, observability=FakeObservability())

    async def collect():
        async for event in loop.run("Check mail", inbox.conversation_id, system_prompt="system", steering=inbox):
            if event["event"] == "user_input_required":
                inbox.enqueue(SteeringMessage("reply-0", "Inbox", input_request_id=inbox.input_request_id))

    try:
        asyncio.run(asyncio.wait_for(collect(), timeout=5))
    finally:
        loop.shutdown()
    assert len(llm.requests) == 2
    assert "## Mid-Turn Interruption State" not in llm.requests[0][2]
    assert "## Mid-Turn Interruption State" not in llm.requests[1][2]


def test_turn_loop_overlaps_safe_tools_and_preserves_model_result_order():
    first_entered = threading.Event()
    second_entered = threading.Event()

    def first_tool() -> str:
        first_entered.set()
        return "first" if second_entered.wait(1.0) else "first:serial"

    def second_tool() -> str:
        second_entered.set()
        return "second" if first_entered.wait(1.0) else "second:serial"

    registry = ToolRegistry(
        [
            {
                "name": "first_tool",
                "parameters": {"type": "object", "properties": {}},
                "callable": first_tool,
                "execution_mode": "sync_stateless",
                "metadata": {"parallel_safe": True, "resource_locks": []},
            },
            {
                "name": "second_tool",
                "parameters": {"type": "object", "properties": {}},
                "callable": second_tool,
                "execution_mode": "sync_stateless",
                "metadata": {"parallel_safe": True, "resource_locks": []},
            },
        ]
    )

    class TwoToolLLM:
        calls = 0

        async def chat_with_tools(self, messages, tools, system_prompt="", stream_callback=None):  # noqa: ARG002
            self.calls += 1
            if self.calls == 1:
                return LLMResponse(
                    content="",
                    tool_calls=[
                        ToolCallRequest(call_id="first", tool_name="first_tool", arguments={}),
                        ToolCallRequest(call_id="second", tool_name="second_tool", arguments={}),
                    ],
                    finish_reason="tool_calls",
                )
            return final_answer_response("Finished.")

    memory = PersistingFakeMemory()
    loop = TurnLoop(
        llm_client=TwoToolLLM(),
        registry=registry,
        memory=memory,
        max_parallel_tool_calls=2,
    )

    async def collect():
        return [event async for event in loop.run("run both", "conv-parallel", system_prompt="system")]

    events = asyncio.run(collect())
    tool_end_events = [event for event in events if event["event"] == "tool_end"]

    assert [event["data"]["call_id"] for event in tool_end_events] == ["first", "second"]
    assert [event["data"]["output"] for event in tool_end_events] == ["first", "second"]
    assert [call["tool_name"] for call in memory.persisted_turns[0]["tool_calls"]] == [
        "first_tool",
        "second_tool",
    ]


def test_turn_loop_bounds_safe_tool_concurrency():
    active = 0
    maximum_active = 0
    active_lock = threading.Lock()

    def bounded_tool(label: str) -> str:
        nonlocal active, maximum_active
        with active_lock:
            active += 1
            maximum_active = max(maximum_active, active)
        try:
            time.sleep(0.04)
            return label
        finally:
            with active_lock:
                active -= 1

    registry = ToolRegistry(
        [
            {
                "name": "bounded_tool",
                "parameters": {
                    "type": "object",
                    "properties": {"label": {"type": "string"}},
                    "required": ["label"],
                },
                "callable": bounded_tool,
                "execution_mode": "sync_stateless",
                "metadata": {"parallel_safe": True, "resource_locks": []},
            }
        ]
    )

    class ManyToolLLM:
        calls = 0

        async def chat_with_tools(self, messages, tools, system_prompt="", stream_callback=None):  # noqa: ARG002
            self.calls += 1
            if self.calls == 1:
                return LLMResponse(
                    content="",
                    tool_calls=[
                        ToolCallRequest(
                            call_id=f"call-{index}",
                            tool_name="bounded_tool",
                            arguments={"label": str(index)},
                        )
                        for index in range(5)
                    ],
                    finish_reason="tool_calls",
                )
            return final_answer_response("Finished.")

    loop = TurnLoop(
        llm_client=ManyToolLLM(),
        registry=registry,
        memory=FakeMemory(),
        max_parallel_tool_calls=2,
    )

    async def collect():
        return [event async for event in loop.run("run several", "conv-bounded", system_prompt="system")]

    asyncio.run(collect())

    assert 1 < maximum_active <= 2


def test_turn_loop_isolates_parallel_tool_errors():
    def maybe_fail(mode: str) -> str:
        if mode == "fail":
            raise RuntimeError("expected failure")
        return "ok"

    registry = ToolRegistry(
        [
            {
                "name": "maybe_fail",
                "parameters": {
                    "type": "object",
                    "properties": {"mode": {"type": "string"}},
                    "required": ["mode"],
                },
                "callable": maybe_fail,
                "execution_mode": "sync_stateless",
                "metadata": {"parallel_safe": True, "resource_locks": []},
            }
        ]
    )

    class ErrorIsolationLLM:
        calls = 0

        async def chat_with_tools(self, messages, tools, system_prompt="", stream_callback=None):  # noqa: ARG002
            self.calls += 1
            if self.calls == 1:
                return LLMResponse(
                    content="",
                    tool_calls=[
                        ToolCallRequest(call_id="bad", tool_name="maybe_fail", arguments={"mode": "fail"}),
                        ToolCallRequest(call_id="good", tool_name="maybe_fail", arguments={"mode": "ok"}),
                    ],
                    finish_reason="tool_calls",
                )
            return final_answer_response("Finished.")

    memory = PersistingFakeMemory()
    loop = TurnLoop(llm_client=ErrorIsolationLLM(), registry=registry, memory=memory)

    async def collect():
        return [event async for event in loop.run("run both", "conv-error-isolation", system_prompt="system")]

    events = asyncio.run(collect())
    tool_end_events = [event for event in events if event["event"] == "tool_end"]

    assert [event["data"]["status"] for event in tool_end_events] == ["error", "ok"]
    assert [call["status"] for call in memory.persisted_turns[0]["tool_calls"]] == ["error", "complete"]


def test_turn_loop_prompts_for_access_while_siblings_run_and_reruns_with_call_id():
    from app.agent.tool_cancellation import current_call_id

    prompt_seen = threading.Event()
    gated_call_ids: list[str] = []
    sibling_released: list[bool] = []

    def gated_tool() -> str:
        gated_call_ids.append(current_call_id())
        if len(gated_call_ids) == 1:
            from app.agent.access_grant_broker import create_grant_ticket
            ticket = create_grant_ticket(target_type="app", target_identifier="fixture-app")
            return json.dumps({"status": "pending_access_grant", "ticket_id": ticket.id})
        return json.dumps({"status": "ok", "value": "granted"})

    def sibling_tool() -> str:
        # Only finishes promptly if the prompt is streamed before the batch completes.
        sibling_released.append(prompt_seen.wait(timeout=2.0))
        return "sibling"

    registry = ToolRegistry(
        [
            {
                "name": name,
                "parameters": {"type": "object", "properties": {}},
                "callable": fn,
                "execution_mode": "sync_stateless",
                "metadata": {"parallel_safe": True, "resource_locks": []},
            }
            for name, fn in (("gated_tool", gated_tool), ("sibling_tool", sibling_tool))
        ]
    )

    class GatedBatchLLM:
        calls = 0

        async def chat_with_tools(self, messages, tools, system_prompt="", stream_callback=None):  # noqa: ARG002
            self.calls += 1
            if self.calls == 1:
                return LLMResponse(
                    content="",
                    tool_calls=[
                        ToolCallRequest(call_id="gated", tool_name="gated_tool", arguments={}),
                        ToolCallRequest(call_id="sibling", tool_name="sibling_tool", arguments={}),
                    ],
                    finish_reason="tool_calls",
                )
            return final_answer_response("Finished.")

    loop = TurnLoop(
        llm_client=GatedBatchLLM(),
        registry=registry,
        memory=PersistingFakeMemory(),
        max_parallel_tool_calls=2,
    )

    async def grant_immediately(*, budget, tool_dict, arguments, execute_tool, **_kwargs):
        yield {"_result": await execute_tool(budget, tool_dict, arguments)}

    loop.execution_gate.await_ticket_resolution = grant_immediately  # type: ignore[method-assign]

    async def collect():
        events = []
        async for event in loop.run("run both", "conv-gated-batch", system_prompt="system"):
            if event["event"] == "access_grant_required":
                prompt_seen.set()
            events.append(event)
        return events

    events = asyncio.run(collect())
    tool_end_events = [event for event in events if event["event"] == "tool_end"]

    assert sibling_released == [True]
    assert len(gated_call_ids) == 2 and gated_call_ids[0] == gated_call_ids[1]
    assert gated_call_ids[0].endswith(":gated")
    assert [event["data"]["call_id"] for event in tool_end_events] == ["gated", "sibling"]
    assert json.loads(tool_end_events[0]["data"]["output"])["value"] == "granted"


def test_parallel_tool_does_not_replace_an_outstanding_permission_phase():
    async def scenario():
        sibling_finished = asyncio.Event()
        release_gate = asyncio.Event()

        async def gated():
            return json.dumps({"status": "pending_access_grant", "ticket_id": "phase-grant"})

        async def sibling():
            sibling_finished.set()
            return "ok"

        class Model:
            calls = 0

            async def chat_with_tools(self, messages, tools, **kwargs):
                self.calls += 1
                if self.calls == 1:
                    return LLMResponse(content="", tool_calls=[
                        ToolCallRequest("gated", "gated", {}), ToolCallRequest("sibling", "sibling", {}),
                    ])
                return LLMResponse(content="Finished.")

        loop = TurnLoop(
            llm_client=Model(), memory=PersistingFakeMemory(), observability=FakeObservability(),
            max_parallel_tool_calls=1,
            registry=ToolRegistry([{
                "name": name, "callable": fn, "execution_mode": "async",
                "parameters": {"type": "object", "properties": {}},
                "metadata": {"parallel_safe": True, "resource_locks": []},
            } for name, fn in [("gated", gated), ("sibling", sibling)]]),
        )

        async def wait_for_gate(*, emit, **kwargs):
            emit({"event": "access_grant_required", "data": {"ticket_id": "phase-grant"}})
            await sibling_finished.wait()
            emit({"event": "progress", "data": {"content": "Sibling finished; permission still pending."}})
            await release_gate.wait()
            return '{"status":"ok"}'

        loop.execution_gate.resolve_pending_output = wait_for_gate
        phase = ""
        try:
            async for event in loop.run("Run both", "parallel-permission-phase", system_prompt=""):
                if event["event"] == "run_state":
                    phase = event["data"]["state"]
                if event["event"] == "progress" and event["data"]["content"].startswith("Sibling finished"):
                    assert phase == "waiting_access"
                    release_gate.set()
        finally:
            release_gate.set()
            loop.shutdown()
        assert sibling_finished.is_set()

    asyncio.run(asyncio.wait_for(scenario(), timeout=3))


def test_turn_loop_orders_invalid_safe_call_between_valid_results():
    def echo(label: str) -> str:
        return label

    registry = ToolRegistry(
        [
            {
                "name": "echo",
                "parameters": {
                    "type": "object",
                    "properties": {"label": {"type": "string"}},
                    "required": ["label"],
                },
                "callable": echo,
                "execution_mode": "sync_stateless",
                "metadata": {"parallel_safe": True, "resource_locks": []},
            }
        ]
    )

    class MixedValidityLLM:
        calls = 0

        async def chat_with_tools(self, messages, tools, system_prompt="", stream_callback=None):  # noqa: ARG002
            self.calls += 1
            if self.calls == 1:
                return LLMResponse(
                    content="",
                    tool_calls=[
                        ToolCallRequest(call_id="valid-1", tool_name="echo", arguments={"label": "one"}),
                        ToolCallRequest(call_id="invalid", tool_name="echo", arguments={}),
                        ToolCallRequest(call_id="valid-2", tool_name="echo", arguments={"label": "two"}),
                    ],
                    finish_reason="tool_calls",
                )
            return final_answer_response("Finished.")

    memory = PersistingFakeMemory()
    loop = TurnLoop(llm_client=MixedValidityLLM(), registry=registry, memory=memory)

    async def collect():
        return [event async for event in loop.run("run mixed", "conv-mixed-validity", system_prompt="system")]

    events = asyncio.run(collect())
    tool_end_events = [event for event in events if event["event"] == "tool_end"]

    assert [event["data"]["call_id"] for event in tool_end_events] == ["valid-1", "invalid", "valid-2"]
    assert json.loads(tool_end_events[1]["data"]["output"])["reason_code"] == "invalid_tool_arguments"


def test_turn_loop_cancels_and_drains_all_parallel_tool_tasks():
    started: set[str] = set()
    cancelled: set[str] = set()
    all_started = asyncio.Event()

    async def slow_tool(label: str) -> str:
        started.add(label)
        if len(started) == 2:
            all_started.set()
        try:
            await asyncio.sleep(999)
        except asyncio.CancelledError:
            cancelled.add(label)
            raise
        return label

    registry = ToolRegistry(
        [
            {
                "name": "slow_parallel",
                "parameters": {
                    "type": "object",
                    "properties": {"label": {"type": "string"}},
                    "required": ["label"],
                },
                "callable": slow_tool,
                "execution_mode": "async",
                "metadata": {"parallel_safe": True, "resource_locks": []},
            }
        ]
    )

    class SlowParallelLLM:
        async def chat_with_tools(self, messages, tools, system_prompt="", stream_callback=None):  # noqa: ARG002
            return LLMResponse(
                content="",
                tool_calls=[
                    ToolCallRequest(call_id="slow-a", tool_name="slow_parallel", arguments={"label": "a"}),
                    ToolCallRequest(call_id="slow-b", tool_name="slow_parallel", arguments={"label": "b"}),
                ],
                finish_reason="tool_calls",
            )

    memory = PersistingFakeMemory()
    loop = TurnLoop(llm_client=SlowParallelLLM(), registry=registry, memory=memory)

    async def collect_until_cancelled():
        stream = loop.run("start parallel work", "conv-parallel-cancel", system_prompt="system")
        events = []
        try:
            while True:
                event = await stream.__anext__()
                events.append(event)
                if event["event"] == "tool_start" and len(
                    [item for item in events if item["event"] == "tool_start"]
                ) == 2:
                    await asyncio.wait_for(all_started.wait(), timeout=1.0)
                    break
        finally:
            await stream.aclose()
        return events, not any(
            task.get_name().startswith("turn-tool-")
            for task in asyncio.all_tasks()
            if task is not asyncio.current_task()
        )

    events, no_orphans = asyncio.run(collect_until_cancelled())

    assert events[-1]["event"] == "tool_start"
    assert cancelled == {"a", "b"}
    assert no_orphans
    persisted = memory.persisted_turns[0]["tool_calls"]
    assert [json.loads(call["input"])["label"] for call in persisted] == ["a", "b"]
    assert [call["status"] for call in persisted] == ["cancelled", "cancelled"]


def test_turn_loop_preserves_completed_parallel_sibling_when_other_is_cancelled():
    started: set[str] = set()
    cancelled: set[str] = set()
    all_started = asyncio.Event()
    completed = asyncio.Event()

    async def mixed_tool(label: str) -> str:
        started.add(label)
        if len(started) == 2:
            all_started.set()
        if label == "done":
            await asyncio.sleep(0.02)
            completed.set()
            return "done"
        try:
            await asyncio.sleep(999)
        except asyncio.CancelledError:
            cancelled.add(label)
            raise
        return label

    registry = ToolRegistry(
        [
            {
                "name": "mixed_parallel",
                "parameters": {
                    "type": "object",
                    "properties": {"label": {"type": "string"}},
                    "required": ["label"],
                },
                "callable": mixed_tool,
                "execution_mode": "async",
                "metadata": {"parallel_safe": True, "resource_locks": []},
            }
        ]
    )

    class MixedParallelLLM:
        async def chat_with_tools(self, messages, tools, system_prompt="", stream_callback=None):  # noqa: ARG002
            return LLMResponse(
                content="",
                tool_calls=[
                    ToolCallRequest(call_id="done", tool_name="mixed_parallel", arguments={"label": "done"}),
                    ToolCallRequest(call_id="hang", tool_name="mixed_parallel", arguments={"label": "hang"}),
                ],
                finish_reason="tool_calls",
            )

    memory = PersistingFakeMemory()
    loop = TurnLoop(llm_client=MixedParallelLLM(), registry=registry, memory=memory)

    async def collect_until_cancelled():
        stream = loop.run("finish one", "conv-completed-sibling", system_prompt="system")
        events = []
        try:
            while True:
                event = await stream.__anext__()
                events.append(event)
                if event["event"] == "tool_start" and len(
                    [item for item in events if item["event"] == "tool_start"]
                ) == 2:
                    await asyncio.wait_for(all_started.wait(), timeout=1.0)
                    await asyncio.wait_for(completed.wait(), timeout=1.0)
                    break
        finally:
            await stream.aclose()
        return events, not any(
            task.get_name().startswith("turn-tool-")
            for task in asyncio.all_tasks()
            if task is not asyncio.current_task()
        )

    events, no_orphans = asyncio.run(collect_until_cancelled())

    assert events[-1]["event"] == "tool_start"
    assert cancelled == {"hang"}
    assert no_orphans
    persisted = memory.persisted_turns[0]["tool_calls"]
    assert [json.loads(call["input"])["label"] for call in persisted] == ["done", "hang"]
    assert [call["status"] for call in persisted] == ["complete", "cancelled"]
    assert persisted[0]["output"] == "done"


def test_turn_loop_propagates_conversation_context_to_sync_tools():
    registry = ToolRegistry(
        [
            {
                "name": "echo_tool",
                "description": "Echo text",
                "parameters": {
                    "type": "object",
                    "properties": {"text": {"type": "string"}},
                    "required": ["text"],
                },
                "callable": lambda text: json.dumps(
                    {"status": "ok", "conversation_id": current_conversation_id()}
                ),
                "domain": "general",
                "execution_mode": "sync_stateless",
                "affinity_group": None,
            }
        ]
    )
    loop = TurnLoop(llm_client=FakeLLM(), registry=registry, memory=FakeMemory())

    async def collect():
        return [event async for event in loop.run("say hello", "conv-context-tool", system_prompt="system")]

    events = asyncio.run(collect())
    tool_end = next(event for event in events if event["event"] == "tool_end")
    output = json.loads(tool_end["data"]["output"])

    assert output["conversation_id"] == "conv-context-tool"


def test_turn_loop_trusts_text_final_when_no_tool_call_is_emitted():
    registry = ToolRegistry([])
    memory = FakeMemory()
    loop = TurnLoop(llm_client=TextOnlyFinalLLM(), registry=registry, memory=memory)

    async def collect():
        return [event async for event in loop.run("continue browser task", "conv-text-final", system_prompt="system")]

    events = asyncio.run(collect())

    assert not any(event["event"] == "tool_start" for event in events)
    assert events[-1]["event"] == "done"
    assert events[-1]["data"].get("incomplete") is not True
    assert memory.added_messages[-1] == ("assistant", "I'm Monaw, your local AI agent.")


def test_turn_loop_accepts_legacy_final_answer_tool_without_advertising_it():
    registry = ToolRegistry(
        [
            {
                "name": "echo_tool",
                "description": "Echo text",
                "parameters": {
                    "type": "object",
                    "properties": {"text": {"type": "string"}},
                    "required": ["text"],
                },
                "callable": lambda text: f"echo:{text}",
                "domain": "general",
                "execution_mode": "sync_stateless",
                "affinity_group": None,
            }
        ]
    )
    memory = FakeMemory()
    llm = FinalAnswerToolLLM()
    loop = TurnLoop(llm_client=llm, registry=registry, memory=memory)

    async def collect():
        return [event async for event in loop.run("finish task", "conv-final-answer-tool", system_prompt="system")]

    events = asyncio.run(collect())

    assert all(tool["name"] != "final_answer" for tool in llm.seen_tools[0])
    assert "reply to the user directly" in llm.seen_system_prompts[0]
    assert not any(event["event"] == "tool_start" for event in events)
    assert events[-1]["data"]["summary"] == "Finished via final tool."
    assert events[-1]["data"].get("incomplete") is not True
    assert memory.added_messages[-1] == ("assistant", "Finished via final tool.")


def test_turn_loop_typewrites_final_answer_tool_response():
    registry = ToolRegistry([])
    memory = PersistingFakeMemory()
    llm = LongFinalAnswerLLM()
    loop = TurnLoop(llm_client=llm, registry=registry, memory=memory)

    async def collect():
        return [event async for event in loop.run("finish task", "conv-typewriter", system_prompt="system")]

    events = asyncio.run(collect())
    token_chunks = [
        event["data"]["content"]
        for event in events
        if event["event"] == "token"
    ]

    assert len(token_chunks) > 1
    assert "".join(token_chunks) == llm.answer
    assert events[-1]["data"]["summary"] == llm.answer
    assert events[-1]["data"]["response_duration_ms"] >= 0
    assert memory.persisted_turns[-1]["response_duration_ms"] >= 0


def test_turn_loop_completes_explicit_plain_text_without_reprompting():
    registry = ToolRegistry(
        [
            {
                "name": "echo_tool",
                "description": "Echo text",
                "parameters": {
                    "type": "object",
                    "properties": {"text": {"type": "string"}},
                    "required": ["text"],
                },
                "callable": lambda text: f"echo:{text}",
                "domain": "general",
                "execution_mode": "sync_stateless",
                "affinity_group": None,
            }
        ]
    )
    memory = FakeMemory()
    llm = CompletionRepromptLLM()
    loop = TurnLoop(llm_client=llm, registry=registry, memory=memory)

    async def collect():
        return [event async for event in loop.run("finish task", "conv-completion-reprompt", system_prompt="system")]

    events = asyncio.run(collect())

    assert llm.calls == 1
    assert not any(event["event"] == "progress" for event in events)
    assert events[-1]["data"]["summary"] == "Done — saved the evidence screenshots."


def test_turn_loop_completes_substantial_plain_text_without_generic_rewrite():
    registry = ToolRegistry(
        [
            {
                "name": "echo_tool",
                "description": "Echo text",
                "parameters": {
                    "type": "object",
                    "properties": {"text": {"type": "string"}},
                    "required": ["text"],
                },
                "callable": lambda text: f"echo:{text}",
                "domain": "general",
                "execution_mode": "sync_stateless",
                "affinity_group": None,
            }
        ]
    )
    memory = PersistingFakeMemory()
    llm = PendingSummaryThenGenericFinalLLM()
    loop = TurnLoop(llm_client=llm, registry=registry, memory=memory)

    async def collect():
        return [event async for event in loop.run("summarize FIG", "conv-pending-final", system_prompt="system")]

    events = asyncio.run(collect())
    progress_events = [event for event in events if event["event"] == "progress"]

    assert llm.calls == 1
    assert progress_events == []
    assert not any(event["event"] == "tool_start" for event in events)
    assert events[-1]["data"]["status"] == "complete"
    assert events[-1]["data"]["summary"] == llm.summary
    assert memory.persisted_turns[-1]["assistant_message"] == llm.summary


def test_turn_loop_preserves_json_text_containing_an_answer_field():
    registry = ToolRegistry(
        [
            {
                "name": "echo_tool",
                "description": "Echo text",
                "parameters": {
                    "type": "object",
                    "properties": {"text": {"type": "string"}},
                    "required": ["text"],
                },
                "callable": lambda text: f"echo:{text}",
                "domain": "general",
                "execution_mode": "sync_stateless",
                "affinity_group": None,
            }
        ]
    )
    memory = FakeMemory()
    llm = JsonTextFinalLLM()
    loop = TurnLoop(llm_client=llm, registry=registry, memory=memory)

    async def collect():
        return [event async for event in loop.run("answer a question", "conv-json-final", system_prompt="system")]

    events = asyncio.run(collect())

    assert llm.calls == 1
    assert not any(event["event"] == "progress" for event in events)
    assert not any(event["event"] == "tool_start" for event in events)
    assert events[-1]["event"] == "done"
    assert events[-1]["data"]["summary"] == json.dumps({"answer": "Finished from JSON text."})
    assert events[-1]["data"].get("incomplete") is not True
    assert memory.added_messages[-1] == ("assistant", json.dumps({"answer": "Finished from JSON text."}))


def test_turn_loop_pauses_after_repeated_progress_without_tool():
    registry = ToolRegistry(
        [
            {
                "name": "echo_tool",
                "description": "Echo text",
                "parameters": {
                    "type": "object",
                    "properties": {"text": {"type": "string"}},
                    "required": ["text"],
                },
                "callable": lambda text: f"echo:{text}",
                "domain": "general",
                "execution_mode": "sync_stateless",
                "affinity_group": None,
            }
        ]
    )
    memory = FakeMemory()
    llm = TextWithoutToolLLM()
    loop = TurnLoop(
        llm_client=llm,
        registry=registry,
        memory=memory,
        budget=IterationBudget(max_iterations=3),
        max_iterations=10,
    )

    async def collect():
        return [event async for event in loop.run("continue browser task", "conv-text-without-tool", system_prompt="system")]

    events = asyncio.run(collect())
    done_event = next(event for event in events if event["event"] == "done")
    progress_events = [event for event in events if event["event"] == "progress"]

    # The third call is the tool-less wrap-up after the guard stops the loop.
    assert llm.calls == 3
    assert llm.tool_choices == [None, None, None]
    assert len(progress_events) == 2
    assert done_event["data"]["status"] == "paused"
    assert done_event["data"]["incomplete"] is True
    assert done_event["data"]["reason_code"] == "progress_without_tool"
    assert memory.clear_task_progress_calls == 0


def test_turn_loop_allows_clarification_after_progress_without_tool():
    registry = ToolRegistry(
        [
            {
                "name": "echo_tool",
                "description": "Echo text",
                "parameters": {
                    "type": "object",
                    "properties": {"text": {"type": "string"}},
                    "required": ["text"],
                },
                "callable": lambda text: f"echo:{text}",
                "domain": "general",
                "execution_mode": "sync_stateless",
                "affinity_group": None,
            }
        ]
    )
    memory = FakeMemory()
    llm = TextOnlyThenClarificationLLM()
    loop = TurnLoop(llm_client=llm, registry=registry, memory=memory)

    async def collect():
        return [event async for event in loop.run("search now", "conv-force-tool-choice", system_prompt="system")]

    events = asyncio.run(collect())
    progress_events = [event for event in events if event["event"] == "progress"]

    assert llm.calls == 2
    assert llm.tool_choices == [None, None]
    assert [event["data"]["content"] for event in progress_events] == [
        "Searching without a tool call 1.",
    ]
    assert events[-1]["event"] == "done"
    assert events[-1]["data"]["status"] == "complete"
    assert events[-1]["data"]["summary"] == "Which source should I search?"
    assert memory.clear_task_progress_calls == 1


def test_turn_loop_bounds_progress_without_a_tool_call():
    registry = ToolRegistry(
        [
            {
                "name": "echo_tool",
                "description": "Echo text",
                "parameters": {
                    "type": "object",
                    "properties": {"text": {"type": "string"}},
                    "required": ["text"],
                },
                "callable": lambda text: f"echo:{text}",
                "domain": "general",
                "execution_mode": "sync_stateless",
                "affinity_group": None,
            }
        ]
    )
    memory = FakeMemory()
    llm = TextOnlyIgnoresRequiredLLM()
    loop = TurnLoop(
        llm_client=llm,
        registry=registry,
        memory=memory,
        budget=IterationBudget(max_iterations=10),
        max_iterations=10,
    )

    async def collect():
        return [event async for event in loop.run("search now", "conv-text-circuit-break", system_prompt="system")]

    events = asyncio.run(collect())
    progress_events = [event for event in events if event["event"] == "progress"]
    error_events = [event for event in events if event["event"] == "error"]

    assert llm.calls == 3
    assert llm.tool_choices == [None, None, None]
    assert len(progress_events) == 2
    assert error_events == []
    assert events[-1]["event"] == "done"
    assert events[-1]["data"]["status"] == "paused"
    assert events[-1]["data"]["reason_code"] == "progress_without_tool"
    assert memory.clear_task_progress_calls == 0


def test_turn_loop_reprompts_once_when_model_returns_intent_text_before_tool_call():
    registry = ToolRegistry(
        [
            {
                "name": "mcp__chrome-devtools__new_page",
                "description": "Open URL",
                "parameters": {
                    "type": "object",
                    "properties": {"url": {"type": "string"}},
                    "required": ["url"],
                },
                "callable": lambda url: json.dumps({"status": "ok", "url": url}),
                "domain": "general",
                "execution_mode": "sync_stateless",
                "affinity_group": "mcp:chrome-devtools",
            }
        ]
    )
    memory = FakeMemory()
    llm = TextThenToolLLM()
    loop = TurnLoop(llm_client=llm, registry=registry, memory=memory)

    async def collect():
        return [event async for event in loop.run("open the browser to example.com", "conv-text-then-tool", system_prompt="system")]

    events = asyncio.run(collect())
    progress_events = [event for event in events if event["event"] == "progress"]

    assert llm.calls == 3
    assert progress_events[0]["data"]["content"] == "I'll open the browser now."
    assert any(
        msg.get("role") == "assistant" and "I'll open the browser now." in msg.get("content", "")
        for msg in llm.seen_messages[1]
    )
    assert any(event["event"] == "tool_start" for event in events)
    assert events[-1]["event"] == "done"
    assert events[-1]["data"]["summary"] == "Done."


def test_turn_loop_greeting_finishes_with_one_model_response():
    registry = ToolRegistry(
        [
            {
                "name": "echo_tool",
                "description": "Echo text",
                "parameters": {
                    "type": "object",
                    "properties": {"text": {"type": "string"}},
                    "required": ["text"],
                },
                "callable": lambda text: f"echo:{text}",
                "domain": "general",
                "execution_mode": "sync_stateless",
                "affinity_group": None,
            }
        ]
    )
    memory = FakeMemory()
    llm = GreetingThenFinalAnswerLLM()
    loop = TurnLoop(llm_client=llm, registry=registry, memory=memory)

    async def collect():
        return [event async for event in loop.run("Hey, how are you?", "conv-greeting", system_prompt="system")]

    events = asyncio.run(collect())
    progress_events = [event for event in events if event["event"] == "progress"]

    assert llm.calls == 1
    assert progress_events == []
    assert not any(event["event"] == "thinking" for event in events)
    token_chunks = [event["data"]["content"] for event in events if event["event"] == "token"]
    assert len(token_chunks) > 1
    assert "".join(token_chunks) == "I'm doing well, thanks for asking!"
    assert events[-1]["data"]["summary"] == "I'm doing well, thanks for asking!"


def test_turn_loop_reprompts_when_model_returns_intent_text_after_tool_call():
    registry = ToolRegistry(
        [
            {
                "name": "echo_tool",
                "description": "Echo text",
                "parameters": {
                    "type": "object",
                    "properties": {"text": {"type": "string"}},
                    "required": ["text"],
                },
                "callable": lambda text: f"echo:{text}",
                "domain": "general",
                "execution_mode": "sync_stateless",
                "affinity_group": None,
            }
        ]
    )
    memory = FakeMemory()
    llm = ToolThenIntentThenToolLLM()
    loop = TurnLoop(llm_client=llm, registry=registry, memory=memory)

    async def collect():
        return [event async for event in loop.run("check several news sites", "conv-post-tool-intent", system_prompt="system")]

    events = asyncio.run(collect())
    tool_start_events = [event for event in events if event["event"] == "tool_start"]
    progress_events = [event for event in events if event["event"] == "progress"]

    assert llm.calls == 4
    assert len(tool_start_events) == 2
    assert progress_events[0]["data"]["content"].startswith("I don't see a search bar")
    assert events[-1]["event"] == "done"
    assert events[-1]["data"]["status"] == "complete"
    assert events[-1]["data"].get("incomplete") is not True


def test_turn_loop_bounds_post_tool_progress_without_action():
    registry = ToolRegistry(
        [
            {
                "name": "echo_tool",
                "description": "Echo text",
                "parameters": {
                    "type": "object",
                    "properties": {"text": {"type": "string"}},
                    "required": ["text"],
                },
                "callable": lambda text: f"echo:{text}",
                "domain": "general",
                "execution_mode": "sync_stateless",
                "affinity_group": None,
            }
        ]
    )
    memory = FakeMemory()
    llm = ToolThenRepeatedIntentLLM()
    loop = TurnLoop(
        llm_client=llm,
        registry=registry,
        memory=memory,
        budget=IterationBudget(max_iterations=4),
        max_iterations=10,
    )

    async def collect():
        return [event async for event in loop.run("check several news sites", "conv-post-tool-intent-pause", system_prompt="system")]

    events = asyncio.run(collect())
    done_event = next(event for event in events if event["event"] == "done")
    progress_events = [event for event in events if event["event"] == "progress"]

    assert llm.calls == 4
    assert llm.tool_choices == [None, None, None, None]
    assert len(progress_events) == 2
    assert done_event["data"]["status"] == "paused"
    assert done_event["data"]["incomplete"] is True
    assert done_event["data"]["reason_code"] == "progress_without_tool"
    assert memory.clear_task_progress_calls == 0


def test_turn_loop_accepts_explicit_done_text_as_final_after_tools():
    registry = ToolRegistry(
        [
            {
                "name": "echo_tool",
                "description": "Echo text",
                "parameters": {
                    "type": "object",
                    "properties": {"text": {"type": "string"}},
                    "required": ["text"],
                },
                "callable": lambda text: f"echo:{text}",
                "domain": "general",
                "execution_mode": "sync_stateless",
                "affinity_group": None,
            }
        ]
    )
    memory = FakeMemory()
    llm = ToolThenDoneTextLLM()
    loop = TurnLoop(llm_client=llm, registry=registry, memory=memory)

    async def collect():
        return [event async for event in loop.run("capture evidence", "conv-done-text", system_prompt="system")]

    events = asyncio.run(collect())
    progress_events = [event for event in events if event["event"] == "progress"]
    done_event = next(event for event in events if event["event"] == "done")

    assert llm.calls == 2
    assert progress_events == []
    assert done_event["data"]["status"] == "complete"
    assert done_event["data"].get("incomplete") is not True
    assert done_event["data"]["summary"].startswith("Done — I captured")
    assert memory.clear_task_progress_calls == 1


def test_turn_loop_accepts_done_text_immediately_after_tool():
    registry = ToolRegistry(
        [
            {
                "name": "echo_tool",
                "description": "Echo text",
                "parameters": {
                    "type": "object",
                    "properties": {"text": {"type": "string"}},
                    "required": ["text"],
                },
                "callable": lambda text: f"echo:{text}",
                "domain": "general",
                "execution_mode": "sync_stateless",
                "affinity_group": None,
            }
        ]
    )
    memory = FakeMemory()
    llm = ToolThenRepeatedDoneTextLLM()
    loop = TurnLoop(llm_client=llm, registry=registry, memory=memory)

    async def collect():
        return [event async for event in loop.run("capture evidence", "conv-repeated-done-text", system_prompt="system")]

    events = asyncio.run(collect())
    done_event = next(event for event in events if event["event"] == "done")

    assert llm.calls == 2
    assert done_event["data"]["status"] == "complete"
    assert done_event["data"]["summary"].startswith("Done")


def test_turn_loop_does_not_accept_done_text_with_pending_action_as_final():
    registry = ToolRegistry(
        [
            {
                "name": "echo_tool",
                "description": "Echo text",
                "parameters": {
                    "type": "object",
                    "properties": {"text": {"type": "string"}},
                    "required": ["text"],
                },
                "callable": lambda text: f"echo:{text}",
                "domain": "general",
                "execution_mode": "sync_stateless",
                "affinity_group": None,
            }
        ]
    )
    memory = FakeMemory()
    llm = ToolThenDoneButPendingActionLLM()
    loop = TurnLoop(llm_client=llm, registry=registry, memory=memory)

    async def collect():
        return [event async for event in loop.run("type and send", "conv-done-pending", system_prompt="system")]

    events = asyncio.run(collect())
    progress_events = [event for event in events if event["event"] == "progress"]
    done_event = next(event for event in events if event["event"] == "done")

    assert llm.calls == 3
    assert progress_events[0]["data"]["content"] == "Done typing. Let me send it."
    assert done_event["data"]["status"] == "complete"
    assert done_event["data"]["summary"] == "Sent."


def test_turn_loop_reprompts_generic_web_search_final_answer():
    search_output = str(
        {
            "query": "latest news United States 2026",
            "answer": None,
            "results": [
                {
                    "title": "Latest U.S. News | Top headlines from the USA - Reuters",
                    "url": "https://www.reuters.com/world/us/",
                    "content": "May 8, 2026. New York Mayor Mamdani's freeze the rent promise...",
                }
            ],
        }
    )
    registry = ToolRegistry(
        [
            {
                "name": "web_search",
                "description": "Search the web",
                "parameters": {
                    "type": "object",
                    "properties": {"query": {"type": "string"}},
                    "required": ["query"],
                },
                "callable": lambda query: search_output,
                "domain": "web",
                "execution_mode": "sync_stateless",
                "affinity_group": None,
            }
        ]
    )
    memory = PersistingFakeMemory()
    llm = WebSearchGenericThenConcreteLLM()
    loop = TurnLoop(llm_client=llm, registry=registry, memory=memory)

    async def collect():
        return [event async for event in loop.run("latest US news", "conv-web-search-final", system_prompt="system")]

    events = asyncio.run(collect())

    assert llm.calls == 3
    assert any(
        msg.get("role") == "user" and "actual web_search results" in msg.get("content", "")
        for msg in llm.seen_messages[-1]
    )
    assert "Reuters" in events[-1]["data"]["summary"]
    assert "https://www.reuters.com/world/us/" in events[-1]["data"]["summary"]
    assert memory.persisted_turns[-1]["response_duration_ms"] is not None


def test_turn_loop_pauses_when_model_output_is_truncated():
    registry = ToolRegistry([])
    memory = FakeMemory()
    loop = TurnLoop(llm_client=LengthLimitedLLM(), registry=registry, memory=memory)

    async def collect():
        return [event async for event in loop.run("write a long report", "conv-length", system_prompt="system")]

    events = asyncio.run(collect())
    error_event = next(event for event in events if event["event"] == "error")
    done_event = next(event for event in events if event["event"] == "done")

    assert error_event["data"]["code"] == "model_output_truncated"
    assert done_event["data"]["status"] == "paused"
    assert done_event["data"]["incomplete"] is True
    assert done_event["data"]["reason_code"] == "model_output_truncated"
    assert memory.clear_task_progress_calls == 0


def test_turn_loop_reports_iteration_limit_after_last_tool_result():
    registry = ToolRegistry(
        [
            {
                "name": "echo_tool",
                "description": "Echo text",
                "parameters": {
                    "type": "object",
                    "properties": {"text": {"type": "string"}},
                    "required": ["text"],
                },
                "callable": lambda text: f"echo:{text}",
                "domain": "general",
                "execution_mode": "sync_stateless",
                "affinity_group": None,
            }
        ]
    )
    memory = FakeMemory()
    loop = TurnLoop(
        llm_client=AlwaysToolLLM(),
        registry=registry,
        memory=memory,
        budget=IterationBudget(max_iterations=2),
        max_iterations=1,
    )

    async def collect():
        return [event async for event in loop.run("finish task", "conv-limit-after-tool", system_prompt="system")]

    events = asyncio.run(collect())
    error_events = [event for event in events if event["event"] == "error"]
    done_event = next(event for event in events if event["event"] == "done")

    assert error_events[-1]["data"]["code"] == "iteration_limit_reached_after_tool"
    assert done_event["data"]["summary"] != "Done."
    assert done_event["data"]["incomplete"] is True
    assert done_event["data"]["reason_code"] == "iteration_limit_reached_after_tool"
    assert memory.clear_task_progress_calls == 0


def test_turn_loop_pauses_before_tools_when_no_final_reasoning_turn_remains():
    registry = ToolRegistry(
        [
            {
                "name": "echo_tool",
                "description": "Echo text",
                "parameters": {
                    "type": "object",
                    "properties": {"text": {"type": "string"}},
                    "required": ["text"],
                },
                "callable": lambda text: f"echo:{text}",
                "domain": "general",
                "execution_mode": "sync_stateless",
                "affinity_group": None,
            }
        ]
    )
    memory = FakeMemory()
    loop = TurnLoop(
        llm_client=AlwaysToolLLM(),
        registry=registry,
        memory=memory,
        max_iterations=2,
    )

    async def collect():
        return [event async for event in loop.run("finish task", "conv-limit-before-tools", system_prompt="system")]

    events = asyncio.run(collect())
    error_events = [event for event in events if event["event"] == "error"]
    tool_start_events = [event for event in events if event["event"] == "tool_start"]
    done_event = next(event for event in events if event["event"] == "done")

    assert len(tool_start_events) == 1
    assert error_events[-1]["data"]["code"] == "iteration_limit_reached_before_more_tools"
    assert done_event["data"]["summary"] != "Done."
    assert done_event["data"]["incomplete"] is True
    assert done_event["data"]["reason_code"] == "iteration_limit_reached_before_more_tools"
    assert memory.clear_task_progress_calls == 0


def test_turn_loop_clears_task_progress_on_normal_completion():
    registry = ToolRegistry([])
    memory = FakeMemory()
    loop = TurnLoop(llm_client=SingleShotLLM(), registry=registry, memory=memory)

    async def collect():
        return [event async for event in loop.run("finish task", "conv-normal-clear", system_prompt="system")]

    events = asyncio.run(collect())

    assert events[-1]["event"] == "done"
    assert events[-1]["data"].get("incomplete") is not True
    assert memory.clear_task_progress_calls == 1


def test_turn_loop_emits_plan_and_step_events_for_tool_calls():
    registry = ToolRegistry(
        [
            {
                "name": "echo_tool",
                "description": "Echo text",
                "parameters": {
                    "type": "object",
                    "properties": {"text": {"type": "string"}},
                    "required": ["text"],
                },
                "callable": lambda text: f"echo:{text}",
                "domain": "general",
                "execution_mode": "sync_stateless",
                "affinity_group": None,
            }
        ]
    )
    memory = FakeMemory()
    loop = TurnLoop(llm_client=FakeLLM(), registry=registry, memory=memory)

    async def collect():
        return [event async for event in loop.run("say hello", "conv-plan", system_prompt="system")]

    events = asyncio.run(collect())
    event_names = [event["event"] for event in events]

    assert "plan" in event_names
    assert "step_start" in event_names
    assert "observation" in event_names
    assert "step_complete" in event_names
    plan_event = next(event for event in events if event["event"] == "plan")
    assert plan_event["data"]["steps"][0]["tool_hints"] == ["echo_tool"]
    complete_event = next(event for event in events if event["event"] == "step_complete")
    assert complete_event["data"]["status"] == "done"


@pytest.mark.parametrize("provider", ["", "gemini"])
def test_turn_loop_persists_tool_calls_when_memory_supports_persist_turn(provider, monkeypatch, tmp_path):
    """Persist tool evidence and a paired Gemini protocol journal when available."""
    from google.genai import types

    class SignedLLM(FakeLLM):
        """Supply native Gemini parts alongside the existing test tool workflow."""
        model_name = "gemini-4-neon"

        async def chat_with_tools(self, *args, **kwargs):
            """Keep the signed call exactly as a real Gemini response would."""
            self.last_messages = list(args[0])
            response = await super().chat_with_tools(*args, **kwargs)
            if self.provider == "gemini":
                for call in response.tool_calls:
                    if call.tool_name == "echo_tool":
                        call.tool_name = "read_file"
                        call.arguments = {"path": call.arguments["text"]}
                response.provider_messages = [{"role": "model", "gemini_parts": [
                    types.Part(
                        function_call=types.FunctionCall(id=call.call_id, name=call.tool_name, args=call.arguments),
                        thought_signature=b"signature" if index == 0 else None,
                    )
                    for index, call in enumerate(response.tool_calls)
                ]}]
            return response

    registry = ToolRegistry(
        [
            {
                "name": "read_file" if provider == "gemini" else "echo_tool",
                "description": "Echo text",
                "parameters": {
                    "type": "object",
                    "properties": {"path" if provider == "gemini" else "text": {"type": "string"}},
                    "required": ["path" if provider == "gemini" else "text"],
                },
                "callable": lambda text="", path="": f"echo:{text or path}",
                "domain": "general",
                "execution_mode": "sync_stateless",
                "affinity_group": None,
            }
        ]
    )
    memory = PersistingFakeMemory()
    llm = SignedLLM()
    llm.provider = provider
    loop = TurnLoop(llm_client=llm, registry=registry, memory=memory)

    async def collect():
        return [event async for event in loop.run("say hello", "conv-persist", system_prompt="system")]

    asyncio.run(collect())

    assert memory.persisted_turns[0]["user_message"] == "say hello"
    assert memory.persisted_turns[0]["assistant_message"] == "All done."
    assert memory.persisted_turns[0]["status"] == "complete"
    assert memory.persisted_turns[0]["tool_calls"][0]["tool_name"] == ("read_file" if provider == "gemini" else "echo_tool")
    assert memory.persisted_turns[0]["tool_calls"][0]["status"] == "complete"
    history = memory.persisted_turns[0]["provider_history"]
    if provider == "gemini":
        assert history["provider"] == "gemini" and history["model_name"] == "gemini-4-neon"
        assert history["messages"][0] == {"role": "user", "content": "say hello"}
        signed_turns = [message for message in history["messages"] if "gemini_parts" in message]
        results = [message["gemini_function_response"] for message in history["messages"] if "gemini_function_response" in message]
        assert len(signed_turns) == len(results) == 2
        assert all(message["gemini_parts"][0].thought_signature == b"signature" for message in signed_turns)
        assert results[-1]["name"] == "final_answer"
        assert results[-1]["response"]["status"] == "ok"

        import app.agent.memory_manager as memory_module
        from app.agent.database import Database
        from app.agent.memory_manager import MemoryManager

        db = Database(tmp_path / "gemini-history.db")
        db.init_db()
        monkeypatch.setattr(memory_module, "get_db", lambda: db)
        real_llm = SignedLLM()
        real_llm.provider = "gemini"

        async def resumed_turns():
            """Exercise the real persistence contract and a fresh manager's next turn."""
            first = TurnLoop(llm_client=real_llm, registry=registry, memory=MemoryManager(real_llm))
            first_events = [event async for event in first.run("say hello", "conv-real-history", system_prompt="system")]
            assert first_events[-1]["data"]["status"] == "complete"
            resumed = TurnLoop(llm_client=real_llm, registry=registry, memory=MemoryManager(real_llm))
            resumed_events = [event async for event in resumed.run("continue", "conv-real-history", system_prompt="system")]
            assert resumed_events[-1]["data"]["status"] == "complete"

        try:
            asyncio.run(resumed_turns())
            restored_parts = [part for message in real_llm.last_messages for part in message.get("gemini_parts", [])]
            assert len(restored_parts) == 2
            assert all(types.Part.model_validate(part).thought_signature == b"signature" for part in restored_parts)
            assert sum("gemini_function_response" in message for message in real_llm.last_messages) == 2
        finally:
            db.close()
    else:
        assert history is None


def test_turn_loop_preserves_native_partial_progress_on_stop():
    from app.agent.tool_cancellation import cancellable_sleep, ToolCancelled
    started = threading.Event()
    finished = threading.Event()
    def desktop_batch(text):
        started.set()
        try:
            while True:
                cancellable_sleep(0.01)
        except ToolCancelled:
            finished.set()
            return json.dumps({"status": "cancelled", "completed_actions": 1,
                               "results": [{"status": "ok", "action_type": "click"}]})
    registry = ToolRegistry([{
        "name": "slow_tool", "description": "Native desktop batch", "domain": "general",
        "parameters": {"type": "object", "properties": {"text": {"type": "string"}}},
        "callable": desktop_batch, "execution_mode": "sync_stateless",
        "metadata": {"resource_locks": ["desktop"]},
    }])
    memory = PersistingFakeMemory()
    loop = TurnLoop(llm_client=SlowToolCallLLM(), registry=registry, memory=memory)
    async def stop():
        stream = loop.run("start desktop work", "conv-native-stop", system_prompt="system")
        try:
            while (await stream.__anext__())["event"] != "tool_start":
                pass
            for _ in range(200):
                if started.is_set(): break
                await asyncio.sleep(0.005)
            assert started.is_set()
        finally:
            await stream.aclose()
    asyncio.run(stop())
    assert finished.is_set()
    call = memory.persisted_turns[0]["tool_calls"][0]
    assert call["status"] == "cancelled"
    assert json.loads(call["output"])["completed_actions"] == 1


@pytest.mark.parametrize("provider", ["", "gemini"])
def test_turn_loop_persists_partial_turn_when_stream_is_cancelled(provider):
    """Cancellation keeps its existing checkpoint and closes native calls before replay."""
    from google.genai import types
    from app.agent.llm_provider_requests import normalise_messages_for_gemini

    class SignedSlowLLM(SlowToolCallLLM):
        """Supply the signed native call that must survive cancellation safely."""
        model_name = "gemini-4-neon"

        async def chat_with_tools(self, *args, **kwargs):
            """Return a signed Gemini call with the same slow-tool behavior."""
            response = await super().chat_with_tools(*args, **kwargs)
            if self.provider == "gemini":
                response.provider_messages = [{"role": "model", "gemini_parts": [types.Part(
                    function_call=types.FunctionCall(id="slow-1", name="slow_tool", args={"text": "wait"}),
                    thought_signature=b"cancel-signature",
                )]}]
            return response

    async def slow_tool(text: str):  # noqa: ARG001
        await asyncio.sleep(999)
        return "never"

    registry = ToolRegistry(
        [
            {
                "name": "slow_tool",
                "description": "Slow tool",
                "parameters": {
                    "type": "object",
                    "properties": {"text": {"type": "string"}},
                    "required": ["text"],
                },
                "callable": slow_tool,
                "domain": "general",
                "execution_mode": "async",
                "affinity_group": None,
            }
        ]
    )
    memory = PersistingFakeMemory()
    llm = SignedSlowLLM()
    llm.provider = provider
    loop = TurnLoop(llm_client=llm, registry=registry, memory=memory)

    async def collect_until_tool_start():
        stream = loop.run("start slow work", "conv-cancel", system_prompt="system")
        events = []
        try:
            while True:
                event = await stream.__anext__()
                events.append(event)
                if event["event"] == "tool_start":
                    break
        finally:
            await stream.aclose()
        return events

    events = asyncio.run(collect_until_tool_start())

    assert events[-1]["event"] == "tool_start"
    assert len(memory.persisted_turns) == 1
    persisted = memory.persisted_turns[0]
    assert persisted["user_message"] == "start slow work"
    assert persisted["status"] == "paused"
    assert persisted["assistant_message"].startswith("Stopped before final answer")
    assert persisted["tool_calls"][0]["tool_name"] == "slow_tool"
    assert persisted["tool_calls"][0]["status"] == "cancelled"
    assert json.loads(persisted["tool_calls"][0]["output"])["reason_code"] == "user_stopped"
    if provider == "gemini":
        wire = normalise_messages_for_gemini(
            persisted["provider_history"]["messages"] + [{"role": "user", "content": "Continue safely."}], "",
        )
        contents = [types.Content.model_validate(item) for item in wire]
        assert contents[1].parts[0].thought_signature == b"cancel-signature"
        result = contents[2].parts[0].function_response
        assert result.id == "slow-1" and result.name == "slow_tool"
        assert result.response["status"] == "cancelled"
        assert "Inspect current state" in result.response["error"]
        assert contents[3].parts[0].text == "Continue safely."


def test_turn_loop_attaches_browser_screenshot_ephemerally():
    tmp_dir = Path.cwd() / ".tmp-turn-loop-screenshot"
    shutil.rmtree(tmp_dir, ignore_errors=True)
    tmp_dir.mkdir(parents=True, exist_ok=True)
    screenshot_path = tmp_dir / "browser.png"
    screenshot_path.write_bytes(b"fake image bytes")
    registry = ToolRegistry(
        [
            {
                "name": "computer_functions_get_window_state",
                "description": "Screenshot",
                "parameters": {"type": "object", "properties": {}, "required": []},
                "callable": lambda: json.dumps({"status": "ok", "path": str(screenshot_path)}),
                "domain": "general",
                "execution_mode": "sync_stateless",
                "affinity_group": None,
            }
        ]
    )
    llm = ScreenshotToolLLM()
    memory = PersistingFakeMemory()
    loop = TurnLoop(llm_client=llm, registry=registry, memory=memory)

    async def collect():
        return [event async for event in loop.run("inspect browser", "conv-shot", system_prompt="system")]

    try:
        events = asyncio.run(collect())

        second_call_messages = llm.seen_messages[1]
        tool_result_message = next(message for message in second_call_messages if message.get("images"))
        assert tool_result_message["ephemeral"] is True
        assert tool_result_message["images"][0]["path"] == str(screenshot_path)
        persisted_output = memory.persisted_turns[0]["tool_calls"][0]["output"]
        assert json.loads(persisted_output)["path"] == str(screenshot_path)
        assert "images" not in persisted_output
        done_event = next(event for event in events if event["event"] == "done")
        assert done_event["data"]["attachments"] == []
    finally:
        shutil.rmtree(tmp_dir, ignore_errors=True)


def test_turn_loop_includes_generated_screenshot_when_user_requests_image_delivery(tmp_path: Path):
    screenshot_path = tmp_path / "browser_page_result.png"
    screenshot_path.write_bytes(png_header(536, 320))
    prior_roots = list(load_policy().permitted_roots)
    update_permitted_roots([*prior_roots, str(tmp_path)])
    registry = ToolRegistry(
        [
            {
                "name": "computer_functions_get_window_state",
                "description": "Screenshot",
                "parameters": {"type": "object", "properties": {}, "required": []},
                "callable": lambda: json.dumps({"status": "ok", "path": str(screenshot_path)}),
                "domain": "general",
                "execution_mode": "sync_stateless",
                "affinity_group": None,
            }
        ]
    )
    memory = PersistingFakeMemory()
    loop = TurnLoop(
        llm_client=ScreenshotToolLLM(
            final_answer="Here is the image.",
            final_attachment_paths=[str(screenshot_path)],
        ),
        registry=registry,
        memory=memory,
    )

    async def collect():
        return [
            event
            async for event in loop.run(
                "\u628a\u7167\u7247\u53d1\u6211\u554a",
                "conv-send-shot",
                system_prompt="system",
            )
        ]

    try:
        events = asyncio.run(collect())

        done_event = next(event for event in events if event["event"] == "done")
        attachments = done_event["data"]["attachments"]
        assert [attachment["name"] for attachment in attachments] == ["browser_page_result.png"]
        assert [attachment["name"] for attachment in memory.persisted_turns[0]["response_attachments"]] == [
            "browser_page_result.png"
        ]
    finally:
        update_permitted_roots(prior_roots)


def test_turn_loop_attaches_tool_screenshots_for_the_model_to_read():
    tmp_dir = Path.cwd() / ".tmp-turn-loop-native-vision"
    shutil.rmtree(tmp_dir, ignore_errors=True)
    tmp_dir.mkdir(parents=True, exist_ok=True)
    screenshot_path = tmp_dir / "browser.png"
    screenshot_path.write_bytes(b"fake image bytes")
    registry = ToolRegistry(
        [
            {
                "name": "computer_functions_get_window_state",
                "description": "Screenshot",
                "parameters": {"type": "object", "properties": {}, "required": []},
                "callable": lambda: json.dumps({"status": "ok", "path": str(screenshot_path)}),
                "domain": "general",
                "execution_mode": "sync_stateless",
                "affinity_group": None,
            }
        ]
    )
    llm = ScreenshotToolLLM()
    memory = PersistingFakeMemory()
    loop = TurnLoop(llm_client=llm, registry=registry, memory=memory)

    async def collect():
        return [event async for event in loop.run("inspect browser", "conv-native-vision", system_prompt="system")]

    try:
        asyncio.run(collect())

        second_call_messages = llm.seen_messages[1]
        tool_result_message = next(
            message for message in second_call_messages if message.get("images")
        )
        assert tool_result_message["images"] == [
            {"path": str(screenshot_path), "mime_type": "image/png"}
        ]
        assert tool_result_message["ephemeral"] is True
        persisted_output = memory.persisted_turns[0]["tool_calls"][0]["output"]
        assert json.loads(persisted_output)["path"] == str(screenshot_path)
    finally:
        shutil.rmtree(tmp_dir, ignore_errors=True)


def test_extract_image_attachments_supports_computer_window_state():
    output = json.dumps({"status": "ok", "screenshot": {"path": r"C:\tmp\desktop.png"}})

    assert extract_image_attachments("computer_functions_get_window_state", output) == [
        {"path": r"C:\tmp\desktop.png", "mime_type": "image/png"}
    ]


def test_extract_image_attachments_supports_computer_action_after_state():
    output = json.dumps({"status": "error", "after_state": {
        "status": "ok", "screenshot": {"path": r"C:\tmp\after-action.png"},
    }})

    assert extract_image_attachments("computer_functions_act", output) == [
        {"path": r"C:\tmp\after-action.png", "mime_type": "image/png"}
    ]


def test_turn_loop_allows_repeated_browser_snapshot_inspection():
    snapshot_output = json.dumps(
        {
            "status": "ok",
            "page": {"url": "about:blank", "title": ""},
            "snapshot": {"page_state": {"loading_state": "complete", "is_blank_page": True}},
        }
    )
    registry = ToolRegistry(
        [
            {
                "name": "mcp__chrome-devtools__take_snapshot",
                "description": "Snapshot",
                "parameters": {"type": "object", "properties": {}, "required": []},
                "callable": lambda: snapshot_output,
                "domain": "general",
                "execution_mode": "sync_stateless",
                "affinity_group": "mcp:chrome-devtools",
            }
        ]
    )
    llm = RepeatBrowserLLM()
    loop = TurnLoop(llm_client=llm, registry=registry, memory=FakeMemory())

    async def collect():
        return [event async for event in loop.run("repeat snapshot", "conv-repeat-snapshot", system_prompt="system")]

    events = asyncio.run(collect())
    tool_end_outputs = [
        json.loads(event["data"]["output"])
        for event in events
        if event["event"] == "tool_end"
    ]

    assert llm.calls == 3
    assert all(output["status"] == "ok" for output in tool_end_outputs)
    assert events[-1]["event"] == "done"
    assert "recovered after inspection" in events[-1]["data"]["summary"].lower()


def test_turn_loop_allows_repeated_browser_press_when_page_state_changes():
    outputs = [
        json.dumps(
            {
                "status": "ok",
                "key": "Escape",
                "page": {"url": f"https://example.test/post/{index}", "title": f"Post {index}"},
                "content": [{"type": "text", "text": f"Pressed Escape on https://example.test/post/{index}"}],
            }
        )
        for index in range(1, 4)
    ]
    calls = {"count": 0}

    def press_output(key: str) -> str:  # noqa: ARG001
        calls["count"] += 1
        return outputs[calls["count"] - 1]

    class RepeatPressLLM:
        def __init__(self) -> None:
            self.calls = 0

        async def chat_with_tools(self, messages, tools, system_prompt="", stream_callback=None):  # noqa: ARG002
            self.calls += 1
            if self.calls > 3:
                return final_answer_response("Escaped each post.")
            return LLMResponse(
                content="",
                tool_calls=[
                    ToolCallRequest(
                        call_id=f"press-{self.calls}",
                        tool_name="mcp__chrome-devtools__press_key",
                        arguments={"key": "Escape"},
                    )
                ],
                finish_reason="tool_calls",
            )

    registry = ToolRegistry(
        [
            {
                "name": "mcp__chrome-devtools__press_key",
                "description": "Press key",
                "parameters": {"type": "object", "properties": {"key": {"type": "string"}}, "required": ["key"]},
                "callable": press_output,
                "domain": "general",
                "execution_mode": "sync_stateless",
                "affinity_group": "mcp:chrome-devtools",
                # As reflected for built-in TYPE tools (mcp_bridge/registry.py).
                "metadata": {"mutates_state": True, "risk_level": "medium", "repeat_safe": True},
            }
        ]
    )
    llm = RepeatPressLLM()
    loop = TurnLoop(llm_client=llm, registry=registry, memory=FakeMemory())

    async def collect():
        return [event async for event in loop.run("dismiss overlays", "conv-repeat-press", system_prompt="system")]

    events = asyncio.run(collect())
    tool_end_outputs = [
        json.loads(event["data"]["output"])
        for event in events
        if event["event"] == "tool_end"
    ]

    assert llm.calls == 4
    assert [output["status"] for output in tool_end_outputs] == ["ok", "ok", "ok"]
    assert [output["page"]["url"] for output in tool_end_outputs] == [
        "https://example.test/post/1",
        "https://example.test/post/2",
        "https://example.test/post/3",
    ]
    assert events[-1]["event"] == "done"
    assert events[-1]["data"]["status"] == "complete"
    assert events[-1]["data"]["summary"] == "Escaped each post."


def test_turn_loop_allows_retry_after_browser_inspection():
    click_output = json.dumps(
        {
            "status": "ok",
            "page": {"url": "https://mail.google.com/mail/u/0/#inbox", "title": "Gmail"},
        }
    )
    snapshot_output = json.dumps(
        {
            "status": "ok",
            "page": {"url": "https://mail.google.com/mail/u/0/#inbox", "title": "Gmail"},
            "snapshot": {"page_state": {"loading_state": "complete", "is_blank_page": False}},
        }
    )
    registry = ToolRegistry(
        [
            {
                "name": "mcp__chrome-devtools__click",
                "description": "Click",
                "parameters": {"type": "object", "properties": {"ref": {"type": "string"}}, "required": ["ref"]},
                "callable": lambda ref: click_output,
                "domain": "general",
                "execution_mode": "sync_stateless",
                "affinity_group": "mcp:chrome-devtools",
            },
            {
                "name": "mcp__chrome-devtools__take_snapshot",
                "description": "Snapshot",
                "parameters": {"type": "object", "properties": {}, "required": []},
                "callable": lambda: snapshot_output,
                "domain": "general",
                "execution_mode": "sync_stateless",
                "affinity_group": "mcp:chrome-devtools",
            },
        ]
    )
    llm = BrowserInspectThenRetryLLM()
    loop = TurnLoop(llm_client=llm, registry=registry, memory=FakeMemory())

    async def collect():
        return [event async for event in loop.run("click then inspect", "conv-click-inspect", system_prompt="system")]

    events = asyncio.run(collect())
    tool_end_outputs = [
        json.loads(event["data"]["output"])
        for event in events
        if event["event"] == "tool_end"
    ]

    assert llm.calls == 4
    assert [output["status"] for output in tool_end_outputs] == ["ok", "ok", "ok"]
    assert events[-1]["event"] == "done"
    assert "retried after inspection" in events[-1]["data"]["summary"].lower()


def test_turn_loop_prompts_recovery_on_repeated_policy_blocked_tool_call():
    registry = ToolRegistry(
        [
            {
                "name": "echo_tool",
                "description": "Echo text",
                "parameters": {
                    "type": "object",
                    "properties": {"text": {"type": "string"}},
                    "required": ["text"],
                },
                "callable": lambda text: f"echo:{text}",
                "domain": "general",
                "execution_mode": "sync_stateless",
                "affinity_group": None,
            }
        ]
    )
    llm = RepeatGenericToolLLM()
    loop = TurnLoop(llm_client=llm, registry=registry, memory=FakeMemory())

    async def collect():
        return [event async for event in loop.run("repeat tool", "conv-repeat-tool", system_prompt="system")]

    events = asyncio.run(collect())
    tool_end_outputs = [
        event["data"]["output"]
        for event in events
        if event["event"] == "tool_end"
    ]
    blocked_output = json.loads(tool_end_outputs[2])

    assert llm.calls == 4
    assert tool_end_outputs[0] == "echo:same"
    assert tool_end_outputs[1] == "echo:same"
    assert blocked_output["code"] == "repeated_tool_call_blocked"
    assert events[-1]["data"]["status"] == "complete"
    assert events[-1]["data"]["summary"] == "Stopped repeating."
    assert any(
        "Loop recovery checkpoint" in str(message.get("content") or "")
        for message in llm.seen_messages[-1]
    )


def test_turn_loop_stops_on_repeated_policy_blocked_tool_call_after_recovery(monkeypatch):
    class CapturingRecorder:
        def __init__(self) -> None:
            self.events: list[dict] = []
            self.finished: list[dict] = []

        def start_run(self, **_kwargs):
            return "run-repeat"

        def log_event(self, **kwargs):
            self.events.append(kwargs)

        def log_error(self, **kwargs):
            self.events.append({"event_type": "error", **kwargs})

        def finish_run(self, **kwargs):
            self.finished.append(kwargs)

        def finish_open_run_for_conversation(self, **_kwargs):
            return None

    recorder = CapturingRecorder()
    monkeypatch.setattr("app.agent.turn_loop.get_observability_recorder", lambda: recorder)
    registry = ToolRegistry(
        [
            {
                "name": "echo_tool",
                "description": "Echo text",
                "parameters": {
                    "type": "object",
                    "properties": {"text": {"type": "string"}},
                    "required": ["text"],
                },
                "callable": lambda text: f"echo:{text}",
                "domain": "general",
                "execution_mode": "sync_stateless",
                "affinity_group": None,
            }
        ]
    )
    llm = AlwaysRepeatGenericToolLLM()
    loop = TurnLoop(llm_client=llm, registry=registry, memory=FakeMemory())

    async def collect():
        return [event async for event in loop.run("repeat tool", "conv-repeat-tool-stop", system_prompt="system")]

    events = asyncio.run(collect())
    tool_end_outputs = [
        event["data"]["output"]
        for event in events
        if event["event"] == "tool_end"
    ]
    blocked_output = json.loads(tool_end_outputs[-1])

    # Calls 1-2 run, 3-5 are blocked and go back to the model as errors, and the
    # third stuck round ends the turn. The sixth call is the wrap-up; it returned
    # no text, so the guard's line stays.
    assert llm.calls == 6
    assert blocked_output["code"] == "repeated_tool_call_blocked"
    assert "will stay blocked" in blocked_output["error"]
    assert events[-1]["data"]["status"] == "paused"
    assert events[-1]["data"]["reason_code"] == "repeated_tool_call_blocked"
    assert "last 3 rounds" in events[-1]["data"]["summary"]
    assert any(
        item.get("event_type") == "guardrail_triggered"
        and item.get("error_code") == "repeated_tool_call_blocked"
        for item in recorder.events
    )
    assert recorder.finished[-1]["failure_reason"] == "repeated_tool_call_blocked"


def test_turn_loop_allows_repeated_metadata_observation_tool_calls():
    class RepeatObservationToolLLM:
        def __init__(self) -> None:
            self.calls = 0

        async def chat_with_tools(self, messages, tools, system_prompt="", stream_callback=None):  # noqa: ARG002
            self.calls += 1
            if self.calls > 3:
                return final_answer_response("Window inspection complete.")
            return LLMResponse(
                content="",
                tool_calls=[
                    ToolCallRequest(
                        call_id=f"observe-{self.calls}",
                        tool_name="computer_functions_list_apps",
                        arguments={},
                    )
                ],
                finish_reason="tool_calls",
            )

    registry = ToolRegistry(
        [
            {
                "name": "computer_functions_list_apps",
                "description": "List windows",
                "parameters": {"type": "object", "properties": {}, "required": []},
                "callable": lambda: json.dumps({"status": "ok", "apps": [{"id": "monaw", "windows": [{"hwnd": 1, "title": "AI Agent"}]}]}),
                "domain": "desktop",
                "execution_mode": "sync_stateless",
                "affinity_group": None,
                "metadata": {
                    "observation": True,
                    "mutates_state": False,
                    "repeat_safe": True,
                    "risk_level": "low",
                },
            }
        ]
    )
    llm = RepeatObservationToolLLM()
    loop = TurnLoop(llm_client=llm, registry=registry, memory=FakeMemory())

    async def collect():
        return [event async for event in loop.run("repeat window inspection", "conv-window-inspect", system_prompt="system")]

    events = asyncio.run(collect())
    tool_end_outputs = [
        json.loads(event["data"]["output"])
        for event in events
        if event["event"] == "tool_end"
    ]

    assert llm.calls == 4
    assert len(tool_end_outputs) == 3
    assert all(output["status"] == "ok" for output in tool_end_outputs)
    assert events[-1]["data"]["summary"] == "Window inspection complete."


def test_turn_loop_stops_on_repeated_tool_level_blocked_result():
    blocked_output = json.dumps(
        {
            "status": "blocked",
            "reason_code": "screen_fallback_disabled",
            "reason": "Screen fallback is disabled.",
        }
    )
    registry = ToolRegistry(
        [
            {
                "name": "blocked_tool",
                "description": "Always blocked",
                "parameters": {
                    "type": "object",
                    "properties": {"target": {"type": "string"}},
                    "required": ["target"],
                },
                "callable": lambda target: blocked_output,
                "domain": "desktop",
                "execution_mode": "sync_stateless",
                "affinity_group": None,
            }
        ]
    )
    llm = RepeatBlockedToolLLM()
    loop = TurnLoop(llm_client=llm, registry=registry, memory=FakeMemory())

    async def collect():
        return [event async for event in loop.run("repeat blocked tool", "conv-blocked-tool", system_prompt="system")]

    events = asyncio.run(collect())
    tool_end_outputs = [
        json.loads(event["data"]["output"])
        for event in events
        if event["event"] == "tool_end"
    ]

    assert llm.calls == 5
    assert tool_end_outputs[0]["status"] == "blocked"
    assert tool_end_outputs[1]["code"] == "repeated_blocked_tool_result"
    assert tool_end_outputs[1]["recovery_required"] is True
    assert tool_end_outputs[2]["code"] == "repeated_tool_call_blocked"
    assert tool_end_outputs[3]["code"] == "repeated_tool_call_blocked"
    assert events[-1]["data"]["status"] == "paused"
    assert events[-1]["data"]["reason_code"] == "repeated_tool_call_blocked"
    assert events[-1]["data"]["summary"] == "The target stayed blocked, so I stopped."


class RepeatThenReportLLM:
    """Repeats one tool call while tools are offered; reports in text once they are not."""

    provider = "openai"

    def __init__(self, calls_per_round: int = 1, fail_wrap_up: bool = False) -> None:
        self.calls = 0
        self.calls_per_round = calls_per_round
        self.fail_wrap_up = fail_wrap_up
        self.wrap_up_messages: list[dict] = []

    async def chat_with_tools(self, messages, tools, system_prompt="", stream_callback=None, tool_choice=None):  # noqa: ARG002
        self.calls += 1
        if not tools:
            self.wrap_up_messages = list(messages)
            if self.fail_wrap_up:
                raise RuntimeError("provider down")
            text = "I listed the files, but the same step kept repeating, so I stopped. Say continue to retry."
            if stream_callback is not None:
                await stream_callback(text)
            return LLMResponse(content=text, tool_calls=[], finish_reason="stop")
        return LLMResponse(
            content="",
            tool_calls=[
                ToolCallRequest(call_id=f"round-{self.calls}-{index}", tool_name="echo_tool", arguments={"text": "same"})
                for index in range(self.calls_per_round)
            ],
            finish_reason="tool_calls",
        )


def _echo_registry() -> ToolRegistry:
    return ToolRegistry(
        [
            {
                "name": "echo_tool",
                "description": "Echo text",
                "parameters": {
                    "type": "object",
                    "properties": {"text": {"type": "string"}},
                    "required": ["text"],
                },
                "callable": lambda text: f"echo:{text}",
                "domain": "general",
                "execution_mode": "sync_stateless",
                "affinity_group": None,
            }
        ]
    )


def test_turn_loop_lets_the_model_report_after_a_repeat_guard_stop():
    llm = RepeatThenReportLLM()
    loop = TurnLoop(llm_client=llm, registry=_echo_registry(), memory=FakeMemory())

    async def collect():
        return [event async for event in loop.run("list files", "conv-repeat-report", system_prompt="system")]

    events = asyncio.run(collect())
    done = events[-1]["data"]
    streamed = "".join(event["data"]["content"] for event in events if event["event"] == "token")

    assert done["status"] == "paused"
    assert done["incomplete"] is True
    assert done["reason_code"] == "repeated_tool_call_blocked"
    assert done["summary"].startswith("I listed the files")
    assert streamed == done["summary"]
    assert not [event for event in events if event["event"] == "error"]
    last_prompt = llm.wrap_up_messages[-1]
    assert last_prompt["role"] == "user"
    assert "repeated_tool_call_blocked" in last_prompt["content"]
    assert "no more tools" in last_prompt["content"]


def test_turn_loop_closes_unanswered_calls_before_the_wrap_up():
    llm = RepeatThenReportLLM(calls_per_round=2)
    loop = TurnLoop(llm_client=llm, registry=_echo_registry(), memory=FakeMemory(), max_iterations=2)

    async def collect():
        return [event async for event in loop.run("echo twice", "conv-limit-report", system_prompt="system")]

    events = asyncio.run(collect())
    done = events[-1]["data"]
    answered = {
        str(item.get("tool_call_id") or item.get("call_id") or "")
        for item in llm.wrap_up_messages
        if item.get("role") == "tool" or item.get("type") == "function_call_output"
    }

    assert done["reason_code"] == "iteration_limit_reached_before_more_tools"
    assert done["summary"].startswith("I listed the files")
    # The second round's calls never ran; each still gets a result so the
    # provider accepts the history.
    assert {"round-2-0", "round-2-1"} <= answered


def test_turn_loop_keeps_the_pause_notice_when_the_wrap_up_fails():
    llm = RepeatThenReportLLM(fail_wrap_up=True)
    loop = TurnLoop(llm_client=llm, registry=_echo_registry(), memory=FakeMemory(), max_iterations=2)

    async def collect():
        return [event async for event in loop.run("echo", "conv-limit-wrap-fail", system_prompt="system")]

    events = asyncio.run(collect())
    error_events = [event for event in events if event["event"] == "error"]

    assert error_events[-1]["data"]["code"] == "iteration_limit_reached_before_more_tools"
    assert events[-1]["data"]["status"] == "paused"
    assert "iteration limit" in events[-1]["data"]["summary"]


class ScriptedEchoLLM:
    """Sends one echo call per round from a script of texts, then answers."""

    def __init__(self, texts: list[str], answer: str = "All done.") -> None:
        self.texts = texts
        self.answer = answer
        self.calls = 0

    async def chat_with_tools(self, messages, tools, system_prompt="", stream_callback=None, tool_choice=None):  # noqa: ARG002
        self.calls += 1
        if self.calls > len(self.texts) or not tools:
            return LLMResponse(content=self.answer, tool_calls=[], finish_reason="stop")
        return LLMResponse(
            content="",
            tool_calls=[ToolCallRequest(call_id=f"echo-{self.calls}", tool_name="echo_tool", arguments={"text": self.texts[self.calls - 1]})],
            finish_reason="tool_calls",
        )


def _run_turn(loop: TurnLoop, conversation_id: str) -> list[dict]:
    async def collect():
        return [event async for event in loop.run("go", conversation_id, system_prompt="system")]

    return asyncio.run(collect())


def test_turn_loop_keeps_going_when_the_model_moves_on_after_repeat_blocks():
    # Two blocked repeats go back to the model as errors; it then changes course.
    llm = ScriptedEchoLLM(["same", "same", "same", "same", "other"])
    events = _run_turn(TurnLoop(llm_client=llm, registry=_echo_registry(), memory=FakeMemory()), "conv-repeat-recover")
    codes = [json.loads(event["data"]["output"]).get("code") for event in events if event["event"] == "tool_end" and event["data"]["output"].startswith("{")]

    assert codes == ["repeated_tool_call_blocked", "repeated_tool_call_blocked"]
    assert events[-1]["data"]["status"] == "complete"
    assert events[-1]["data"]["summary"] == "All done."


def test_turn_loop_stops_after_too_many_guard_blocks_in_one_turn():
    # Every other round makes progress, so no three rounds in a row are stuck,
    # but the blocked repeats still add up.
    texts = ["same", "same"] + [text for index in range(12) for text in ("same", f"new-{index}")]
    llm = ScriptedEchoLLM(texts, answer="I kept repeating one step, so I stopped.")
    loop = TurnLoop(llm_client=llm, registry=_echo_registry(), memory=FakeMemory())
    events = _run_turn(loop, "conv-guard-total")
    done = events[-1]["data"]

    assert done["status"] == "paused"
    assert done["reason_code"] == "repeated_tool_call_blocked"
    assert done["summary"] == "I kept repeating one step, so I stopped."
    blocked = [event for event in events if event["event"] == "tool_end" and "repeated_tool_call_blocked" in event["data"]["output"]]
    assert len(blocked) == TurnLoop.GUARD_BLOCKS_LIMIT


def test_turn_loop_has_no_model_call_limit_for_chats():
    llm = ScriptedEchoLLM([f"step-{index}" for index in range(205)])
    events = _run_turn(TurnLoop(llm_client=llm, registry=_echo_registry(), memory=FakeMemory(), max_iterations=0), "conv-no-limit")

    assert llm.calls == 206
    assert events[-1]["data"]["status"] == "complete"


def test_turn_loop_keeps_a_limit_for_unattended_runs(monkeypatch):
    from app.agent.run_context import reset_current_interactive, set_current_interactive

    monkeypatch.setattr(TurnLoop, "UNATTENDED_MAX_ITERATIONS", 3)
    llm = ScriptedEchoLLM([f"step-{index}" for index in range(10)], answer="I did three steps.")
    loop = TurnLoop(llm_client=llm, registry=_echo_registry(), memory=FakeMemory(), max_iterations=0)
    token = set_current_interactive(False)
    try:
        events = _run_turn(loop, "conv-unattended-limit")
    finally:
        reset_current_interactive(token)
    done = events[-1]["data"]

    assert done["status"] == "paused"
    assert done["reason_code"].startswith("iteration_")
    # Three steps, then the tool-less wrap-up.
    assert llm.calls == 4
    assert done["summary"] == "I did three steps."


def test_turn_loop_browser_tool_timeout_returns_structured_error():
    async def slow_snapshot():
        await asyncio.sleep(0.05)
        return json.dumps({"status": "ok"})

    registry = ToolRegistry(
        [
            {
                "name": "mcp__chrome-devtools__take_snapshot",
                "description": "Snapshot",
                "parameters": {"type": "object", "properties": {}, "required": []},
                "callable": slow_snapshot,
                "domain": "general",
                "execution_mode": "async",
                "affinity_group": "mcp:chrome-devtools",
                "timeout_seconds": 0.01,
            }
        ]
    )
    loop = TurnLoop(llm_client=TimeoutBrowserLLM(), registry=registry, memory=FakeMemory())

    async def collect():
        return [event async for event in loop.run("snapshot", "conv-timeout", system_prompt="system")]

    events = asyncio.run(collect())
    timeout_end = next(event for event in events if event["event"] == "tool_end")
    output = json.loads(timeout_end["data"]["output"])

    assert timeout_end["data"]["status"] == "error"
    assert output["code"] == "tool_timeout"
    assert events[-1]["event"] == "done"


def test_turn_loop_emits_reasoning_content_as_thinking_events():
    registry = ToolRegistry([])
    memory = PersistingFakeMemory()

    class ReasoningLLM:
        async def chat_with_tools(self, messages, tools, system_prompt="", stream_callback=None):  # noqa: ARG002
            assert callable(stream_callback)
            return LLMResponse(
                content="",
                tool_calls=[
                    ToolCallRequest(
                        call_id="final-answer",
                        tool_name="final_answer",
                        arguments={"answer": "All done."},
                    )
                ],
                finish_reason="tool_calls",
                reasoning_content="reasoning delta",
            )

    llm = ReasoningLLM()
    loop_obj = TurnLoop(llm_client=llm, registry=registry, memory=memory)

    async def collect():
        return [e async for e in loop_obj.run("hello", "conv-think", system_prompt="")]

    events = asyncio.run(collect())
    thinking_events = [e for e in events if e["event"] == "thinking"]
    assert thinking_events, "Expected at least one 'thinking' event from reasoning_content"
    assert any(e["data"]["content"] == "reasoning delta" for e in thinking_events)
    assert memory.persisted_turns[-1]["thinking"] == "reasoning delta"


def test_turn_loop_streams_openai_summary_before_answer_tokens():
    class FakeResponses:
        async def create(self, **kwargs):
            assert kwargs["stream"] is True

            async def events():
                yield {"type": "response.reasoning_summary_text.delta", "delta": "Checking context."}
                yield {"type": "response.output_text.delta", "delta": "Here is the answer."}
                yield {"type": "response.completed", "response": {"status": "completed", "output": []}}

            return events()

    class FakeOpenAIClient:
        responses = FakeResponses()

    llm = LLMClient(provider="openai", model_name="gpt-6-luna", api_key="test-key")
    llm._openai_client = FakeOpenAIClient()
    memory = PersistingFakeMemory()
    loop_obj = TurnLoop(llm_client=llm, registry=ToolRegistry([]), memory=memory)

    async def collect():
        return [event async for event in loop_obj.run("hello", "conv-live-summary", system_prompt="")]

    events = asyncio.run(collect())
    thinking_index = next(index for index, event in enumerate(events) if event["event"] == "thinking")
    answer_index = next(index for index, event in enumerate(events) if event["event"] == "token")
    assert thinking_index < answer_index
    assert events[thinking_index]["data"]["content"] == "Checking context."
    assert memory.persisted_turns[-1]["thinking"] == "Checking context."


def test_openai_sees_what_it_already_told_the_user_before_each_tool_call():
    """Without its own words in the history, the model announces the same plan at every step."""
    requests = []

    class FakeResponses:
        async def create(self, **kwargs):
            requests.append(deepcopy(kwargs["input"]))
            step = len(requests)

            async def events():
                said = {"type": "message", "id": f"msg_{step}", "status": "completed", "role": "assistant",
                        "phase": "commentary" if step < 3 else "final_answer",
                        "content": [{"type": "output_text", "text": f"Update {step}", "annotations": []}]}
                call = {"type": "function_call", "id": f"fc_{step}", "status": "completed",
                        "call_id": f"call_{step}", "name": "noop", "arguments": "{}"}
                yield {"type": "response.completed", "response": {
                    "status": "completed", "output": [said, call] if step < 3 else [said]}}

            return events()

    class FakeOpenAIClient:
        responses = FakeResponses()

    async def noop():
        return json.dumps({"status": "ok"})

    llm = LLMClient(provider="openai", model_name="gpt-6-luna", api_key="test-key")
    llm._openai_client = FakeOpenAIClient()
    registry = ToolRegistry([{
        "name": "noop", "description": "noop", "parameters": {"type": "object", "properties": {}}, "callable": noop,
    }])
    loop_obj = TurnLoop(llm_client=llm, registry=registry, memory=PersistingFakeMemory())

    async def collect():
        return [event async for event in loop_obj.run("make slides", "conv-own-words", system_prompt="")]

    asyncio.run(collect())
    assert len(requests) == 3
    replayed = [item for item in requests[2] if item.get("role") == "assistant" or item.get("type") in {"function_call", "function_call_output"}]
    assert [item.get("type") for item in replayed] == ["message", "function_call", "function_call_output"] * 2
    assert [item["content"][0]["text"] for item in replayed if item["type"] == "message"] == ["Update 1", "Update 2"]
    assert all(item["phase"] == "commentary" for item in replayed if item["type"] == "message")


def test_turn_loop_heartbeat_emitted_on_idle():
    """Heartbeat pump fires when the react loop is idle for >= HEARTBEAT_INTERVAL_S."""
    from app.agent.turn_loop import HEARTBEAT_INTERVAL_S

    registry = ToolRegistry([])
    memory = FakeMemory()

    class SleepyLLM:
        """Sleeps slightly longer than HEARTBEAT_INTERVAL_S before responding."""

        async def chat_with_tools(self, messages, tools, system_prompt="", stream_callback=None):  # noqa: ARG002
            await asyncio.sleep(HEARTBEAT_INTERVAL_S + 0.2)
            return LLMResponse(content="Done.", tool_calls=[], finish_reason="stop")

    loop_obj = TurnLoop(llm_client=SleepyLLM(), registry=registry, memory=memory)

    async def collect():
        return [e async for e in loop_obj.run("hi", "conv-hb", system_prompt="")]

    events = asyncio.run(collect())
    hb_events = [e for e in events if e["event"] == "heartbeat"]
    assert hb_events, "Expected at least one heartbeat during slow LLM call"
    assert all("t" in e["data"] for e in hb_events)


def test_turn_loop_llm_timeout_emits_error_and_done():
    """When LLM exceeds max_llm_call_seconds, error + done events are emitted."""
    registry = ToolRegistry([])
    memory = FakeMemory()
    loop_obj = TurnLoop(
        llm_client=SlowLLM(),
        registry=registry,
        memory=memory,
        max_llm_call_seconds=0.1,
    )

    async def collect():
        return [e async for e in loop_obj.run("hi", "conv-llm-to", system_prompt="")]

    events = asyncio.run(collect())
    event_names = [e["event"] for e in events]
    assert "error" in event_names
    error_evt = next(e for e in events if e["event"] == "error")
    assert error_evt["data"]["code"] == "llm_timeout"
    assert "done" in event_names


def test_turn_loop_turn_timeout_emits_error_and_done():
    """When total turn exceeds max_turn_seconds, error + done events are emitted."""
    registry = ToolRegistry([])
    memory = PersistingFakeMemory()
    observability = FakeObservability()
    loop_obj = TurnLoop(
        llm_client=SlowLLM(),
        registry=registry,
        memory=memory,
        max_turn_seconds=0.1,
        max_llm_call_seconds=999,
        observability=observability,
    )

    async def collect():
        return [e async for e in loop_obj.run("hi", "conv-turn-to", system_prompt="")]

    events = asyncio.run(collect())
    event_names = [e["event"] for e in events]
    assert "error" in event_names
    error_evt = next(e for e in events if e["event"] == "error")
    assert error_evt["data"]["code"] == "turn_timeout"
    assert "done" in event_names
    done = [event["data"] for event in events if event["event"] == "done"]
    assert len(done) == 1
    assert done[0]["reason_code"] == "turn_timeout"
    assert done[0]["status"] == "paused"
    assert len(memory.persisted_turns) == 1
    assert memory.persisted_turns[0]["assistant_message"] == done[0]["summary"]
    finished = [event for event in observability.events if event["method"] == "finish_run"]
    assert len(finished) == 1
    assert finished[0]["failure_reason"] == "turn_timeout"
    assert finished[0]["final_output"] == done[0]["summary"]
    states = [event["data"]["state"] for event in events if event["event"] == "run_state"]
    assert states[-2:] == ["finalizing", "failed"]


def test_repeated_stop_drains_tools_and_finishes_the_turn_once():
    async def scenario():
        started = asyncio.Event()
        stopping = asyncio.Event()
        release = asyncio.Event()

        async def slow_tool(text):
            started.set()
            try:
                await asyncio.Future()
            finally:
                stopping.set()
                await release.wait()

        memory = PersistingFakeMemory()
        observability = FakeObservability()
        loop = TurnLoop(
            llm_client=SlowToolCallLLM(), memory=memory, observability=observability,
            registry=ToolRegistry([{
                "name": "slow_tool", "callable": slow_tool, "execution_mode": "async",
                "parameters": {"type": "object", "properties": {"text": {"type": "string"}}},
            }]),
        )
        events = []

        async def consume():
            async for event in loop.run("work", "repeated-stop", system_prompt=""):
                events.append(event)

        task = asyncio.create_task(consume())
        try:
            await asyncio.wait_for(started.wait(), timeout=2)
            task.cancel()
            await asyncio.wait_for(stopping.wait(), timeout=2)
            task.cancel()
            await asyncio.sleep(0)
            assert not task.done()
            assert not memory.persisted_turns
            release.set()
            with pytest.raises(asyncio.CancelledError):
                await task
        finally:
            release.set()
            await asyncio.gather(task, return_exceptions=True)
            loop.shutdown()
        assert len(memory.persisted_turns) == 1
        assert memory.persisted_turns[0]["tool_calls"][0]["status"] == "cancelled"
        finished = [event for event in observability.events if event["method"] == "finish_run"]
        assert len(finished) == 1
        assert finished[0]["failure_reason"] == "cancelled"

    asyncio.run(scenario())


@pytest.mark.parametrize("failure", ["persistence", "observability"])
def test_finalization_reports_its_outcome_once_when_a_sink_fails(failure):
    class Memory(PersistingFakeMemory):
        async def persist_turn(self, *args, **kwargs):
            if failure == "persistence":
                raise RuntimeError("disk unavailable")
            return await super().persist_turn(*args, **kwargs)

    class Observability(FakeObservability):
        def finish_run(self, **kwargs):
            super().finish_run(**kwargs)
            if failure == "observability":
                raise RuntimeError("recorder unavailable")

    memory = Memory()
    observability = Observability()
    loop = TurnLoop(llm_client=FakeLLM(), registry=ToolRegistry([]), memory=memory, observability=observability)

    async def collect():
        return [event async for event in loop.run("hello", "sink-failure", system_prompt="")]

    try:
        events = asyncio.run(collect())
    finally:
        loop.shutdown()
    done = [event["data"] for event in events if event["event"] == "done"]
    assert len(done) == 1
    assert len([event for event in observability.events if event["method"] == "finish_run"]) == 1
    if failure == "persistence":
        assert done[0]["reason_code"] == "persistence_failed"
        assert done[0]["status"] == "error"
        assert not memory.persisted_turns
    else:
        assert done[0]["status"] == "complete"
        assert len(memory.persisted_turns) == 1


def test_turn_loop_resets_budget_between_runs():
    registry = ToolRegistry([])
    memory = FakeMemory()
    shared_budget = IterationBudget(max_iterations=1)
    loop_obj = TurnLoop(
        llm_client=SingleShotLLM(),
        registry=registry,
        memory=memory,
        budget=shared_budget,
        max_iterations=1,
    )

    async def collect(conv_id: str):
        return [e async for e in loop_obj.run("hello", conv_id, system_prompt="")]

    first = asyncio.run(collect("conv-budget-1"))
    second = asyncio.run(collect("conv-budget-2"))

    assert first[-1]["data"]["summary"] == "Done."
    assert second[-1]["data"]["summary"] == "Done."


def test_turn_loop_emits_iteration_budget_error_and_done():
    registry = ToolRegistry([])
    memory = FakeMemory()
    exhausted_budget = IterationBudget(max_iterations=0)
    loop_obj = TurnLoop(
        llm_client=SingleShotLLM(),
        registry=registry,
        memory=memory,
        budget=exhausted_budget,
        max_iterations=1,
    )

    async def collect():
        return [e async for e in loop_obj.run("hello", "conv-budget-error", system_prompt="")]

    events = asyncio.run(collect())
    event_names = [e["event"] for e in events]

    assert "error" in event_names
    error_evt = next(e for e in events if e["event"] == "error")
    assert error_evt["data"]["code"] == "iteration_budget_exhausted"
    assert events[-1]["event"] == "done"
    assert events[-1]["data"]["summary"] == "Iteration budget exhausted."


def test_turn_loop_recomputes_system_prompt_after_registry_refresh():
    llm = PromptRecordingLLM()

    def refresh_tools():
        registry.register(
            {
                "name": "new_reflected_tool",
                "description": "New reflected tool",
                "parameters": {"type": "object", "properties": {}},
                "callable": lambda: "ok",
                "domain": "general",
                "execution_mode": "sync_stateless",
                "affinity_group": None,
            }
        )
        return "refreshed"

    registry = ToolRegistry(
        [
            {
                "name": "refresh_tools",
                "description": "Refresh tools",
                "parameters": {"type": "object", "properties": {}},
                "callable": refresh_tools,
                "domain": "general",
                "execution_mode": "sync_stateless",
                "affinity_group": None,
            }
        ]
    )
    memory = FakeMemory()
    loop_obj = TurnLoop(llm_client=llm, registry=registry, memory=memory)

    async def collect():
        return [e async for e in loop_obj.run("refresh", "conv-refresh", system_prompt=lambda: f"rev:{registry.revision}")]

    asyncio.run(collect())

    assert len(llm.prompts) == 2
    assert llm.prompts[0].startswith("rev:1")
    assert llm.prompts[1].startswith("rev:2")
    assert "## Completion Protocol" in llm.prompts[0]


def test_browser_helpers_cover_devtools_tools():
    from app.agent import tool_observations as tl

    devtools = "mcp__chrome-devtools__"
    for name in ("click", "fill", "fill_form", "type_text", "press_key", "hover", "drag",
                 "navigate_page", "new_page", "handle_dialog", "upload_file"):
        assert tl.is_browser_repeat_guarded(devtools + name, {}) is True
        assert tl.is_browser_observation_action(devtools + name, {}) is False
    for name in ("take_snapshot", "take_screenshot", "list_pages", "wait_for"):
        assert tl.is_browser_observation_action(devtools + name, {}) is True
        assert tl.is_browser_repeat_guarded(devtools + name, {}) is False
    assert tl.is_browser_repeat_guarded("mcp__notes__click", {}) is False

    describe = TurnLoop._describe_tool_step
    assert describe(devtools + "take_snapshot", {}) == "Inspect the current browser page"
    assert describe(devtools + "click", {"uid": "1_2"}) == "Click the identified browser element"
    assert describe(devtools + "fill", {"uid": "1_2"}) == "Fill the identified browser field"
    assert describe(devtools + "list_pages", {}) == "Inspect open browser tabs"
    assert describe(devtools + "navigate_page", {"type": "back"}) == "Go back in the browser page"
    assert describe(devtools + "navigate_page", {"url": "https://example.com"}) == "Open the requested browser page"
    # The read-only HTTP fetcher is neither guarded nor an observation reset.
    assert describe("browser_fetch", {"url": "https://example.com"}) == "Fetch the requested web page"
    assert tl.is_browser_repeat_guarded("browser_fetch", {}) is False
    assert tl.is_browser_observation_action("browser_fetch", {}) is False

    recovery = tl.build_repeat_recovery_prompt(
        reason_code="stalled_repeat_detected", tool_name=devtools + "click", arguments={"uid": "1_2"},
    )
    assert "`mcp__chrome-devtools__take_snapshot`" in recovery
    assert "`mcp__chrome-devtools__list_pages`" in recovery
    assert "browser_session" not in recovery

    output = json.dumps({"ok": True, "status": "ok", "content": [{"type": "text", "text": "Successfully clicked\nmore"}]})
    assert tl.compact_tool_observation(devtools + "click", output) == "Successfully clicked"
    changed = json.dumps({"ok": True, "status": "ok", "content": [{"type": "text", "text": "Navigated to /next"}]})
    assert tl.browser_repeat_key(devtools + "click", {"uid": "1_2"}, output) != tl.browser_repeat_key(
        devtools + "click", {"uid": "1_2"}, changed,
    )


def test_turn_loop_recovers_from_repeated_devtools_click_with_unchanged_page():
    click_output = json.dumps(
        {"ok": True, "status": "ok", "server": "chrome-devtools", "tool": "click",
         "content": [{"type": "text", "text": "Successfully clicked on the element"}]}
    )
    tool_name = "mcp__chrome-devtools__click"
    registry = ToolRegistry(
        [
            {
                "name": tool_name,
                "description": "Click",
                "parameters": {"type": "object", "properties": {"uid": {"type": "string"}}, "required": ["uid"]},
                "callable": lambda uid: click_output,
                "domain": "general",
                "execution_mode": "sync_stateless",
                "affinity_group": "mcp:chrome-devtools",
                "metadata": {"mutates_state": True, "risk_level": "medium", "repeat_safe": True},
            }
        ]
    )
    llm = RepeatBrowserLLM(tool_name=tool_name, arguments={"uid": "1_2"})
    loop = TurnLoop(llm_client=llm, registry=registry, memory=FakeMemory())

    async def collect():
        return [event async for event in loop.run("repeat click", "conv-devtools-click", system_prompt="system")]

    events = asyncio.run(collect())
    tool_end_outputs = [json.loads(event["data"]["output"]) for event in events if event["event"] == "tool_end"]

    assert llm.calls == 3
    assert tool_end_outputs[-1]["code"] == "stalled_repeat_detected"
    assert events[-1]["event"] == "done"
    assert "recovered after inspection" in events[-1]["data"]["summary"].lower()


def test_turn_uses_workspace_memory_and_schedules_learning(tmp_path):
    from app.agent.conversation_workspace import reset_workspace_dir, set_workspace_dir

    workspace = str(tmp_path / "billing")
    seen = {}

    class MemoryAwareFake(PersistingFakeMemory):
        def build_long_term_memory_context(self, query, *, conversation_id="", workspace=""):
            seen["context"] = (query, conversation_id, workspace)
            return "## Memory\n- Use pnpm, never npm, in this repo."

        def schedule_memory_learning(self, *, user_message, workspace=""):
            seen["learning"] = (user_message, workspace)

    class PromptLLM:
        async def chat_with_tools(self, messages, tools, **kwargs):
            seen["system_prompt"] = kwargs.get("system_prompt", "")
            return final_answer_response("Done")

    loop = TurnLoop(llm_client=PromptLLM(), registry=ToolRegistry([]), memory=MemoryAwareFake(), observability=FakeObservability())

    async def collect():
        token = set_workspace_dir(workspace)
        try:
            return [event async for event in loop.run("From now on use pnpm here", "memory-wiring", system_prompt="base")]
        finally:
            reset_workspace_dir(token)

    try:
        events = asyncio.run(collect())
    finally:
        loop.shutdown()

    assert events[-1]["data"]["summary"] == "Done"
    assert seen["context"] == ("From now on use pnpm here", "memory-wiring", workspace)
    assert "Use pnpm, never npm, in this repo." in seen["system_prompt"]
    assert seen["learning"] == ("From now on use pnpm here", workspace)


def test_memory_learning_includes_steering_sent_mid_turn():
    inbox = SteeringInbox("conv-steer-memory", "session-a")
    learned = []

    class LearningFake(FakeMemory):
        def schedule_memory_learning(self, *, user_message, workspace=""):
            learned.append(user_message)

    class SteeredLLM:
        calls = 0

        async def chat_with_tools(self, messages, tools, **kwargs):
            self.calls += 1
            if self.calls == 1:
                inbox.enqueue(SteeringMessage("steer-1", "From now on use pnpm here"))
                return LLMResponse(content="", tool_calls=[ToolCallRequest(
                    call_id="stale-call", tool_name="echo_tool", arguments={"text": "stale"},
                )], finish_reason="tool_calls")
            return final_answer_response("Done")

    registry = ToolRegistry([{
        "name": "echo_tool", "description": "Echo", "parameters": {"type": "object", "properties": {"text": {"type": "string"}}},
        "callable": lambda text: text, "domain": "general", "execution_mode": "sync_stateless", "affinity_group": None,
    }])
    loop = TurnLoop(llm_client=SteeredLLM(), registry=registry, memory=LearningFake(), observability=FakeObservability())

    async def collect():
        return [event async for event in loop.run("Install the deps", inbox.conversation_id, system_prompt="", steering=inbox)]

    try:
        asyncio.run(collect())
    finally:
        loop.shutdown()

    assert learned == ["Install the deps\n\nFrom now on use pnpm here"]

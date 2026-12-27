"""Consecutive tool rounds must extend one unchanged prompt so OpenAI can reuse its cache."""

import asyncio
import json
from copy import deepcopy
from types import SimpleNamespace

import pytest

from app.agent.harness import context_budget
from app.agent.harness.model_request import ModelRequest, ModelRequestRunner
from app.agent.harness.task_tools import TASK_PROTOCOL
from app.agent.llm_client import LLMClient, LLMResponse, ToolCallRequest
from app.agent.llm_provider_requests import openai_responses_kwargs
from app.agent.memory_manager import MemoryManager
from app.agent.steering import SteeringInbox, SteeringMessage
from app.agent.tests.test_turn_loop import FakeObservability
from app.agent.tool_registry import ToolRegistry
from app.agent.turn_loop import TurnLoop

PLAN = {"steps": [{"id": "look", "description": "Look at the notes", "criteria": "Notes were read", "kind": "general"}]}
STATE = "Task progress (recorded state"
STEERING = "## Mid-Turn Interruption State"


def _cacheable_prefix(request: dict) -> list[str]:
    """What OpenAI saves for the next request: everything up to its implicit breakpoint.

    From GPT-5.6 that is the end of the latest user message or tool result. A
    later developer message is not a breakpoint, so it is never saved.
    https://developers.openai.com/api/docs/guides/prompt-caching
    """
    items = request["input"]
    end = max(index for index, item in enumerate(items)
              if item.get("role") == "user" or item.get("type") == "function_call_output")
    parts = [request["model"], request["reasoning"], request["tools"], request["instructions"], *items[:end + 1]]
    return [json.dumps(part, ensure_ascii=False) for part in parts]


def _run_openai_turn(monkeypatch, provider, calls, *, conversation_id, steer_after=None):
    """Run a real turn against a fake OpenAI transport and return its requests."""
    requests = []
    inbox = SteeringInbox(conversation_id, "session-a")

    class FakeResponses:
        async def create(self, **kwargs):
            requests.append(deepcopy(kwargs))
            step = len(requests)
            if step <= len(calls):
                name, arguments = calls[step - 1]
                output = {"type": "function_call", "id": f"fc_{step}", "status": "completed",
                          "call_id": f"call_{step}", "name": name, "arguments": json.dumps(arguments)}
            else:
                output = {"type": "message", "id": f"msg_{step}", "status": "completed", "role": "assistant",
                          "content": [{"type": "output_text", "text": "Finished.", "annotations": []}]}

            async def events():
                yield {"type": "response.completed", "response": {"status": "completed", "output": [output]}}

            return events()

    def inspect(topic):
        if topic == steer_after:
            inbox.enqueue(SteeringMessage("steer-1", "Also check the totals"))
        return json.dumps({"status": "ok", "topic": topic})

    llm = LLMClient(provider=provider, model_name="gpt-6.1-sol", api_key="test-key")
    llm._openai_client = SimpleNamespace(responses=FakeResponses())
    if provider == "codex":
        from app.agent.chatgpt_account import chatgpt_account

        llm._chatgpt_token = "token"
        monkeypatch.setattr(chatgpt_account, "access_token", lambda **_: "token")
    memory = MemoryManager(llm)
    loop = TurnLoop(llm_client=llm, memory=memory, observability=FakeObservability(), registry=ToolRegistry([{
        "name": "inspect", "description": "Inspect a topic", "callable": inspect,
        "parameters": {"type": "object", "properties": {"topic": {"type": "string"}}, "required": ["topic"]},
        "metadata": {"observation": True},
    }]))

    async def collect():
        return [event async for event in loop.run(
            "Read my notes", conversation_id, system_prompt="AGENT BASE", steering=inbox,
        )]

    try:
        events = asyncio.run(collect())
    finally:
        loop.shutdown()
    assert events[-1]["event"] == "done"
    return requests, memory


@pytest.mark.parametrize("provider", ["openai", "codex"])
def test_every_tool_round_extends_the_previous_cached_prefix(monkeypatch, provider):
    requests, memory = _run_openai_turn(
        monkeypatch, provider,
        [("inspect", {"topic": "a"}), ("task_plan", PLAN), ("inspect", {"topic": "b"}), ("inspect", {"topic": "c"})],
        conversation_id=f"cache-prefix-{provider}", steer_after="b",
    )
    assert len(requests) >= 5
    for earlier, later in zip(requests, requests[1:]):
        saved = _cacheable_prefix(earlier)
        assert _cacheable_prefix(later)[:len(saved)] == saved

    # The model still sees the current state, once, with a developer's authority.
    states = [request["input"][-1] for request in requests]
    assert all(state["role"] == "developer" and STATE in state["content"] for state in states)
    assert all(json.dumps(request).count(STATE) == 1 for request in requests)
    assert "Look at the notes" not in states[1]["content"] and "Look at the notes" in states[2]["content"]
    assert STEERING not in states[2]["content"] and STEERING in states[3]["content"]
    assert "Read my notes" in states[3]["content"]
    assert all(TASK_PROTOCOL.strip() in request["instructions"] for request in requests)
    # It belongs to one request and never becomes something the user said.
    assert STATE not in json.dumps(memory.build_llm_messages(f"cache-prefix-{provider}"), ensure_ascii=False)


def _capture_request(monkeypatch, client, *, turn_state, messages=None, budget=None):
    """Send one request and return what each layer received."""
    sent = {}

    async def chat_with_tools(messages, tools, system_prompt="", **kwargs):
        sent.update(messages=messages, system_prompt=system_prompt)
        return LLMResponse(content="ok", finish_reason="stop")

    monkeypatch.setattr(client, "chat_with_tools", chat_with_tools)
    if budget is not None:
        monkeypatch.setattr(context_budget, "input_budget", lambda _client: budget)
    runner = ModelRequestRunner(
        client, timeout_seconds=5, emit=lambda _event: None, on_request=lambda: None,
        observer=SimpleNamespace(event=lambda *a, **k: None, error=lambda *a, **k: None),
    )
    messages = messages or [{"role": "user", "content": "Go"}]
    result = asyncio.run(runner.request(ModelRequest(
        messages=messages, tools=[], system_prompt="STABLE", turn_state=turn_state,
        latest_round_start=len(messages) - 1, revision=0,
    )))
    return sent, result


@pytest.mark.parametrize("provider,model", [("gemini", "gemini-4-neon"), ("local", "qwen")])
def test_other_providers_read_the_state_in_their_system_prompt(monkeypatch, provider, model):
    """Gemini and Chat Completions servers have no developer message to append."""
    client = LLMClient(provider=provider, model_name=model, api_key="k", base_url="http://127.0.0.1:11434/v1")
    sent, _ = _capture_request(monkeypatch, client, turn_state="CURRENT STATE")
    assert sent["system_prompt"] == "STABLE\n\nCURRENT STATE"
    assert sent["messages"] == [{"role": "user", "content": "Go"}]


@pytest.mark.parametrize("provider,model", [("openai", "gpt-6.1-sol"), ("codex", "gpt-6.1-sol"), ("gemini", "gemini-4-neon")])
def test_a_request_without_state_adds_nothing(monkeypatch, provider, model):
    client = LLMClient(provider=provider, model_name=model, api_key="k")
    sent, _ = _capture_request(monkeypatch, client, turn_state="")
    assert sent == {"messages": [{"role": "user", "content": "Go"}], "system_prompt": "STABLE"}


def test_state_counts_in_the_budget_but_is_never_summarized_or_kept(monkeypatch):
    client = LLMClient(provider="openai", model_name="gpt-6.1-sol", api_key="k")
    summarized = []

    async def chat(messages, system_prompt=""):
        summarized.append(messages[0]["content"])
        return "Short summary."

    monkeypatch.setattr(client, "chat", chat)
    messages = [
        {"role": "user", "content": "Go"},
        {"role": "assistant", "content": "earlier work " * 400},
        {"role": "user", "content": "Continue"},
    ]
    state = "OUTCOME-STATE " * 150
    sent, result = _capture_request(monkeypatch, client, turn_state="", messages=messages, budget=1_200)
    assert sent["messages"] == messages and not summarized
    sent, result = _capture_request(monkeypatch, client, turn_state=state, messages=messages, budget=1_200)
    assert summarized and not any("OUTCOME-STATE" in text for text in summarized)
    assert sent["messages"][-1] == {"role": "developer", "content": state}
    assert "OUTCOME-STATE" not in json.dumps(result.messages)


def test_gpt_6_2_caches_the_fixed_prompt_and_never_edits_its_history():
    """From GPT-6.2 instructions follow the input uncached, and edited history loses its reasoning."""
    def request(model, messages, **options):
        return openai_responses_kwargs(
            model_name=model, messages=messages, tools=[], system_prompt="STABLE", reasoning_effort="low",
            include_images=False, **options,
        )

    first = [{"role": "user", "content": "Go"}]
    then = [*first, {"type": "reasoning", "id": "r1", "summary": []},
            {"type": "function_call", "call_id": "c1", "name": "noop", "arguments": "{}"},
            {"type": "function_call_output", "call_id": "c1", "output": "ok"}]
    one = request("gpt-6.2-sol", [*first, {"role": "developer", "content": "STATE 1"}])
    two = request("gpt-6.2-sol", [*then, {"role": "developer", "content": "STATE 2"}])
    assert one["input"][0] == {"role": "developer", "content": "STABLE"}
    assert two["input"][:len(one["input"])] == one["input"]
    assert (one["instructions"], two["instructions"]) == ("STATE 1", "STATE 2")
    assert "instructions" not in request("gpt-6.2-sol", first)
    # The ChatGPT account route keeps its instructions.
    account = request("gpt-6.2-sol", [*first, {"role": "developer", "content": "STATE 1"}], prompt_in_input=False)
    assert account["instructions"] == "STABLE\n\nSTATE 1" and len(account["input"]) == 1
    for model in ("gpt-6.1-sol", "gpt-6-luna", "gpt-6.1-terra"):
        earlier = request(model, [*first, {"role": "developer", "content": "STATE 1"}])
        assert earlier["instructions"] == "STABLE" and earlier["input"][-1]["content"] == "STATE 1"

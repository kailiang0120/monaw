"""Chrome restrictions produce an honest, visible and persisted turn ending."""

import asyncio
import json

import pytest

from app.agent.database import get_db
from app.agent.harness.browser_block import chrome_blocked_outcome
from app.agent.harness.tool_runner import ToolBatchRunner
from app.agent.llm_client import LLMResponse, ToolCallRequest
from app.agent.playbooks import PlaybookStore
from app.agent.tests.test_turn_loop import FakeObservability, PersistingFakeMemory
from app.agent.tool_registry import ToolRegistry
from app.agent.turn_loop import TurnLoop


PREFIX = "mcp__chrome-devtools__"
BLOCK = {"status": "blocked", "reason_code": "browser_extension_page_inaccessible"}
MCP_BLOCK = {"is_error": True, "content": [{"type": "text", "text":
    "Chrome blocked automation because the target belongs to a different extension."}]}


@pytest.mark.parametrize("payload", [
    BLOCK, MCP_BLOCK,
    {"status": "blocked", "reason_code": "browser_target_inaccessible"},
    {"status": "blocked", "reason_code": "browser_debugger_conflict"},
    {"ok": False, "error": {"details": {"raw_error":
        "Cannot access a chrome-extension:// URL of different extension private-page-data"}}},
])
def test_chrome_block_has_a_safe_ending_with_next_steps(payload):
    ending = chrome_blocked_outcome(PREFIX + "take_snapshot", json.dumps(payload))
    assert ending is not None and ending.status == "paused"
    assert "Chrome blocked" in ending.summary
    assert "paused the task" in ending.summary
    assert "won't retry" in ending.summary
    assert "Review the page" in ending.summary
    assert "manually" in ending.summary
    assert "private-page-data" not in ending.summary


@pytest.mark.parametrize(("name", "payload"), [
    (PREFIX + "take_snapshot", {"status": "ok", "content": MCP_BLOCK["content"]}),
    (PREFIX + "take_snapshot", {"status": "error", "reason_code": "locator_not_found"}),
    (PREFIX + "take_snapshot", {"status": "error", "error": "The website rejected the form."}),
    (PREFIX + "take_snapshot", {"is_error": True, "content": 123}),
    ("file_reader", BLOCK),
])
def test_successful_page_text_and_unrelated_errors_do_not_trigger_chrome_pause(name, payload):
    assert chrome_blocked_outcome(name, json.dumps(payload)) is None


class BrowserClient:
    def __init__(self):
        self.calls = 0

    async def chat_with_tools(self, *_args, **_kwargs):
        self.calls += 1
        assert self.calls == 1, "The Chrome ending must not depend on another model request"
        return LLMResponse(content="", tool_calls=[
            ToolCallRequest("inspect", PREFIX + "take_snapshot", {}),
            ToolCallRequest("submit", "later_action", {}),
        ], finish_reason="tool_calls")


def registry_for_block(payload, invoked):
    async def blocked(**_kwargs):
        invoked.append("blocked")
        return json.dumps(payload)

    async def later_action():
        invoked.append("later")
        return '{"status":"ok"}'

    return ToolRegistry([
        {"name": PREFIX + action, "callable": blocked, "execution_mode": "async",
         "parameters": {"type": "object", "properties": {}},
         "metadata": {"parallel_safe": False}}
        for action in ("take_snapshot", "new_page")
    ] + [{"name": "later_action", "callable": later_action, "execution_mode": "async",
          "parameters": {"type": "object", "properties": {}},
          "metadata": {"parallel_safe": False}}])


def collect_turn(client, payload, *, playbook_id=None):
    invoked = []
    memory = PersistingFakeMemory()
    loop = TurnLoop(llm_client=client, registry=registry_for_block(payload, invoked),
                    memory=memory, observability=FakeObservability())

    async def collect():
        return [event async for event in loop.run(
            "Inspect the browser and save the form", "chrome-ending-test",
            system_prompt="", playbook_id=playbook_id,
        )]

    try:
        events = asyncio.run(collect())
    finally:
        loop.shutdown()
    return events, memory, invoked


@pytest.mark.parametrize("payload", [BLOCK, MCP_BLOCK])
def test_chat_chrome_block_emits_and_persists_ending_without_retry_or_later_action(payload):
    client = BrowserClient()
    events, memory, invoked = collect_turn(client, payload)
    done = events[-1]["data"]
    assert events[-1]["event"] == "done"
    assert client.calls == 1 and invoked == ["blocked"]
    assert done["status"] == "paused"
    assert done["reason_code"] == "browser_extension_page_inaccessible"
    assert done["summary"].startswith("Chrome blocked")
    assert "Earlier steps may already have changed the page" in done["summary"]
    assert done["summary"] in "".join(e["data"]["content"] for e in events if e["event"] == "token")
    assert memory.persisted_turns[-1]["assistant_message"] == done["summary"]
    assert memory.persisted_turns[-1]["status"] == "paused"


def test_playbook_chrome_block_has_the_same_ending_without_a_model_call():
    book = PlaybookStore(get_db()).save({
        "name": "Chrome blocked recipe", "trigger_intent": "run this recipe",
        "parameters_schema": {"type": "object", "properties": {}},
        "steps": [
            {"tool": PREFIX + "new_page", "args_template": {"url": "https://example.test/", "phantom": True}},
            {"tool": "later_action", "args_template": {}},
        ],
    })
    client = BrowserClient()
    events, memory, invoked = collect_turn(client, BLOCK, playbook_id=book["id"])
    done = events[-1]["data"]
    assert invoked == ["blocked"] and client.calls == 0
    assert done["status"] == "paused" and done["summary"].startswith("Chrome blocked")
    assert done["reason_code"] == "browser_extension_page_inaccessible"
    assert done["summary"] in "".join(e["data"]["content"] for e in events if e["event"] == "token")
    assert memory.persisted_turns[-1]["assistant_message"] == done["summary"]
    replay = get_db().fetchone("SELECT status,error FROM playbook_runs WHERE playbook_id=?", (book["id"],))
    assert replay["status"] == "error" and replay["error"] == done["summary"]


def test_uncertain_effect_keeps_review_requirement_and_explains_the_chrome_block(monkeypatch):
    original = ToolBatchRunner._process_tool_result

    async def require_review(self, *args, **kwargs):
        await original(self, *args, **kwargs)
        self.lifecycle.request_review("external_effect_unknown")

    monkeypatch.setattr(ToolBatchRunner, "_process_tool_result", require_review)
    events, memory, invoked = collect_turn(BrowserClient(), MCP_BLOCK)
    done = events[-1]["data"]
    assert invoked == ["blocked"] and done["status"] == "error"
    assert done["reason_code"] == "external_effect_unknown"
    assert done["summary"].startswith("Chrome blocked")
    assert "whether the last action completed" in done["summary"]
    assert "needs review" in done["summary"]
    assert "tell me to continue" not in done["summary"]
    assert memory.persisted_turns[-1]["assistant_message"] == done["summary"]

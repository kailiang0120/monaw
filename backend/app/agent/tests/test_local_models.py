"""Local model servers through real HTTP: discovery, streaming, tools, limits and failures."""

import asyncio
import json
import socket
import threading
import time

import httpx
import pytest
import uvicorn
from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.agent import local_models, memory_manager, settings_store
from app.agent.api_key_providers import resolve_key_provider
from app.agent.chat_completions import ReasoningSplitter, split_orphan_reasoning
from app.agent.database import Database
from app.agent.context_usage import count_text_tokens, estimate_tool_schema_tokens
from app.agent.harness.context_budget import input_budget
from app.agent.harness.essential_tools import EssentialToolRegistry
from app.agent.harness.run_outcome import with_notice
from app.agent.harness.tool_modes import measure_modes, turn_tool_mode
from app.agent.harness.tool_protocol import ToolCallResult
from app.agent.llm_client import LLMClient, ResponseInterruptedError
from app.agent.llm_constants import normalize_chat_model
from app.agent.llm_provider_requests import normalise_messages_for_chat_completions
from app.agent.local_models import LocalModelError, discover, inspect_model, normalize_base_url
from app.agent.memory_manager import MemoryManager
from app.agent.model_catalog import model_options_payload
from app.agent.model_usage import ModelUsageBudget, current_model_budget, estimate_request_tokens
from app.agent.runtime import AgentRuntime
from app.agent.settings_store import AgentSettings, LLMSettings, LocalModelOptions, LocalServiceSettings
from app.agent.tests.local_model_server import (
    USAGE, LocalServerFixture, answer, delta, finish, text, tool_delta,
)
from app.agent.tests.test_filesystem_tools import _settings_for_root, policy_env  # noqa: F401
from app.agent.tests.test_turn_loop import FakeObservability, PersistingFakeMemory
from app.agent.tool_registry import ToolRegistry
from app.agent.turn_loop import TurnLoop
from app.api.routes import conversations, settings as settings_routes
from app.config import settings as base_settings
from app.integrations.telegram.agent_bridge import TelegramAgentBridge
from app.integrations.telegram.session import TelegramSessionStore
from app.main import app

MODEL = "qwen3:8b"
TOOL = {"name": "inspect", "description": "Inspect", "parameters": {
    "type": "object", "properties": {"query": {"type": "string"}}, "required": ["query"],
}}


@pytest.fixture(autouse=True)
def forget_servers(monkeypatch):
    monkeypatch.setattr(local_models, "_known_profiles", {})
    monkeypatch.setattr(local_models, "_known_servers", {})
    monkeypatch.setattr(local_models, "_mode_context_tokens", {})


@pytest.fixture
def make_server():
    servers = []

    def make(kind="ollama", **kwargs):
        servers.append(LocalServerFixture(kind, **kwargs))
        return servers[-1]

    yield make
    for server in servers:
        server.close()


def closed_port_url() -> str:
    with socket.socket() as probe:
        probe.bind(("127.0.0.1", 0))
        return f"http://127.0.0.1:{probe.getsockname()[1]}/v1"


def local_client(server, *, model=MODEL, api_key="", **options) -> LLMClient:
    return LLMClient("local", model, api_key, base_url=server.base_url, local_options=LocalModelOptions(**options))


def service(server, id="a", **fields) -> LocalServiceSettings:
    base_url = server if isinstance(server, str) else server.base_url
    return LocalServiceSettings(**{"id": id, "name": f"Server {id}", "base_url": base_url, "models": [MODEL], **fields})


def catalog(llm) -> dict:
    return {item["id"]: item for item in model_options_payload(llm=llm)["providers"]}


def run_chat(client, messages=None, tools=(), system_prompt="sys", *, stream=True):
    """Return the response with the answer and reasoning text a user would have seen."""
    shown, thoughts = [], []

    async def scenario():
        async def on_text(value):
            shown.append(value)

        async def on_reasoning(value):
            thoughts.append(value)
        return await client.chat_with_tools(
            messages or [{"role": "user", "content": "Hi"}], list(tools), system_prompt,
            stream_callback=on_text if stream else None, reasoning_callback=on_reasoning if stream else None,
        )
    return asyncio.run(scenario()), "".join(shown), "".join(thoughts)


# Address -------------------------------------------------------------------


@pytest.mark.parametrize(("value", "expected"), [
    ("", "http://127.0.0.1:11434/v1"),
    ("localhost:1234", "http://localhost:1234/v1"),
    ("http://127.0.0.1:8080/v1/chat/completions", "http://127.0.0.1:8080/v1"),
    ("0.0.0.0:11434", "http://127.0.0.1:11434/v1"),
    ("http://[::1]:8080/", "http://[::1]:8080/v1"),
    ("https://models.example/team/v1/", "https://models.example/team/v1"),
])
def test_server_address_accepts_what_users_paste(value, expected):
    assert normalize_base_url(value) == expected


@pytest.mark.parametrize("value", ["ftp://host", "http://user:pw@host", "http://host/v1?key=x", "http://host:99999", "http://a b"])
def test_server_address_rejects_credentials_and_other_schemes(value):
    with pytest.raises(ValueError):
        normalize_base_url(value)


@pytest.mark.parametrize(("url", "host"), [
    ("http://127.0.0.1:11434/v1", ""), ("http://localhost:1/v1", ""), ("http://[::1]:1/v1", ""),
    ("http://192.168.1.5:11434/v1", "192.168.1.5"),
    ("https://localhost.example.com/v1", "localhost.example.com"),
])
def test_any_address_but_this_computer_names_its_host(url, host):
    assert local_models.remote_host(url) == host


# Discovery -----------------------------------------------------------------


def test_ollama_reports_abilities_loaded_context_and_forwarded_models(make_server):
    server = make_server()
    found, (profile,) = asyncio.run(discover(server.base_url))
    assert found.kind == "ollama"
    assert (profile.tools, profile.vision, profile.reasoning) == (True, False, False)
    # The loaded size is used, not the architecture's published maximum.
    assert (profile.context_tokens, profile.max_context_tokens) == (32_768, 40_960)

    server.capabilities = ["embedding"]
    assert asyncio.run(discover(server.base_url))[1] == []

    server.capabilities, server.show_extra = ["completion", "tools"], {
        "remote_host": "https://ollama.com:443", "remote_model": "gpt-oss:120b",
    }
    assert asyncio.run(discover(server.base_url))[1][0].remote_host == "https://ollama.com:443"
    with pytest.raises(LocalModelError) as error:
        asyncio.run(inspect_model(server.base_url, MODEL))
    assert error.value.reason_code == "local_model_remote"
    assert server.requests == []


def test_lm_studio_reports_abilities_and_omits_embedding_models(make_server):
    server = make_server("lmstudio")
    server.models = ["loaded", "idle", "embed"]
    server.lm_models = [
        {"type": "llm", "key": "loaded", "loaded_instances": [{"id": "loaded", "config": {"context_length": 8192}}],
         "max_context_length": 131_072, "capabilities": {"vision": True, "trained_for_tool_use": False}},
        {"type": "llm", "key": "idle", "loaded_instances": [], "max_context_length": 4096,
         "capabilities": {"vision": False, "trained_for_tool_use": True}},
        {"type": "embedding", "key": "embed", "loaded_instances": []},
    ]
    found, profiles = asyncio.run(discover(server.base_url))
    assert found.kind == "lmstudio"
    assert [(item.id, item.tools, item.vision, item.context_tokens) for item in profiles] == [
        ("loaded", False, True, 8192), ("idle", True, False, None),
    ]


@pytest.mark.parametrize(("caps", "tools"), [
    ({"supports_tools": True, "supports_tool_calls": True}, True),
    ({"supports_tools": True, "supports_tool_calls": False}, False),
    ({"supports_tools": False}, False),
    ({}, None),
])
def test_llama_cpp_reports_the_chat_template_and_serving_context(make_server, caps, tools):
    server = make_server("llamacpp")
    server.models = ["../models/my model.gguf"]
    server.props = {"modalities": {"vision": True, "audio": False}, "chat_template_caps": caps}
    found, (profile,) = asyncio.run(discover(server.base_url))
    assert found.kind == "llamacpp"
    assert (profile.id, profile.tools, profile.vision, profile.context_tokens) == (server.models[0], tools, True, 32_768)


def test_unknown_server_claims_no_ability_until_the_user_chooses(make_server):
    server = make_server("compatible")
    found, (profile,) = asyncio.run(discover(server.base_url))
    assert found.kind == "compatible"
    assert (profile.tools, profile.vision, profile.context_tokens) == (None, None, None)
    automatic = local_models.resolve_capabilities(profile)
    assert (automatic.tools, automatic.vision, automatic.context_tokens, automatic.context_known) == (False, False, 4096, False)
    chosen = local_models.resolve_capabilities(profile, LocalModelOptions(tools="on", vision="on", context_tokens=16_000))
    assert (chosen.tools, chosen.vision, chosen.context_tokens, chosen.context_known) == (True, True, 16_000, True)


def test_a_typed_context_size_cannot_exceed_the_loaded_one():
    profile = local_models.LocalModelProfile("m", context_tokens=4096)
    assert local_models.resolve_capabilities(profile, LocalModelOptions(context_tokens=99_000)).context_tokens == 4096


def test_an_unloaded_model_is_loaded_to_learn_its_context_size(make_server):
    server = make_server()
    server.loaded = False
    client = local_client(server)
    assert client.context_known is False
    asyncio.run(client.prepare())
    assert (client.context_token_limit, client.context_known, client.supports_tools) == (32_768, True, True)
    assert [request["max_tokens"] for request in server.requests] == [1]


def test_listing_models_loads_none_of_them_until_one_is_used(make_server):
    server = make_server("llamacpp")
    server.models, server.in_memory = ["alpha", "beta"], set()
    server.props = {"chat_template_caps": {"supports_tools": True}}
    _, profiles = asyncio.run(discover(server.base_url))
    assert [(item.id, item.tools) for item in profiles] == [("alpha", None), ("beta", None)]
    assert server.in_memory == set() and server.requests == []

    profile = asyncio.run(inspect_model(server.base_url, "beta"))
    assert (profile.tools, profile.context_tokens) == (True, 32_768)
    assert server.in_memory == {"beta"} and server.requests == []
    with pytest.raises(LocalModelError) as error:
        asyncio.run(inspect_model(server.base_url, "gone"))
    assert error.value.reason_code == "local_model_missing"


def test_a_known_server_is_not_identified_again_until_it_changes(make_server):
    server = make_server()
    asyncio.run(inspect_model(server.base_url, MODEL))
    server.paths.clear()
    asyncio.run(inspect_model(server.base_url, MODEL))
    assert server.paths == ["/v1/models", "/api/show", "/api/ps"]

    # Another program now answers at the same address.
    server.kind, server.models = "llamacpp", ["other"]
    server.props = {"chat_template_caps": {"supports_tools": True}}
    assert asyncio.run(inspect_model(server.base_url, "other")).server == "llamacpp"


def test_a_page_that_is_not_a_model_server_is_not_accepted(make_server):
    server = make_server("compatible")
    server.read = lambda *_args: (200, {"hello": "world"})
    with pytest.raises(LocalModelError, match="not as an OpenAI-compatible"):
        asyncio.run(discover(server.base_url))


# Wire format ---------------------------------------------------------------


def test_history_becomes_alternating_messages_with_complete_tool_rounds(tmp_path):
    image = tmp_path / "shot.png"
    image.write_bytes(b"png-bytes")
    history = [
        {"role": "assistant", "content": "[Summary]"},
        {"role": "user", "content": "first"},
        {"role": "user", "content": "second"},
        {"type": "reasoning", "summary": [{"text": "private"}]},
        {"role": "assistant", "content": "Looking."},
        {"type": "function_call", "call_id": "a", "name": "one", "arguments": "{}"},
        {"type": "function_call", "call_id": "b", "name": "two", "arguments": "{}"},
        {"type": "function_call_output", "call_id": "a", "output": "A",
         "images": [{"path": str(image), "mime_type": "image/png"}]},
        {"type": "function_call_output", "call_id": "b", "output": "B"},
    ]
    result = normalise_messages_for_chat_completions(history, "sys", True)
    assert [item["role"] for item in result] == ["system", "user", "assistant", "user", "assistant", "tool", "tool", "user"]
    assert result[3]["content"] == "first\n\nsecond"
    assert result[4]["content"] == "Looking." and [call["id"] for call in result[4]["tool_calls"]] == ["a", "b"]
    assert result[7]["content"][1]["image_url"]["url"].startswith("data:image/png;base64,")
    assert "private" not in json.dumps(result)

    # Without image support the model is told an image is missing, and no data is sent.
    blind = json.dumps(normalise_messages_for_chat_completions(history, "sys", False))
    assert "cannot read images" in blind and "base64" not in blind


# Streaming -----------------------------------------------------------------


def test_text_streams_with_usage_and_without_openai_environment_headers(make_server, monkeypatch):
    monkeypatch.setenv("OPENAI_ORG_ID", "org-private")
    monkeypatch.setenv("OPENAI_API_KEY", "sk-cloud-key")
    monkeypatch.setenv("HTTP_PROXY", "http://127.0.0.1:9")
    server = make_server()
    server.replies = [[text("Hel"), text("lo"), finish(), USAGE]]
    response, shown, _ = run_chat(local_client(server))
    assert (response.content, shown, response.finish_reason) == ("Hello", "Hello", "stop")
    assert response.usage.total_tokens == 18
    assert "tools" not in server.requests[0] and "tool_choice" not in server.requests[0]
    assert "org-private" not in json.dumps(server.headers) and "sk-cloud-key" not in json.dumps(server.headers)


@pytest.mark.parametrize("field", ["reasoning", "reasoning_content"])
def test_tool_loop_keeps_reasoning_out_of_arguments_answers_and_history(make_server, field):
    server = make_server()
    server.replies = [
        [delta(**{field: "secret plan"}), tool_delta(0, '{"que', "call-1", "inspect"), tool_delta(0, 'ry": "x"}'),
         finish("tool_calls"), USAGE],
        answer("Done"),
    ]
    client = local_client(server)
    first, shown, thoughts = run_chat(client, tools=[TOOL])
    assert [(call.call_id, call.tool_name, call.arguments) for call in first.tool_calls] == [("call-1", "inspect", {"query": "x"})]
    assert (first.reasoning_content, thoughts, shown, first.content) == ("secret plan", "secret plan", "", "")

    messages = [{"role": "user", "content": "Hi"}, *first.provider_messages, client.build_provider_tool_result_message(
        ToolCallResult.from_output(call_id="call-1", name="inspect", output="found"))]
    second, _, _ = run_chat(client, messages, [TOOL])
    assert second.content == "Done"
    wire = server.requests[1]["messages"]
    assert wire[2]["tool_calls"][0]["function"] == {"name": "inspect", "arguments": '{"query": "x"}'}
    assert wire[3] == {"role": "tool", "tool_call_id": "call-1", "content": "found"}
    assert "secret plan" not in json.dumps(wire)


def test_calls_that_share_an_index_stay_separate(make_server):
    server = make_server()
    server.replies = [[tool_delta(0, '{"query": "a"}', "c1", "inspect"), tool_delta(0, '{"query": "b"}', "c2", "inspect"),
                       finish("tool_calls")]]
    response, _, _ = run_chat(local_client(server), tools=[TOOL])
    assert [call.arguments["query"] for call in response.tool_calls] == ["a", "b"]


@pytest.mark.parametrize("pieces", [
    ["<think>private</think>\n\nAnswer"],
    ["<th", "ink>pri", "vate</thi", "nk>", "\n\nAns", "wer"],
    ["\n<thinking>", "private", "</thinking>Answer"],
])
def test_inline_reasoning_is_separated_while_streaming(make_server, pieces):
    server = make_server()
    server.replies = [[*(text(piece) for piece in pieces), finish()]]
    response, shown, thoughts = run_chat(local_client(server))
    assert (response.content, shown, thoughts) == ("Answer", "Answer", "private")


@pytest.mark.parametrize("value", ["<table>ok</table>", "Use <think> tags", "< 3", "a </think> b"])
def test_ordinary_text_is_not_mistaken_for_reasoning(value):
    splitter = ReasoningSplitter()
    parts = [splitter.feed(char) for char in value] + [splitter.finish()]
    assert "".join(answer_text for answer_text, _ in parts) == value
    assert "".join(thought for _, thought in parts) == ""
    assert split_orphan_reasoning(value) is None


def test_reasoning_without_an_opening_tag_or_an_end_is_never_the_answer(make_server):
    server = make_server()
    server.replies = [
        [text("private plan\n</think>\n\nAnswer"), finish()],
        [text("<think>still private"), finish("length")],
    ]
    first, _, _ = run_chat(local_client(server))
    assert (first.content, first.reasoning_content) == ("Answer", "private plan")
    second, shown, _ = run_chat(local_client(server))
    assert (second.content, shown, second.reasoning_content, second.finish_reason) == ("", "", "still private", "length")


@pytest.mark.parametrize("chunks", [
    [tool_delta(0, '{"query": "x"}', "c", "inspect")],
    [tool_delta(0, '{"query": "x"}', "c", "inspect"), finish("length")],
])
def test_unfinished_replies_never_yield_tool_calls(make_server, chunks):
    server = make_server()
    server.replies = [chunks]
    if len(chunks) == 1:
        with pytest.raises(ResponseInterruptedError):
            run_chat(local_client(server), tools=[TOOL], stream=False)
    else:
        assert run_chat(local_client(server), tools=[TOOL])[0].tool_calls == []


def test_a_malformed_tool_call_is_asked_again_and_never_run(make_server, monkeypatch):
    monkeypatch.setattr("app.agent.retry.jittered_backoff", lambda *_args, **_kwargs: 0)
    server = make_server()
    server.replies = [
        [tool_delta(0, '{"query": ', "c", "inspect"), finish("tool_calls")],
        [tool_delta(0, '{"query": "x"}', "c", "inspect"), finish("tool_calls")],
    ]
    response, _, _ = run_chat(local_client(server), tools=[TOOL])
    assert [call.arguments for call in response.tool_calls] == [{"query": "x"}]
    assert len(server.requests) == 2


def test_a_tool_call_written_as_text_is_explained_not_run(make_server):
    server = make_server()
    server.replies = [[text('<tool_call>{"name": "inspect"}</tool_call>'), finish()]]
    with pytest.raises(LocalModelError) as error:
        run_chat(local_client(server), tools=[TOOL], stream=False)
    assert error.value.reason_code == "local_tools_unsupported"
    assert "nothing was run" in str(error.value)


def test_stop_closes_the_request_so_the_server_can_stop_generating(make_server):
    server = make_server()
    server.chunk_delay = 0.02
    server.replies = [[text("word ") for _ in range(2000)]]

    async def scenario():
        started = asyncio.Event()

        async def on_text(_value):
            started.set()
        task = asyncio.create_task(local_client(server).chat_with_tools([], [], stream_callback=on_text))
        await asyncio.wait_for(started.wait(), 5)
        task.cancel()
        with pytest.raises(asyncio.CancelledError):
            await task
    asyncio.run(scenario())
    assert server.disconnected.wait(5)


def test_finished_requests_leave_no_connection_open(make_server):
    server = make_server()
    server.replies = [(500, {"error": {"message": "llama runner crashed"}})]
    client = local_client(server)

    async def scenario():
        with pytest.raises(LocalModelError):
            await client.chat([{"role": "user", "content": "Hi"}])
        return client._openai_client._client._transport._pool.connections
    assert asyncio.run(scenario()) == []


# Failures ------------------------------------------------------------------


@pytest.mark.parametrize(("reply", "code"), [
    ((404, {"error": {"message": "model 'x' not found"}}), "local_model_missing"),
    ((400, {"error": {"message": f"{MODEL} does not support tools"}}), "local_tools_unsupported"),
    ((400, {"error": {"message": "request (9000 tokens) exceeds the available context size (4096 tokens)"}}), "local_context_exceeded"),
    ((503, {"error": {"message": "Loading model", "type": "unavailable_error"}}), "local_model_loading"),
    ((503, {"error": {"message": "server busy, please try again"}}), "local_model_busy"),
    ((500, {"error": {"message": "llama runner crashed"}}), "local_model_error"),
    ([{"error": {"message": "context size exceeded"}}], "local_context_exceeded"),
])
def test_server_errors_are_explained_once_without_retrying(make_server, reply, code):
    server = make_server()
    server.replies = [reply]
    with pytest.raises(LocalModelError) as error:
        run_chat(local_client(server), tools=[TOOL])
    assert error.value.reason_code == code
    assert len(server.requests) == 1


@pytest.mark.parametrize("kind", ["ollama", "llamacpp"])
def test_a_rejected_key_is_never_repeated_in_the_message(make_server, kind):
    server = make_server(kind, api_key="right")
    server.props = {"chat_template_caps": {"supports_tools": True}}
    with pytest.raises(LocalModelError) as error:
        asyncio.run(inspect_model(server.base_url, MODEL, "wrong-secret"))
    assert error.value.reason_code == "local_model_auth"
    assert "wrong-secret" not in str(error.value)
    assert asyncio.run(inspect_model(server.base_url, MODEL, "right")).tools is True


def test_an_offline_server_fails_at_once_and_names_the_address():
    client = LLMClient("local", MODEL, "", base_url=closed_port_url())
    started = time.monotonic()
    with pytest.raises(LocalModelError) as error:
        run_chat(client)
    assert error.value.reason_code == "local_model_offline"
    assert client.base_url in str(error.value) and "Nothing was sent to a cloud model" in str(error.value)
    assert time.monotonic() - started < 8


# Agent turns ---------------------------------------------------------------


def run_turn(client, *, tools=None, memory=None, max_llm_call_seconds=20, attachments=None, message="Do it", source="desktop"):
    from app.agent.run_context import reset_current_execution_source, set_current_execution_source

    calls = []

    async def inspect(query):
        calls.append(query)
        return json.dumps({"status": "ok", "found": query})
    registry = ToolRegistry([{**TOOL, "callable": inspect, "execution_mode": "async"}] if tools is None else tools)
    memory = memory or PersistingFakeMemory()
    loop = TurnLoop(llm_client=client, registry=registry, memory=memory, observability=FakeObservability(),
                    max_llm_call_seconds=max_llm_call_seconds)

    if not isinstance(memory, MemoryManager):
        save = memory.persist_turn

        async def persist_turn(*args, notice="", **kwargs):
            await save(*args, **kwargs)
            memory.persisted_turns[-1]["notice"] = notice
        memory.persist_turn = persist_turn

    def prompt(*, mode="full"):
        return {"full": "AGENT BASE", "essential": "ESSENTIAL BASE", "chat": "CHAT BASE"}[mode]

    async def scenario():
        token = set_current_execution_source(source)
        try:
            return [event async for event in loop.run(message, "local-turn", system_prompt=prompt, attachments=attachments)]
        finally:
            reset_current_execution_source(token)
    try:
        return asyncio.run(scenario()), calls, memory
    finally:
        loop.shutdown()


def content_of(events, kind):
    return "".join(event["data"]["content"] for event in events if event["event"] == kind)


def test_agent_turn_runs_a_tool_and_answers_from_its_result(make_server):
    server = make_server()
    server.replies = [
        [delta(reasoning="private"), tool_delta(0, '{"query": "x"}', "c1", "inspect"), finish("tool_calls"), USAGE],
        answer("The result is x."),
    ]
    events, calls, memory = run_turn(local_client(server))
    assert calls == ["x"]
    assert events[-1]["data"]["summary"] == "The result is x."
    assert content_of(events, "token") == "The result is x."
    assert content_of(events, "thinking") == "private"
    assert memory.persisted_turns[0]["assistant_message"] == "The result is x."
    assert server.requests[0]["messages"][0]["content"].startswith("AGENT BASE")
    tool_message = server.requests[1]["messages"][-1]
    assert tool_message["role"] == "tool" and "found" in tool_message["content"]


@pytest.mark.parametrize(("capabilities", "context", "phrase"), [
    (["completion"], 32_768, "not reported to support tool calls"),
    (["completion", "tools"], 900, "is loaded with 900 tokens of context"),
])
def test_a_model_that_cannot_run_tools_answers_as_plain_chat_and_says_so(make_server, capabilities, context, phrase):
    server = make_server()
    server.capabilities, server.context = capabilities, context
    # Wording that would make an agent turn ask for a tool call.
    server.replies = [answer("I'll open the file now.")]
    events, calls, _ = run_turn(local_client(server))
    assert calls == [] and len(server.requests) == 1
    request = server.requests[0]
    assert "tools" not in request
    assert request["messages"][0]["content"].startswith("CHAT BASE") and "chat-only mode" in request["messages"][0]["content"]
    notice = content_of(events, "progress")
    assert "Chat only:" in notice and phrase in notice
    assert [event["data"].get("notice") for event in events if "Chat only:" in event["data"].get("content", "")] == [True]
    assert events[-1]["data"]["status"] == "complete"
    assert content_of(events, "token") == "I'll open the file now."


@pytest.fixture
def database(tmp_path, monkeypatch):
    db = Database(tmp_path / "agent.db")
    db.init_db()
    monkeypatch.setattr(memory_manager, "get_db", lambda: db)
    monkeypatch.setattr(conversations, "get_db", lambda: db)
    memory_manager.delete_memory()
    yield db
    memory_manager.delete_memory()
    db.close()


def test_the_limit_is_saved_beside_the_reply_and_survives_a_restart(make_server, database, monkeypatch):
    server = make_server()
    server.capabilities = ["completion"]
    client = local_client(server)
    events, _, _ = run_turn(client, memory=MemoryManager(client))
    notice = events[-1]["data"]["notice"]
    assert notice.startswith("Chat only:")
    # A reply that fails part-way still says what it could not do.
    server.replies = [[text("Partial")]]
    run_turn(client, memory=MemoryManager(client), message="Again")
    # The same conversation with a model that can use tools has no such limit.
    server.capabilities = ["completion", "tools"]
    server.replies = [answer("With tools")]
    run_turn(client, memory=MemoryManager(client), message="Third")

    reopened = Database(database._path)
    reopened.init_db()
    monkeypatch.setattr(conversations, "get_db", lambda: reopened)

    def saved():
        rows = TestClient(app).get("/api/conversations/local-turn/messages").json()["messages"]
        return [(row["status"], row["notice"]) for row in rows if row["role"] == "assistant"]
    try:
        assert saved() == [("complete", notice), ("paused", notice), ("complete", "")]
        rows = reopened.get_messages("local-turn")
        # The notice is about the reply, not part of it, so the model never reads it as its own words.
        assert rows[1]["content"] == "Hello" and rows[0]["notice"] == ""
        assert reopened.archive_old_messages("local-turn", keep_recent=0) == 6
        for row in rows:
            reopened.restore_message(row["id"])
        assert [status for status, _ in saved()] == ["complete", "paused", "complete"]
        assert [limit for _, limit in saved()] == [notice, notice, ""]
    finally:
        reopened.close()


def test_places_that_show_only_text_state_the_limit_in_it(tmp_path):
    async def runner(**_kwargs):
        yield {"event": "token", "data": {"content": "Hello"}}
        yield {"event": "done", "data": {"summary": "Hello", "status": "complete", "notice": "Chat only: no tools."}}
    bridge = TelegramAgentBridge(
        session_store=TelegramSessionStore(tmp_path / "sessions.json"), settings_factory=lambda: object(),
        runner=runner, initialize_conversation=lambda _conversation, _title: None,
    )
    reply = asyncio.run(bridge.run_chat_message(chat_id=1, text="Hi")).reply
    assert reply == "Chat only: no tools.\n\nHello"
    assert with_notice("Hello", {}) == "Hello"


def test_screens_and_turns_agree_on_which_models_are_chat_only(make_server):
    server = make_server()
    prompt = "Follow these instructions carefully. " * 2_000
    client = LLMClient("local", MODEL, "", local_service=service(server))

    def turn_and_catalog(context):
        server.context = context
        asyncio.run(client.prepare())
        _, reason = turn_tool_mode(client, lambda mode="full": prompt if mode == "full" else "Short.", ToolRegistry([]))
        saved = LLMSettings(local_services=[service(server)])
        return reason, catalog(saved)["local:a"]["capabilities"][MODEL]
    _, measured = turn_and_catalog(100_000)
    limit = measured["full_context_tokens"]
    assert limit > 10_000 and measured["tool_mode"] == "full"
    assert turn_and_catalog(limit)[0] == "" and turn_and_catalog(limit)[1]["tool_mode"] == "full"
    reason, shown = turn_and_catalog(limit - 1)
    assert "too small for the full tools" in reason and "Essential tools do fit" in reason
    assert (shown["tool_mode"], shown["chosen_mode"]) == ("chat", "full")


def test_a_turn_waits_for_a_server_that_is_still_loading(make_server, monkeypatch):
    server = make_server("llamacpp")
    server.props = {"chat_template_caps": {"supports_tools": True}}
    server.loading = 2
    events, _, _ = run_turn(local_client(server))
    assert events[-1]["data"]["summary"] == "Hello" and events[-1]["data"]["status"] == "complete"
    assert content_of(events, "progress").count("still loading its model") == 1

    server.loading = 1_000
    events, _, _ = run_turn(local_client(server), max_llm_call_seconds=1.5)
    assert events[-1]["data"]["reason_code"] == "local_model_timeout"


def run_compact(server, *, url="", seconds=20):
    """Run /compact on a saved chat and return its reply."""
    client = LLMClient("local", MODEL, "", base_url=url or server.base_url, local_silence_seconds=seconds)
    runtime = AgentRuntime.__new__(AgentRuntime)
    runtime._active_runs, runtime._retired = 0, False
    runtime.llm_client = client
    runtime.memory = MemoryManager(client)
    runtime.memory._db.create_conversation("compact", "Chat")
    runtime.memory._db.add_message("compact", "user", "Remember the plan")
    runtime.turn_loop = TurnLoop(llm_client=client, registry=ToolRegistry([]), memory=runtime.memory,
                                 observability=FakeObservability(), max_llm_call_seconds=seconds)

    async def scenario():
        return [event async for event in runtime.run("/compact", "compact")]
    try:
        return asyncio.run(asyncio.wait_for(scenario(), 15))[-1]["data"]["summary"]
    finally:
        runtime.turn_loop.shutdown()


def test_compact_explains_a_local_failure_and_never_waits_forever(make_server, database):
    reply = run_compact(None, url=closed_port_url())
    assert "history is unchanged" in reply and "Can't reach the local model server" in reply
    server = make_server()
    server.chunk_delay = 5  # The model accepts the request and then says nothing.
    server.replies = [answer("Summary")]
    reply = run_compact(server, seconds=1)
    assert "history is unchanged" in reply and "did not answer in time" in reply
    server.chunk_delay = 0
    server.replies = [answer("Summary")]
    assert run_compact(server).startswith("Compacted this chat")


def test_compacting_a_chat_larger_than_the_context_reads_all_of_it(make_server, database):
    server = make_server()
    server.context = 4_096
    database.create_conversation("long", "Chat")
    marks = [f"fact-{number:03}" for number in range(300)]
    database.add_message("long", "user", " ".join(f"{mark} {'word ' * 30}" for mark in marks))
    database.add_message("long", "assistant", "Noted")
    server.replies = [answer(f"Summary {number}") for number in range(30)]
    client = local_client(server)
    manager = MemoryManager(client)

    async def compact():
        await client.prepare()
        return await manager.compact_conversation("long")
    result = asyncio.run(compact())

    assert result["status"] == "compacted" and result["message_count"] == 2
    prompts = [request["messages"][-1]["content"] for request in server.requests]
    assert len(prompts) > 3 and result["summary"] == f"Summary {len(prompts) - 1}"
    assert all(count_text_tokens(prompt, llm_client=client) <= input_budget(client) for prompt in prompts)
    assert all(f"Summary {number}" in prompt for number, prompt in enumerate(prompts[1:]))  # Each builds on the last.
    sent = "".join(prompt.split("Conversation segment to compact:\n", 1)[1] for prompt in prompts)
    assert all(mark in sent for mark in marks)


def test_a_failed_part_leaves_the_whole_history_unchanged(make_server, database):
    server = make_server()
    server.context = 4_096
    database.create_conversation("long", "Chat")
    database.add_message("long", "user", "word " * 12_000)
    server.replies = [answer("Summary"), (500, {"error": {"message": "stopped"}})]
    client = local_client(server)

    async def compact():
        await client.prepare()
        return await MemoryManager(client).compact_conversation("long")
    assert asyncio.run(compact())["status"] == "failed"
    assert database.get_conversation_compaction("long") is None


@pytest.mark.parametrize("limit", [0, 5_000_000])  # Chat turns have no token limit.
@pytest.mark.parametrize("context", [8_192, 16_384, 65_536])
def test_a_prompt_and_its_longest_reply_fit_the_context_together(make_server, context, limit):
    server = make_server()
    server.context = context
    server.replies = [answer("Done.")]
    client = local_client(server)
    asyncio.run(client.prepare())
    messages = [{"role": "user", "content": "word " * 3_000}]
    token = current_model_budget.set(ModelUsageBudget(limit))
    try:
        run_chat(client, messages)
    finally:
        current_model_budget.reset(token)
    prompt = estimate_request_tokens(client, messages, [], "sys")
    reply = server.requests[-1]["max_tokens"]
    assert 1_000 < reply <= 16_384 and prompt * 1.1 + reply <= context


def test_offline_turn_is_saved_with_a_clear_reason_and_no_model_call():
    client = LLMClient("local", MODEL, "", base_url=closed_port_url())
    events, calls, memory = run_turn(client)
    error = next(event["data"] for event in events if event["event"] == "error")
    assert error["code"] == "local_model_offline"
    assert "Can't reach the local model server" in memory.persisted_turns[0]["assistant_message"]
    assert events[-1]["data"]["status"] == "paused" and calls == []


def test_a_model_that_never_answers_times_out(make_server):
    server = make_server()
    server.chunk_delay = 0.05
    server.replies = [[text("word ") for _ in range(400)]]
    events, _, _ = run_turn(local_client(server), max_llm_call_seconds=1)
    error = next(event["data"] for event in events if event["event"] == "error")
    assert error["code"] == "llm_timeout" and "local model" in error["message"]
    assert server.disconnected.wait(5)


@pytest.mark.parametrize("pieces", [
    ["private plan", "\n</think>\n\n", "Answer"],
    list("private plan\n</think>\nAnswer"),
    ["private plan\n</thin", "king>", "\n\nAnswer"],
])
def test_late_reasoning_is_taken_off_the_screen_and_not_saved(make_server, pieces):
    server = make_server()
    server.replies = [[*(text(piece) for piece in pieces), finish()]]
    events, _, memory = run_turn(local_client(server))
    shown = ""
    for event in events:
        if event["event"] == "response_preview":
            shown = event["data"]["content"] if event["data"].get("reset") else shown + event["data"]["content"]
    assert shown.strip() == "Answer" == content_of(events, "token") == memory.persisted_turns[0]["assistant_message"]


# Settings ------------------------------------------------------------------


@pytest.fixture
def settings_file(monkeypatch, tmp_path):
    path = tmp_path / "settings.json"
    monkeypatch.setattr(settings_store, "_SETTINGS_FILE", path)
    monkeypatch.setattr("app.api.routes.settings.publish_ui_event", lambda *_args: None)
    monkeypatch.setattr("app.api.routes.settings.reset_runtime_cache", lambda **_kwargs: None)
    for name in ("local_api_key", "local_api_keys", "model_provider", "model_name"):
        monkeypatch.setattr(base_settings, name, getattr(base_settings, name))
    return path


def saved_llm() -> LLMSettings:
    return settings_store.load_agent_settings(base_settings).llm


def test_several_services_persist_and_a_local_choice_never_becomes_a_cloud_model(settings_file):
    http = TestClient(app)
    model = "../models/my model.gguf"
    services = [
        {"id": "a1", "name": "Ollama", "base_url": "127.0.0.1:11434", "models": [MODEL],
         "options": {MODEL: {"tool_mode": "essential", "context_tokens": 16_384}}},
        {"id": "b2", "name": "LM Studio", "base_url": "localhost:1234", "models": [model, "bad\nname"],
         "options": {model: {"tool_mode": "chat"}, "removed": {"tools": "on"}}},
    ]
    response = http.put("/api/settings", json={"local_api_keys": {"b2": "local-secret"}, "llm": {
        "provider": "local:b2", "model_name": model, "local_services": services,
    }})
    assert response.status_code == 200, response.text
    assert "local-secret" not in response.text and "local-secret" not in settings_file.read_text(encoding="utf-8")
    assert response.json()["api_keys"]["local_services"] == ["b2"]
    saved = saved_llm()
    assert (saved.provider, saved.model_name) == ("local:b2", model)
    first, second = saved.local_services
    assert (first.base_url, first.options[MODEL].tool_mode) == ("http://127.0.0.1:11434/v1", "essential")
    assert (second.models, list(second.options)) == ([model], [model])
    shown = {item["id"]: item for item in http.get("/api/settings/model-options").json()["providers"]}
    assert [shown[key]["label"] for key in ("local:a1", "local:b2")] == ["Ollama", "LM Studio"]
    assert shown["local:b2"]["capabilities"][model]["checked"] is False and "local" not in shown

    # Changing only the selection, as the chat's model picker does, leaves the services alone.
    http.put("/api/settings", json={"model_provider": "local:a1", "model_name": MODEL})
    assert saved_llm().local_services == saved.local_services and saved_llm().provider == "local:a1"

    # Removing the service in use keeps the choice visible and drops its key.
    base_settings.local_api_keys = {"a1": "one", "b2": "two"}
    response = http.put("/api/settings", json={"llm": {"local_services": services[1:]}})
    assert response.json()["api_keys"]["local_services"] == ["b2"] and base_settings.local_api_keys == {"b2": "two"}
    assert (saved_llm().provider, saved_llm().model_name) == ("local:a1", MODEL)

    assert normalize_chat_model("local:a1", "") == ""
    assert LLMSettings(provider="local:a1", model_name="").model_name == ""


@pytest.mark.parametrize(("change", "message"), [
    ({"name": " ollama "}, "Two local services are named"),
    ({"name": "  "}, "a name"),
    ({"id": "a"}, "same ID"),
    ({"base_url": "http://u:p@host"}, "Other: Enter only the server address"),
    ({"base_url": " "}, "Other: Enter the server address."),
])
def test_a_service_that_cannot_be_saved_is_explained_and_changes_nothing(settings_file, change, message):
    services = [{"id": "a", "name": "Ollama"}, {"id": "b", "name": "Other", **change}]
    response = TestClient(app).put("/api/settings", json={"llm": {"local_services": services}})
    assert response.status_code == 400 and message in response.text
    assert saved_llm().local_services == []


def test_a_settings_file_with_problems_is_repaired_instead_of_refused():
    services = LLMSettings(local_services=[
        {"id": "a", "name": "Ollama"}, {"id": "b", "name": "ollama"}, {"id": "c", "name": ""}, {"id": "b", "name": "Copy"},
    ]).local_services
    assert [(item.id, item.name) for item in services] == [("a", "Ollama"), ("b", "ollama 2"), ("c", "Local server")]


@pytest.mark.parametrize(("llm", "provider", "expected"), [
    # The former single server, in use, with its options.
    ({"provider": "local", "model_name": MODEL, "custom_models": {"local": [MODEL, "other"], "openai": []},
      "local": {"base_url": "http://127.0.0.1:1234/v1", "options": {MODEL: {"tools": "off", "context_tokens": 9_000}}}},
     "local:default", ("LM Studio", "http://127.0.0.1:1234/v1", [MODEL, "other"], "chat", 9_000)),
    # Saved, but a cloud model is the default.
    ({"provider": "openai", "custom_models": {"local": [MODEL]},
      "local": {"base_url": "http://127.0.0.1:11434/v1", "options": {MODEL: {"tools": "on"}}}},
     "openai", ("Ollama", "http://127.0.0.1:11434/v1", [MODEL], "full", 0)),
    # Every settings file held this unused default.
    ({"provider": "openai", "local": {"base_url": "http://127.0.0.1:11434/v1", "options": {}}}, "openai", None),
])
def test_the_former_single_server_becomes_the_first_service(settings_file, monkeypatch, llm, provider, expected):
    monkeypatch.setattr(base_settings, "local_api_keys", {})
    monkeypatch.setattr(base_settings, "local_api_key", "old-key")
    settings_file.write_text(json.dumps({"llm": llm}), encoding="utf-8")
    saved = saved_llm()
    assert saved.provider == provider and "local" not in saved.custom_models
    if expected is None:
        assert saved.local_services == []
        return
    (migrated,) = saved.local_services
    options = migrated.options[MODEL]
    assert migrated.id == "default"
    assert (migrated.name, migrated.base_url, migrated.models, options.tool_mode, options.context_tokens) == expected
    # Its key follows, and saving once more changes nothing.
    assert settings_store.local_api_keys(base_settings) == {"default": "old-key"}
    settings_store.save_agent_settings(settings_store.load_agent_settings(base_settings))
    assert saved_llm().local_services == [migrated]


def runtime_client(saved: LLMSettings, monkeypatch, **keys) -> LLMClient:
    from app.agent import runtime

    monkeypatch.setattr(base_settings, "local_api_keys", keys)
    namespace = settings_store.build_runtime_namespace(base_settings, AgentSettings(llm=saved))
    return LLMClient("local", namespace.model_name, runtime._provider_api_key(namespace),
                     local_service=runtime._local_service(namespace))


def test_each_service_uses_its_own_address_key_options_and_reports(make_server, monkeypatch):
    first, second = make_server(api_key="key-a"), make_server(api_key="key-b")
    second.capabilities = ["completion"]
    services = [service(first, options={MODEL: {"tool_mode": "essential"}}), service(second, "b")]

    def client(provider):
        saved = LLMSettings(provider=provider, model_name=MODEL, local_services=services)
        return runtime_client(saved, monkeypatch, a="key-a", b="key-b")
    asyncio.run(client("local:a").prepare())
    assert set(first.authorization) == {"Bearer key-a"} and second.authorization == []
    # The same model ID on another service is still unchecked.
    shown = catalog(LLMSettings(local_services=services))
    assert shown["local:a"]["capabilities"][MODEL]["checked"] is True
    assert shown["local:b"]["capabilities"][MODEL]["checked"] is False
    assert client("local:b").supports_tools is False and client("local:a").supports_tools is True
    asyncio.run(client("local:b").prepare())
    assert set(second.authorization) == {"Bearer key-b"}
    # So is this service after its address changes.
    moved = LLMSettings(local_services=[service("http://127.0.0.1:1"), services[1]])
    assert catalog(moved)["local:a"]["capabilities"][MODEL]["checked"] is False
    assert client("local:a").chosen_tool_mode == "essential" and client("local:b").chosen_tool_mode == "full"


def test_a_removed_service_is_explained_and_nothing_is_sent(make_server, monkeypatch):
    server = make_server()
    saved = LLMSettings(provider="local:gone", model_name=MODEL, local_services=[service(server)])
    client = runtime_client(saved, monkeypatch, a="key-a")
    events, _, _ = run_turn(client)
    error = next(event["data"] for event in events if event["event"] == "error")
    assert error["code"] == "local_service_removed" and "Nothing was sent to a cloud model" in error["message"]
    with pytest.raises(LocalModelError, match="was removed"):
        asyncio.run(client.chat([{"role": "user", "content": "Hi"}]))
    assert server.paths == [] and client.api_key in {"", "not-needed"}


def test_runtime_uses_the_saved_server_and_a_missing_model_is_explained(make_server, settings_file):
    from app.agent.runtime import _settings_cache_key

    server = make_server()

    def cache_key(address=server.base_url, **fields):
        services = [service(address, **fields), service("http://127.0.0.1:9", "b")]
        saved = AgentSettings(llm=LLMSettings(provider="local:a", model_name=MODEL, local_services=services))
        return _settings_cache_key(settings_store.build_runtime_namespace(base_settings, saved))
    assert cache_key() == cache_key(server.origin)
    assert len({cache_key(), cache_key("http://127.0.0.1:1"), cache_key(options={MODEL: {"tool_mode": "chat"}})}) == 3
    with pytest.raises(LocalModelError, match="Choose a local model"):
        asyncio.run(LLMClient("local", "", "", base_url=server.base_url).prepare())


def test_discovery_route_never_sends_the_saved_key_to_another_server(make_server, settings_file, monkeypatch):
    saved_server, other = make_server(api_key="saved-key"), make_server()
    monkeypatch.setattr(base_settings, "local_api_keys", {"a": "saved-key"})
    settings_store.save_agent_settings(AgentSettings(llm=LLMSettings(
        local_services=[service(saved_server), service(other, "b")],
    )))
    http = TestClient(app)

    def discover_with(**body):
        return http.post("/api/settings/local-models/discover", json=body).json()
    result = discover_with(service_id="a")
    assert result["ok"] is True and result["server"] == "ollama" and result["models"][0]["tools"] is True
    # Neither an edited address, another service nor an unsaved one gets it.
    assert discover_with(service_id="a", base_url=other.origin)["ok"] is True
    assert discover_with(service_id="b")["ok"] is True
    assert discover_with(service_id="new", base_url=saved_server.origin)["ok"] is False
    assert set(other.authorization) == {""}
    result = discover_with(service_id="a", base_url=closed_port_url())
    assert (result["ok"], result["error_code"]) == (False, "local_model_offline")
    result = discover_with(base_url="ftp://x")
    assert (result["ok"], result["error_code"]) == (False, "local_address_invalid")


@pytest.mark.parametrize(("reply", "expected"), [
    ([tool_delta(0, '{"value": "ready"}', "c", "monaw_check"), finish("tool_calls")], "passed"),
    (answer("I called it."), "failed"),
    ([text("<tool_call>{}</tool_call>"), finish()], "failed"),
])
def test_model_check_reports_a_real_tool_round(make_server, settings_file, reply, expected):
    server = make_server("compatible")
    server.replies = [reply]
    result = TestClient(app).post("/api/settings/local-models/test", json={
        "base_url": server.base_url, "model": MODEL, "options": {"context_tokens": 32_768},
    }).json()
    assert (result["ok"], result["tool_check"]) == (True, expected), result
    # A pass does not switch tools on by itself; the user confirms it.
    assert result["capabilities"]["tools"] is False


def test_cancelling_a_check_stops_the_model_server(make_server, settings_file):
    server = make_server()
    server.chunk_delay = 0.05
    server.replies = [[text("word ") for _ in range(400)]]
    with socket.socket() as listener:
        listener.bind(("127.0.0.1", 0))
        routes = FastAPI()

        @routes.middleware("http")  # As in the app, where it hides Request.is_disconnected().
        async def pass_through(request, call_next):
            return await call_next(request)
        routes.include_router(settings_routes.router)
        api = uvicorn.Server(uvicorn.Config(routes, log_level="error", lifespan="off"))
        thread = threading.Thread(target=api.run, kwargs={"sockets": [listener]}, daemon=True)
        thread.start()
        try:
            with pytest.raises(httpx.ReadTimeout):
                httpx.post(
                    f"http://127.0.0.1:{listener.getsockname()[1]}/settings/local-models/test",
                    json={"base_url": server.base_url, "model": MODEL}, timeout=1.5,
                )
            assert server.disconnected.wait(5)
        finally:
            api.should_exit = True
            thread.join(10)


@pytest.mark.parametrize("choice", ["auto", "openai"])
def test_automatic_features_stay_off_the_cloud_with_a_local_chat_model(choice):
    keys = {"openai": "sk", "gemini": "g"}
    assert resolve_key_provider(choice, keys, "local:a1") == ("" if choice == "auto" else "openai")


# Essential tools -----------------------------------------------------------


@pytest.fixture
def agent(monkeypatch, tmp_path):
    """The real instructions and tools for one local model, with permission to change files."""
    runtimes = []

    def make(server, context, mode="essential"):
        server.context = context
        saved = settings_store.build_default_agent_settings(base_settings)  # The tools a new installation has.
        saved.llm = LLMSettings(
            provider="local:a", model_name=MODEL, local_services=[service(server, options={MODEL: {"tool_mode": mode}})],
        )
        monkeypatch.setattr(base_settings, "local_api_keys", {})
        # The permission check reads the saved file. Without this, tools here would wait for an approval forever.
        saved.permissions.mode = "full_access"
        saved.permissions.path_rules = [settings_store.PathRule(path=str(tmp_path), read=True, write=True)]
        settings_store.save_agent_settings(saved)
        runtimes.append(AgentRuntime(settings_store.build_runtime_namespace(base_settings, saved)))
        asyncio.run(runtimes[-1].llm_client.prepare())
        return runtimes[-1]
    yield make
    for runtime in runtimes:
        runtime.turn_loop.shutdown()


def test_essential_tools_use_a_fraction_of_the_context(make_server, agent):
    runtime = agent(make_server(), 16_384)
    client, registry = runtime.llm_client, runtime.tool_registry
    needs = measure_modes(client, runtime.current_system_prompt, registry)
    (full, full_minimum), (essential, minimum) = needs["full"], needs["essential"]
    # Without the browser extension or connected apps, which add several thousand more.
    assert full > 10_000 and full_minimum > 14_000
    # A budget, so later additions to the prompt or schemas are noticed.
    assert essential < 1_300 and minimum < 6_000
    tools = EssentialToolRegistry(registry, 16_384).get_all_tools()
    assert [tool["name"] for tool in tools] == ["fs_list", "fs_search", "fs_read", "fs_patch", "fs_write"]
    assert estimate_tool_schema_tokens(tools, llm_client=client) < 500
    # Instructions, tools and a file excerpt fit beside the space kept for the reply.
    assert input_budget(client) == 16_384 - 4_096
    assert turn_tool_mode(client, runtime.current_system_prompt, registry) == ("essential", "")


@pytest.mark.parametrize(("mode", "context", "expected", "phrases"), [
    ("essential", 8_192, "essential", []),
    ("essential", 4_096, "chat", ["the essential tools", "at least 6,144 tokens"]),
    ("full", 12_288, "chat", ["the full tools", "at least 32,768 tokens", "Essential tools do fit"]),
    ("full", 4_096, "chat", ["the full tools"]),
    ("full", 32_768, "full", []),
    ("chat", 32_768, "chat", ["turned off for"]),
])
def test_each_mode_has_its_own_limit_and_never_switches_by_itself(make_server, agent, mode, context, expected, phrases):
    runtime = agent(make_server(), context, mode)
    actual, reason = turn_tool_mode(runtime.llm_client, runtime.current_system_prompt, runtime.tool_registry)
    assert actual == expected and all(phrase in reason for phrase in phrases), reason
    assert ("Essential tools do fit" in reason) is ("Essential tools do fit" in phrases)
    assert runtime.llm_client.local_status()[1] == expected


def test_essential_mode_without_tool_support_is_chat_only(make_server, agent):
    server = make_server()
    server.capabilities = ["completion"]
    runtime = agent(server, 32_768)
    mode, reason = turn_tool_mode(runtime.llm_client, runtime.current_system_prompt, runtime.tool_registry)
    assert mode == "chat" and "not reported to support tool calls" in reason


def run_real_turn(runtime, message="Do it", on_event=lambda _event: None):
    """A whole turn with the real tools; the replies come from the protocol fixture."""
    from app.agent.run_context import reset_current_execution_source, set_current_execution_source

    async def scenario():
        token = set_current_execution_source("desktop")
        try:
            events = []
            async for event in runtime.turn_loop.run(
                message, "local-turn", system_prompt=runtime.current_system_prompt,
            ):
                on_event(event)
                events.append(event)
            return events
        finally:
            reset_current_execution_source(token)
    return asyncio.run(scenario())


def call(name, call_id="c1", **arguments):
    return [tool_delta(0, json.dumps(arguments), call_id, name), finish("tool_calls")]


def test_essential_turn_offers_five_tools_and_no_name_reaches_another(make_server, agent, database, tmp_path):
    server = make_server()
    notes = tmp_path / "notes.txt"
    notes.write_text("alpha\n" * 8_000, encoding="utf-8")
    server.replies = [
        call("exec_command", command="whoami"), call("task_plan", "c2"), call("fs_delete", "c3", path=str(notes)),
        call("tool_search", "c4", query="run a command"),
        call("fs_read", "c5", path=str(notes), max_bytes=40_000), call("fs_read", "c6", path=7), answer("Done."),
    ]
    events = run_real_turn(agent(server, 16_384))
    assert events[-1]["data"]["status"] == "complete" and events[-1]["data"].get("notice", "") == "", events[-1]
    assert notes.exists()
    offered = [[tool["function"]["name"] for tool in request["tools"]] for request in server.requests]
    assert offered == [["fs_list", "fs_search", "fs_read", "fs_patch", "fs_write"]] * 7
    system = server.requests[0]["messages"][0]["content"]
    assert "Working With Files" in system and "Task Protocol" not in system and "request_user_input" not in system
    results = [message["content"] for message in server.requests[-1]["messages"] if message["role"] == "tool"]
    assert all("is not available: this model uses Monaw's essential tools" in result for result in results[:4])
    # One read leaves room for the rest of the conversation, whatever size the model asked for.
    assert 0 < results[4].count("alpha") * 6 <= 16_384 * 3 // 4 and "next_start" in results[4]
    assert "alpha" not in results[5] and "path" in results[5]


@pytest.mark.parametrize(("mode", "chosen", "runs"), [
    ("essential", False, False), ("chat", False, False), ("essential", True, True), ("full", False, True),
])
def test_with_fewer_tools_only_a_chosen_playbook_runs(make_server, agent, database, monkeypatch, mode, chosen, runs):
    from app.agent import database as database_module, playbooks
    from app.agent.run_context import reset_current_execution_source, set_current_execution_source

    monkeypatch.setattr(database_module, "get_db", lambda: database)
    replayed = []

    async def replay(book, _parameters, _runner):
        replayed.append(book["id"])
        return {"status": "complete", "results": []}
    monkeypatch.setattr(playbooks, "replay_in_turn", replay)
    book = playbooks.PlaybookStore(database).save({
        "name": "Clean up", "trigger_intent": "Clean up my notes", "steps": [{"tool": "fs_list", "args_template": {}}]})
    server = make_server()
    server.replies = [answer("Hello.")]
    runtime = agent(server, 65_536, mode)

    async def scenario():
        token = set_current_execution_source("desktop")
        try:
            return [event async for event in runtime.turn_loop.run(
                "Clean up my notes", "local-turn", system_prompt=runtime.current_system_prompt,
                playbook_id=book["id"] if chosen else None,
            )]
        finally:
            reset_current_execution_source(token)
    asyncio.run(scenario())
    assert bool(replayed) is runs


@pytest.mark.parametrize("approved", [True, False])
def test_an_essential_edit_still_waits_for_the_users_approval(
    make_server, agent, database, policy_env, monkeypatch, approved,
):
    from app.agent import approval_broker

    policy_env.save_settings(_settings_for_root(policy_env.root, mode="default"))
    target = policy_env.root / "plan.txt"
    target.write_text("draft one", encoding="utf-8")
    server = make_server()
    server.replies = [
        call("fs_read", path=str(target)), call("fs_patch", "c2", path=str(target), old="one", new="two"), answer("Finished."),
    ]
    asked = []

    def answer_approval(event):
        if event["event"] == "approval_required":
            asked.append((event["data"]["ticket_id"], target.read_text(encoding="utf-8")))
            resolve = approval_broker.approve_ticket if approved else approval_broker.reject_ticket
            resolve(asked[-1][0])
            approval_broker.signal_resume(asked[-1][0], "approved" if approved else "rejected")
    events = run_real_turn(agent(server, 16_384), on_event=answer_approval)
    assert [content for _, content in asked] == ["draft one"], events[-1]
    assert target.read_text(encoding="utf-8") == ("draft two" if approved else "draft one")

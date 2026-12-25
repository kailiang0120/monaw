"""OpenAI Chat Completions transport for servers the user runs.

Ollama, LM Studio, llama.cpp's server and similar programs share this API, so
one adapter serves them all. It returns the same LLMResponse as every other
provider: reasoning is kept apart from the answer, and a tool call is accepted
only from a finished response with valid arguments.
"""

from __future__ import annotations

import json
import re
import uuid
from collections.abc import Awaitable, Callable
from typing import Any

import httpx

from app.agent import llm_provider_responses as provider_responses
from app.agent.llm_provider_requests import normalise_messages_for_chat_completions
from app.agent.local_models import (
    LocalModelError, http_client, offline_error, status_error, timeout_error,
)
from app.agent.model_usage import current_output_limit

TextCallback = Callable[[str], Awaitable[None]]

_OPEN_TAG = re.compile(r"\s*<(think|thinking)>", re.IGNORECASE)
_OPEN_TAGS = ("<think>", "<thinking>")
# A closing tag alone on its line, with no opening tag: some chat templates put
# the opening tag in the prompt, so only the end of the reasoning is streamed.
_ORPHAN_CLOSE = re.compile(r"(?:^|\n)[ \t]*</think(?:ing)?>[ \t]*(?:\n|$)", re.IGNORECASE)
_UNPARSED_TOOL_CALL = re.compile(r"(?:^|\n)\s*(?:<tool_call>|<function=|\[TOOL_CALLS\]|<\|tool_call)", re.IGNORECASE)


def split_orphan_reasoning(text: str) -> tuple[str, str] | None:
    """Separate reasoning that ended with a closing tag but had no opening tag."""
    match = _ORPHAN_CLOSE.search(text)
    if match is None or _OPEN_TAG.search(text[:match.start()]):
        return None
    return text[:match.start()].strip(), text[match.end():].lstrip()


def may_end_reasoning(text: str, added: str) -> bool:
    """Whether the text just added can complete a closing tag; checking all of it each time is slow."""
    return "</think" in text[-len(added) - len("</thinking>"):].lower()


class ReasoningSplitter:
    """Route a leading <think> block to reasoning while the text streams."""

    def __init__(self) -> None:
        self._state = "start"
        self._buffer = ""
        self._close = ""

    def feed(self, delta: str) -> tuple[str, str]:
        """Return the (answer, reasoning) text that is now certain."""
        if self._state == "answer":
            return delta, ""
        if self._state == "after":  # Skip the blank lines between reasoning and answer.
            delta = delta.lstrip()
            self._state = "answer" if delta else "after"
            return delta, ""
        self._buffer += delta
        if self._state == "start":
            match = _OPEN_TAG.match(self._buffer)
            if match is None:
                head = self._buffer.lstrip().lower()
                if not head or any(tag.startswith(head) for tag in _OPEN_TAGS):
                    return "", ""  # Could still become an opening tag.
                self._state = "answer"
                return self._take(len(self._buffer)), ""
            self._state = "reasoning"
            self._close = f"</{match.group(1).lower()}>"
            self._take(match.end())
        end = self._buffer.lower().find(self._close)
        if end >= 0:
            reasoning = self._take(end)
            self._take(len(self._close))
            answer = self._take(len(self._buffer)).lstrip()
            self._state = "answer" if answer else "after"
            return answer, reasoning
        # Hold back a tail that may be the start of the closing tag.
        keep = next((size for size in range(len(self._close) - 1, 0, -1)
                     if self._buffer.lower().endswith(self._close[:size])), 0)
        return "", self._take(len(self._buffer) - keep)

    def finish(self) -> tuple[str, str]:
        """Release held text; an unclosed block is still reasoning, not an answer."""
        text = self._take(len(self._buffer))
        return ("", text) if self._state == "reasoning" else (text, "")

    def _take(self, size: int) -> str:
        text, self._buffer = self._buffer[:size], self._buffer[size:]
        return text


class _ToolCalls:
    """Assemble streamed tool-call pieces without trusting them until the end."""

    def __init__(self) -> None:
        self._calls: list[dict[str, str]] = []
        self._by_index: dict[int, dict[str, str]] = {}

    def add(self, delta: Any) -> None:
        index = provider_responses.obj_get(delta, "index", None)
        index = index if isinstance(index, int) else len(self._calls)
        call_id = str(provider_responses.obj_get(delta, "id", "") or "")
        function = provider_responses.obj_get(delta, "function", None)
        name = str(provider_responses.obj_get(function, "name", "") or "")
        arguments = provider_responses.obj_get(function, "arguments", "") or ""
        if not isinstance(arguments, str):
            arguments = json.dumps(arguments, ensure_ascii=False)
        call = self._by_index.get(index)
        # Some servers send every complete call with index 0; a new ID and name
        # start another call instead of joining two argument strings.
        if call is None or (name and call_id and call["id"] and call_id != call["id"]):
            call = {"id": "", "name": "", "arguments": ""}
            self._by_index[index] = call
            self._calls.append(call)
        call["id"] = call["id"] or call_id
        call["name"] += "" if name == call["name"] else name
        call["arguments"] += arguments

    def __bool__(self) -> bool:
        return bool(self._calls)

    def finish(self) -> list[tuple[str, str, dict]]:
        result, seen = [], set()
        for call in self._calls:
            try:
                arguments = json.loads(call["arguments"]) if call["arguments"].strip() else {}
            except json.JSONDecodeError:
                arguments = None
            if not call["name"] or not isinstance(arguments, dict):
                raise LocalModelError(
                    "The local model returned a malformed tool call, so nothing was run. Try again, or choose a "
                    "model with better tool support.", "local_tool_call_malformed", retryable=True,
                )
            call_id = call["id"] if call["id"] and call["id"] not in seen else f"call_{uuid.uuid4().hex[:24]}"
            seen.add(call_id)
            result.append((call_id, call["name"], arguments))
        return result


def _reasoning_text(message: Any) -> str:
    """llama.cpp and LM Studio send reasoning_content; Ollama sends reasoning."""
    for name in ("reasoning_content", "reasoning"):
        value = provider_responses.obj_get(message, name, None)
        if isinstance(value, str) and value:
            return value
    return ""


def create_openai_client(base_url: str, api_key: str, *, silence_seconds: float) -> Any:
    """The SDK client for one local server, isolated from OpenAI environment settings."""
    from openai import AsyncOpenAI

    client = AsyncOpenAI(
        api_key=api_key or "not-needed", base_url=base_url, max_retries=0,
        http_client=http_client(
            base_url,
            # A turn limits the whole call. This limit on silence also covers calls outside
            # a turn, such as /compact, that nothing else would end.
            timeout=httpx.Timeout(silence_seconds, connect=5.0),
            # A new local connection costs nothing, while a kept one outlives a retired
            # runtime and fails the next request if the server was restarted.
            limits=httpx.Limits(max_keepalive_connections=0),
        ),
    )
    # The SDK reads these from OPENAI_* variables; a local server has no use for them.
    client.organization = client.project = None
    return client


async def chat_completions_request(
    client: Any, messages: list[dict], tools: list[dict], system_prompt: str,
    stream_callback: TextCallback | None, reasoning_callback: TextCallback | None,
) -> Any:
    """Run one streamed request for a local LLMClient and return its LLMResponse."""
    import openai

    from app.agent.llm_client import LLMResponse, ResponseInterruptedError, ToolCallRequest, _tools_to_openai
    from app.agent.observability.recorder import UsageStats

    client.require_local_service()
    kwargs: dict[str, Any] = {
        "model": client.model_name,
        "messages": normalise_messages_for_chat_completions(messages, system_prompt, client.supports_vision),
        "stream": True,
        "stream_options": {"include_usage": True},
    }
    if tools:
        kwargs["tools"] = _tools_to_openai(tools)
    if (output_limit := current_output_limit.get()) is not None:
        kwargs["max_tokens"] = output_limit

    content = reasoning = finish = ""
    usage = UsageStats()
    calls = _ToolCalls()
    splitter = ReasoningSplitter()

    async def publish(answer: str, thought: str) -> None:
        nonlocal content, reasoning
        if thought:
            reasoning += thought
            if reasoning_callback is not None:
                await reasoning_callback(thought)
        if answer:
            content += answer
            if stream_callback is not None:
                await stream_callback(answer)

    try:
        # Leaving this block, also on Stop, closes the connection so the server
        # stops generating.
        async with await client._openai_client.chat.completions.create(**kwargs) as stream:
            async for chunk in stream:
                if getattr(chunk, "usage", None) is not None:
                    usage = provider_responses.usage_from_openai(chunk.usage)
                for choice in (chunk.choices or [])[:1]:
                    delta = choice.delta
                    if delta is not None:
                        await publish("", _reasoning_text(delta))
                        if delta.content:
                            await publish(*splitter.feed(delta.content))
                        for item in delta.tool_calls or []:
                            calls.add(item)
                    finish = str(choice.finish_reason or "") or finish
        await publish(*splitter.finish())
    except (openai.APITimeoutError, httpx.TimeoutException) as exc:  # httpx's own once the reply has begun.
        unreachable = isinstance(exc.__cause__, httpx.ConnectTimeout)
        raise (offline_error if unreachable else timeout_error)(client.base_url) from exc
    except openai.APIStatusError as exc:
        raise status_error(
            exc.status_code, exc.body, base_url=client.base_url, model=client.model_name, api_key=client.api_key,
        ) from exc
    except (openai.APIConnectionError, httpx.HTTPError) as exc:
        if content or reasoning or calls:
            raise LocalModelError(
                f"The connection to the local model server at {client.base_url} was lost before the reply finished. "
                "No tool calls from it were run.", "local_model_offline",
            ) from exc
        raise offline_error(client.base_url) from exc
    except openai.APIError as exc:
        # An error sent inside the stream, after the HTTP status was already 200.
        raise status_error(
            500, exc.body or str(exc), base_url=client.base_url, model=client.model_name, api_key=client.api_key,
        ) from exc

    if not finish:
        raise ResponseInterruptedError(
            "The local model's reply ended before it was complete. No tool calls from it were run."
        )
    if (orphan := split_orphan_reasoning(content)) is not None:
        reasoning, content = reasoning + orphan[0], orphan[1]
    accepted = calls.finish() if finish in {"stop", "tool_calls", "function_call"} else []
    if tools and not accepted and finish == "stop" and _UNPARSED_TOOL_CALL.search(content):
        raise LocalModelError(
            f"{client.model_name} wrote its tool call as plain text, so nothing was run. This model or its chat "
            "template does not support tool calls on this server. In Settings > Connections, set its Tools option "
            "to Off to use it for chat only, or choose another model.", "local_tools_unsupported",
        )
    status = {"stop": "stop", "tool_calls": "stop", "function_call": "stop",
              "length": "length", "content_filter": "blocked"}.get(finish, "incomplete")
    provider_messages: list[dict] = []
    if accepted:
        status = "tool_calls"
        provider_messages = [{"role": "assistant", "content": content}] if content.strip() else []
        provider_messages += [
            {"type": "function_call", "call_id": call_id, "name": name,
             "arguments": json.dumps(arguments, ensure_ascii=False)}
            for call_id, name, arguments in accepted
        ]
    return LLMResponse(
        content=content,
        tool_calls=[ToolCallRequest(call_id=call_id, tool_name=name, arguments=arguments)
                    for call_id, name, arguments in accepted],
        finish_reason=status, reasoning_content=reasoning, provider_messages=provider_messages,
        usage=usage, provider_finish_reason=finish,
    )

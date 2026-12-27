"""Provider request conversion helpers for LLM chat calls."""

from __future__ import annotations

import base64
import logging
import mimetypes
import re
from typing import Any
from app.agent.image_budget import request_image
from app.agent.model_registry import GEMINI_LEVEL_MODELS, normalize_reasoning_effort
from app.agent.model_usage import current_output_limit

logger = logging.getLogger(__name__)


def json_schema_prop_to_gemini(prop_def: dict, types_mod):
    """Preserve supported schema fields; reject unsupported conversions explicitly."""
    return types_mod.Schema.model_validate(prop_def)


def tools_to_gemini(tools: list[dict]):
    """Pass original JSON Schemas through Gemini's native schema field."""
    from copy import deepcopy
    from google.genai import types

    declarations = [
        types.FunctionDeclaration(
            name=tool["name"],
            description=tool.get("description", ""),
            parameters_json_schema=deepcopy(tool.get("parameters", {"type": "object", "properties": {}})),
        )
        for tool in tools
    ]
    return types.Tool(function_declarations=declarations)


def tools_to_openai_responses(tools: list[dict]) -> list[dict]:
    return [
        {
            "type": "function",
            "name": t["name"],
            "description": t.get("description", ""),
            "parameters": t.get("parameters", {"type": "object", "properties": {}}),
            "strict": False,
        }
        for t in tools
    ]



def openai_reasoning_effort(value: str, model_name: str = "") -> str:
    """Map configured effort to the model's supported Responses API controls."""
    effort = str(value or "").strip().lower()
    model = str(model_name or "").strip().lower()
    effort = normalize_reasoning_effort("openai", model, effort)
    if model.startswith("gpt-6"):
        if effort == "minimal":
            return "low"
        return effort if effort in {"none", "low", "medium", "high", "xhigh", "max"} else "medium"
    if effort in {"none", "minimal"}:
        # Only the first GPT-5 models take "minimal"; later ones and the o-series refuse it.
        return "low" if re.match(r"gpt-5\.|o\d", model) else "minimal"
    if effort in {"low", "medium", "high"}:
        return effort
    if effort in {"xhigh", "max"}:
        return "high"
    return "medium"


def openai_model_supports_reasoning_config(model_name: str) -> bool:
    model = str(model_name or "").strip().lower()
    return model.startswith(("gpt-5", "gpt-6", "o1", "o3", "o4"))


def gemini_thinking_config(model_name: str, reasoning_effort: str, types_mod):
    """Use supported thinking levels or the legacy Gemini 2.5 budget contract."""
    effort = str(reasoning_effort or "medium").strip().lower()
    model = str(model_name or "").strip().lower()
    if not model.startswith("gemini-"):
        return None

    if model in GEMINI_LEVEL_MODELS:
        level = normalize_reasoning_effort("gemini", model, effort)
        return types_mod.ThinkingConfig(thinking_level=level.upper(), include_thoughts=True)

    if model.startswith("gemini-3") or model in {"gemini-pro-latest", "gemini-flash-latest", "gemini-flash-lite-latest"}:
        if "pro" in model:
            level_by_effort = {
                "none": "low",
                "minimal": "low",
                "low": "low",
                "medium": "medium",
                "high": "high",
                "xhigh": "high",
                "max": "high",
            }
            level = level_by_effort.get(effort, "high")
        else:
            level_by_effort = {
                "none": "minimal",
                "minimal": "minimal",
                "low": "low",
                "medium": "medium",
                "high": "high",
                "xhigh": "high",
                "max": "high",
            }
            level = level_by_effort.get(effort, "medium")
        if level == "minimal" and model in {"gemini-flash-latest", "gemini-3.7-flash", "gemini-3.8-flash"}:
            level = "low"
        return types_mod.ThinkingConfig(thinking_level=level, include_thoughts=True)

    if model.startswith("gemini-2.5"):
        if "pro" in model:
            budget_by_effort = {
                "none": 128,
                "low": 128,
                "medium": -1,
                "high": 32768,
                "xhigh": 32768,
                "max": 32768,
            }
        else:
            budget_by_effort = {
                "none": 0,
                "low": 1024,
                "medium": -1,
                "high": 24576,
                "xhigh": 24576,
                "max": 24576,
            }
        return types_mod.ThinkingConfig(
            thinking_budget=budget_by_effort.get(effort, -1),
            include_thoughts=True,
        )

    return None


def image_payloads_for_message(msg: dict, include_images: bool) -> list[dict]:
    if not include_images:
        return []
    raw_images = msg.get("images") or []
    if not isinstance(raw_images, list):
        return []

    payloads: list[dict] = []
    for image in raw_images:
        if not isinstance(image, dict):
            continue
        path = str(image.get("path") or "").strip()
        if not path:
            continue
        mime_type = str(image.get("mime_type") or "").strip()
        if not mime_type:
            mime_type = mimetypes.guess_type(path)[0] or "image/png"
        try:
            data, mime_type = request_image(path, mime_type)
        except OSError:
            logger.warning("Skipping missing image attachment: %s", path)
            continue
        payloads.append({"path": path, "mime_type": mime_type, "data": data})
    return payloads


def _gemini_part_field(part: Any, field: str) -> Any:
    """Read native SDK fields and restored JSON fields without changing a part."""
    if isinstance(part, dict):
        head, *tail = field.split("_")
        return part.get(field, part.get(head + "".join(word.title() for word in tail)))
    return getattr(part, field, None)


def _group_gemini_tool_responses(contents: list[dict]) -> list[dict]:
    """Keep every parallel result together before intervening user or workflow text."""
    grouped = []
    index = 0
    while index < len(contents):
        if contents[index]["role"] != "user":
            grouped.append(contents[index])
            index += 1
            continue
        responses, remaining = [], []
        while index < len(contents) and contents[index]["role"] == "user":
            content = contents[index]
            plain_parts = []
            for part in content["parts"]:
                if _gemini_part_field(part, "function_response") is not None:
                    responses.append(part)
                else:
                    plain_parts.append(part)
            if plain_parts:
                remaining.append({**content, "parts": plain_parts})
            index += 1
        if responses:
            previous_parts = grouped[-1]["parts"] if grouped and grouped[-1]["role"] == "model" else []
            call_ids = [
                _gemini_part_field(_gemini_part_field(part, "function_call"), "id")
                for part in previous_parts
            ]
            order = {call_id: position for position, call_id in enumerate(call_ids) if call_id}
            responses.sort(key=lambda part: order.get(
                _gemini_part_field(_gemini_part_field(part, "function_response"), "id"), len(order),
            ))
            grouped.append({"role": "user", "parts": responses})
        grouped.extend(remaining)
    return grouped


def normalise_messages_for_gemini(
    messages: list[dict],
    system_prompt: str,
    include_images: bool = False,
) -> list[dict]:
    """Keep native signatures and group parallel results into a single user turn."""
    result: list[dict] = []
    from google.genai import types

    for msg in messages:
        role = msg.get("role", "user")
        content = msg.get("content", "")
        image_payloads = image_payloads_for_message(msg, include_images)

        gemini_parts = msg.get("gemini_parts")
        if isinstance(gemini_parts, list):
            gemini_role = "model" if role in {"assistant", "model"} else "user"
            result.append({"role": gemini_role, "parts": gemini_parts or [{"text": ""}]})
            continue

        function_response = msg.get("gemini_function_response")
        if isinstance(function_response, dict):
            response_payload = function_response.get("response")
            if not isinstance(response_payload, dict):
                response_payload = {"result": response_payload}
            function_response_kwargs: dict[str, Any] = {
                "name": str(function_response.get("name") or ""),
                "response": response_payload,
            }
            call_id = str(function_response.get("id") or "").strip()
            if call_id:
                function_response_kwargs["id"] = call_id
            if image_payloads:
                function_response_kwargs["parts"] = [
                    types.FunctionResponsePart.from_bytes(data=payload["data"], mime_type=payload["mime_type"])
                    for payload in image_payloads
                ]
            response_part = types.Part(
                function_response=types.FunctionResponse(**function_response_kwargs)
            )
            result.append({"role": "user", "parts": [response_part]})
            continue

        if role == "system":
            continue

        if role in ("user", "human"):
            parts = [{"text": str(content)}] if content else []
            parts.extend(
                types.Part.from_bytes(data=payload["data"], mime_type=payload["mime_type"])
                for payload in image_payloads
            )
            result.append({"role": "user", "parts": parts or [{"text": ""}]})
        elif role in ("assistant", "model"):
            result.append({"role": "model", "parts": [{"text": content}]})

    result = _group_gemini_tool_responses(result)
    if not result or result[0]["role"] != "user":
        result.insert(0, {"role": "user", "parts": [{"text": "Hello"}]})

    return result


def join_prompts(*prompts: str) -> str:
    return "\n\n".join(prompt for prompt in prompts if prompt)


def place_turn_state(
    provider: str, messages: list[dict], system_prompt: str, turn_state: str,
) -> tuple[list[dict], str]:
    """Send state that changes every round where it does not undo OpenAI's prompt cache.

    OpenAI reuses a prompt only up to its first change, and instructions come
    before the whole conversation, so the state goes last. It must be a developer
    message: OpenAI saves the prompt up to the latest user message or tool result,
    so as a user message the state would be saved too and the next round would miss.
    The other providers have no such role and read it at the end of the system prompt.
    """
    if turn_state and provider in {"openai", "codex"}:
        return [*messages, {"role": "developer", "content": turn_state}], system_prompt
    return messages, join_prompts(system_prompt, turn_state)


def normalise_messages_for_openai_responses(
    messages: list[dict],
    include_images: bool = False,
) -> list[dict]:
    result: list[dict] = []
    for msg in messages:
        item_type = msg.get("type")
        if item_type == "function_call_output":
            # Monaw marks screenshots on the result with images/ephemeral; the
            # API accepts only call_id and output, so images go in the output.
            output = str(msg.get("output") or "")
            image_payloads = image_payloads_for_message(msg, include_images)
            if image_payloads:
                output_parts: list[dict] = [{"type": "input_text", "text": output}]
                output_parts += [
                    {
                        "type": "input_image",
                        "image_url": f"data:{payload['mime_type']};base64,"
                        f"{base64.b64encode(payload['data']).decode('ascii')}",
                    }
                    for payload in image_payloads
                ]
                result.append({"type": item_type, "call_id": msg.get("call_id", ""), "output": output_parts})
            else:
                result.append({"type": item_type, "call_id": msg.get("call_id", ""), "output": output})
            continue
        if item_type in {"function_call", "message", "reasoning"}:
            result.append({key: value for key, value in msg.items() if not key.startswith("_")})
            continue

        role = msg.get("role", "user")
        if role == "model":
            role = "assistant"
        if role == "system":
            continue

        content = msg.get("content", "")
        image_payloads = image_payloads_for_message(msg, include_images and role == "user")
        if image_payloads:
            content_parts: list[dict] = [{"type": "input_text", "text": str(content)}]
            for payload in image_payloads:
                encoded = base64.b64encode(payload["data"]).decode("ascii")
                content_parts.append(
                    {
                        "type": "input_image",
                        "image_url": f"data:{payload['mime_type']};base64,{encoded}",
                    }
                )
            result.append({"role": role, "content": content_parts})
        else:
            result.append({"role": role, "content": str(content)})
    return result


def normalise_messages_for_chat_completions(
    messages: list[dict],
    system_prompt: str,
    include_images: bool = False,
) -> list[dict]:
    """Convert history to Chat Completions, whose tool results are text only.

    Neighbouring messages from one side are joined because many local chat
    templates reject a conversation that does not alternate. Reasoning is never
    sent back.
    """
    result: list[dict] = []
    screenshots: list[dict] = []

    def image_parts(payloads: list[dict]) -> list[dict]:
        return [{
            "type": "image_url",
            "image_url": {"url": f"data:{item['mime_type']};base64,{base64.b64encode(item['data']).decode('ascii')}"},
        } for item in payloads]

    def add(role: str, text: str, images: list[dict]) -> None:
        last = result[-1] if result else {}
        if last.get("role") == role and not last.get("tool_calls"):
            previous = last["content"]
            if not images and isinstance(previous, str):
                last["content"] = "\n\n".join(part for part in (previous, text) if part)
                return
            parts = previous if isinstance(previous, list) else [{"type": "text", "text": previous}] if previous else []
            last["content"] = [*parts, *([{"type": "text", "text": text}] if text else []), *images]
            return
        result.append({"role": role, "content": [{"type": "text", "text": text}, *images] if images else text})

    def flush_screenshots() -> None:
        # Every tool result of a round must directly follow its calls.
        if screenshots:
            add("user", "Images returned by the tool results above:", image_parts(screenshots))
            screenshots.clear()

    for msg in messages:
        item_type = msg.get("type")
        if item_type == "reasoning" or msg.get("role") == "system":
            continue
        payloads = image_payloads_for_message(msg, include_images)
        unread = "" if include_images or not msg.get("images") else (
            "[An image is attached here, but this model cannot read images.]"
        )
        if item_type == "function_call_output":
            text = str(msg.get("output") or "")
            result.append({
                "role": "tool", "tool_call_id": str(msg.get("call_id") or ""),
                "content": f"{text}\n{unread}" if unread else text,
            })
            screenshots.extend(payloads)
            continue
        flush_screenshots()
        if item_type == "function_call":
            call = {
                "id": str(msg.get("call_id") or ""), "type": "function",
                "function": {"name": str(msg.get("name") or ""), "arguments": str(msg.get("arguments") or "{}")},
            }
            if result and result[-1]["role"] == "assistant":
                result[-1].setdefault("tool_calls", []).append(call)
            else:
                result.append({"role": "assistant", "content": "", "tool_calls": [call]})
            continue
        role = "assistant" if msg.get("role") in {"assistant", "model"} else "user"
        text = str(msg.get("content") or "")
        add(role, "\n".join(part for part in (text, unread) if part), image_parts(payloads) if role == "user" else [])
    flush_screenshots()
    if not result or result[0]["role"] != "user":
        result.insert(0, {"role": "user", "content": "Continue from the conversation context below."})
    if system_prompt:
        result.insert(0, {"role": "system", "content": system_prompt})
    return result


def gemini_request_payload(
    *,
    model_name: str,
    messages: list[dict],
    tools: list[dict],
    system_prompt: str,
    reasoning_effort: str,
    include_images: bool,
    tool_choice: str | dict | None = None,
) -> tuple[list[dict], Any]:
    from google.genai import types

    contents = normalise_messages_for_gemini(
        messages,
        system_prompt,
        include_images=include_images,
    )
    config_kwargs: dict = {}
    if current_output_limit.get() is not None:
        config_kwargs["max_output_tokens"] = current_output_limit.get()
    if system_prompt:
        config_kwargs["system_instruction"] = system_prompt
    thinking_config = gemini_thinking_config(model_name, reasoning_effort, types)
    if thinking_config is not None:
        output_limit = current_output_limit.get()
        thinking_budget = getattr(thinking_config, "thinking_budget", None)
        if output_limit is not None and thinking_budget is not None and thinking_budget > 0:
            thinking_config.thinking_budget = min(thinking_budget, max(0, output_limit - 1))
        config_kwargs["thinking_config"] = thinking_config
    if tools:
        config_kwargs["tools"] = [tools_to_gemini(tools)]
        if tool_choice in {"required", "any"}:
            config_kwargs["tool_config"] = types.ToolConfig(
                function_calling_config=types.FunctionCallingConfig(mode="ANY")
            )

    config = types.GenerateContentConfig(**config_kwargs) if config_kwargs else None
    return contents, config


def _instructions_follow_input(model_name: str) -> bool:
    """From GPT-6.2 on, OpenAI reads top-level instructions after the conversation."""
    match = re.match(r"gpt-(\d+)(?:\.(\d+))?", str(model_name or "").strip().lower())
    return bool(match) and (int(match[1]), int(match[2] or 0)) >= (6, 2)


def openai_responses_kwargs(
    *,
    model_name: str,
    messages: list[dict],
    tools: list[dict],
    system_prompt: str,
    reasoning_effort: str,
    include_images: bool,
    tool_choice: str | dict | None = None,
    prompt_in_input: bool = True,
) -> dict:
    if _instructions_follow_input(model_name):
        # These instructions are never cached, so they suit only what this request needs:
        # the state from place_turn_state. Left in the input, it would change the history
        # before the model's next reasoning, which OpenAI then drops. The fixed prompt
        # comes first in the input, where it is cached.
        # https://developers.openai.com/api/docs/guides/prompt-caching
        state = ""
        if messages and messages[-1].get("role") == "developer":
            *messages, last = messages
            state = str(last.get("content") or "")
        if system_prompt and prompt_in_input:
            messages, system_prompt = [{"role": "developer", "content": system_prompt}, *messages], ""
        system_prompt = join_prompts(system_prompt, state)
    kwargs: dict = {
        "model": model_name,
        "input": normalise_messages_for_openai_responses(
            messages,
            include_images=include_images,
        ),
    }
    if current_output_limit.get() is not None:
        kwargs["max_output_tokens"] = current_output_limit.get()
    if system_prompt:
        kwargs["instructions"] = system_prompt
    if openai_model_supports_reasoning_config(model_name):
        effort = openai_reasoning_effort(reasoning_effort, model_name)
        reasoning: dict[str, str] = {"effort": effort}
        if effort != "none":
            reasoning["summary"] = "auto"
        kwargs["reasoning"] = reasoning
    if tools:
        kwargs["tools"] = tools_to_openai_responses(tools)
        if tool_choice:
            kwargs["tool_choice"] = tool_choice
    return kwargs

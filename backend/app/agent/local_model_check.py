"""Settings checks for a local model server: list its models, then try one for real."""

from __future__ import annotations

import asyncio
import json
import time
from dataclasses import asdict
from typing import Any

from app.agent.harness.tool_protocol import ToolCallResult
from app.agent.llm_client import LLMClient, ResponseInterruptedError
from app.agent.local_models import (
    LocalCapabilities, LocalModelError, LocalModelProfile, discover, inspect_model, is_loopback_url,
    normalize_base_url, remember_profile, resolve_capabilities, same_origin,
)

# Loading a large model from disk can take minutes on an ordinary computer.
MODEL_TEST_TIMEOUT_SECONDS = 240
_CHECK_TOOL = {
    "name": "monaw_check",
    "description": "Connection check. Returns the value it receives.",
    "parameters": {
        "type": "object",
        "properties": {"value": {"type": "string", "description": "The word to return."}},
        "required": ["value"],
    },
}


def _info(profile: LocalModelProfile) -> dict[str, Any]:
    return {key: value for key, value in asdict(profile).items() if key not in {"server", "chat"}}


def capabilities_payload(capabilities: LocalCapabilities, *, checked: bool) -> dict[str, Any]:
    return {**asdict(capabilities), "tool_mode": capabilities.tool_mode, "checked": checked}


def _target(body: Any, saved: Any, saved_key: str) -> tuple[str, str]:
    """An unsaved address never receives the key saved for another server."""
    saved_url = getattr(saved, "base_url", "")
    base_url = normalize_base_url(body.base_url or saved_url)
    if body.api_key is not None:
        return base_url, body.api_key.strip()
    return base_url, saved_key if saved_url and same_origin(base_url, saved_url) else ""


async def discover_payload(body: Any, saved: Any, saved_key: str) -> dict[str, Any]:
    try:
        base_url, api_key = _target(body, saved, saved_key)
    except ValueError as exc:
        return {"ok": False, "error_code": "local_address_invalid", "error": str(exc)}
    found = {"base_url": base_url, "on_this_computer": is_loopback_url(base_url)}
    try:
        server, profiles = await discover(base_url, api_key)
    except LocalModelError as exc:
        return {"ok": False, **found, "error_code": exc.reason_code, "error": str(exc)}
    for profile in profiles:
        remember_profile(base_url, profile, body.service_id)
    return {
        "ok": True, **found, "server": server.kind, "lists_models": server.lists_models,
        "models": [_info(profile) for profile in profiles],
    }


async def _check_tool_loop(client: LLMClient) -> tuple[str, str]:
    """Ask for one harmless call and return its result, as an agent turn would."""
    messages: list[dict] = [{"role": "user", "content": (
        "Call the monaw_check tool once with the value ready. After you get its result, reply with one word."
    )}]
    response = await client.chat_with_tools(messages, [_CHECK_TOOL], "You are checking a connection.")
    call = next((item for item in response.tool_calls if item.tool_name == "monaw_check"), None)
    if call is None:
        return "failed", "The model answered without calling the tool."
    if not isinstance(call.arguments.get("value"), str):
        return "failed", "The model called the tool with the wrong arguments."
    messages += response.provider_messages
    for item in response.tool_calls:
        messages.append(client.build_provider_tool_result_message(ToolCallResult.from_output(
            call_id=item.call_id, name=item.tool_name, output=json.dumps({"value": "ready"}),
        )))
    reply = await client.chat_with_tools(messages, [_CHECK_TOOL], "You are checking a connection.")
    if reply.finish_reason not in {"stop", "tool_calls"}:
        return "failed", "The model did not finish its reply after the tool result."
    return "passed", "The model called a tool and continued from its result."


async def check_payload(body: Any, saved: Any, saved_key: str) -> dict[str, Any]:
    started = time.perf_counter()
    try:
        base_url, api_key = _target(body, saved, saved_key)
    except ValueError as exc:
        return {"ok": False, "error_code": "local_address_invalid", "error": str(exc)}
    result: dict[str, Any] = {"ok": False, "base_url": base_url}
    try:
        async with asyncio.timeout(MODEL_TEST_TIMEOUT_SECONDS):
            profile = await inspect_model(base_url, body.model, api_key, service_id=body.service_id)
            result["model"] = _info(profile)
            resolved = resolve_capabilities(profile, body.options)
            result["capabilities"] = capabilities_payload(resolved, checked=True)
            client = LLMClient("local", body.model.strip(), api_key, base_url=base_url, local_options=body.options)
            client._apply_local_profile(profile)
            try:
                if resolved.chosen_mode == "chat" or (profile.tools is False and not resolved.tools):
                    await client.chat([{"role": "user", "content": "Reply with the word ready."}])
                else:
                    try:
                        result["tool_check"], result["tool_detail"] = await _check_tool_loop(client)
                    except (LocalModelError, ResponseInterruptedError) as exc:
                        if getattr(exc, "reason_code", "") not in {"local_tools_unsupported", "local_tool_call_malformed"}:
                            raise
                        result.update(tool_check="failed", tool_detail=str(exc))
            finally:
                await client._openai_client.close()
        result["ok"] = True
    except LocalModelError as exc:
        result.update(error_code=exc.reason_code, error=str(exc))
    except ResponseInterruptedError as exc:
        result.update(error_code="local_model_error", error=str(exc))
    except TimeoutError:
        result.update(error_code="local_model_timeout", error=(
            f"The model did not answer within {MODEL_TEST_TIMEOUT_SECONDS} seconds. It may be too large for this "
            "computer, or still loading. Try again, or choose a smaller model."
        ))
    result["duration_ms"] = round((time.perf_counter() - started) * 1000)
    return result

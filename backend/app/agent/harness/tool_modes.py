"""Which of Monaw's tools a local model can use in a turn.

The user chooses full tools, essential tools or chat for each model. When the
chosen tools cannot work, the turn is an ordinary conversation: the model is told
that it cannot act, and the user is told why. It never changes to another set of
tools by itself, and its reply is never presented as completed work.
"""

from __future__ import annotations

import math
from typing import Callable

from app.agent.context_usage import DEFAULT_COMPACTION_RATIO, count_text_tokens, estimate_tool_schema_tokens
from app.agent.harness.essential_tools import EssentialToolRegistry
from app.agent.harness.task_tools import TASK_PROTOCOL
from app.agent.local_models import FULL_TOOLS_CONTEXT_TOKENS, remember_mode_context
from app.agent.tool_registry import ToolRegistry
from app.agent.turn_text import completion_protocol_prompt

# Full instructions and tool schemas may use this share of the input space; the rest
# is for the conversation and tool results.
_AGENT_PROMPT_SHARE = 0.8
# With essential tools: a question, a file excerpt to work on, and earlier rounds.
_ESSENTIAL_WORK_TOKENS = 3_072

CHAT_ONLY_PROMPT = (
    "## Chat Only\n"
    "You are answering in chat-only mode. You have no tools: you cannot open or change files, run commands, "
    "browse the web, control applications, or schedule anything, and you must not claim or imply that you did "
    "or will. Answer from the conversation and your own knowledge, and say so when a request needs an action "
    "you cannot take.\n"
    "Reply to the user directly."
)


class NoToolRegistry(ToolRegistry):
    """The tools of a reply that has none, so a model that names one anyway cannot run it."""

    def explain_missing(self, name: str) -> str:
        return f"'{name}' was not run: tools are off for this reply. Answer the user without it."


def _is_local(client) -> bool:
    return getattr(client, "provider", "") == "local"


def _essential_minimum(needed: int) -> int:
    """The smallest context that holds the instructions, some work, and the reply reserve."""
    minimum = math.ceil((needed + _ESSENTIAL_WORK_TOKENS) / 0.75)  # A quarter is kept for the reply,
    return minimum if minimum <= 16_384 else max(16_384, needed + _ESSENTIAL_WORK_TOKENS + 4_096)  # up to 4,096.


def _round_up(tokens: int, step: int) -> int:
    return math.ceil(tokens / step) * step


def measure_modes(client, prompt: Callable[..., str], registry) -> dict[str, tuple[int, int]]:
    """Tokens each mode uses before the conversation starts, and the context it needs."""
    full_prompt = completion_protocol_prompt(f"{prompt()}\n\n{TASK_PROTOCOL}", can_request_input=True)
    full = count_text_tokens(full_prompt, llm_client=client) + estimate_tool_schema_tokens(
        registry.get_all_tools(visible_only=True), llm_client=client,
    )
    essential = count_text_tokens(prompt(mode="essential"), llm_client=client) + estimate_tool_schema_tokens(
        EssentialToolRegistry(registry, client.context_token_limit).get_all_tools(), llm_client=client,
    )
    needs = {
        "full": (full, math.ceil(full / (_AGENT_PROMPT_SHARE * DEFAULT_COMPACTION_RATIO))),
        "essential": (essential, _essential_minimum(essential)),
    }
    remember_mode_context(needs["full"][1], needs["essential"][1])  # Settings and the picker apply the same limits.
    return needs


def turn_tool_mode(client, prompt: Callable[..., str], registry) -> tuple[str, str]:
    """The tools this turn has, and why it has none in words for the user."""
    if not _is_local(client):
        return "full", ""
    needs = measure_modes(client, prompt, registry)
    chosen, name = client.chosen_tool_mode, client.model_name
    if chosen == "chat":
        return "chat", (
            f"Chat only: tools are turned off for {name} in Settings > Connections, so Monaw can't use files, "
            "the browser, or other tools in this reply."
        )
    if not client.supports_tools:
        return "chat", (
            f"Chat only: {name} is not reported to support tool calls, so Monaw can't use files, "
            "the browser, or other tools in this reply. Choose a model with tool support, or set its tool calls to "
            "Supported in Settings > Connections."
        )
    if chosen == "essential" and not EssentialToolRegistry(registry, client.context_token_limit).get_all_tools():
        return "chat", "Chat only: the file tools that Essential tools uses are turned off in Settings."
    used, minimum = needs[chosen]
    if client.context_token_limit >= minimum:
        return chosen, ""
    # Room to spare for the conversation, and never less than the full tools need with everything connected.
    advised = _round_up(minimum, 1_024) if chosen == "essential" else max(
        FULL_TOOLS_CONTEXT_TOKENS, _round_up(int(minimum * 1.25), 4_096),
    )
    size = f"{client.context_token_limit:,}"
    loaded = f"is loaded with {size} tokens of context" if client.context_known else (
        f"does not report its context size, so Monaw assumes {size} tokens"
    )
    smaller = ""
    if chosen == "full" and client.context_token_limit >= needs["essential"][1]:
        smaller = " Essential tools do fit; you can choose them for this model in Settings > Connections."
    return "chat", (
        f"Chat only: {name} {loaded}. That is too small for {'the essential' if chosen == 'essential' else 'the full'} "
        f"tools, which take about {used:,} tokens before the conversation starts. To use them, load it with at least "
        f"{advised:,} tokens of context{'' if client.context_known else ' and enter that size in Settings > Connections'}."
        f"{smaller}"
    )


def unread_images_notice(client, images: list[dict] | None) -> str:
    if not images or getattr(client, "supports_vision", True):
        return ""
    return f"{client.model_name} can't read images, so the attached image was not included."


def context_hint(client) -> str:
    """The step that helps when a request does not fit a local model."""
    if not _is_local(client):
        return ""
    return (
        f" The local model {client.model_name} has {client.context_token_limit:,} tokens of context"
        f"{'' if client.context_known else ' (assumed; the server does not report it)'}. "
        "Load it with more, or start a new conversation."
    )

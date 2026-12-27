"""Connection identities and model metadata shared by settings, UI and runtime."""

from __future__ import annotations

from dataclasses import dataclass
from typing import Annotated, Any

from pydantic import AfterValidator, StringConstraints

# Each server the user adds is its own connection, "local:<service id>". The ID never
# changes or repeats, so a selection, a schedule and a saved key follow the server
# through a rename and never reach another one.
LOCAL_SERVICE_ID_PATTERN = r"[a-z0-9]{1,32}"
# The only server older settings could hold; they called its connection just "local".
FIRST_LOCAL_SERVICE_ID = "default"
_PROVIDER_PATTERN = rf"openai|gemini|codex|local(?::{LOCAL_SERVICE_ID_PATTERN})?"


def is_local_provider(provider: str) -> bool:
    return provider == "local" or provider.startswith("local:")


def local_provider(service_id: str) -> str:
    return f"local:{service_id}"


def canonical_provider(provider: str) -> str:
    return local_provider(FIRST_LOCAL_SERVICE_ID) if provider == "local" else provider


def local_service_id(provider: str) -> str:
    return canonical_provider(provider).partition(":")[2] if is_local_provider(provider) else ""


ProviderId = Annotated[str, StringConstraints(pattern=rf"^(?:{_PROVIDER_PATTERN})$"), AfterValidator(canonical_provider)]
OptionalProviderId = Annotated[
    str, StringConstraints(pattern=rf"^(?:{_PROVIDER_PATTERN})?$"), AfterValidator(canonical_provider),
]


@dataclass(frozen=True)
class ModelConnection:
    """A stable connection identity, independent of its API protocol."""

    id: str
    label: str
    protocol: str
    models: tuple[str, ...]
    api_key_attribute: str = ""
    api_key_required: bool = True
    # Models that still work here but are no longer offered as new choices.
    other_models: tuple[str, ...] = ()

    def api_key(self, settings: Any) -> str:
        """Resolve credentials internally without including them in the catalog."""
        return str(getattr(settings, self.api_key_attribute, "") or "") if self.api_key_attribute else ""

    def readiness(self, settings: Any, *, account_connected: bool = False) -> tuple[bool, str]:
        """Report configured credentials, not network or entitlement availability."""
        if not self.api_key_required:
            return True, ""
        ready = bool(self.api_key(settings).strip()) if self.api_key_attribute else account_connected
        reason = "Add an API key in Settings." if self.api_key_attribute else "Sign in to your ChatGPT account in Settings."
        return ready, "" if ready else reason


# What the picker offers for the OpenAI API. These IDs are Monaw's own, because OpenAI has
# no name that follows a family: requested_model() turns them into the newest version, so
# only this table changes when OpenAI releases one.
OPENAI_LATEST = {
    "gpt-sol-latest": "gpt-6.2-sol",
    "gpt-terra-latest": "gpt-6.1-terra",
    "gpt-luna-latest": "gpt-6-luna",
    "gpt-astra-latest": "gpt-6.3-astra",
}
OPENAI_MODELS = tuple(OPENAI_LATEST)
_NO_REASONING_OFF = ("gpt-6-sol", "gpt-6.1-sol", "gpt-6.2-sol", "gpt-6-astra", "gpt-6.2-astra", "gpt-6.3-astra")
# Not offered, but a saved choice or a name the user adds keeps its label and controls.
OPENAI_VERSIONS = (*_NO_REASONING_OFF, "gpt-6.1-terra", "gpt-6-luna")

GEMINI_MODELS = (
    "gemini-helium", "gemini-4-neon", "gemini-4-carbon", "gemini-4-hydrogen", "gemini-4-argon", "gemini-3.5-flash-lite",
)
GEMINI_OTHER_MODELS = ("gemini-pro-latest", "gemini-flash-latest", "gemini-flash-lite-latest")
# Google ended Argon on 2026-12-15 and answers it with Carbon, but refuses the name from new
# projects. Monaw asks for Carbon itself, and the label says so.
GEMINI_REPLACED = {"gemini-4-argon": "gemini-4-carbon"}
# These take their thinking level exactly as listed in reasoning_efforts().
GEMINI_LEVEL_MODELS = ("gemini-helium", "gemini-4-carbon", "gemini-4-neon", "gemini-4-hydrogen")
_GEMINI_EFFORTS = {
    "gemini-helium": ["minimal", "low", "medium", "high", "xhigh"],
    "gemini-4-neon": ["low", "medium", "high", "xhigh"],
    "gemini-4-hydrogen": ["low", "medium", "high", "xhigh"],
    "gemini-4-carbon": ["low", "medium", "high"],
    "gemini-pro-latest": ["low", "medium", "high"],
    "gemini-flash-latest": ["low", "medium", "high"],
    "gemini-flash-lite-latest": ["minimal", "low", "medium", "high"],
    "gemini-3.5-flash-lite": ["minimal", "low", "medium", "high"],
    "gemini-2.5-pro": ["low", "medium", "high"],
    "gemini-2.5-flash": ["none", "low", "medium", "high"],
    "gemini-2.5-flash-lite": ["none", "low", "medium", "high"],
}


def _openai_label(model: str) -> str:
    """gpt-6.1-sol reads as "GPT-6.1 Sol"."""
    version, _, family = model.removeprefix("gpt-").partition("-")
    return f"GPT-{version} {family.capitalize()}"


MODEL_LABELS = {
    **{model: _openai_label(model) for model in OPENAI_VERSIONS},
    # "Sol (GPT-6.2)": the fixed choice, and the version it uses now.
    **{alias: "{1} ({0})".format(*_openai_label(model).split()) for alias, model in OPENAI_LATEST.items()},
    "gemini-helium": "Gemini Helium",
    "gemini-4-carbon": "Gemini 4 Carbon",
    "gemini-4-neon": "Gemini 4 Neon",
    "gemini-3.5-flash-lite": "Gemini 3.5 Flash-Lite",
    "gemini-4-hydrogen": "Gemini 4 Hydrogen",
    "gemini-4-argon": "Gemini 4 Argon (now Carbon)",
    "gemini-pro-latest": "Gemini Pro Latest",
    "gemini-flash-latest": "Gemini Flash Latest",
    "gemini-flash-lite-latest": "Gemini Flash Lite Latest",
}
CONNECTIONS = {
    "openai": ModelConnection("openai", "OpenAI API", "openai_responses", OPENAI_MODELS, "openai_api_key",
                              other_models=OPENAI_VERSIONS),
    "codex": ModelConnection("codex", "OpenAI account", "chatgpt_account", tuple(OPENAI_LATEST.values()),
                             other_models=OPENAI_VERSIONS),
    "gemini": ModelConnection("gemini", "Google", "gemini_generate_content", GEMINI_MODELS, "google_api_key",
                              other_models=GEMINI_OTHER_MODELS),
    # The protocol of the user's own servers. Which servers exist, their models and
    # their keys come from settings, never from a built-in list.
    "local": ModelConnection("local", "Local", "openai_chat_completions", (), api_key_required=False),
}


def get_connection(connection_id: str) -> ModelConnection:
    """Resolve a registered connection; never route an unknown ID to a default."""
    connection_id = str(connection_id).strip().lower()
    try:
        return CONNECTIONS["local" if is_local_provider(connection_id) else connection_id]
    except KeyError as exc:
        raise ValueError(f"Unsupported model connection: {connection_id!r}.") from exc


def requested_model(connection_id: str, model_name: str) -> str:
    """The model name a request sends for a saved choice."""
    if is_local_provider(connection_id):
        return model_name
    return (GEMINI_REPLACED if connection_id == "gemini" else OPENAI_LATEST).get(model_name, model_name)


def reasoning_efforts(connection_id: str, model_name: str) -> list[str]:
    """Return supported controls for known models; unknown models expose none."""
    connection = get_connection(connection_id)
    if connection.protocol == "openai_chat_completions":
        return []  # Local servers share no reasoning control Monaw could rely on.
    model = requested_model(connection.id, model_name.lower())
    if connection.protocol == "gemini_generate_content":
        return list(_GEMINI_EFFORTS.get(model, ()))
    if model not in OPENAI_VERSIONS:
        return []
    levels = ["none", "low", "medium", "high", "xhigh", "max"]
    return levels[1:] if model in _NO_REASONING_OFF else levels


def normalize_reasoning_effort(connection_id: str, model_name: str, effort: str) -> str:
    """Normalize known controls while retaining explicit choices for unknown models."""
    effort = "max" if effort == "ultra" else effort
    levels = reasoning_efforts(connection_id, model_name)
    if not levels or effort in levels:
        return effort
    if effort == "minimal" and "low" in levels:
        return "low"  # A legacy minimum must not turn reasoning off.
    if effort in {"xhigh", "max"} and "high" in levels:
        return levels[-1]  # Retain the highest supported level without disabling thinking.
    if effort in {"none", "minimal"}:
        return levels[0]
    return "medium" if "medium" in levels else levels[0]


def initialize_provider_client(client: Any) -> None:
    """Initialize the SDK chosen by the connection's protocol."""
    protocol = get_connection(client.provider).protocol
    if protocol == "gemini_generate_content":
        from google import genai

        client._genai_client = genai.Client(api_key=client.api_key) if client.api_key else None
    elif protocol == "openai_responses":
        from openai import AsyncOpenAI

        client._openai_client = AsyncOpenAI(api_key=client.api_key, max_retries=0)
    elif protocol == "chatgpt_account":
        client._chatgpt_token = ""
    elif protocol == "openai_chat_completions":
        from app.agent.chat_completions import create_openai_client

        client._openai_client = create_openai_client(
            client.base_url, client.api_key, silence_seconds=client.local_silence_seconds,
        )
    else:
        raise ValueError(f"Unsupported model protocol: {protocol!r}.")

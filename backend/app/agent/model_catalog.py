"""Model catalog for the settings UI: built-in models, the signed-in ChatGPT
account's own list, and models the user added by name."""

from __future__ import annotations

import logging
import re
import threading
import time
from dataclasses import dataclass, field

import httpx

from app.agent.model_registry import (
    CONNECTIONS, MODEL_LABELS, local_provider, reasoning_efforts,
)

logger = logging.getLogger(__name__)

# The account token reads the same catalog the Codex tools use. It is not a
# published API, so any failure falls back to the built-in list.
ACCOUNT_MODELS_URL = "https://api.openai.com/v1/models"
ACCOUNT_MODELS_TTL_SECONDS = 600
# Levels Monaw sends; the account also lists "ultra", which requests map to "max".
_REASONING_LEVELS = ("none", "minimal", "low", "medium", "high", "xhigh", "max")

# The standard list has no field for what a model does, so its name decides.
_CHAT_MODEL_RE = re.compile(r"(?:gpt-|chatgpt-|codex-|o\d)")
_NOT_CHAT_RE = re.compile(r"image|audio|realtime|live|transcribe|translate|tts|search|research|instruct|embedding|moderation")
_SNAPSHOT_DATE_RE = re.compile(r"-\d{4}-\d{2}-\d{2}$")

_account_cache: tuple[float, list["AccountModel"]] | None = None
_account_cache_identity = ""
_account_lock = threading.Lock()


@dataclass(frozen=True)
class AccountModel:
    id: str
    label: str
    reasoning_efforts: list[str] = field(default_factory=list)


def _account_identity() -> str:
    """Read the signed-in identity before consulting account-specific metadata."""
    from app.agent.chatgpt_account import chatgpt_account

    return chatgpt_account.catalog_identity()


def _chat_model_ids(entries: list) -> list[str]:
    """Every chat model in a standard list, newest version first."""
    ids = dict.fromkeys(
        entry["id"].strip() for entry in entries if isinstance(entry, dict) and isinstance(entry.get("id"), str)
    )
    chat = [model for model in ids if _CHAT_MODEL_RE.match(model) and not _NOT_CHAT_RE.search(model)
            # A dated copy of a model that is also listed is the same choice twice.
            and _SNAPSHOT_DATE_RE.sub("", model) not in ids.keys() - {model}]

    def version(model: str) -> tuple[int, int]:
        match = re.match(r"gpt-(\d+)(?:\.(\d+))?", model)
        return (int(match[1]), int(match[2] or 0)) if match else (0, 0)

    return sorted(chat, key=version, reverse=True)


def parse_account_models(payload: object) -> list[AccountModel]:
    """The models an account offers in its picker, in the account's order."""
    entries = payload.get("models") if isinstance(payload, dict) else None
    if not isinstance(entries, list) and isinstance(payload, dict) and isinstance(payload.get("data"), list):
        # This form says nothing about reasoning, so no levels are claimed.
        return [AccountModel(id=model, label=MODEL_LABELS.get(model, model)) for model in _chat_model_ids(payload["data"])]
    if not isinstance(entries, list):
        return []
    listed = [
        entry for entry in entries
        if isinstance(entry, dict) and entry.get("visibility") == "list" and str(entry.get("slug") or "").strip()
    ]
    listed.sort(key=lambda entry: entry.get("priority") if isinstance(entry.get("priority"), (int, float)) else 1_000)
    models = []
    for entry in listed:
        levels = entry.get("supported_reasoning_levels") or []
        efforts = [
            str(level.get("effort") if isinstance(level, dict) else level)
            for level in levels if isinstance(levels, list)
        ]
        models.append(AccountModel(
            id=str(entry["slug"]).strip(),
            label=str(entry.get("display_name") or entry["slug"]).strip(),
            reasoning_efforts=[effort for effort in _REASONING_LEVELS if effort in efforts],
        ))
    return models


def _fetch_account_models() -> list[AccountModel] | None:
    """None when no ChatGPT account is signed in."""
    from app.agent.chatgpt_account import chatgpt_account

    if not chatgpt_account.status().get("connected"):
        return None
    token = chatgpt_account.access_token()
    response = httpx.get(ACCOUNT_MODELS_URL, headers={"Authorization": f"Bearer {token}"}, timeout=10)
    response.raise_for_status()
    return parse_account_models(response.json())


def account_models(*, refresh: bool = False) -> list[AccountModel]:
    """The signed-in account's models, cached briefly; empty when unavailable."""
    global _account_cache, _account_cache_identity
    identity = _account_identity()
    with _account_lock:
        if identity != _account_cache_identity or not identity:
            _account_cache = None
            _account_cache_identity = identity
        if not identity:
            return []
        if not refresh and _account_cache is not None and time.monotonic() - _account_cache[0] < ACCOUNT_MODELS_TTL_SECONDS:
            return _account_cache[1]
    try:
        models = _fetch_account_models()
    except Exception as exc:  # noqa: BLE001 - any failure means the built-in list
        logger.warning("Could not load the ChatGPT account's models: %s", exc)
        models = []
    with _account_lock:
        if identity != _account_identity():
            return []  # A completed request from an old account cannot refill the cache.
        if models is None:
            _account_cache = None  # signed out
            return []
        # Only a good list is cached, so a sign-in shows at once and an outage
        # keeps the last good list.
        if models:
            _account_cache = (time.monotonic(), models)
        return _account_cache[1] if _account_cache is not None else []


def _local_provider_option(service) -> dict:
    """Describe one local server from saved settings; reading the catalog never contacts it."""
    from app.agent.local_model_check import capabilities_payload
    from app.agent.local_models import is_loopback_url, known_profile, remote_host, resolve_capabilities

    capabilities = {}
    for model in service.models:
        profile = known_profile(service.base_url, model, service.id)
        capabilities[model] = capabilities_payload(
            resolve_capabilities(profile, service.options.get(model)), checked=profile is not None,
        )
    return {
        "id": local_provider(service.id), "connection_id": "local", "label": service.name,
        "protocol": CONNECTIONS["local"].protocol, "available": bool(service.models),
        "unavailable_reason": "" if service.models else "Add a model to this service in Settings > Connections.",
        "models": list(service.models), "labels": {model: model for model in service.models},
        "reasoning_efforts": {model: [] for model in service.models}, "source": "settings",
        "on_this_computer": is_loopback_url(service.base_url), "host": remote_host(service.base_url),
        "capabilities": capabilities,
    }


def model_options_payload(custom_models: dict[str, list[str]] | None = None, *, settings=None, llm=None) -> dict:
    """Publish one secret-free registry for every model selection surface."""
    from app.agent.chatgpt_account import chatgpt_account

    custom_models = custom_models or {}
    live = account_models()
    account = chatgpt_account.status()
    providers = []
    for provider, connection in CONNECTIONS.items():
        if provider == "local":
            providers.extend(_local_provider_option(service) for service in getattr(llm, "local_services", ()))
            continue
        models = list(connection.models)
        # Labels also cover models that work but are not offered, so a saved one is not an error.
        usable = [*models, *(model for model in connection.other_models if model not in models)]
        labels = {model: MODEL_LABELS.get(model, model) for model in usable}
        efforts = {model: reasoning_efforts(provider, model) for model in usable}
        source = "built_in"
        if provider == "codex" and live:
            models = [model.id for model in live]
            labels = {model.id: model.label for model in live}
            efforts = {model.id: model.reasoning_efforts for model in live}
            source = "account"
        for model in custom_models.get(provider, []):
            if model not in models:
                models.append(model)
                labels[model] = MODEL_LABELS.get(model, model)
                efforts[model] = reasoning_efforts(provider, model)
        available, reason = connection.readiness(
            settings, account_connected=bool(account.get("connected") and account.get("plan_usage")),
        )
        providers.append({
            "id": provider, "connection_id": connection.id, "label": connection.label,
            "protocol": connection.protocol, "available": available, "unavailable_reason": reason,
            "models": models, "labels": labels, "reasoning_efforts": efforts, "source": source,
        })
    return {"providers": providers}

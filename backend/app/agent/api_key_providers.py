"""Choosing between the user's OpenAI and Google API keys for a feature."""

from __future__ import annotations

from app.agent.model_registry import is_local_provider

KEY_PROVIDERS = ("openai", "gemini")


def saved_api_keys(base_settings) -> dict[str, str]:
    return {
        "openai": str(getattr(base_settings, "openai_api_key", "") or "").strip(),
        "gemini": str(getattr(base_settings, "google_api_key", "") or "").strip(),
    }


def resolve_key_provider(preference: str, keys: dict[str, str], chat_provider: str = "") -> str:
    """Return the provider a feature uses, or "" when it has no key.

    "auto" follows the chat model's provider when its key is saved, then
    prefers OpenAI, then Google. A ChatGPT sign-in ("codex") has no API key.
    With a local chat model, "auto" never sends content to a cloud provider;
    choosing OpenAI or Google for the feature still does.
    """
    if preference in KEY_PROVIDERS:
        return preference if keys.get(preference) else ""
    if is_local_provider(chat_provider):
        return ""
    if chat_provider in KEY_PROVIDERS and keys.get(chat_provider):
        return chat_provider
    return next((provider for provider in KEY_PROVIDERS if keys.get(provider)), "")

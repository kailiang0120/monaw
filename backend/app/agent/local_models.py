"""Model servers the user runs: address, discovery, and what each model can do.

Chat always uses the server's OpenAI-compatible API. The servers' own read-only
endpoints are consulted only for facts that API does not report: tool and image
support, the context size in use, and whether a model really runs elsewhere.
An unknown fact stays unknown; it is never assumed to be supported.
"""

from __future__ import annotations

import asyncio
import ipaddress
from dataclasses import dataclass
from typing import Any, ClassVar
from urllib.parse import urlsplit, urlunsplit

import httpx

DEFAULT_LOCAL_BASE_URL = "http://127.0.0.1:11434/v1"
# Assumed when a server does not report its size. Sending more than a server
# holds can silently drop the start of the prompt, including the instructions.
DEFAULT_LOCAL_CONTEXT_TOKENS = 4_096
# Used until a chat has measured what each tool mode needs.
FULL_TOOLS_CONTEXT_TOKENS = 32_768
ESSENTIAL_TOOLS_CONTEXT_TOKENS = 8_192
MAX_LISTED_MODELS = 200
SERVER_LABELS = {
    "ollama": "Ollama",
    "lmstudio": "LM Studio",
    "llamacpp": "llama.cpp server",
    "compatible": "OpenAI-compatible server",
}
_PROBE_TIMEOUT = httpx.Timeout(10.0, connect=3.0)
_NO_CLOUD = "Nothing was sent to a cloud model."


class LocalModelError(RuntimeError):
    """A local-server problem with a message the user can act on."""

    def __init__(self, message: str, reason_code: str = "local_model_error", *, retryable: bool = False) -> None:
        super().__init__(message)
        self.reason_code = reason_code
        self.retryable = retryable


@dataclass(frozen=True)
class RemovedLocalService:
    """Stands in for a server that a saved selection still names after it was removed."""

    id: str
    base_url: str = DEFAULT_LOCAL_BASE_URL

    options: ClassVar[dict] = {}
    error: ClassVar[LocalModelError] = LocalModelError(
        "The local service this model belonged to was removed from Settings > Connections. Choose another model. "
        f"{_NO_CLOUD}", "local_service_removed",
    )

    def model_dump_json(self) -> str:
        return f"removed:{self.id}"


@dataclass(frozen=True)
class LocalModelProfile:
    """What a server reports about one model; None means it does not say."""

    id: str
    server: str = "compatible"
    tools: bool | None = None
    vision: bool | None = None
    reasoning: bool | None = None
    context_tokens: int | None = None
    max_context_tokens: int | None = None
    # The host that runs a model which the local server only forwards to.
    remote_host: str = ""
    # False for models that can only produce embeddings.
    chat: bool = True


@dataclass(frozen=True)
class LocalServer:
    base_url: str
    kind: str
    model_ids: tuple[str, ...] = ()
    lists_models: bool = True


@dataclass(frozen=True)
class LocalCapabilities:
    tools: bool
    vision: bool
    context_tokens: int
    # False while the context size is only the conservative assumption.
    context_known: bool
    # The user's choice for this model, and the context each choice needs.
    chosen_mode: str = "full"
    full_context_tokens: int = FULL_TOOLS_CONTEXT_TOKENS
    essential_context_tokens: int = ESSENTIAL_TOOLS_CONTEXT_TOKENS

    def fits(self, mode: str) -> bool:
        return self.context_tokens >= (
            self.essential_context_tokens if mode == "essential" else self.full_context_tokens
        )

    @property
    def tool_mode(self) -> str:
        """What chats will use. A mode that does not work becomes chat, never another set of tools."""
        works = self.chosen_mode != "chat" and self.tools and self.fits(self.chosen_mode)
        return self.chosen_mode if works else "chat"


# ---------------------------------------------------------------------------
# Address
# ---------------------------------------------------------------------------


def normalize_base_url(value: str) -> str:
    """Accept what users paste (with or without http:// or /v1) as one API base URL."""
    text = str(value or "").strip() or DEFAULT_LOCAL_BASE_URL
    if "://" not in text:
        text = f"http://{text}"
    try:
        parts = urlsplit(text)
        host, port = parts.hostname, parts.port
    except ValueError as exc:
        raise ValueError("Enter a valid server address, such as http://127.0.0.1:11434.") from exc
    if parts.scheme not in {"http", "https"} or not host or any(char.isspace() for char in text):
        raise ValueError("Enter an http:// or https:// server address, such as http://127.0.0.1:11434.")
    if parts.username is not None or parts.password is not None or parts.query or parts.fragment:
        raise ValueError("Enter only the server address. Put a key in the API key field.")
    if host == "0.0.0.0":
        host = "127.0.0.1"  # An address servers listen on, not one to connect to.
    path = parts.path.rstrip("/")
    for suffix in ("/chat/completions", "/models"):
        path = path.removesuffix(suffix)
    if path in {"", "/api"}:
        path = "/v1"
    netloc = f"[{host}]" if ":" in host else host
    if port is not None:
        netloc += f":{port}"
    return urlunsplit((parts.scheme, netloc, path, "", ""))


def is_loopback_url(base_url: str) -> bool:
    host = urlsplit(base_url).hostname or ""
    if host == "localhost" or host.endswith(".localhost"):
        return True
    try:
        return ipaddress.ip_address(host).is_loopback
    except ValueError:
        return False


def remote_host(base_url: str) -> str:
    """The host that receives chats, or "" for this computer."""
    return "" if is_loopback_url(base_url) else urlsplit(base_url).hostname or ""


def same_origin(first: str, second: str) -> bool:
    left, right = urlsplit(first), urlsplit(second)
    return (left.scheme, left.netloc) == (right.scheme, right.netloc)


def http_client(
    base_url: str, api_key: str = "", *, timeout: httpx.Timeout | None = None, limits: httpx.Limits | None = None,
) -> httpx.AsyncClient:
    """Never follow a redirect or use a proxy that could carry a local chat elsewhere."""
    return httpx.AsyncClient(
        timeout=timeout or _PROBE_TIMEOUT, limits=limits or httpx.Limits(),
        follow_redirects=False,
        trust_env=not is_loopback_url(base_url),
        headers={"Authorization": f"Bearer {api_key}"} if api_key else {},
    )


def _root_url(base_url: str) -> str:
    """Where a server's own endpoints live, beside its /v1 API."""
    return base_url.removesuffix("/v1")


# ---------------------------------------------------------------------------
# Errors
# ---------------------------------------------------------------------------


def offline_error(base_url: str) -> LocalModelError:
    return LocalModelError(
        f"Can't reach the local model server at {base_url}. Start it (open Ollama or LM Studio, or run "
        f"llama-server) and check the address in Settings > Connections, then try again. {_NO_CLOUD}",
        "local_model_offline",
    )


def timeout_error(base_url: str) -> LocalModelError:
    return LocalModelError(
        f"The local model server at {base_url} accepted the connection but did not answer in time. "
        f"It may be busy or still loading a model. {_NO_CLOUD}",
        "local_model_timeout",
    )


def _error_text(body: Any, api_key: str = "") -> str:
    """The server's own explanation, bounded and without the key it was sent."""
    if isinstance(body, dict):
        body = body.get("error", body.get("message", body.get("detail", "")))
        if isinstance(body, dict):
            body = body.get("message", "")
    text = " ".join(str(body or "").split())
    if api_key:
        text = text.replace(api_key, "[key]")
    return text[:300]


def status_error(status: int, body: Any, *, base_url: str, model: str = "", api_key: str = "") -> LocalModelError:
    """Turn a server's HTTP or stream error into an explanation and a next step."""
    detail = _error_text(body, api_key)
    lowered = detail.lower()
    said = f" The server said: {detail}" if detail else ""
    if status in {401, 403}:
        return LocalModelError(
            f"The local model server at {base_url} rejected the API key. "
            f"Check it in Settings > Connections.{said}", "local_model_auth",
        )
    if "does not support tools" in lowered or "tools param requires" in lowered:
        return LocalModelError(
            f"{model} can't call tools on this server. In Settings > Connections, set its Tools option to "
            f"Off to use it for chat only, or choose another model.{said}", "local_tools_unsupported",
        )
    if ("context" in lowered and any(word in lowered for word in ("exceed", "overflow", "length", "size", "larger"))):
        return LocalModelError(
            f"The request is larger than the context {model or 'the model'} is loaded with. Load it with more "
            f"context, or start a new conversation.{said}", "local_context_exceeded",
        )
    if "loading model" in lowered:
        return LocalModelError(
            f"The local model server at {base_url} is still loading its model. Try again in a moment.{said}",
            "local_model_loading",
        )
    if status == 503:
        return LocalModelError(
            f"The local model server at {base_url} is busy. Try again in a moment.{said}", "local_model_busy",
        )
    if status == 404 or ("model" in lowered and ("not found" in lowered or "not loaded" in lowered)):
        return LocalModelError(
            f"The local model server at {base_url} does not have the model {model!r}. Download or load it there, "
            f"or choose another model.{said}", "local_model_missing",
        )
    if 300 <= status < 400:
        return LocalModelError(
            f"The server at {base_url} redirected the request, so it was not sent. Enter the final address in "
            "Settings > Connections.", "local_model_error",
        )
    return LocalModelError(f"The local model server at {base_url} returned an error (HTTP {status}).{said}")


def remote_model_error(model: str, host: str) -> LocalModelError:
    return LocalModelError(
        f"{model} does not run on your server: Ollama forwards it to {host}. Monaw did not send this chat. "
        "Choose a model that is downloaded to the server.", "local_model_remote",
    )


# ---------------------------------------------------------------------------
# Discovery
# ---------------------------------------------------------------------------


def _json(response: httpx.Response) -> Any:
    try:
        return response.json()
    except ValueError:
        return None


async def _optional(http: httpx.AsyncClient, method: str, url: str, **kwargs) -> Any:
    """Read an endpoint only some servers have; anything else is no information."""
    try:
        response = await http.request(method, url, **kwargs)
    except httpx.HTTPError:
        return None
    return _json(response) if response.status_code == 200 else None


def _positive_int(value: Any) -> int | None:
    return value if isinstance(value, int) and not isinstance(value, bool) and value > 0 else None


def _flag(value: Any) -> bool | None:
    return value if isinstance(value, bool) else None


def _entries(payload: Any, key: str) -> list[dict]:
    items = payload.get(key) if isinstance(payload, dict) else None
    return [item for item in items if isinstance(item, dict)] if isinstance(items, list) else []


# The program last recognized at each address, with the models it listed. While
# that list is unchanged, a turn does not ask again which program it talks to.
_known_servers: dict[str, tuple[str, tuple[str, ...]]] = {}


async def _identify(http: httpx.AsyncClient, base_url: str) -> str:
    root = _root_url(base_url)
    props, version, lmstudio, lmstudio_old = await asyncio.gather(
        _optional(http, "GET", f"{root}/props"),
        _optional(http, "GET", f"{root}/api/version"),
        _optional(http, "GET", f"{root}/api/v1/models"),
        _optional(http, "GET", f"{root}/api/v0/models"),
    )
    if isinstance(props, dict) and ("default_generation_settings" in props or props.get("role") == "router"):
        return "llamacpp"
    if isinstance(version, dict) and isinstance(version.get("version"), str):
        return "ollama"
    if isinstance(lmstudio, dict) and isinstance(lmstudio.get("models"), list):
        return "lmstudio"
    if isinstance(lmstudio_old, dict) and isinstance(lmstudio_old.get("data"), list):
        return "lmstudio"
    return "compatible"


async def connect(http: httpx.AsyncClient, base_url: str, api_key: str = "", *, recheck: bool = False) -> LocalServer:
    """Prove the server answers, read its model list, and identify it when it is new or changed."""
    try:
        response = await http.get(f"{base_url}/models")
    except httpx.ConnectError as exc:
        raise offline_error(base_url) from exc
    except httpx.TimeoutException as exc:
        raise (offline_error if isinstance(exc, httpx.ConnectTimeout) else timeout_error)(base_url) from exc
    except httpx.HTTPError as exc:
        raise offline_error(base_url) from exc
    # A server without a model list still works with a model name typed by hand.
    lists_models = response.status_code not in {404, 405, 501}
    if lists_models and response.status_code != 200:
        raise status_error(response.status_code, _json(response), base_url=base_url, api_key=api_key)
    payload = _json(response) if lists_models else {}
    if lists_models and not (isinstance(payload, dict) and isinstance(payload.get("data"), (list, type(None)))
                             and "data" in payload):
        raise LocalModelError(
            f"{base_url} answered, but not as an OpenAI-compatible model server. Check the address and port.",
            "local_model_error",
        )
    ids = [item["id"].strip() for item in _entries(payload, "data") if isinstance(item.get("id"), str)]
    model_ids = tuple(dict.fromkeys(item for item in ids if item))[:MAX_LISTED_MODELS]
    known_kind, known_ids = _known_servers.get(base_url, ("", ()))
    if known_kind and known_ids == model_ids and not recheck:
        return LocalServer(base_url, known_kind, model_ids, lists_models)
    kind = await _identify(http, base_url)
    # llama-server lists its models to anyone, so a wrong key would only show up in the first chat.
    if kind == "compatible" and any(item.get("owned_by") == "llamacpp" for item in _entries(payload, "data")):
        try:
            refused = (await http.get(f"{_root_url(base_url)}/props")).status_code == 401
        except httpx.HTTPError:
            refused = False
        if refused:
            raise status_error(401, None, base_url=base_url, api_key=api_key)
        kind = "llamacpp"
    if kind == "compatible":
        _known_servers.pop(base_url, None)  # It may only have been too busy to say.
    else:
        _known_servers[base_url] = (kind, model_ids)
    return LocalServer(base_url, kind, model_ids, lists_models)


async def _ollama_running(http: httpx.AsyncClient, server: LocalServer) -> list[dict]:
    return _entries(await _optional(http, "GET", f"{_root_url(server.base_url)}/api/ps"), "models")


async def _describe_ollama(
    http: httpx.AsyncClient, server: LocalServer, model: str, running: list[dict] | None = None,
) -> LocalModelProfile:
    root = _root_url(server.base_url)
    response = await http.post(f"{root}/api/show", json={"model": model})
    if response.status_code == 404:
        raise status_error(404, _json(response), base_url=server.base_url, model=model)
    show = _json(response) if response.status_code == 200 else None
    show = show if isinstance(show, dict) else {}
    capabilities = show.get("capabilities") if isinstance(show.get("capabilities"), list) else None

    def has(name: str) -> bool | None:
        return None if capabilities is None else name in capabilities

    info = show.get("model_info") if isinstance(show.get("model_info"), dict) else {}
    context = _positive_int(show.get("serving_context_length"))
    for line in str(show.get("parameters") or "").splitlines():
        name, _, value = line.strip().partition(" ")
        if name == "num_ctx" and value.strip().isdigit():
            context = int(value)
    # The size a loaded model really has beats every configured value.
    names = {model, f"{model}:latest"}
    for item in await _ollama_running(http, server) if running is None else running:
        if names & {item.get("name"), item.get("model")}:
            context = _positive_int(item.get("context_length")) or context
    return LocalModelProfile(
        model, server.kind, tools=has("tools"), vision=has("vision"), reasoning=has("thinking"),
        context_tokens=context,
        max_context_tokens=next((_positive_int(value) for key, value in info.items()
                                 if str(key).endswith(".context_length")), None),
        remote_host=str(show.get("remote_host") or ("ollama.com" if show.get("remote_model") else "")),
        chat=not capabilities or "completion" in capabilities,
    )


async def _describe_llamacpp(
    http: httpx.AsyncClient, server: LocalServer, model: str, *, load: bool = False,
) -> LocalModelProfile:
    # A server that offers several models needs the name, and loads the model to
    # describe it unless told not to. A server with one model ignores both.
    response = await http.get(
        f"{_root_url(server.base_url)}/props", params={"model": model, "autoload": str(load).lower()},
        timeout=httpx.Timeout(None, connect=3.0) if load else _PROBE_TIMEOUT,
    )
    payload = _json(response)
    if response.status_code == 401 or (response.status_code != 200 and "not found" in _error_text(payload).lower()):
        raise status_error(response.status_code, payload, base_url=server.base_url, model=model)
    props = payload if response.status_code == 200 and isinstance(payload, dict) else {}

    def section(name: str) -> dict:
        return props[name] if isinstance(props.get(name), dict) else {}

    template = section("chat_template_caps")
    tools = _flag(template.get("supports_tools"))
    if tools and template.get("supports_tool_calls") is False:
        tools = False
    return LocalModelProfile(
        model, server.kind, tools=tools, vision=_flag(section("modalities").get("vision")),
        context_tokens=_positive_int(section("default_generation_settings").get("n_ctx")),
    )


def _lmstudio_profile(server: LocalServer, model: str, item: dict) -> LocalModelProfile:
    """Read one entry from LM Studio's current (v1) or older (v0) model list."""
    raw = item.get("capabilities")
    capabilities = raw if isinstance(raw, dict) else {}
    loaded = [entry for entry in item.get("loaded_instances") or [] if isinstance(entry, dict)]
    instance = next((entry for entry in loaded if entry.get("id") == model), loaded[0] if loaded else {})
    config = instance.get("config") if isinstance(instance.get("config"), dict) else {}
    vision = _flag(capabilities.get("vision"))
    tools = _flag(capabilities.get("trained_for_tool_use"))
    if isinstance(raw, list):
        tools = "tool_use" in raw
    if vision is None and "key" not in item and item.get("type") in {"llm", "vlm"}:
        vision = item["type"] == "vlm"  # The v0 list reports images only through the type.
    return LocalModelProfile(
        model, server.kind, tools=tools, vision=vision,
        reasoning=True if capabilities.get("reasoning") else None,
        context_tokens=_positive_int(config.get("context_length")) or _positive_int(item.get("loaded_context_length")),
        max_context_tokens=_positive_int(item.get("max_context_length")),
    )


async def _lmstudio_entries(http: httpx.AsyncClient, server: LocalServer) -> dict[str, dict]:
    root = _root_url(server.base_url)
    entries: dict[str, dict] = {}
    for item in _entries(await _optional(http, "GET", f"{root}/api/v1/models"), "models"):
        for name in (item.get("key"), *(entry.get("id") for entry in item.get("loaded_instances") or []
                                         if isinstance(entry, dict))):
            if isinstance(name, str):
                entries.setdefault(name, item)
    if not entries:
        for item in _entries(await _optional(http, "GET", f"{root}/api/v0/models"), "data"):
            if isinstance(item.get("id"), str):
                entries[item["id"]] = item
    return entries


async def describe(
    http: httpx.AsyncClient, server: LocalServer, model: str, running: list[dict] | None = None,
) -> LocalModelProfile:
    """Read one model's reported abilities. Raises when the server says it is missing."""
    try:
        if server.kind == "ollama":
            return await _describe_ollama(http, server, model, running)
        if server.kind == "llamacpp":
            return await _describe_llamacpp(http, server, model)
        if server.kind == "lmstudio":
            entries = await _lmstudio_entries(http, server)
            if model in entries:
                return _lmstudio_profile(server, model, entries[model])
            if entries and model not in server.model_ids:
                raise status_error(404, None, base_url=server.base_url, model=model)
    except httpx.TimeoutException as exc:
        raise timeout_error(server.base_url) from exc
    except httpx.HTTPError as exc:
        raise offline_error(server.base_url) from exc
    return LocalModelProfile(model, server.kind)


async def discover(base_url: str, api_key: str = "") -> tuple[LocalServer, list[LocalModelProfile]]:
    """List the chat models a server offers, with what it reports about each. Loads none of them."""
    async with http_client(base_url, api_key) as http:
        server = await connect(http, base_url, api_key, recheck=True)
        if server.kind == "lmstudio":
            entries = await _lmstudio_entries(http, server)
            ids = [item for item in server.model_ids
                   if entries.get(item, {}).get("type") not in {"embedding", "embeddings"}]
            return server, [
                _lmstudio_profile(server, item, entries[item]) if item in entries
                else LocalModelProfile(item, server.kind) for item in ids
            ]
        running = await _ollama_running(http, server) if server.kind == "ollama" else None
        gate = asyncio.Semaphore(6)

        async def read(model: str) -> LocalModelProfile:
            async with gate:
                try:
                    return await describe(http, server, model, running)
                except LocalModelError:
                    return LocalModelProfile(model, server.kind)

        profiles = await asyncio.gather(*(read(item) for item in server.model_ids))
        return server, [item for item in profiles if item.chat]


# ---------------------------------------------------------------------------
# Capabilities used by a chat
# ---------------------------------------------------------------------------


# The last report for each (service, address, model), so screens can show it without a
# request. A service whose address changes starts again, as does another service at the
# same address, which may use a different key.
_known_profiles: dict[tuple[str, str, str], LocalModelProfile] = {}


def remember_profile(base_url: str, profile: LocalModelProfile, service_id: str = "") -> None:
    _known_profiles[(service_id, base_url, profile.id)] = profile


def known_profile(base_url: str, model: str, service_id: str = "") -> LocalModelProfile | None:
    return _known_profiles.get((service_id, base_url, model))


# Measured from the real instructions and tools at each turn, which connected apps enlarge.
_mode_context_tokens: dict[str, int] = {}


def remember_mode_context(full: int, essential: int) -> None:
    _mode_context_tokens.update(full_context_tokens=full, essential_context_tokens=essential)


def resolve_capabilities(profile: LocalModelProfile | None, options: Any = None) -> LocalCapabilities:
    """The user's explicit choice wins; otherwise only a reported ability counts."""
    def choose(name: str) -> bool:
        choice = str(getattr(options, name, "auto") or "auto")
        return choice == "on" if choice in {"on", "off"} else getattr(profile, name, None) is True

    reported = getattr(profile, "context_tokens", None)
    chosen = int(getattr(options, "context_tokens", 0) or 0)
    # A larger typed value cannot enlarge what the server has already loaded.
    context = min(reported, chosen) if reported and chosen else reported or chosen
    return LocalCapabilities(
        tools=choose("tools"), vision=choose("vision"),
        context_tokens=context or DEFAULT_LOCAL_CONTEXT_TOKENS, context_known=bool(context),
        chosen_mode=str(getattr(options, "tool_mode", "full") or "full"), **_mode_context_tokens,
    )


async def _load_model(http: httpx.AsyncClient, base_url: str, model: str, api_key: str) -> None:
    """Load a model with a one-token reply, exactly as the chat will load it."""
    try:
        response = await http.post(f"{base_url}/chat/completions", json={
            "model": model, "messages": [{"role": "user", "content": "Hi"}], "max_tokens": 1,
        }, timeout=httpx.Timeout(None, connect=3.0))
    except httpx.HTTPError as exc:
        raise offline_error(base_url) from exc
    if response.status_code != 200:
        raise status_error(response.status_code, _json(response), base_url=base_url, model=model, api_key=api_key)


async def inspect_model(
    base_url: str, model: str, api_key: str = "", *, service_id: str = "", load: bool = True,
) -> LocalModelProfile:
    """Check the server now and read what this model can do before using it.

    These servers settle the context size when they load a model, so an unloaded
    model is loaded first; the caller bounds how long that may take.
    """
    model = str(model or "").strip()
    if not model:
        raise LocalModelError(
            "Choose a local model in Settings > Connections, or pick another model.", "local_model_missing",
        )
    async with http_client(base_url, api_key) as http:
        server = await connect(http, base_url, api_key)
        profile = await describe(http, server, model)
        if profile.remote_host:
            raise remote_model_error(model, profile.remote_host)
        if load and not profile.context_tokens and server.kind == "llamacpp":
            try:
                profile = await _describe_llamacpp(http, server, model, load=True)
            except httpx.HTTPError as exc:
                raise offline_error(base_url) from exc
        elif load and not profile.context_tokens and server.kind in {"ollama", "lmstudio"}:
            await _load_model(http, base_url, model, api_key)
            profile = await describe(http, server, model)
    remember_profile(base_url, profile, service_id)
    return profile

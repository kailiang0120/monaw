"""Conservative secret handling for previews, diagnostics and file boundaries.

These labels protect known locations; they do not certify arbitrary content safe.
"""

from __future__ import annotations

import os
import json
import re
from pathlib import Path
from typing import Any
from urllib.parse import unquote_plus

_SECRET_KEY = re.compile(
    r"password|passwd|secret|token|api[_-]?key|authorization|cookie|credential|private[_-]?key",
    re.I,
)
_ENV_CREDENTIAL = re.compile(
    r"(?:^|_)(?:API_KEY|TOKEN|CLIENT_SECRET|SECRET|PASSWORD|PRIVATE_KEY|COOKIE|CREDENTIALS?)$",
    re.I,
)
_CONFIG_SCALARS = {"true", "false", "null", "none", "yes", "no", "on", "off"}
_PRIVATE_KEY = re.compile(
    r"-----BEGIN (?:[A-Z ]*PRIVATE KEY|OPENSSH PRIVATE KEY)-----.*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)",
    re.S,
)
_ASSIGNMENT = re.compile(
    r"(?i)(\b(?:password|passwd|secret|token|api[_-]?key|authorization|cookie)\b[\"']?\s*[:=]\s*)(?:\"[^\"]*\"|'[^']*'|[^\s,;}]+)"
)
_BEARER = re.compile(r"(?i)\bBearer\s+[A-Za-z0-9._~+/=-]+")
_URL = re.compile(r"https?://[^\s\"'<>]+", re.I)
_URL_PARAMETER = re.compile(r"([?&#])([^=?&#]+)(=)([^&#\s\"'<>]*)")
_URL_CREDENTIAL_NAMES = {
    "access_token", "refresh_token", "id_token", "oauth_token", "oauth_verifier",
    "authorization_code", "client_secret", "api_key", "token", "code", "state",
    "session_state", "password", "secret", "credential", "credentials", "assertion",
    "samlresponse", "ticket", "jwt", "key",
}
_NUMERIC_USAGE_KEYS = {
    "input_tokens", "output_tokens", "reasoning_tokens", "cached_tokens",
    "image_tokens", "total_tokens",
}


def sensitive_path_labels(path: str | Path, sensitive_paths=()) -> list[str]:
    candidate = Path(path).expanduser().resolve(strict=False)
    parts = {part.casefold() for part in candidate.parts}
    name = candidate.name.casefold()
    labels: list[str] = []
    if parts & {".ssh", ".gnupg", ".aws", ".azure", ".kube"}:
        labels.append("credential_directory")
    if name in {
        ".env",
        ".netrc",
        "credentials",
        "credentials.json",
        "token.json",
        "tokens.json",
        "login data",
        "cookies",
        "web data",
    } or name.startswith(".env."):
        labels.append("credential_file")
    if name in {
        "id_rsa",
        "id_dsa",
        "id_ecdsa",
        "id_ed25519",
    } or candidate.suffix.casefold() in {".key", ".p12", ".pfx", ".pem"}:
        labels.append("private_key_or_certificate")
    for raw in sensitive_paths:
        root = Path(os.path.expandvars(str(raw))).expanduser().resolve(strict=False)
        if candidate == root or candidate.is_relative_to(root):
            labels.append("user_sensitive")
            break
    return labels


def redact_sensitive(value: Any) -> Any:
    """Return a sanitized copy. Pattern matching supplements known-secret redaction."""
    if isinstance(value, dict):
        result = {}
        for key, item in value.items():
            raw_key = str(key)
            safe_key = redact_sensitive(raw_key)
            unique_key, index = safe_key, 2
            while unique_key in result:
                unique_key = f"{safe_key} [{index}]"
                index += 1
            result[unique_key] = (
                "[REDACTED]"
                if raw_key != "authorization_binding" and _SECRET_KEY.search(raw_key)
                else redact_sensitive(item)
            )
        return result
    if isinstance(value, (list, tuple)):
        return [redact_sensitive(item) for item in value]
    if not isinstance(value, str):
        return value
    # Sanitize structured JSON before serialization so booleans stay booleans,
    # and quoted secret values cannot become invalid unquoted placeholders.
    if value.lstrip().startswith(("{", "[")):
        try:
            parsed = json.loads(value)
        except (ValueError, RecursionError):
            pass
        else:
            cleaned = redact_sensitive(parsed)
            return (
                value if cleaned == parsed else json.dumps(cleaned, ensure_ascii=False)
            )
    return _redact_sensitive_text(value)


def redact_tool_output(value: Any) -> Any:
    """Redact tool output while retaining JSON types and numeric usage metrics."""
    if isinstance(value, dict):
        result = {}
        for key, item in value.items():
            raw_key = str(key)
            if raw_key != "authorization_binding" and _SECRET_KEY.search(raw_key):
                is_usage_metric = (
                    raw_key.casefold() in _NUMERIC_USAGE_KEYS
                    and isinstance(item, (int, float))
                    and not isinstance(item, bool)
                )
                result[key] = item if is_usage_metric else "[REDACTED]"
            else:
                result[key] = redact_tool_output(item)
        return result
    if isinstance(value, (list, tuple)):
        return [redact_tool_output(item) for item in value]
    if not isinstance(value, str):
        return value
    if value.lstrip().startswith(("{", "[")):
        try:
            parsed = json.loads(value)
        except (ValueError, RecursionError):
            pass
        else:
            cleaned = redact_tool_output(parsed)
            return value if cleaned == parsed else json.dumps(cleaned, ensure_ascii=False)
    return _redact_sensitive_text(value)


def _redact_sensitive_text(value: str) -> str:
    """Apply text redactions without interpreting JSON structure."""
    from app.security.mcp_credentials import redact_mcp_secrets

    result = redact_mcp_secrets(value)
    # Match credential slots, not feature flags such as CREDENTIAL_FLAG or
    # TOKEN_LIMIT. Explicitly registered vault values are still always redacted.
    for key, secret in os.environ.items():
        if (
            _ENV_CREDENTIAL.search(key)
            and len(secret) >= 4
            and secret.strip().lower() not in _CONFIG_SCALARS
        ):
            result = result.replace(secret, "[REDACTED]")
    result = _PRIVATE_KEY.sub("[REDACTED PRIVATE KEY]", result)
    result = _BEARER.sub("Bearer [REDACTED]", result)
    result = _ASSIGNMENT.sub(lambda m: m.group(1) + "[REDACTED]", result)

    def redact_url_credentials(match: re.Match[str]) -> str:
        url = match.group(0)
        # Do not consume punctuation that commonly follows an inline URL.
        suffix = ""
        while url and url[-1] in ".,;:!?)}":
            suffix = url[-1] + suffix
            url = url[:-1]
        # A closing bracket is punctuation only when it is unmatched. This
        # keeps an already-redacted [REDACTED] value intact on repeat passes.
        while url.endswith("]") and url.count("[") < url.count("]"):
            suffix = "]" + suffix
            url = url[:-1]

        def redact_parameter(parameter: re.Match[str]) -> str:
            name = unquote_plus(parameter.group(2)).casefold()
            value = parameter.group(4)
            if name in _URL_CREDENTIAL_NAMES and value != "[REDACTED]":
                value = "[REDACTED]"
            return parameter.group(1) + parameter.group(2) + parameter.group(3) + value

        url = _URL_PARAMETER.sub(redact_parameter, url)
        return url + suffix

    result = _URL.sub(redact_url_credentials, result)
    return re.sub(r"(https?://)[^/@\s]+:[^/@\s]+@", r"\1[REDACTED]@", result)


def public_tool_arguments(tool_name: str, arguments: Any) -> dict[str, Any]:
    """Safe event/trace projection. Never use this copy to execute or approve."""
    if not isinstance(arguments, dict):
        return {"summary": "Tool arguments omitted"}
    if tool_name.startswith("mcp__chrome-devtools__"):
        projected = {
            key: arguments[key]
            for key in ("pageId", "uid", "from_uid", "to_uid", "type", "action")
            if key in arguments and isinstance(arguments[key], (str, int, bool))
        }
        if arguments.get("url"):
            try:
                from .destination_policy import canonical_origin

                projected["origin"] = canonical_origin(arguments["url"])
            except ValueError:
                projected["origin"] = "Unavailable"
        if isinstance(arguments.get("filePaths"), list):
            projected["file_count"] = len(arguments["filePaths"])
        if set(arguments) - set(projected):
            projected["details"] = "Sensitive input omitted"
        return redact_sensitive(projected)
    if tool_name.startswith("connector__"):
        return {
            "account_id": str(arguments.get("account_id") or ""),
            "summary": "Private connector arguments omitted",
        }
    if tool_name.startswith("mcp__"):
        return {"summary": "Private MCP arguments omitted"}
    # Existing structured local tools may retain safe paths/flags; free text,
    # shell commands, scripts and file bytes never become ordinary previews.
    hidden = {
        "content",
        "text",
        "value",
        "function",
        "script",
        "code",
        "command",
        "input_str",
        "elements",
        "stdin",
    }
    return redact_sensitive(
        {
            str(key): "[OMITTED]" if str(key).lower() in hidden else item
            for key, item in arguments.items()
        }
    )


def public_tool_input(tool_name: str, value: Any) -> Any:
    if isinstance(value, str):
        try:
            parsed = json.loads(value)
        except (ValueError, TypeError):
            return "Tool input omitted"
        return json.dumps(public_tool_arguments(tool_name, parsed), ensure_ascii=False)
    return public_tool_arguments(tool_name, value)


def install_logging_redaction() -> None:
    """Sanitize standard logging before any handler formats message/traceback."""
    import logging
    import traceback

    previous = logging.getLogRecordFactory()
    if getattr(previous, "_monaw_secret_redaction", False):
        return

    def factory(*args, **kwargs):
        record = previous(*args, **kwargs)
        if (
            record.name == "uvicorn.access"
            and isinstance(record.args, tuple)
            and len(record.args) == 5
        ):
            # AccessFormatter consumes the five structured arguments separately
            # from getMessage; preserve the tuple and numeric status type.
            record.args = tuple(redact_sensitive(item) for item in record.args)
        else:
            record.msg = redact_sensitive(record.getMessage())
            record.args = ()
        if record.exc_info:
            record._monaw_error_type = str(getattr(record.exc_info[0], "__name__", ""))
            record.exc_text = redact_sensitive(
                "".join(traceback.format_exception(*record.exc_info))
            )
            record.exc_info = None
        return record

    factory._monaw_secret_redaction = True
    logging.setLogRecordFactory(factory)

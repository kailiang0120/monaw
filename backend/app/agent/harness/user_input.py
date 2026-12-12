"""Turn-local control for asking a desktop user a blocking question."""

from __future__ import annotations

import re

from app.agent.action_security.sensitive_data import redact_sensitive

REQUEST_USER_INPUT = "request_user_input"
MAX_QUESTION_LENGTH = 1000
USER_INPUT_TOOL = {
    "name": REQUEST_USER_INPUT,
    "description": (
        "Wait for essential missing information that you cannot obtain yourself. Ask one concise "
        "question in the user's language. Call alone. Use handoff for the user to sign in or "
        "verify directly in Chrome, then confirm readiness here. Never ask for credentials, "
        "codes or secrets in chat. This is not an approval or permission mechanism."
    ),
    "parameters": {
        "type": "object",
        "properties": {
            "question": {"type": "string", "minLength": 1, "maxLength": MAX_QUESTION_LENGTH},
            "kind": {"type": "string", "enum": ["answer", "handoff"]},
        },
        "required": ["question", "kind"],
        "additionalProperties": False,
    },
}

_SECRET = re.compile(
    r"\b(?:pass(?:word|phrase|code)s?|passwd|(?-i:PIN)|pin code|otp|2fa|mfa|captcha|credentials?|"
    r"kata laluan|kod (?:pengesahan|keselamatan)|codes? (?:sent|texted|emailed) to (?:your|you)|"
    r"(?:login|sms|security|verification|recovery|one[- ]time|authentication|\d+[- ]digit)\s+codes?|"
    r"(?:api|private|secret)[ _-]?keys?|(?:access|refresh|auth)[ _-]?tokens?|"
    r"(?:browser|session|auth)\s+cookies?|secrets?)\b|密码|密碼|验证码|驗證碼|动态码|動態碼|密钥|密鑰|口令",
    re.IGNORECASE | re.ASCII,
)


def user_input_prompt(arguments: dict) -> tuple[str, str] | None:
    """Keep credential entry in the browser even if a model asks for it here."""
    question = arguments.get("question")
    kind = arguments.get("kind", "answer")
    if not isinstance(question, str) or kind not in ("answer", "handoff"):
        return None
    question = question.strip()
    if not question or len(question) > MAX_QUESTION_LENGTH:
        return None
    if _SECRET.search(question):
        if re.search(r"[\u4e00-\u9fff]", question):
            return "请在 Chrome 中自行完成登录或验证，然后回来告诉我已完成。请勿在聊天中发送密码或验证码。", "handoff"
        return (
            "Please complete sign-in or verification in Chrome, then tell me when you're ready. "
            "Keep passwords and codes out of chat.",
            "handoff",
        )
    return redact_sensitive(question), kind

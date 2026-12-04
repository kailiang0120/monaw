"""Reliable user-facing endings for Chrome's browser access restrictions."""

from __future__ import annotations

from app.agent.harness.turn_lifecycle import TurnOutcome
from app.agent.tool_observations import is_devtools_tool, parse_tool_json


CHROME_BLOCK_REASON_CODES = frozenset({
    "browser_extension_page_inaccessible",
    "browser_target_inaccessible",
    "browser_debugger_conflict",
})

_MESSAGES = {
    "browser_extension_page_inaccessible": (
        "Chrome blocked browser access because this page contains protected content from another extension.",
        "You can finish this step manually, or use a Chrome profile with only the Monaw extension enabled.",
    ),
    "browser_target_inaccessible": (
        "Chrome blocked browser access because automation is restricted on this page.",
        "You can finish this step manually, or open a regular website that Chrome allows Monaw to control.",
    ),
    "browser_debugger_conflict": (
        "Chrome blocked browser access because another debugger is using this tab.",
        "Close the other debugging session before continuing, or finish this step manually.",
    ),
}


def chrome_blocked_review_summary(reason: str) -> str:
    return (
        f"{_MESSAGES[reason][0]}\n\n"
        "I couldn't verify whether the last action completed. This task needs review "
        "before it can continue. Check the current page and any submission or changes "
        "already made. I won't retry the action automatically."
    )


def chrome_blocked_outcome(tool_name: str, output: str) -> TurnOutcome | None:
    """Recognize browser errors, never matching quoted text in successful pages."""
    if not is_devtools_tool(tool_name):
        return None
    payload = parse_tool_json(output)
    status = str(payload.get("status") or "").lower()
    if not (status in {"blocked", "denied", "error", "failed"}
            or payload.get("is_error") is True or payload.get("isError") is True
            or payload.get("ok") is False):
        return None
    reason = str(payload.get("reason_code") or "")
    if reason not in CHROME_BLOCK_REASON_CODES:
        # MCP errors may arrive before the bridge can assign a reason code.
        # Inspect only error fields and MCP error text, not arbitrary page data.
        messages = []
        error = payload.get("error")
        if isinstance(error, str):
            messages.append(error)
        elif isinstance(error, dict):
            messages.append(str(error.get("message") or ""))
            details = error.get("details")
            if isinstance(details, dict):
                messages.append(str(details.get("raw_error") or ""))
        if payload.get("is_error") is True or payload.get("isError") is True:
            content = payload.get("content")
            if isinstance(content, list):
                messages.extend(str(item.get("text") or "") for item in content
                                if isinstance(item, dict) and item.get("type") == "text")
        message = " ".join(messages).lower()
        if ("cannot access a chrome-extension:// url of different extension" in message
                or "chrome blocked automation because the target belongs to a different extension" in message):
            reason = "browser_extension_page_inaccessible"
        elif "chrome does not allow automation on this page" in message:
            reason = "browser_target_inaccessible"
        else:
            return None
    explanation, next_step = _MESSAGES[reason]
    summary = (
        f"{explanation}\n\n"
        "I've paused the task here and won't retry the blocked step automatically. "
        "Earlier steps may already have changed the page, and the last browser result "
        "has not been fully verified. Review the page before continuing.\n\n"
        f"{next_step} Once the block is resolved, tell me to continue."
    )
    return TurnOutcome(summary, "paused", reason)

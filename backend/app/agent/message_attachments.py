"""The words a saved message uses for its attachments, and the same message as the user wrote it."""

from __future__ import annotations

from app.agent.image_budget import SHARP_PIXELS, fitted_size
from app.agent.response_attachments import SCREEN_SNAPSHOT, get_image_dimensions

_FILES_INTRO = "Attached files are available for tool use by opaque handle:"
_FILES_USE = (
    "Use the attachment handle exactly as provided with filesystem tools when reading, analyzing, editing, "
    "or converting the attachment."
)
_SNAPSHOT_NOTE = (
    "[The user shared a screenshot with this message only. It is not available to later messages; "
    "ask them to share it again if you need to see it.]"
)


def _shown_smaller(item: dict) -> str:
    """Say so when the model sees fewer pixels than the user attached."""
    if not str(item.get("mime_type") or "").startswith("image/") or not item.get("path"):
        return ""
    size = get_image_dimensions(item["path"])
    if not size:
        return ""
    sent = fitted_size(*size, SHARP_PIXELS)
    if sent == size:
        return ""
    return (f"shown to you at {sent[0]} x {sent[1]} instead of {size[0]} x {size[1]}; "
            "if small text is unreadable, say so and ask for a picture of just that part")


def message_with_attachments(message: str, attachments: list[dict]) -> str:
    """Tell the model which files it can open. A shared screenshot is only to look at, so it gets no handle."""
    message = (message or "").strip()
    files = [item for item in attachments if item.get("kind") != SCREEN_SNAPSHOT]
    parts = [message]
    if files:
        lines = [_FILES_INTRO]
        for item in files:
            details = [str(item.get("name") or "")]
            if item.get("mime_type"):
                details.append(str(item["mime_type"]))
            if item.get("size"):
                details.append(f"{item['size']} bytes")
            smaller = _shown_smaller(item)
            if smaller:
                details.append(smaller)
            lines.append(f"- {' | '.join(details)}")
            lines.append(f"  handle: attachment://{item['id']}")
        parts.append("\n".join([*lines, "", _FILES_USE]))
    if len(files) < len(attachments):
        parts.append(_SNAPSHOT_NOTE)
    return "\n\n".join(parts).strip()


def displayed_message(content: str) -> str:
    """What the user typed, without the text Monaw added for the model."""
    text = content.removesuffix(_SNAPSHOT_NOTE).rstrip() if content.endswith(_SNAPSHOT_NOTE) else content
    if text.endswith(_FILES_USE):
        before, intro, _files = text.rpartition(_FILES_INTRO)
        if intro and (not before or before.endswith("\n\n")):
            text = before.rstrip()
    return text

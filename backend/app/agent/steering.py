"""Session-scoped inboxes for instructions sent to a running desktop turn."""

from __future__ import annotations

import asyncio
import time
from dataclasses import dataclass, field
from typing import Any, Callable
import uuid

from app.agent.run_stream import RunStream, sse_chunk

__all__ = ["RunStream", "sse_chunk", "SteeringInbox", "SteeringMessage", "register_steering",
           "get_steering", "unregister_steering", "conversation_is_running", "running_turns", "InvalidInputReply"]


class InvalidInputReply(ValueError):
    """Keep this draft in the composer instead of retrying it as a new turn."""


@dataclass
class SteeringMessage:
    id: str
    message: str
    attachments: list[dict] = field(default_factory=list)
    display_message: str = ""
    public_attachments: list[dict] = field(default_factory=list)
    applied: bool = False
    # How many of the turn's tool calls had run when the agent read it, so the
    # saved turn shows it at that point.
    tool_call_index: int = 0
    input_request_id: str | None = None
    # Only the first message that answers a pending question carries its text.
    question: str = ""


@dataclass
class SteeringInbox:
    conversation_id: str
    control_session_id: str
    run_id: str = field(default_factory=lambda: str(uuid.uuid4()))
    messages: list[SteeringMessage] = field(default_factory=list)
    closed: bool = False
    # The task running the turn, so an explicit Stop can cancel it.
    task: Any = field(default=None, repr=False, compare=False)
    # What the user sent, for a chat reopened while the turn runs.
    display_message: str = ""
    public_attachments: list[dict] = field(default_factory=list)
    started_at: float = field(default_factory=time.time)
    # A resumed Run continues the paused reply; it has no new user message to show.
    continuation: bool = False
    user_message_id: int | None = None
    stream: RunStream = field(default_factory=RunStream, repr=False, compare=False)
    input_request_id: str | None = None
    input_request_kind: str | None = None
    input_generation: int = 0
    _message_ready: asyncio.Event = field(default_factory=asyncio.Event, repr=False, compare=False)

    @property
    def pending(self) -> bool:
        return any(not item.applied for item in self.messages)

    @property
    def can_receive(self) -> bool:
        return not self.closed and len(self.messages) < 32

    async def wait_for_message(self) -> None:
        """Wake only for new, unapplied steering, including an immediate reply."""
        if not self.pending:
            await self._message_ready.wait()

    def enqueue(
        self, message: SteeringMessage, *, resolve_attachments: Callable[[], list[dict]] | None = None,
    ) -> SteeringMessage:
        # Retrying the same request must not inject the instruction twice.
        existing = next((item for item in self.messages if item.id == message.id), None)
        if existing is not None:
            if (existing.message != message.message or existing.public_attachments != message.public_attachments
                    or (resolve_attachments is None and existing.attachments != message.attachments)
                    or existing.input_request_id != message.input_request_id):
                raise ValueError("This steering message ID was already used for a different message.")
            return existing
        if message.input_request_id is not None and (message.input_request_id != self.input_request_id or self.pending):
            raise ValueError("This question is no longer waiting for an answer.")
        if self.input_request_id is not None and message.input_request_id is None:
            raise InvalidInputReply("A question arrived. Check it before sending your reply.")
        if self.input_request_kind == "handoff" and (
            message.message != "Done in Chrome" or message.attachments or message.public_attachments
        ):
            raise InvalidInputReply("Complete the private step in Chrome, then choose Done in Chrome.")
        if self.closed:
            raise ValueError("This turn has finished. Send the message as a new turn.")
        if not self.can_receive:
            raise OverflowError("This turn has reached its steering message limit.")
        # Binding an uploaded file to a conversation is a side effect. Only do
        # that once the reply has passed the request and privacy checks.
        if resolve_attachments is not None:
            message.attachments = resolve_attachments()
        self.messages.append(message)
        self._message_ready.set()
        return message

    def drain(self) -> list[SteeringMessage]:
        pending = [item for item in self.messages if not item.applied]
        for item in pending:
            item.applied = True
        self._message_ready.clear()
        return pending


_inboxes: dict[str, SteeringInbox] = {}


def register_steering(inbox: SteeringInbox) -> None:
    if inbox.run_id in _inboxes:
        raise ValueError("A turn with this run ID is already running.")
    _inboxes[inbox.run_id] = inbox


def get_steering(run_id: str, control_session_id: str) -> SteeringInbox | None:
    inbox = _inboxes.get(run_id)
    return inbox if inbox is not None and inbox.control_session_id == control_session_id else None


def unregister_steering(inbox: SteeringInbox) -> None:
    inbox.closed = True
    _inboxes.pop(inbox.run_id, None)


def conversation_is_running(conversation_id: str) -> bool:
    return any(inbox.conversation_id == conversation_id for inbox in _inboxes.values())


def running_turns(control_session_id: str) -> list[SteeringInbox]:
    return [inbox for inbox in _inboxes.values() if inbox.control_session_id == control_session_id]

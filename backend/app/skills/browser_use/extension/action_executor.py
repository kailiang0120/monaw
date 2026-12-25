"""Per-call dispatch evidence shared with the CDP boundary through contextvars."""
from __future__ import annotations

from contextvars import ContextVar
from dataclasses import dataclass, field
from typing import Any, Callable

from .session import ToolError

STOPPED = "Stopped by the user; no further browser input was sent."


@dataclass
class ActionAttempt:
    name: str
    arguments: dict
    action_id: str
    session: Any = None
    before: dict = field(default_factory=dict)
    dispatched: bool = False
    authorized: bool = False
    guard: Any = None
    started: float = 0
    stopped: bool = False
    # Keys and buttons whose press was sent and whose release was not.
    held: dict = field(default_factory=dict)
    # Set while an interrupted click or drag lets go of the mouse away from its targets.
    abandoning: bool = False

    def _completes_held_press(self, method, params) -> bool:
        """Whether this only releases something this action already pressed.

        Letting go is the second half of an authorized press, so neither a
        page change nor Stop may leave it held down. Releasing the mouse
        somewhere else is a drop and keeps every check.
        """
        name = _press_name(method, params)
        if name not in self.held or params.get("type") not in {"keyUp", "mouseReleased"}:
            return False
        return (params["type"] == "keyUp" or self.abandoning
                or self.held[name] == (params.get("x"), params.get("y")))

    async def dispatch(self, method=None, params=None):
        params = params or {}
        self.boundary = (method, params)
        if self._completes_held_press(method, params):
            if params["type"] == "mouseReleased" and not self.abandoning and self.guard:
                # This release completes the click, so a link the page rewrote
                # on mousedown must not be followed.
                await self.guard(self, continuation=True, release=True)
            return
        if not self.authorized:
            if self.guard:
                await self.guard(self)
            self.authorized = True
        elif self.guard:
            await self.guard(self, continuation=True)
        if self.stopped:
            raise ToolError(STOPPED, reason_code="browser_call_stopped")
        if params.get("type") in {"keyDown", "rawKeyDown", "mousePressed"}:
            self.held[_press_name(method, params)] = (params.get("x"), params.get("y"))
        # Set before sending: a lost reply does not establish that input failed.
        self.dispatched = True

    def sent(self, method, params) -> None:
        if params.get("type") in {"keyUp", "mouseReleased"}:
            self.held.pop(_press_name(method, params), None)


def _press_name(method, params):
    if method == "Input.dispatchKeyEvent":
        return "key", params.get("code") or params.get("key")
    if method == "Input.dispatchMouseEvent":
        return "mouse", params.get("button")
    return None


current_attempt: ContextVar[ActionAttempt | None] = ContextVar('browser_action_attempt', default=None)


async def before_dispatch(method=None, params=None):
    attempt = current_attempt.get()
    if attempt is not None:
        await attempt.dispatch(method, params)

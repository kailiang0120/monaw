"""Screenshot coordinate proposals are single-use and bound to fresh viewport evidence."""
from __future__ import annotations

from dataclasses import dataclass
import time

from .session import ToolError


@dataclass
class VisualTarget:
    token: str
    page_id: int
    state: dict
    created_at: float
    # Size of the picture the model saw. It can be smaller than the viewport.
    image_size: tuple[int, int] = (0, 0)
    consumed: bool = False

    def viewport_point(self, x, y):
        """Turn a pixel of the picture into viewport CSS pixels."""
        width, height = self.image_size
        if not (0 <= x < width and 0 <= y < height):
            raise ToolError(f'unsafe_visual_fallback: x and y must be inside the {width} x {height} screenshot.')
        return tuple(
            value if sent == actual else max(0, (value + 0.5) * actual / sent - 0.5)
            for value, sent, actual in ((x, width, self.state['width']), (y, height, self.state['height']))
        )

    def validate(self, page_id, current, x, y):
        if self.consumed or time.monotonic() - self.created_at > 30:
            raise ToolError('unsafe_visual_fallback: screenshot expired or was already used. Capture a fresh viewport.')
        if page_id != self.page_id or not current or current != self.state:
            raise ToolError('unsafe_visual_fallback: document, content, scroll, viewport or DPI changed since capture.')
        if not (0 <= x < current['width'] and 0 <= y < current['height']):
            raise ToolError('unsafe_visual_fallback: coordinates must be inside the captured viewport.')

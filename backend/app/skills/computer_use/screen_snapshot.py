"""One picture of a display that the user asked to share, with private windows blacked out.

It uses the same window list and redaction as the agent's own screenshots. The
picture is returned in memory at full size and never written to disk, so the
user can choose a readable part of it. What is stored and sent is the smaller
picture made from it after Send.
"""

from __future__ import annotations

import io

from app.skills.computer_use.screen_geometry import physical_pixels
from app.skills.computer_use.screen_redaction import blocked_window_rects, redact_capture_image

# Rounding between Electron's display bounds and Windows' physical pixels.
_BOUNDS_TOLERANCE_PX = 2


class SnapshotUnavailable(RuntimeError):
    """Raised with a message for the user when no trustworthy picture can be returned."""


@physical_pixels
def _grab_display(bounds: tuple[int, int, int, int]):
    """Pixels of the display at these physical bounds, and where that display starts."""
    import mss
    from PIL import Image

    with mss.mss() as capture:
        display = next((
            item for item in capture.monitors[1:]
            if all(abs(int(item[key]) - wanted) <= _BOUNDS_TOLERANCE_PX
                   for key, wanted in zip(("left", "top", "width", "height"), bounds))
        ), None)
        if display is None:
            raise SnapshotUnavailable("That display is no longer available. Choose a display again.")
        shot = capture.grab(display)
        return Image.frombytes("RGB", shot.size, shot.rgb), (int(display["left"]), int(display["top"]))


def capture_display(bounds: tuple[int, int, int, int]) -> dict:
    """Take the picture, or fail: a picture whose private windows are unknown is never returned."""
    try:
        before = blocked_window_rects()
        image, (left, top) = _grab_display(bounds)
        # A window can open or move while the screen is read, so cover both positions.
        hidden = max(
            redact_capture_image(image, origin_x=left, origin_y=top, rects=rects)
            for rects in (before, blocked_window_rects())
        )
    except SnapshotUnavailable:
        raise
    except Exception as exc:
        raise SnapshotUnavailable(
            "Monaw couldn't take a snapshot with private windows hidden, so it didn't keep one. Try again."
        ) from exc
    encoded = io.BytesIO()
    image.save(encoded, format="PNG", compress_level=3)
    return {"png": encoded.getvalue(), "width": image.width, "height": image.height, "hidden_windows": hidden}

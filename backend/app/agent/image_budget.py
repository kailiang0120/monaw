"""How many pixels of a picture Monaw sends to a model.

Most models charge by picture area, so pixels are what costs tokens; a smaller
file of the same width and height costs just as much. Pictures are only ever
made smaller, and always after private windows were blacked out.
"""

from __future__ import annotations

import io
import logging
import math
from functools import lru_cache
from pathlib import Path

from PIL import Image, ImageOps

logger = logging.getLogger(__name__)

# One window or web page. Ordinary 12 px text stays readable in a window of about this size.
WINDOW_PIXELS = 1280 * 800
# The most any picture may use: one the user attached, or asked to be sharper.
SHARP_PIXELS = 1600 * 1000
# A long strip keeps its pixels, but no side may be longer than this.
MAX_EDGE = 2048
# A strip is not flattened below this height, which no model could read.
MIN_EDGE = 64
# Below this, 12 px interface text is no longer reliably readable.
READABLE_SCALE = 0.8


def fitted_size(width: int, height: int, max_pixels: int) -> tuple[int, int]:
    """The size to send: same shape, within the limits, and never larger than the original."""
    if width <= 0 or height <= 0:
        return width, height
    scale = min(1.0, math.sqrt(max_pixels / (width * height)), MAX_EDGE / max(width, height))
    scale = max(scale, min(1.0, MIN_EDGE / min(width, height)))
    if scale >= 1:
        return width, height
    return max(1, math.floor(width * scale)), max(1, math.floor(height * scale))


def shrink(image: Image.Image, max_pixels: int) -> Image.Image:
    size = fitted_size(*image.size, max_pixels)
    if size == image.size:
        return image
    if image.mode not in {"RGB", "RGBA", "L"}:
        image = image.convert("RGBA" if "transparency" in image.info or "A" in image.getbands() else "RGB")
    return image.resize(size, Image.Resampling.LANCZOS)


def encode(image: Image.Image, mime_type: str, quality: int = 90) -> bytes:
    output = io.BytesIO()
    kind = {"image/jpeg": "JPEG", "image/webp": "WEBP"}.get(mime_type, "PNG")
    if kind == "JPEG" and image.mode not in {"RGB", "L"}:
        image = image.convert("RGB")
    image.save(output, format=kind, **({} if kind == "PNG" else {"quality": quality}))
    return output.getvalue()


def shrink_file(path: str | Path, max_pixels: int) -> dict:
    """Shrink a saved, already redacted PNG capture. Returns its size before and after."""
    with Image.open(path) as opened:
        original = opened.size
        smaller = shrink(opened, max_pixels)
        if smaller is not opened:
            smaller.load()
    if smaller.size != original:
        smaller.save(path, format="PNG")
    return size_facts(original, smaller.size)


def size_facts(original: tuple[int, int], sent: tuple[int, int]) -> dict:
    """What a tool result says about a picture, so pixels in it can be mapped back."""
    scale = sent[0] / original[0] if original[0] else 1.0
    facts = {"image_width": sent[0], "image_height": sent[1],
             "original_width": original[0], "original_height": original[1]}
    if scale < READABLE_SCALE:
        facts["note"] = (
            "This picture was made smaller to save tokens, so small text may be unreadable. Do not guess at it. "
            "If it matters, tell the user and offer a sharper picture or one of a smaller area."
        )
    return facts


@lru_cache(maxsize=12)
def _request_image(path: str, _modified: int, _size: int, mime_type: str) -> tuple[bytes, str]:
    data = Path(path).read_bytes()
    try:
        with Image.open(io.BytesIO(data)) as opened:
            if fitted_size(*opened.size, SHARP_PIXELS) == opened.size:
                return data, mime_type
            # Re-encoding drops the orientation tag that photos rely on.
            smaller = shrink(ImageOps.exif_transpose(opened), SHARP_PIXELS)
            kind = mime_type if mime_type in {"image/jpeg", "image/webp"} else "image/png"
            return encode(smaller, kind), kind
    except (OSError, ValueError, Image.DecompressionBombError):
        logger.warning("Could not check the size of an image attachment; sending it unchanged")
        return data, mime_type


def request_image(path: str, mime_type: str) -> tuple[bytes, str]:
    """The bytes every provider request uses for this file, within the limit. Raises OSError if it is gone."""
    facts = Path(path).stat()
    return _request_image(str(path), facts.st_mtime_ns, facts.st_size, mime_type)

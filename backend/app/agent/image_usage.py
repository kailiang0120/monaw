"""Bounded local image estimates; never fetch remote images to count tokens."""

import base64
import io
import math
import re

from PIL import Image

from app.agent.image_budget import SHARP_PIXELS, fitted_size


def _dimensions(image: dict) -> tuple[int, int] | None:
    """Read image headers only, without decoding pixels or downloading URLs."""
    try:
        if image.get("path"):
            with Image.open(image["path"]) as opened:
                return fitted_size(*opened.size, SHARP_PIXELS)  # What the request will carry.
        value = image.get("image_url") or image.get("data") or ""
        if isinstance(value, dict):
            value = value.get("url", "")
        if isinstance(value, str):
            if value.startswith("data:") and ";base64," in value:
                value = value.split(",", 1)[1]
            elif "data" not in image:
                return None
            # Header inspection needs only a small prefix, even for huge images.
            value = base64.b64decode(value[:262_144], validate=True)
        if isinstance(value, bytes):
            with Image.open(io.BytesIO(value[:196_608])) as opened:
                return opened.size
    except (OSError, ValueError, TypeError, Image.DecompressionBombError):
        pass
    return None


def estimate_image_tokens(image: dict, *, llm_client) -> int:
    """Follow the published rule of each known model family, and a cautious one otherwise.

    OpenAI: https://developers.openai.com/api/docs/guides/images-vision
    Gemini: https://ai.google.dev/gemini-api/docs/media-resolution
    """
    model = str(getattr(llm_client, "model_name", "")).lower()
    image_url = image.get("image_url")
    detail = image.get("detail") or (image_url.get("detail") if isinstance(image_url, dict) else "auto")
    if model.startswith("gemini") and not model.startswith("gemini-2"):
        return 1120  # Gemini 3 and later charge the same for a picture of any size.
    tile_model = model.startswith(("gpt-4o", "gpt-5.1")) or (
        model.startswith("gpt-4.1") and not model.startswith(("gpt-4.1-mini", "gpt-4.1-nano"))
    )
    base, tile = (2833, 5667) if model.startswith("gpt-4o-mini") else (
        (70, 140) if model.startswith("gpt-5.1") else (85, 170))
    if tile_model and detail == "low":
        return base
    dimensions = _dimensions(image)
    if not dimensions:
        return base + 16 * tile if tile_model else 4096
    width, height = dimensions
    if tile_model:
        scale = min(1, 2048 / max(width, height), 768 / min(width, height))
        scaled_width = max(1, math.floor(width * scale))
        scaled_height = max(1, math.floor(height * scale))
        tiles = math.ceil(scaled_width / 512) * math.ceil(scaled_height / 512)
        return base + tile * tiles
    # Unknown/current model preprocessing differs. Preserve the size signal,
    # reserve extra room, and settle against provider-reported usage afterwards.
    patches = math.ceil(width / 32) * math.ceil(height / 32)
    if model.startswith("gemini-2"):
        if max(width, height) <= 384:
            return 258
        unit = min(768, max(256, math.floor(min(width, height) / 1.5)))
        return 258 * math.ceil(width / unit) * math.ceil(height / unit)
    if re.match(r"gpt-(5\.[4-9]|[6-9])", model):
        # gpt-5.4 shrinks pictures to 2,500 patches; later models take them as they are.
        return math.ceil(min(2500 if model.startswith("gpt-5.4") else 30_000, patches) * 1.2)
    if model.startswith("gpt-4.1-nano"):
        multiplier = 2.46
    elif model.startswith("gpt-4.1-mini"):
        multiplier = 1.62
    else:
        multiplier = 1.5
    return math.ceil(min(32_768, patches) * multiplier)

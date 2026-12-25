"""How many pixels really leave this computer, and whether a click still lands where the model pointed."""

import base64
import io
import json
from types import SimpleNamespace

import pytest
from PIL import Image

from app.agent import llm_client, llm_provider_requests as requests
from app.agent.image_budget import MAX_EDGE, SHARP_PIXELS, WINDOW_PIXELS, fitted_size, shrink_file
from app.agent.image_usage import estimate_image_tokens


@pytest.mark.parametrize("size, limit, expected", [
    ((2560, 1440), WINDOW_PIXELS, (1349, 758)),
    ((1920, 1080), SHARP_PIXELS, (1686, 948)),
    ((1280, 800), WINDOW_PIXELS, (1280, 800)),
    ((400, 300), WINDOW_PIXELS, (400, 300)),  # Never enlarged.
    ((1280, 20_000), WINDOW_PIXELS, (131, 2048)),
    ((20_000, 100), WINDOW_PIXELS, (12_800, 64)),  # A strip keeps a height a model can read.
    ((1, 4096), WINDOW_PIXELS, (1, 4096)),
])
def test_a_picture_only_gets_smaller_and_keeps_its_shape(size, limit, expected):
    sent = fitted_size(*size, limit)
    assert sent == expected
    assert sent[0] * sent[1] <= limit
    assert max(sent) <= MAX_EDGE or min(sent) <= 64
    if min(sent) > 64:
        assert sent[0] / sent[1] == pytest.approx(size[0] / size[1], rel=0.02)


def _sizes_in(request) -> list[tuple[int, int]]:
    """Decode every picture found anywhere in a provider request."""
    found = []

    def walk(value):
        if isinstance(value, dict):
            for item in value.values():
                walk(item)
        elif isinstance(value, (list, tuple)):
            for item in value:
                walk(item)
        elif isinstance(value, str) and value.startswith("data:image/"):
            walk(base64.b64decode(value.split(",", 1)[1]))
        elif isinstance(value, bytes):
            with Image.open(io.BytesIO(value)) as opened:
                found.append(opened.size)
        elif hasattr(value, "model_dump"):
            walk(value.model_dump())

    walk(request)
    return found


@pytest.mark.parametrize("build", [
    lambda messages: requests.normalise_messages_for_openai_responses(messages, include_images=True),
    lambda messages: requests.normalise_messages_for_chat_completions(messages, "", include_images=True),
    lambda messages: requests.normalise_messages_for_gemini(messages, "", include_images=True),
    lambda messages: llm_client._normalise_messages_for_openai(messages, "", include_images=True),
])
@pytest.mark.parametrize("size, expected", [((3840, 2160), (1686, 948)), ((640, 480), (640, 480))])
def test_every_provider_request_carries_the_limited_size(tmp_path, build, size, expected):
    path = tmp_path / "attached.png"
    Image.new("RGB", size, "white").save(path)
    message = {"role": "user", "content": "What is this?", "images": [{"path": str(path), "mime_type": "image/png"}]}
    assert _sizes_in(build([message])) == [expected]
    with Image.open(path) as untouched:
        assert untouched.size == size  # The user's own file stays as it was.


def test_a_photo_keeps_its_orientation_and_format(tmp_path):
    path = tmp_path / "photo.jpg"
    exif = Image.Exif()
    exif[0x0112] = 6  # Taken with the camera turned.
    Image.new("RGB", (4000, 3000), "white").save(path, exif=exif)
    payload = requests.image_payloads_for_message({"images": [{"path": str(path)}]}, True)[0]
    with Image.open(io.BytesIO(payload["data"])) as sent:
        assert sent.height > sent.width
        assert sent.format == "JPEG"
    assert payload["mime_type"] == "image/jpeg"


def test_private_pixels_are_gone_before_the_window_picture_is_shrunk(monkeypatch, tmp_path):
    from app.agent.controller_policy import PermissionDecision
    from app.skills.computer_use import window_ops as ops

    monkeypatch.setattr(ops, "_gate", lambda *a, **k: PermissionDecision(allowed=True))
    rect = {"x": -2560, "y": 0, "width": 2560, "height": 1440}
    monkeypatch.setattr(ops, "get_window_rect", lambda **k: {"status": "ok", "window": {"hwnd": 5, "title": "App", "rect": rect}})
    monkeypatch.setattr(ops, "configured_screenshots_dir", lambda: tmp_path)

    def capture(_hwnd, path):
        image = Image.new("RGB", (2560, 1440), "white")
        image.paste((255, 0, 0), (1001, 301, 1602, 703))  # The secret.
        image.save(path)
        return rect

    def redact(path, **_kwargs):
        with Image.open(path) as image:
            assert image.size == (2560, 1440)  # At full size, where the window list's positions are right.
            image.load()
        image.paste((0, 0, 0), (1001, 301, 1602, 703))
        image.save(path)
        return 1

    monkeypatch.setattr("app.skills.computer_use.background_capture.capture_background_window", capture)
    monkeypatch.setattr(ops, "redact_capture", redact)
    result = json.loads(ops._ctrl_screenshot_window(hwnd=5))
    assert (result["image_width"], result["image_height"]) == (1349, 758)
    assert (result["original_width"], result["original_height"]) == (2560, 1440)
    assert "may be unreadable" in result["note"]
    with Image.open(result["path"]) as sent:
        assert sent.size == (1349, 758)
        assert all(red - max(green, blue) < 3 for _, (red, green, blue) in sent.convert("RGB").getcolors(2_000_000))
    assert len(list(tmp_path.iterdir())) == 1  # No full-size copy stays behind.


def _state(sent, original):
    return SimpleNamespace(screenshot={
        "status": "ok", "image_width": sent[0], "image_height": sent[1],
        "original_width": original[0], "original_height": original[1]})


@pytest.mark.parametrize("original", [(2560, 1440), (3840, 2160), (1920, 1080), (900, 1600), (800, 600)])
def test_a_click_lands_on_the_button_the_model_saw(original):
    from app.skills.computer_use import tools

    sent = fitted_size(*original, WINDOW_PIXELS)
    window = {"rect": {"x": -original[0], "y": 40, "width": original[0], "height": original[1]}}
    for target in ((0, 0), (17, 23), (original[0] // 2, original[1] // 3), (original[0] - 1, original[1] - 1)):
        seen = (int(target[0] * sent[0] / original[0]), int(target[1] * sent[1] / original[1]))
        action = {"type": "click", "x": seen[0], "y": seen[1]}
        [mapped] = tools._pointer_actions([action], _state(sent, original))
        assert mapped["coordinate_mode"] == "window"
        x, y = tools._map_window_point(window, mapped["x"], mapped["y"])
        tolerance = original[0] / sent[0]  # One pixel of the picture.
        assert abs(x - (window["rect"]["x"] + target[0])) <= tolerance
        assert abs(y - (40 + target[1])) <= tolerance
        assert -original[0] <= x < 0 and 40 <= y < 40 + original[1]
        assert "coordinate_mode" not in action  # What the user approves stays what the model asked for.


def test_scroll_and_drag_use_the_same_conversion():
    from app.skills.computer_use import tools

    state = _state((1000, 500), (2000, 1000))
    scroll, drag, typed, absolute = tools._pointer_actions([
        {"type": "scroll", "x": 100, "y": 50}, {"type": "drag", "from_x": 0, "from_y": 0, "to_x": 999, "to_y": 499},
        {"type": "type_text", "text": "x"}, {"type": "click", "x": 1900, "y": 900, "coordinate_mode": "absolute"},
    ], state)
    assert (scroll["x"], scroll["y"]) == (200.5, 100.5)
    assert (drag["from_x"], drag["to_x"], drag["to_y"]) == (0.5, 1998.5, 998.5)
    assert typed == {"type": "type_text", "text": "x"}
    assert (absolute["x"], absolute["y"]) == (1900, 900)


@pytest.mark.parametrize("action, reason", [
    ({"type": "click", "x": 1500, "y": 100}, "coordinates_outside_picture"),
    ({"type": "click", "x": 10, "y": -1}, "coordinates_outside_picture"),
    ({"type": "click", "x": 10, "y": 10, "coordinate_mode": "window"}, "ambiguous_coordinates"),
])
def test_a_point_that_cannot_be_trusted_sends_no_input(action, reason):
    from app.skills.computer_use import tools

    error = tools._pointer_actions([action], _state((1000, 500), (2000, 1000)))
    assert error["reason_code"] == reason
    assert "No input was sent" in error["error"]


def test_without_a_smaller_picture_window_coordinates_work_as_before():
    from app.skills.computer_use import tools

    action = {"type": "click", "x": 30, "y": 40, "coordinate_mode": "window"}
    assert tools._pointer_actions([action], None) == [action]
    assert tools._pointer_actions([action], SimpleNamespace(screenshot={"status": "skipped"})) == [action]
    [same] = tools._pointer_actions([action], _state((800, 600), (800, 600)))
    assert (same["x"], same["y"]) == (30, 40)


@pytest.mark.parametrize("viewport, scale", [((1920, 950), 1), ((1280, 720), 1.5), ((800, 600), 1), ((390, 844), 3)])
def test_a_browser_click_is_converted_from_the_picture_to_the_page(viewport, scale):
    from app.skills.browser_use.extension.toolset import _fit_screenshot
    from app.skills.browser_use.extension.visual_target import VisualTarget

    raw = io.BytesIO()
    Image.new("RGB", (round(viewport[0] * scale), round(viewport[1] * scale)), "white").save(raw, format="PNG")
    data, facts = _fit_screenshot(base64.b64encode(raw.getvalue()).decode(), "image/png", {})
    with Image.open(io.BytesIO(base64.b64decode(data))) as sent:
        assert sent.size == (facts["image_width"], facts["image_height"])
        assert sent.width * sent.height <= WINDOW_PIXELS
        size = sent.size
    target = VisualTarget("t", 1, {"width": viewport[0], "height": viewport[1]}, 0, size)
    for fraction in (0, 0.31, 0.77):
        x, y = target.viewport_point(int(fraction * size[0]), int(fraction * size[1]))
        assert x == pytest.approx(fraction * viewport[0], abs=max(1, viewport[0] / size[0]))
        assert y == pytest.approx(fraction * viewport[1], abs=max(1, viewport[1] / size[1]))
        assert 0 <= x < viewport[0] and 0 <= y < viewport[1]
    with pytest.raises(Exception, match="must be inside"):
        target.viewport_point(size[0], 0)


def test_sharp_is_the_only_way_to_a_larger_browser_picture():
    from app.skills.browser_use.extension.toolset import _fit_screenshot

    raw = io.BytesIO()
    Image.new("RGB", (2560, 1440), "white").save(raw, format="JPEG")
    source = base64.b64encode(raw.getvalue()).decode()
    usual = _fit_screenshot(source, "image/jpeg", {})[1]
    sharp = _fit_screenshot(source, "image/jpeg", {"sharp": True})[1]
    assert (usual["image_width"], sharp["image_width"]) == (1349, 1686)
    assert "note" in usual


@pytest.mark.parametrize("model, before, after", [
    # The same 2560 x 1440 window at its full size, and at the size now sent.
    ("gpt-6-luna", 4320, 1239),
    ("gpt-5.4", 3000, 1239),
    ("gpt-4o", 1105, 1105),  # Charged per 512 px tile after its own shrinking: no saving here.
    ("gemini-flash-latest", 1120, 1120),  # Charged the same for any size.
])
def test_estimates_follow_each_providers_published_rule(tmp_path, model, before, after):
    path = tmp_path / "window.png"
    client = SimpleNamespace(model_name=model)
    raw = io.BytesIO()
    Image.new("RGB", (2560, 1440), "white").save(raw, format="PNG")
    path.write_bytes(raw.getvalue())
    assert estimate_image_tokens({"data": raw.getvalue()}, llm_client=client) == before
    shrink_file(path, WINDOW_PIXELS)
    assert estimate_image_tokens({"path": str(path)}, llm_client=client) == after


def test_the_model_is_told_when_an_attached_picture_was_made_smaller(tmp_path):
    from app.agent.message_attachments import displayed_message, message_with_attachments

    large, small = tmp_path / "large.png", tmp_path / "small.png"
    Image.new("RGB", (3840, 2160)).save(large)
    Image.new("RGB", (640, 480)).save(small)
    files = [{"id": path.stem, "name": path.name, "mime_type": "image/png", "path": str(path)} for path in (large, small)]
    text = message_with_attachments("Read this", files)
    assert text.count("shown to you at 1686 x 948 instead of 3840 x 2160") == 1
    assert displayed_message(text) == "Read this"

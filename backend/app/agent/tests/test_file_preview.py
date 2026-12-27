"""Pictures of a local page, deck or image, and what a page may not reach."""

import asyncio
import json
import threading
import urllib.error
import urllib.request

import pytest
from PIL import Image

from app.agent.tool_observations import extract_image_attachments
from app.skills.filesystem import file_preview


@pytest.fixture
def shots(tmp_path, monkeypatch):
    folder = tmp_path / "shots"
    folder.mkdir()
    monkeypatch.setattr(file_preview, "configured_screenshots_dir", lambda: folder)
    monkeypatch.setattr("app.agent.tool_observations.configured_screenshots_dir", lambda: folder)
    monkeypatch.setattr(file_preview.file_ops, "_gate_path", lambda *_args, **_kwargs: None)
    return folder


def _preview(path):
    return json.loads(asyncio.run(file_preview.preview_file(str(path))))


def test_a_picture_is_made_smaller_and_reaches_the_model(tmp_path, shots):
    source = tmp_path / "wide.png"
    Image.new("RGB", (4000, 2000), "navy").save(source)
    output = asyncio.run(file_preview.preview_file(str(source)))
    result = json.loads(output)
    assert result["status"] == "ok"
    picture = result["images"][0]
    assert picture["image_width"] * picture["image_height"] <= 1280 * 800
    assert picture["original_width"] == 4000
    assert [item["path"] for item in extract_image_attachments("preview_file", output)] == [picture["path"]]
    # The original is never handed over in place of the saved picture.
    forged = json.dumps({"status": "ok", "images": [{"path": str(source)}]})
    assert extract_image_attachments("preview_file", forged) == []


def test_other_files_are_refused(tmp_path, shots):
    notes = tmp_path / "notes.txt"
    notes.write_text("x", encoding="utf-8")
    assert _preview(notes)["reason_code"] == "preview_unsupported"
    assert _preview(tmp_path / "gone.html")["reason_code"] == "file_not_found"
    broken = tmp_path / "broken.png"
    broken.write_bytes(b"nope")
    result = _preview(broken)
    assert (result["reason_code"], result["path"]) == ("preview_failed", str(broken))


def test_a_missing_browser_or_powerpoint_is_explained(tmp_path, shots, monkeypatch):
    def missing():
        raise file_preview.PreviewError("browser_not_found", "Previewing a page needs Google Chrome or Microsoft Edge.")

    monkeypatch.setattr(file_preview, "_find_browser", missing)
    page = tmp_path / "index.html"
    page.write_text("x", encoding="utf-8")
    result = _preview(page)
    assert result["reason_code"] == "browser_not_found"
    assert "Tell the user" in result["next_step"]


def test_long_decks_are_split_into_sheets():
    slides = [Image.new("RGB", (960, 540)) for _ in range(8)]
    assert [sheet.size for sheet in file_preview._contact_sheets(slides)] == [(1956, 1668), (1956, 564)]
    assert file_preview._contact_sheets(slides[:1])[0].size == (984, 564)


def _status(url, **headers):
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
    try:
        with opener.open(urllib.request.Request(url, headers=headers), timeout=5) as response:
            return response.status
    except urllib.error.HTTPError as error:
        return error.code


def test_the_page_can_only_load_files_the_agent_may_read(tmp_path):
    site = tmp_path / "site"
    site.mkdir()
    (tmp_path / "outside.txt").write_text("secret", encoding="utf-8")
    for name in ("index.html", "a.css", "private.txt"):
        (site / name).write_text("x", encoding="utf-8")
    page = (site / "index.html").resolve()
    # The page itself may have been allowed only once, so it is not asked about again.
    server = file_preview._FolderServer(page.parent, page, lambda path: path.name == "a.css")
    threading.Thread(target=server.serve_forever, daemon=True).start()
    base = f"http://{server.host}"
    try:
        assert _status(f"{base}/index.html") == 200
        assert _status(f"{base}/a.css") == 200
        assert _status(f"{base}/private.txt") == 404
        assert _status(f"{base}/..%2foutside.txt") == 404
        assert _status(f"{base}/index.html", Host="evil.example") == 403
    finally:
        server.shutdown()
        server.server_close()


def test_credential_files_are_never_served(tmp_path):
    secret = tmp_path / ".env"
    secret.write_text("KEY=1", encoding="utf-8")
    assert file_preview._may_read(secret) is False


def _has_browser():
    try:
        return bool(file_preview._find_browser())
    except file_preview.PreviewError:
        return False


@pytest.mark.skipif(not _has_browser(), reason="needs Chrome or Edge")
def test_a_real_page_reports_what_is_wrong_and_cannot_use_the_network(tmp_path, shots, monkeypatch):
    monkeypatch.setattr(file_preview, "_may_read", lambda path: True)
    page = tmp_path / "site" / "index.html"
    page.parent.mkdir()
    page.write_text(
        '<meta name="viewport" content="width=device-width"><link rel="stylesheet" href="https://example.com/a.css">'
        '<h1>Hi</h1><div class="card" style="width:900px">wide</div><img src="missing.png">'
        '<div style="height:3000px"></div><script>notDefined()</script>', encoding="utf-8")
    result = _preview(page)
    assert result["status"] == "ok", result
    shows = [picture["shows"] for picture in result["images"]]
    assert [text.split(",")[0].split(" (")[0] for text in shows] == ["Desktop", "Desktop", "Desktop", "Phone"], shows
    # Every part of the page stays readable: 12 px text is still about 10 px high.
    assert all(picture["image_width"] / picture["original_width"] >= 0.79 for picture in result["images"])
    problems = "\n".join(result["problems"])
    assert "scrolls sideways" in problems and "div.card" in problems
    assert "notDefined" in problems and "/missing.png" in problems
    assert result["blocked_sites"] == ["https://example.com"]


def test_typography_that_a_reader_would_trip_over_is_measured(tmp_path, shots, monkeypatch):
    monkeypatch.setattr(file_preview, "_may_read", lambda path: True)
    page = tmp_path / "index.html"
    page.write_text(
        '<meta name="viewport" content="width=device-width"><body style="font:16px sans-serif;background:#fff;color:#111">'
        '<p>Good ordinary text.</p><p style="font-size:8px">Tiny label</p><p style="color:#bbb">Faint words</p>'
        '<div style="width:60px;overflow:hidden;white-space:nowrap">Much too long for this box</div>'
        '<div style="position:relative;height:40px"><b style="position:absolute;left:0;top:0">Under this</b>'
        '<i style="position:absolute;left:0;top:2px">Over that</i></div>'
        '<p style="display:none;font-size:6px">Hidden tiny</p><svg width="50" height="20"><text y="10" font-size="5">Drawn</text></svg>'
        '<p style="background:linear-gradient(#000,#333);color:#fff">On a gradient</p>', encoding="utf-8")
    result = _preview(page)
    assert result["status"] == "ok", result
    notes = "\n".join(note for note in result["typography"] if note.startswith("Desktop"))
    for words in ('"Tiny label" (8px)', '"Faint words"', '"Much too long for this box"', 'overlaps other text: "Under this"'):
        assert words in notes, notes
    for words in ("Good ordinary", "Hidden tiny", "Drawn", "On a gradient"):
        assert words not in notes, notes


def test_a_long_phone_page_becomes_columns_in_reading_order():
    page = Image.new("RGB", (390, 4000), "#ffffff")
    page.paste("#ff0000", (0, 3900, 390, 4000))
    sheets = file_preview._side_by_side(page)
    assert [sheet.size for sheet in sheets] == [(390 * 3 + 32, 1150), (390, 550)]
    assert sheets[-1].getpixel((10, 540)) == (255, 0, 0)

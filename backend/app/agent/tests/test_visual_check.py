"""A page or deck the model made is looked at before the turn finishes."""

import asyncio
import json
import os
import time

import pytest

from app.agent.harness.visual_check import VisualCheck
from app.agent.llm_client import LLMResponse, ToolCallRequest
from app.agent.tests.test_turn_loop import FakeObservability, PersistingFakeMemory
from app.agent.tool_registry import ToolRegistry
from app.agent.turn_loop import TurnLoop


def _written(path):
    return json.dumps({"status": "ok", "operation": "write", "path": str(path)})


def _previewed(path, status="ok", **measured):
    return json.dumps({"status": status, "path": str(path), **measured})


def _later(path, seconds):
    os.utime(path, (time.time() + seconds, time.time() + seconds))


@pytest.fixture
def page(tmp_path):
    check, path = VisualCheck(), tmp_path / "index.html"
    path.write_text("<h1>Hi</h1>", encoding="utf-8")
    _later(path, -1)  # File times and the clock can differ by a moment.
    check.observe("fs_write", _written(path), mutates=True, images=False)
    return check, path


def test_a_new_page_must_be_looked_at_and_looked_at_again_after_a_change(page):
    check, path = page
    assert "preview_file" in check.reminder("Done", [], can_see=True)
    check.observe("preview_file", _previewed(path), mutates=False, images=True)
    assert check.reminder("Done", [], can_see=True) == ""
    _later(path, 5)
    assert str(path.name) in check.reminder("Done", [], can_see=True)
    # Never more than twice, so a model that will not look still finishes.
    assert check.reminder("Done", [], can_see=True) == ""


def test_measured_problems_that_were_left_are_asked_about_once(page):
    check, path = page
    tiny = "Desktop: text smaller than 12 px"
    check.observe("preview_file", _previewed(path, typography=[tiny]), mutates=False, images=True)
    assert tiny in check.reminder("Done", [], can_see=True)
    # It may be meant, so a model that keeps it can finish.
    assert check.reminder("Done", [], can_see=True) == ""

    # A fixed page is not asked about, and neither is one this turn did not change.
    fixed, untouched = VisualCheck(), VisualCheck()
    fixed.observe("fs_write", _written(path), mutates=True, images=False)
    fixed.observe("preview_file", _previewed(path, typography=[tiny]), mutates=False, images=True)
    fixed.observe("preview_file", _previewed(path, typography=[]), mutates=False, images=True)
    assert fixed.reminder("Done", [], can_see=True) == ""
    untouched.observe("preview_file", _previewed(path, typography=[tiny]), mutates=False, images=True)
    assert untouched.reminder("Done", [], can_see=True) == ""


def test_a_failed_preview_or_another_screenshot_is_enough(page):
    check, path = page
    check.observe("preview_file", _previewed(path, "error"), mutates=False, images=False)
    assert check.reminder("Done", [], can_see=True) == ""

    other = VisualCheck()
    other.observe("fs_write", _written(path), mutates=True, images=False)
    other.observe("mcp__chrome-devtools__take_screenshot", "{}", mutates=False, images=True)
    assert other.reminder("Done", [], can_see=True) == ""


def test_a_changed_style_sheet_counts_as_a_changed_page(page):
    check, path = page
    check.observe("preview_file", _previewed(path), mutates=False, images=True)
    sheet = path.parent / "css" / "site.css"
    sheet.parent.mkdir()
    sheet.write_text("h1{}", encoding="utf-8")
    _later(sheet, 5)
    check.observe("fs_write", _written(sheet), mutates=True, images=False)
    assert check.reminder("Done", [], can_see=True)


def test_a_deck_made_by_a_script_is_found_through_the_answer(tmp_path):
    deck = tmp_path / "Talk.pptx"
    deck.write_bytes(b"deck")
    assert "Talk.pptx" in VisualCheck().reminder(f"Saved to {deck}", [], can_see=True)
    assert "Talk.pptx" in VisualCheck().reminder("Saved", [str(deck)], can_see=True)
    # Slides can only be judged by looking.
    assert VisualCheck().reminder(f"Saved to {deck}", [], can_see=False) == ""


def test_files_that_need_no_look(tmp_path):
    old = tmp_path / "old.html"
    old.write_text("x", encoding="utf-8")
    _later(old, -3600)
    assert VisualCheck().reminder(f"See {old} and {tmp_path / 'gone.html'}", [], can_see=True) == ""

    app = tmp_path / "app"
    app.mkdir()
    (app / "package.json").write_text("{}", encoding="utf-8")
    entry = app / "index.html"
    entry.write_text("x", encoding="utf-8")
    assert VisualCheck().reminder("Done", [str(entry), r"\\server\share\a.html"], can_see=True) == ""


def test_a_model_without_vision_is_told_to_say_so(page):
    check, _path = page
    assert "cannot see pictures" in check.reminder("Done", [], can_see=False)


def _run(client, tools):
    loop = TurnLoop(llm_client=client, registry=ToolRegistry(tools), memory=PersistingFakeMemory(),
                    observability=FakeObservability())

    async def collect():
        return [event async for event in loop.run("make a page", "visual-check", system_prompt="")]

    try:
        return asyncio.run(collect())
    finally:
        loop.shutdown()


class _Model:
    supports_vision = True

    def __init__(self, *turns):
        self.turns, self.messages = list(turns), []

    async def chat_with_tools(self, messages, tools, **_kwargs):
        self.messages.append(json.dumps(messages, default=str))
        turn = self.turns.pop(0)
        if isinstance(turn, str):
            return LLMResponse(content=turn, tool_calls=[], finish_reason="stop")
        name, arguments = turn
        return LLMResponse(content="", finish_reason="tool_calls", tool_calls=[
            ToolCallRequest(tool_name=name, arguments=arguments, call_id=f"call-{len(self.messages)}")])


def _tool(name, callable_, mutates):
    return {"name": name, "callable": callable_, "execution_mode": "async",
            "parameters": {"type": "object", "properties": {"path": {"type": "string"}}, "required": ["path"]},
            "metadata": {"mutates_state": mutates, "repeat_safe": True}}


async def _fake_write(path):
    with open(path, "w", encoding="utf-8") as handle:
        handle.write("<h1>Hi</h1>")
    return _written(path)


async def _fake_preview(path):
    return _previewed(path)


def test_the_turn_continues_until_the_page_was_looked_at(tmp_path):
    path = str(tmp_path / "index.html")
    model = _Model(("make_page", {"path": path}), "Finished too early", ("preview_file", {"path": path}), "Finished")
    events = _run(model, [_tool("make_page", _fake_write, True), _tool("preview_file", _fake_preview, False)])

    assert events[-1]["data"]["summary"] == "Finished"
    assert not model.turns
    assert "nobody has looked at" in model.messages[2]
    assert "nobody has looked at" not in model.messages[1]


def test_without_the_preview_tool_or_a_page_the_turn_just_ends(tmp_path):
    path = str(tmp_path / "index.html")
    model = _Model(("make_page", {"path": path}), "Finished")
    assert _run(model, [_tool("make_page", _fake_write, True)])[-1]["data"]["summary"] == "Finished"

    notes = str(tmp_path / "notes.md")
    model = _Model(("make_page", {"path": notes}), "Finished")
    tools = [_tool("make_page", _fake_write, True), _tool("preview_file", _fake_preview, False)]
    assert _run(model, tools)[-1]["data"]["summary"] == "Finished"

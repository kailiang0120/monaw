import json
import re
from pathlib import Path

from app.agent.skill_loader import SKILLS_DIR, SkillSpec, _register_skill_search, load_tools
from app.agent.skill_prompt import build_skill_prompt
from app.agent.tool_registry import ToolRegistry


def _skill_body(folder: str) -> str:
    raw = (Path(__file__).parents[2] / "skills" / folder / "SKILL.md").read_text(encoding="utf-8")
    return raw.split("---", 2)[-1].strip()


def test_build_skill_prompt_uses_browser_policy_from_skill_markdown():
    prompt = build_skill_prompt(
        [SkillSpec(slug="browser-use", name="browser-use", description="Browser", version="1.0.0", body=_skill_body("browser_use"), path=None)],  # type: ignore[arg-type]
        {"mcp__chrome-devtools__take_snapshot", "mcp__chrome-devtools__evaluate_script", "screenshot"},
    )

    assert "mcp__chrome-devtools__take_snapshot" in prompt
    assert "Do not use generic screenshot-style tools to read webpage content" in prompt
    assert "mcp__chrome-devtools__evaluate_script" in prompt


def test_build_skill_prompt_steers_interactive_browsing_to_devtools_tools():
    prompt = build_skill_prompt(
        [SkillSpec(slug="browser-use", name="browser-use", description="Browser", version="1.0.0", body=_skill_body("browser_use"), path=None)],  # type: ignore[arg-type]
        {"mcp__chrome-devtools__list_pages", "mcp__chrome-devtools__take_snapshot", "browser_fetch"},
    )

    assert "mcp__chrome-devtools__list_pages" in prompt
    assert "observe -> decide -> act -> verify" in prompt
    assert "take_snapshot` again to verify" in prompt
    assert "`browser_fetch`" in prompt
    assert "stalled_repeat_detected" in prompt
    assert "recipient chip/token" in prompt
    assert "Do not repeat the same browser action" in prompt
    assert "needs_browser_render" in prompt
    # The removed browser-use engine's tools and fetch modes are not mentioned.
    for removed in ("browser_open", "browser_snapshot", "browser_click", "browser_session", 'mode="dynamic"'):
        assert removed not in prompt


def test_build_skill_prompt_does_not_synthesize_browser_policy_for_unrelated_skill():
    prompt = build_skill_prompt(
        [SkillSpec(slug="core", name="core", description="Core tools", version="1.0.0", body="", path=None)],  # type: ignore[arg-type]
        {"screenshot"},
    )

    assert "## Browser Tool Policy" not in prompt


def test_build_skill_prompt_instructs_computer_functions_flow():
    prompt = build_skill_prompt(
        [SkillSpec(slug="computer-use", name="computer-use", description="Desktop", version="1.0.0", body=_skill_body("computer_use"), path=None)],  # type: ignore[arg-type]
        {
            "computer_functions_list_apps",
            "computer_functions_get_window",
            "computer_functions_get_window_state",
            "computer_functions_act",
        },
    )

    assert "## Computer Use Policy" in prompt
    assert "computer_functions_list_apps" in prompt
    assert "computer_functions_get_window_state" in prompt
    assert "computer_functions_act" in prompt
    assert "include_text=true" in prompt and "omit `include_screenshot`" in prompt
    assert "control tree first" in prompt
    assert "initial observation and `after_state`" in prompt
    assert "no usable controls" in prompt
    assert "include_screenshot=true" in prompt
    assert "Prefer `invoke`, `set_value` or `select_option`" in prompt
    assert "verification.verified=true" in prompt
    assert "window-relative coordinates" in prompt


def _user_skill(name: str, description: str, **extra) -> SkillSpec:
    return SkillSpec(slug=name, name=name, description=description, version="1.0.0", body=f"{name} steps", path=Path("user-skills") / name, **extra)


def test_only_built_in_and_always_on_skills_put_their_instructions_in_every_request():
    built_in = SkillSpec(slug="core", name="core", description="Core", version="1.0.0", body="core steps", path=SKILLS_DIR / "core", always=True)
    prompt = build_skill_prompt([built_in, _user_skill("house-rules", "Rules", always=True), _user_skill("slides", "Make slides. " * 100)])

    assert "core steps" in prompt and "house-rules steps" in prompt
    assert "slides steps" not in prompt and "- `slides`: Make slides." in prompt
    assert "`skill_search`" in prompt
    assert len(prompt) - len(build_skill_prompt([built_in, _user_skill("house-rules", "Rules", always=True)])) < 1_000
    assert "skill_search" not in build_skill_prompt([built_in])


def test_skill_search_loads_the_best_match_and_names_the_others():
    registry = ToolRegistry()
    _register_skill_search(registry, [
        _user_skill("slides", "Make a slide deck or presentation."),
        _user_skill("living-ink", "Style a page, form or dashboard."),
        _user_skill("report", "Write a report about a dashboard."),
    ])
    search = registry.get_tool("skill_search")["callable"]

    assert json.loads(search("living-ink"))["skill"]["instructions"] == "living-ink steps"
    assert json.loads(search("make a presentation for me"))["skill"]["name"] == "slides"
    found = json.loads(search("dashboard"))
    assert {found["skill"]["name"], found["other_matches"][0]["name"]} == {"living-ink", "report"}
    missing = json.loads(search("the"))
    assert missing["skill"] is None and missing["available_skills"] == ["slides", "living-ink", "report"]


def test_skill_search_is_absent_when_no_skill_needs_it():
    registry = ToolRegistry()
    _register_skill_search(registry, [_user_skill("house-rules", "Rules", always=True)])
    assert registry.get_tool("skill_search") is None


def test_built_in_skills_only_name_tools_that_exist():
    from app.agent.settings_store import AgentSettings, build_runtime_namespace
    from app.config import settings

    skills, registry = load_tools(build_runtime_namespace(settings, AgentSettings()))
    names = {tool["name"] for tool in registry.get_all_tools()}
    prefixes = ("fs_", "exec_", "mcp_", "memory_", "scheduled_task_", "computer_functions_", "browser_", "skill_", "explorer_", "system_", "tool_")
    text = "\n".join(_skill_body(skill.path.name) for skill in skills if skill.path.parent == SKILLS_DIR)
    mentioned = {name for name in re.findall(r"`([a-z][\w-]+)`", text) if name.startswith(prefixes)}
    mentioned -= {"mcp_timeout", "tool_timeout"}  # error codes
    # Registered only when the user has skills of their own / a search key.
    assert mentioned - names <= {"skill_search", "web_search"} | {name for name in mentioned if name.startswith("mcp__chrome-devtools__")}


def test_switched_off_skills_are_named_but_cannot_be_loaded(tmp_path):
    off = SkillSpec(slug="ink", name="ink", description="Design " + "x" * 400, version="1.0.0", body="Secret steps", path=tmp_path)
    prompt = build_skill_prompt([], set(), [off])
    assert "### Switched-off skills" in prompt and "- `ink`: Design" in prompt
    assert "Secret steps" not in prompt and "x" * 200 not in prompt
    assert "Switched-off" not in build_skill_prompt([], set())


def test_every_built_in_tool_has_words_in_the_chat():
    names = (Path(__file__).parents[4] / "frontend" / "src" / "lib" / "toolNames.ts").read_text(encoding="utf-8")
    _skills, registry = load_tools(None, skills_dir=SKILLS_DIR)
    missing = [tool["name"] for tool in registry.get_all_tools(visible_only=True)
               if not tool["name"].startswith("mcp__") and f"  {tool['name']}: [" not in names]
    assert missing == []

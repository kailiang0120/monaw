import json
from pathlib import Path

from app.agent.approval_broker import approve_ticket, get_ticket
from app.agent.execution_resume import resume_approved_ticket
from app.agent.run_context import reset_current_interactive, set_current_interactive
from app.agent.tool_registry import ToolRegistry
from app.skills.skill_creator import tools as skill_creator_tools


def test_skill_create_requires_approval_before_writing(monkeypatch, tmp_path):
    monkeypatch.setattr(skill_creator_tools, "SKILLS_DIR", tmp_path / "skills")
    monkeypatch.setattr(skill_creator_tools, "SKILL_STAGING_DIR", tmp_path / "staging")
    monkeypatch.setattr(skill_creator_tools, "SKILL_ROLLBACK_DIR", tmp_path / "rollback")
    monkeypatch.setattr(skill_creator_tools, "_enable_skill", lambda _name, _enabled: None)
    monkeypatch.setattr(skill_creator_tools, "_reload_runtime", lambda: (_ for _ in ()).throw(AssertionError("same-turn reload")))

    registry = ToolRegistry()
    skill_creator_tools.register_tools(registry, settings=object())
    tool = registry.get_tool("skill_create")
    assert tool is not None
    # Neither option was ever honoured, so neither is offered.
    assert not {"enabled", "reload_runtime"} & set(tool["parameters"]["properties"])

    pending = json.loads(
        tool["callable"](
            name="demo-skill",
            description="Demo skill",
            display_name="Demo workflow",
            summary="Run the demo workflow.",
            instructions="Use for demo workflows.",
            tools_py="def register_tools(registry, settings=None):\n    pass\n",
        )
    )

    assert pending["status"] == "pending_approval"
    assert not (tmp_path / "skills" / "demo_skill").exists()
    ticket = get_ticket(pending["ticket_id"])
    assert ticket is not None
    assert ticket.action_type == "skill_creator"

    approved = approve_ticket(ticket.id)
    assert approved is not None
    resumed = resume_approved_ticket(approved)
    result = json.loads(resumed.execution_result or "{}")

    assert resumed.status.value == "applied"
    assert result["status"] == "ok"
    assert result["enabled"] is False
    assert result["runtime_reloaded"] is False
    assert result["content_hash"]
    skill_md = tmp_path / "skills" / "demo_skill" / "SKILL.md"
    assert skill_md.exists()
    content = skill_md.read_text(encoding="utf-8")
    assert "display_name: Demo workflow" in content
    assert "summary: Run the demo workflow." in content
    assert (tmp_path / "skills" / "demo_skill" / "tools.py").exists()


def test_skill_create_rejects_reserved_and_ads_names():
    assert json.loads(skill_creator_tools._raw_skill_create("con", "Desc", "Body"))["reason_code"] == "invalid_skill_name"
    assert json.loads(skill_creator_tools._raw_skill_create("demo:ads", "Desc", "Body"))["reason_code"] == "invalid_skill_name"
    assert json.loads(skill_creator_tools._raw_skill_create("web-search", "Desc", "Body"))["reason_code"] == "invalid_skill_name"


def test_skill_create_rejects_non_interactive_source():
    token = set_current_interactive(False)
    try:
        result = json.loads(skill_creator_tools.skill_create("demo", "Desc", "Body"))
    finally:
        reset_current_interactive(token)

    assert result["status"] == "error"
    assert result["reason_code"] == "interactive_admin_required"


def test_skill_create_overwrites_the_users_own_skill_but_not_a_built_in_one(monkeypatch, tmp_path):
    skills_dir = skill_creator_tools.SKILLS_DIR
    monkeypatch.setattr(skill_creator_tools, "SKILL_STAGING_DIR", tmp_path / "staging")
    monkeypatch.setattr(skill_creator_tools, "SKILL_ROLLBACK_DIR", tmp_path / "rollback")
    monkeypatch.setattr(skill_creator_tools, "_enable_skill", lambda _name, _enabled: None)
    # An imported skill keeps the hyphens in its folder name.
    imported = skills_dir / "my-notes"
    imported.mkdir(parents=True)
    (imported / "SKILL.md").write_text("---\nname: my-notes\ndescription: Old\n---\n\nOld body\n", encoding="utf-8")

    kept = json.loads(skill_creator_tools._raw_skill_create("my-notes", "New", "New body"))
    assert kept["reason_code"] == "skill_exists"

    # The shape of a request that was staged before the two options were removed.
    replaced = json.loads(
        skill_creator_tools._execute_skill_create(
            json.dumps(
                {"name": "my-notes", "description": "New", "instructions": "New body", "overwrite": True,
                 "enabled": False, "reload_runtime": False}
            )
        )
    )
    assert replaced["status"] == "ok"
    assert [path.name for path in skills_dir.iterdir()] == ["my-notes"]
    assert "New body" in (imported / "SKILL.md").read_text(encoding="utf-8")
    assert "Old body" in (Path(replaced["rollback_path"]) / "SKILL.md").read_text(encoding="utf-8")

    protected = json.loads(skill_creator_tools._raw_skill_create("web-search", "Desc", "Body", overwrite=True))
    assert "protected built-in" in protected["error"]

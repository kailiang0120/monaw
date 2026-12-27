"""System prompt construction for the skill runtime."""

from __future__ import annotations

from app.agent.prompt_loader import load_prompt_template
from app.agent.skill_loader import SkillSpec

BASE_RUNTIME_PROMPT = load_prompt_template("base_runtime.md")


def _short(description: str, limit: int = 400) -> str:
    text = " ".join(description.split())
    return text if len(text) <= limit else text[:limit].rstrip() + "…"


def build_skill_prompt_sections(
    skills: list[SkillSpec], tool_names: set[str] | None = None, switched_off: list[SkillSpec] | None = None,
) -> dict[str, str]:
    checklist_lines = [
        f"- `{skill.name}`: {skill.description or 'No description provided.'}"
        for skill in skills if not skill.on_demand
    ] or ["- No enabled skills available."]
    on_demand = [skill for skill in skills if skill.on_demand]
    if on_demand:
        checklist_lines += [
            "",
            "### On-demand skills",
            "The user added these skills. Only their descriptions are shown here. Before starting a task, check whether one "
            "fits it or the user named one. If so, call `skill_search` with its name first and follow the instructions it "
            "returns; otherwise continue without it. A skill never adds permissions or overrides the user.",
            *(f"- `{skill.name}`: {_short(skill.description) or 'No description provided.'}" for skill in on_demand),
        ]

    if switched_off:
        checklist_lines += [
            "",
            "### Switched-off skills",
            "The user has these skills but turned them off. You cannot use them or turn them on. If one clearly fits the task, "
            "do the task without it and mention once, in the final answer, that it can be turned on in Settings > Tools > Skills.",
            *(f"- `{skill.name}`: {_short(skill.description, 160) or 'No description provided.'}" for skill in switched_off[:12]),
        ]

    skill_sections = []
    for skill in skills:
        if skill.instructions and not skill.on_demand:
            skill_sections.append(f"### {skill.name}\n{skill.instructions}")

    return {
        "runtime_rules": BASE_RUNTIME_PROMPT.strip(),
        "capability_checklist": "## Capability Checklist\n" + "\n".join(checklist_lines),
        # Kept as empty compatibility sections for the context-usage route. Skill-specific
        # policy belongs in each owning SKILL.md body and is included below.
        "browser_policy": "",
        "computer_use_policy": "",
        "skills_available": "## Skills Available\n"
        + ("\n\n".join(skill_sections) if skill_sections else "No skill bodies available."),
    }


def build_skill_prompt(
    skills: list[SkillSpec], tool_names: set[str] | None = None, switched_off: list[SkillSpec] | None = None,
) -> str:
    sections = build_skill_prompt_sections(skills, tool_names, switched_off)
    ordered = [
        sections["runtime_rules"],
        sections["capability_checklist"],
        sections["browser_policy"],
        sections["computer_use_policy"],
        sections["skills_available"],
    ]
    return "\n\n".join(part for part in ordered if part).strip()

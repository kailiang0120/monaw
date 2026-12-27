---
name: skill-creator
description: Create optional Monaw runtime skills from inside the agent. Use when the user asks the agent to add a new skill, scaffold SKILL.md instructions, add optional tools.py tool code, reload skills, or restart the backend after a skill update.
display_name: Skill creator
summary: Create, review, and reload optional runtime skills with administrator approval.
version: 1.0.0
enabled_by_default: true
always: true
tier: internal
---

# Skill Creator

Use this skill to add or refresh the user's own Monaw skills. They are saved in the `skills` folder of the Monaw home
(`~/.monaw/skills` by default), not in the application, so they survive upgrades. Built-in skill names cannot be reused.
Its mutating tools require explicit administrator approval.

Default created skills to optional:

- `enabled_by_default: false`
- `tier: optional`
- `display_name` and a one-line `summary` for the Settings catalog
- a `description` that says what the skill does and when to use it, in the user's own words. Monaw shows only this until the skill is needed, then loads the instructions with `skill_search`
- concise `SKILL.md` instructions
- optional `tools.py` only when deterministic tool code is actually useful

Check `skill_list` first so you do not duplicate a skill; overwrite one only when the user asks. Prefer `skill_create` for new skills and `skill_reload` after editing an existing skill by file tools. Use `backend_restart` only when a Python process restart is required, such as dependency or import-state changes that runtime reload cannot pick up. Created skills are staged and activated disabled; they must not be used in the same turn that created them. Tell the user to review the skill and turn it on under Settings -> Tools -> Skills. A skill that already exists as a folder, ZIP, or GitHub repository is imported on that page instead.

When creating a skill with tools:

1. Keep the tool API narrow and task-specific.
2. Validate paths before file writes.
3. Return JSON strings with `status`, useful paths, and next action.
4. Mark mutating tools as not parallel-safe in metadata.
5. Keep generated skills disabled until a later settings change and runtime reload.

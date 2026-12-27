"""Discovery and loading for Monaw skills."""

from __future__ import annotations

import importlib.util
import inspect
import json
import logging
import os
import re
import sys
import types
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

import yaml

from app.agent.runtime_paths import USER_SKILLS_DIR
from app.agent.tool_registry import ToolRegistry

logger = logging.getLogger(__name__)

SKILLS_DIR = Path(__file__).resolve().parents[1] / "skills"
CURRENT_OS = "windows" if os.name == "nt" else "posix"
_LAST_LOAD_ERRORS: dict[str, str] = {}


@dataclass(slots=True, frozen=True)
class SkillCatalogEntry:
    slug: str
    name: str
    path: Path
    frontmatter: dict[str, Any]
    body: str
    load_error: str = ""


@dataclass(slots=True)
class SkillSpec:
    slug: str
    name: str
    description: str
    version: str
    body: str
    path: Path
    display_name: str = ""
    summary: str = ""
    metadata: dict[str, Any] = field(default_factory=dict)
    enabled_by_default: bool = True
    always: bool = False
    enabled: bool = False
    available: bool = True
    unavailable_reason: str = ""
    load_error: str = ""
    tier: str = "recommended"
    recommended: bool = True

    @property
    def on_demand(self) -> bool:
        """The user's own skills are listed by name; `skill_search` loads their instructions."""
        return not self.always and not _is_bundled_skill(self.path) and bool(self.body.strip())

    @property
    def instructions(self) -> str:
        body = self.body.strip()
        if body and self.metadata.get("monaw_instruction_only") is True:
            return (
                f"Skill folder: {self.path.resolve()}\n"
                f"Resolve this skill's relative script, reference, and asset paths against that folder.\n{body}"
            )
        return body


def _split_frontmatter(raw: str) -> tuple[dict[str, Any], str]:
    if not raw.startswith("---"):
        return {}, raw.strip()

    parts = raw.split("---", 2)
    if len(parts) < 3:
        raise ValueError("SKILL.md frontmatter is not closed")

    frontmatter = yaml.safe_load(parts[1]) or {}
    if not isinstance(frontmatter, dict):
        raise ValueError("SKILL.md frontmatter must be a mapping")
    body = parts[2].strip()
    return frontmatter, body


def _normalize_skill_name(folder_name: str, frontmatter: dict[str, Any]) -> str:
    return str(frontmatter.get("name") or folder_name.replace("_", "-")).strip()


def _skill_catalog(*, skills_dir: Path | None = None) -> list[SkillCatalogEntry]:
    """Built-in skills, then the user's own; a user skill cannot replace a built-in one."""
    if skills_dir is not None:
        return _catalog_in(skills_dir)
    catalog = _catalog_in(SKILLS_DIR)
    taken = {entry.slug for entry in catalog} | {entry.name for entry in catalog}
    for entry in _catalog_in(USER_SKILLS_DIR):
        if entry.slug in taken or entry.name in taken:
            logger.warning("user skill=%s ignored: a built-in skill has the same name", entry.slug)
            continue
        taken.update({entry.slug, entry.name})
        catalog.append(entry)
    return catalog


def _catalog_in(base_dir: Path) -> list[SkillCatalogEntry]:
    if not base_dir.exists():
        return []

    catalog: list[SkillCatalogEntry] = []
    for skill_dir in sorted(path for path in base_dir.iterdir() if path.is_dir()):
        skill_md = skill_dir / "SKILL.md"
        if not skill_md.exists():
            continue
        try:
            frontmatter, body = _split_frontmatter(skill_md.read_text(encoding="utf-8"))
        except Exception as exc:
            logger.warning("skill=%s metadata read failed: %s", skill_dir.name, exc)
            catalog.append(
                SkillCatalogEntry(
                    slug=skill_dir.name,
                    name=skill_dir.name.replace("_", "-"),
                    path=skill_dir,
                    frontmatter={},
                    body="",
                    load_error=str(exc),
                )
            )
            continue
        catalog.append(
            SkillCatalogEntry(
                slug=skill_dir.name,
                name=_normalize_skill_name(skill_dir.name, frontmatter),
                path=skill_dir,
                frontmatter=frontmatter,
                body=body,
                load_error="",
            )
        )
    return catalog


def discovered_skill_names(*, skills_dir: Path | None = None) -> set[str]:
    """Return canonical names for all local skills with valid SKILL.md files."""

    return {entry.name for entry in _skill_catalog(skills_dir=skills_dir)}


def default_skill_flags(*, skills_dir: Path | None = None) -> dict[str, bool]:
    """Return the persisted defaults derived from each skill's frontmatter."""

    return {
        entry.name: bool(entry.frontmatter.get("always", False))
        or bool(entry.frontmatter.get("enabled_by_default", True))
        for entry in _skill_catalog(skills_dir=skills_dir)
    }


def _os_allowed(frontmatter: dict[str, Any]) -> bool:
    allowed = frontmatter.get("os")
    if not allowed:
        return True
    if isinstance(allowed, str):
        allowed = [allowed]
    values = {str(value).lower() for value in allowed}
    return CURRENT_OS in values


def _env_allowed(frontmatter: dict[str, Any], settings) -> tuple[bool, str]:
    """Return (allowed, reason) — reason is empty string when allowed."""
    requires_meta = (
        frontmatter.get("metadata", {})
        .get("openclaw", {})
        .get("requires", {})
    )
    requires = requires_meta.get("env", [])
    if isinstance(requires, str):
        requires = [requires]

    for env_name in requires or []:
        attr_name = str(env_name).lower()
        if os.getenv(str(env_name)):
            continue
        if getattr(settings, attr_name, ""):
            continue
        return False, f"missing env var '{env_name}'"

    # `any_env`: the skill needs at least one of these (for example one of several providers).
    any_env = requires_meta.get("any_env", [])
    if isinstance(any_env, str):
        any_env = [any_env]
    if any_env and not any(
        os.getenv(str(env_name)) or getattr(settings, str(env_name).lower(), "")
        for env_name in any_env
    ):
        return False, "missing env var: set one of " + ", ".join(str(name) for name in any_env)

    python_modules = requires_meta.get("python_module", [])
    if isinstance(python_modules, str):
        python_modules = [python_modules]

    for module_name in python_modules or []:
        if importlib.util.find_spec(str(module_name)) is None:
            return False, f"missing python module '{module_name}'"

    return True, ""


def _skill_toggle_enabled(frontmatter: dict[str, Any], settings, skill_name: str) -> bool:
    # The MCP switch only stops the user's own servers (see mcp_bridge.tools);
    # the bridge stays loaded because built-in skills ship MCP servers too.
    if frontmatter.get("always") is True:
        return True

    enabled_by_default = bool(frontmatter.get("enabled_by_default", True))
    skills_map = getattr(getattr(settings, "tools", object()), "skills", {}) or {}
    return bool(skills_map.get(skill_name, enabled_by_default))


def _skill_tier(frontmatter: dict[str, Any]) -> str:
    value = str(frontmatter.get("tier", "recommended")).strip().lower()
    if value not in {"internal", "recommended", "optional"}:
        return "recommended"
    return value


def _catalog_tier(entry: SkillCatalogEntry) -> str:
    # A skill whose metadata failed to parse has no trustworthy tier. Keep it
    # out of the user-facing catalog while retaining its load error for
    # operators; a valid file without frontmatter still gets safe defaults.
    if entry.load_error:
        return "internal"
    return _skill_tier(entry.frontmatter)


def _load_skill_module(skill_dir: Path):
    module_path = skill_dir / "tools.py"
    if not module_path.exists():
        return None

    pkg_name = f"app.skills.{skill_dir.name}"
    module_name = f"{pkg_name}.tools"

    # Register a package entry so relative imports inside tools.py resolve correctly
    if pkg_name not in sys.modules:
        pkg = types.ModuleType(pkg_name)
        pkg.__path__ = [str(skill_dir)]  # type: ignore[attr-defined]
        pkg.__package__ = pkg_name
        sys.modules[pkg_name] = pkg

    spec = importlib.util.spec_from_file_location(module_name, module_path)
    if spec is None or spec.loader is None:
        raise ImportError(f"Unable to import tools from {module_path}")

    module = importlib.util.module_from_spec(spec)
    module.__package__ = pkg_name
    sys.modules[module_name] = module
    spec.loader.exec_module(module)
    return module


def discover_skills(
    settings,
    *,
    skills_dir: Path | None = None,
    include_disabled: bool = True,
) -> list[SkillSpec]:
    discovered: list[SkillSpec] = []
    for entry in _skill_catalog(skills_dir=skills_dir):
        frontmatter = entry.frontmatter
        body = entry.body
        name = entry.name

        env_ok, env_reason = _env_allowed(frontmatter, settings)
        os_ok = _os_allowed(frontmatter)
        load_error = entry.load_error or _LAST_LOAD_ERRORS.get(name, "")
        available = os_ok and env_ok and not load_error
        enabled = available and _skill_toggle_enabled(frontmatter, settings, name)
        tier = _catalog_tier(entry)

        # L2: Log why a skill is unavailable so operators don't have to guess.
        unavailable_reason = ""
        if load_error:
            unavailable_reason = "load_error"
            logger.info("skill=%s disabled: %s", name, load_error)
        elif not os_ok:
            unavailable_reason = "unsupported_os"
            logger.info("skill=%s disabled: unsupported OS (%s)", name, CURRENT_OS)
        elif not env_ok:
            unavailable_reason = "missing_env"
            logger.info("skill=%s disabled: %s", name, env_reason)

        spec = SkillSpec(
            slug=entry.slug,
            name=name,
            description=str(frontmatter.get("description", "")).strip(),
            display_name=str(frontmatter.get("display_name") or name).strip(),
            summary=str(frontmatter.get("summary") or frontmatter.get("description", "")).strip(),
            version=str(frontmatter.get("version", "1.0.0")).strip(),
            body=body,
            path=entry.path,
            metadata=frontmatter.get("metadata", {}) or {},
            enabled_by_default=bool(frontmatter.get("enabled_by_default", True)),
            always=bool(frontmatter.get("always", False)),
            enabled=enabled,
            available=available,
            unavailable_reason=unavailable_reason,
            load_error=load_error,
            tier=tier,
            recommended=tier == "recommended",
        )
        if include_disabled or spec.enabled:
            discovered.append(spec)
    return discovered


def _register_tool_search(registry: ToolRegistry) -> None:
    def tool_search(query: str, limit: int = 8, activate: bool = True) -> str:
        matches = registry.search_tools(
            query,
            limit=max(1, min(20, int(limit or 8))),
            include_hidden=True,
        )
        activate_names = [
            str(match.get("name") or "")
            for match in matches
            if not bool(match.get("visible", True))
            and bool(match.get("dynamic_load", False))
        ]
        activated = registry.set_visibility(activate_names, True) if activate else []
        if activated:
            logger.info(
                "tool_search activated %d tools for query=%r: %s",
                len(activated),
                query,
                ", ".join(activated),
            )
        return json.dumps(
            {
                "status": "ok",
                "query": query,
                "activated": activated,
                "matches": matches,
                "next_step": (
                    "Call one of the activated tools with the user's requested arguments."
                    if activated
                    else "Use a matching visible tool, or answer directly if no tool is needed."
                ),
            },
            ensure_ascii=False,
        )

    registry.register(
        {
            "name": "tool_search",
            "description": (
                "Search hidden or specialized tools by capability and make matching tools visible "
                "for the next model step. Use this when the capability checklist says a feature "
                "exists but no matching tool schema is currently visible."
            ),
            "parameters": {
                "type": "object",
                "properties": {
                    "query": {"type": "string", "description": "Short capability query, e.g. 'scheduled task cron'."},
                    "limit": {"type": "integer", "default": 8},
                    "activate": {"type": "boolean", "default": True},
                },
                "required": ["query"],
            },
            "callable": tool_search,
            "domain": "general",
            "execution_mode": "sync_stateless",
            "affinity_group": None,
            "metadata": {
                "durable_builtin": True,
                "parallel_safe": False,
                "resource_locks": ["tool_registry"],
                "mutates_state": True,
                "risk_level": "low",
                "repeat_safe": True,
            },
        }
    )


def _skill_score(skill: SkillSpec, query: str) -> int:
    name = skill.name.lower()
    text = " ".join([skill.name, skill.display_name, skill.summary, skill.description]).lower()
    query = query.strip().lower()
    if query == name or query == skill.display_name.lower():
        return 1_000
    score = 25 if query and query in text else 0
    named = set(re.findall(r"\w+", name))
    words = set(re.findall(r"\w+", text))
    for word in set(re.findall(r"\w+", query)) - _SKILL_SEARCH_FILLER:
        score += 20 if word in named else 10 if word in words else 0
    return score


_SKILL_SEARCH_FILLER = frozenset(
    "a an and any at by do for from how i in into is it make me my of on or please skill skills that the this to use want with you your".split()
)


def _register_skill_search(registry: ToolRegistry, skills: list[SkillSpec]) -> None:
    """Load the instructions of skills whose text is not already part of every request."""
    on_demand = [skill for skill in skills if skill.on_demand]
    if not on_demand:
        return

    def skill_search(query: str) -> str:
        scored = [(score, skill) for skill in on_demand if (score := _skill_score(skill, str(query or ""))) > 0]
        scored.sort(key=lambda item: (-item[0], item[1].name))
        if not scored:
            return json.dumps({
                "status": "ok", "query": query, "skill": None,
                "available_skills": [skill.name for skill in on_demand],
                "next_step": "No skill matched. Continue without one, or call skill_search with one of the available names if it fits the task.",
            }, ensure_ascii=False)
        best = scored[0][1]
        return json.dumps({
            "status": "ok",
            "query": query,
            "skill": {"name": best.name, "description": best.description, "instructions": best.instructions},
            "other_matches": [{"name": skill.name, "description": skill.description[:300]} for _score, skill in scored[1:5]],
            "next_step": "Follow these instructions if the skill fits the task. To load another match instead, call skill_search with its exact name.",
        }, ensure_ascii=False)

    registry.register(
        {
            "name": "skill_search",
            "description": (
                "Find an on-demand skill for the task and load its full instructions. Pass the skill's exact name, "
                "or a few words about the task. Call it before starting work that a listed skill covers, and again "
                "if its instructions are no longer in the conversation."
            ),
            "parameters": {
                "type": "object",
                "properties": {
                    "query": {"type": "string", "description": "A skill name such as 'living-ink', or keywords such as 'web page design'."},
                },
                "required": ["query"],
            },
            "callable": skill_search,
            "domain": "general",
            "execution_mode": "sync_stateless",
            "affinity_group": None,
            "metadata": {
                "durable_builtin": True,
                "parallel_safe": True,
                "resource_locks": [],
                "risk_level": "low",
                "repeat_safe": True,
            },
        }
    )


def _invoke_register_tools(register_tools, registry: ToolRegistry, settings) -> None:
    signature = inspect.signature(register_tools)
    if len(signature.parameters) >= 2:
        register_tools(registry, settings)
    else:
        register_tools(registry)


def _is_bundled_skill(skill_path: Path | None) -> bool:
    """Identify shipped skill code without trusting its own metadata."""
    if skill_path is None:
        return True
    try:
        skill_path.resolve().relative_to(SKILLS_DIR.resolve())
        return True
    except (OSError, ValueError):
        return False


def load_tools(settings, *, skills_dir: Path | None = None) -> tuple[list[SkillSpec], ToolRegistry]:
    # Retry skills that failed last time; their files may have been fixed since.
    _LAST_LOAD_ERRORS.clear()
    skill_specs = discover_skills(settings, skills_dir=skills_dir, include_disabled=False)
    registry = ToolRegistry()

    for skill in skill_specs:
        # Portable imports contain instructions and scripts, not native registry modules.
        if skill.metadata.get("monaw_instruction_only") is True:
            continue
        try:
            module = _load_skill_module(skill.path)
            if module is None:
                continue

            register_tools = getattr(module, "register_tools", None)
            if register_tools is None:
                continue

            staged_registry = ToolRegistry()
            _invoke_register_tools(register_tools, staged_registry, settings)
            bundled_source = _is_bundled_skill(skill.path)
            registry.extend(
                {
                    **tool,
                    "metadata": {
                        **(tool.get("metadata") or {}),
                        "skill": skill.name,
                        # Always override tool supplied metadata; user skills
                        # must not opt themselves into trusted classification.
                        "durable_builtin": bundled_source,
                    },
                }
                for tool in staged_registry.get_all_tools()
            )
            _LAST_LOAD_ERRORS.pop(skill.name, None)
        except Exception as exc:
            message = str(exc)
            _LAST_LOAD_ERRORS[skill.name] = message
            skill.available = False
            skill.enabled = False
            skill.unavailable_reason = "load_error"
            skill.load_error = message
            logger.exception("skill=%s load failed: %s", skill.name, exc)

    from app.connectors.service import get_connector_service
    from app.connectors.tools import register_connector_tools

    register_connector_tools(registry, get_connector_service())
    _register_tool_search(registry)
    _register_skill_search(registry, [skill for skill in skill_specs if skill.enabled])
    return skill_specs, registry


def switched_off_skills(settings) -> list[SkillSpec]:
    """The user's own skills that would work but are turned off."""
    return [skill for skill in discover_skills(settings) if skill.available and not skill.enabled and skill.on_demand]


def available_skill_payload(settings) -> list[dict[str, Any]]:
    payload: list[dict[str, Any]] = []
    for skill in discover_skills(settings, include_disabled=True):
        load_error = skill.load_error or _LAST_LOAD_ERRORS.get(skill.name, "")
        payload.append(
            {
                "slug": skill.slug,
                "name": skill.name,
                "display_name": skill.display_name,
                "summary": skill.summary,
                "description": skill.description,
                "version": skill.version,
                "enabled_by_default": skill.enabled_by_default,
                "enabled": skill.enabled and not load_error,
                "available": skill.available and not load_error,
                "always": skill.always,
                "unavailable_reason": "load_error" if load_error else skill.unavailable_reason,
                "load_error": load_error,
                "tier": skill.tier,
                "recommended": skill.recommended,
                "hidden": skill.tier == "internal",
            }
        )
    return payload

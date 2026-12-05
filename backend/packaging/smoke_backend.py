"""Run via monaw-backend.exe -c after freezing, before packaging Electron.

Use the same on-disk skill loader as production so missing frozen dependencies
fail the build, instead of silently disabling the browser skill at startup.
This check does not open Chrome, access the network, or call a model.
"""

from types import SimpleNamespace

from app.agent.skill_loader import SKILLS_DIR, _load_skill_module
from app.agent.tool_registry import ToolRegistry

browser = _load_skill_module(SKILLS_DIR / "browser_use")
assert browser is not None, "browser_use skill was not bundled"
assert callable(browser.register_tools)
assert browser._fetch_html_to_text("<p>Frozen &amp; ready</p>") == "Frozen & ready"
registry = ToolRegistry()
browser.register_tools(registry, SimpleNamespace())
assert registry.get_tool("browser_fetch") is not None, "browser_fetch was not registered"
print("Frozen backend browser skill smoke check passed")

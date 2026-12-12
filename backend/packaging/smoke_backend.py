"""Run via monaw-backend.exe -c after freezing, before packaging Electron.

Exercise disk-loaded skills, migrations and the production XLSX-to-CSV flow.
These checks use a disposable profile, with no Chrome, network or model calls.
"""

import csv
import hashlib
import os
import sys
from datetime import date
from pathlib import Path
from tempfile import TemporaryDirectory
from types import SimpleNamespace


def check_browser():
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


def check_inventory(workspace):
    import openpyxl
    from app.agent import run_context
    from app.agent.database import get_db, reset_db
    from app.agent.inventory import InventoryConfig, Source
    from app.agent.report_workflows import ReportWorkflows, Trial
    from app.agent.settings_store import AgentSettings, PathRule, save_agent_settings

    assert Path(openpyxl.__file__).is_relative_to(sys._MEIPASS), "openpyxl must come from the frozen bundle"
    settings = AgentSettings()
    settings.permissions.path_rules = [PathRule(path=str(workspace), read=True, write=True, delete=False)]
    save_agent_settings(settings)
    run_context.set_current_control_session_id("package-smoke")
    run_context.set_current_principal_id("package-smoke")
    run_context.set_current_permission_profile_id("desktop-current")

    day = date(2026, 12, 10)
    inputs = {}
    sources = {}
    for side, quantity in (("shop", 6), ("warehouse", 0)):
        book = openpyxl.Workbook()
        sheet = book.active
        sheet.title = "Stock"
        sheet.append(["SKU", "Location", "Quantity", "Unit", "Date"])
        sheet.append([17, "WH1", quantity, "each", day])
        sheet["A2"].number_format = "0000"
        path = workspace / f"{side}.xlsx"
        book.save(path)
        book.close()
        inputs[path] = path.read_bytes()
        sources[side] = Source(path=path.name, sheet="Stock")

    # A fresh database must bootstrap the bundled SQL migrations before the
    # native write can commit its report, operation and task evidence.
    config = InventoryConfig(workspace_dir=str(workspace), **sources)
    trial = Trial(config=config, business_date=day, confirm_write=True)
    result = ReportWorkflows(get_db()).run(trial)
    assert result["verification"] == "verified" and result["counts"] == {"risk": 1, "new": 1}
    output = Path(result["output"])
    assert output.parent == workspace and output.suffix == ".csv"
    assert hashlib.sha256(output.read_bytes()).hexdigest() == result["evidence"]["sha256"]
    with output.open(encoding="utf-8-sig", newline="") as stream:
        (row,) = csv.DictReader(stream)
    assert (row["Date"], row["SKU"], row["Finding"], row["Change"]) == (day.isoformat(), "0017", "risk", "new")
    assert all(path.read_bytes() == data for path, data in inputs.items())
    reset_db()
    saved = ReportWorkflows(get_db()).result(result["id"])
    assert saved["export_run"]["source"] == "desktop" and not saved["output_undone"]
    print("Frozen backend offline XLSX comparison and verified CSV export passed")


if not getattr(sys, "frozen", False):
    raise RuntimeError("Run this smoke check with monaw-backend.exe -c")

with TemporaryDirectory(prefix="monaw-package-") as folder:
    # Runtime paths are cached at import time. Redirect them before importing app.
    home = Path(folder).resolve()
    workspace = home / "workspace"
    os.environ.update(
        MONAW_HOME=str(home),
        AGENT_RUNTIME_DIR=str(home / "runtime"),
        AGENT_WORKSPACE_DIR=str(workspace),
        MONAW_DISABLE_BUILTIN_MCP="1",
    )
    from app.agent.database import reset_db
    from app.agent.durable import recovery

    try:
        check_browser()
        check_inventory(workspace)
    finally:
        reset_db()
        recovery._PROCESS_IDENTITY.close()

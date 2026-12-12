import asyncio
import hashlib
from concurrent.futures import ThreadPoolExecutor
from datetime import date, datetime, timezone
from pathlib import Path
from shutil import copyfile
from types import SimpleNamespace

import pytest

from app.agent import report_files, runtime, scheduler
from app.agent.database import Database
from app.agent.inventory import Decision, InventoryConfig, SAMPLE_DATES, Source, compare, read_source, sample_bytes
from app.agent.playbooks import validate_compilable_trace
from app.agent.report_workflows import ReportWorkflows, Trial, WorkflowBinding

D1, D2 = SAMPLE_DATES


@pytest.fixture
def service(tmp_path):
    db = Database(tmp_path / "reports.db")
    db.init_db()
    yield ReportWorkflows(db)
    db.close()


def run(service, config=None, day=D1, prior=None, binding=None, decisions=None):
    return service.run(Trial(config=config or InventoryConfig(sample=True), business_date=day, binding=binding,
                             previous_run=prior["id"] if prior else "", input_id=prior["input_id"] if prior else "",
                             confirm_write=True, decisions=decisions or {}))


def item(result, sku):
    return next(i for i in result["findings"] if i["sku"] == sku)


def confirm(result, remember=True):
    return {r["id"]: Decision(value=6 if r["kind"] == "pack" else 1, remember=remember)
            for i in result["findings"] for r in i["rules"]}


def test_two_days_and_reversible_rules(service):
    first = run(service)
    assert first["counts"] == {"risk": 1, "new": 1, "review": 3, "match": 1}
    assert item(first, "PEN-04")["shop"][0]["row"] == item(first, "PEN-04")["warehouse"][0]["row"] == 4
    assert [r["quantity"] for r in item(first, "CUP-01")["warehouse"]] == ["3", "1"]
    assert item(first, "0017")["warehouse"][0]["sku"] == "17"
    once = run(service, prior=first, decisions=confirm(first, False))
    assert once["counts"]["match"] == 4
    assert run(service, day=D2, prior=once)["counts"]["review"] == 3
    verified = run(service, prior=first, decisions=confirm(first))
    saved = service.save(verified["id"], "Daily", 0)
    assert saved["config"]["steps"] == ["read_reports", "map_fields", "compare_inventory", "verify_csv"]
    with pytest.raises(ValueError):
        InventoryConfig.model_validate({**saved["config"], "steps": ["read_reports"]})
    assert "quantity" not in saved["config"]["rules"]
    binding = WorkflowBinding(workflow_id=saved["workflow_id"], version=1)
    config = InventoryConfig.model_validate(saved["config"])
    second = run(service, config, D2, binding=binding)
    assert second["counts"]["match"] == 4
    assert second["baseline"] == D1
    assert item(second, "PEN-04")["change"] == "recovered"
    assert item(second, "LIN-02")["change"] == "new"
    assert "3 × 6 = 18" in item(second, "TEA-06")["reason"]
    config.rules.clear()
    revised = run(service, config, D1, binding=binding)
    assert item(revised, "TEA-06")["status"] == "review"
    assert revised["duplicate"]
    next_version = service.save(revised["id"], "Without rules", 1)
    assert next_version["version"] == 2 and not next_version["config"]["rules"]
    assert service.version(binding)["config"]["rules"]


@pytest.fixture
def local(tmp_path, monkeypatch):
    from app.agent import controller_policy
    from app.agent.settings_store import AgentSettings, PathRule

    settings = AgentSettings()
    settings.permissions.mode = "custom"
    settings.permissions.path_rules = [PathRule(path=str(tmp_path), read=True, write=True, delete=False)]
    settings.permissions.blocked_roots = []
    settings.permissions.confirmations.mutate = False
    monkeypatch.setattr(controller_policy, "WORKSPACE_DIR", tmp_path)
    monkeypatch.setattr(controller_policy, "_load_runtime_settings", lambda: settings)
    for day in SAMPLE_DATES:
        for side in ("shop", "warehouse"):
            (tmp_path / f"{side}-{day}.csv").write_bytes(sample_bytes(side, day))
    return InventoryConfig(workspace_dir=str(tmp_path))


def test_local_evidence_restarts_and_failures(service, local, tmp_path, monkeypatch):
    original = {p: p.read_bytes() for p in tmp_path.glob("*.csv")}
    first = run(service, local)
    saved = service.save(first["id"], "Local", 0)
    binding = WorkflowBinding(workflow_id=saved["workflow_id"], version=1)
    second = run(service, local, D2, binding=binding)
    assert second["baseline"] == D1 and second["verification"] == "verified"
    again = run(ReportWorkflows(service.db), local, D2, binding=binding)
    assert again["duplicate"] and again["output"] == second["output"]
    assert len(list(tmp_path.glob("inventory-*.csv"))) == 2
    assert all(path.read_bytes() == data for path, data in original.items())
    with pytest.raises(ValueError, match=f"Missing shop.*Last valid date: {D2}"):
        run(service, local, "2026-12-12", binding=binding)
    with open(second["output"], "wb") as out:
        out.write(b"header only")
    with pytest.raises(ValueError, match="verification failed"):
        run(service, local, D2, binding=binding)
    assert len(service.history(binding.workflow_id)) == 2
    monkeypatch.setattr(report_files, "resolve_permission", lambda *a, **k: SimpleNamespace(
        allowed=False, reason="revoked"))
    with pytest.raises(ValueError, match="revoked"):
        run(service, local, D2, binding=binding)
    service.delete(binding.workflow_id)
    with pytest.raises(ValueError, match="unavailable"):
        service.scheduled(binding, date.fromisoformat(D2), str(tmp_path))


def test_failed_verification_does_not_advance_history(service, local, monkeypatch):
    first = run(service, local)
    def fail(*args):
        raise ValueError("Output verification failed")
    monkeypatch.setattr(report_files, "verify_output", fail)
    with pytest.raises(ValueError, match="verification failed"):
        run(service, local, D2, first)
    assert len(service.history(first["workflow_id"])) == 1


def test_pilot_files_and_simultaneous_second_day_exports(service, local, tmp_path):
    """Follow the participant card and race two requests for the same pinned batch."""
    inputs = Path(__file__).resolve().parents[4] / "docs" / "pilots" / "monaw-v1.3" / "inputs"
    originals = {p.name: p.read_bytes() for p in inputs.glob("*.csv")}
    assert len(originals) == 4
    for name, data in originals.items():
        (tmp_path / name).write_bytes(data)
    local.shop.columns.supplier = local.warehouse.columns.supplier = "Supplier"
    local.warehouse.columns.quantity = "Available"
    first = run(service, local)
    assert first["counts"]["review"] == 5
    trials = [first]
    decisions = confirm(first)
    assert len(decisions) == 4
    for key, decision in decisions.items():
        prior = trials[-1]
        trials.append(run(service, InventoryConfig.model_validate(prior["config"]),
                          prior=prior, decisions={key: decision}))
    verified = trials[-1]
    assert verified["counts"]["review"] == 1 and verified["counts"]["match"] == 6
    saved = service.save(verified["id"], "Pilot", 0)
    binding = WorkflowBinding(workflow_id=saved["workflow_id"], version=1)
    config = InventoryConfig.model_validate(saved["config"])
    with ThreadPoolExecutor(max_workers=2) as pool:
        results = list(pool.map(lambda _: run(service, config, D2, binding=binding), range(2)))
    assert sorted(r["duplicate"] for r in results) == [False, True]
    assert results[0]["export_run"] == results[1]["export_run"]
    second = results[0]
    assert second["counts"] == {"risk": 2, "difference": 1, "review": 2, "match": 5,
                                "ongoing": 1, "new": 1, "recovered": 1}
    assert any(i["sku"] == "TEA-06" and i["location"] == "WH2" and i["status"] == "review"
               for i in second["findings"])
    with pytest.raises(ValueError, match=f"Last valid date: {D2}"):
        run(service, config, "2026-12-12", binding=binding)
    trials.append(second)
    assert len(service.history(binding.workflow_id)) == len(list(tmp_path.glob("inventory-*.csv"))) == 6
    assert len({r["export_run"]["conversation_id"] for r in trials}) == 1
    assert service.db.fetchone("SELECT COUNT(*) FROM run_operations WHERE status='verified'")[0] == 6
    for trial in trials:
        assert hashlib.sha256(Path(trial["output"]).read_bytes()).hexdigest() == trial["evidence"]["sha256"]
    assert all((tmp_path / name).read_bytes() == data for name, data in originals.items())


@pytest.mark.parametrize("original,replacement", [(b"Warehouse rows", b"Invalid header"),
                                                   (b"PEN-04", b"WRONG"), (b"risk,new", b"match,new")])
def test_exporter_defects_are_rejected_before_publication(service, local, tmp_path, monkeypatch, original, replacement):
    export = report_files.evidence_csv
    monkeypatch.setattr(report_files, "evidence_csv", lambda result: export(result).replace(original, replacement, 1))
    with pytest.raises(ValueError, match="verification failed"):
        run(service, local)
    assert not list(tmp_path.glob("inventory-*.csv"))
    assert not service.db.fetchone("SELECT 1 FROM report_runs")


def test_incomplete_stale_and_changed_inputs(service, local, tmp_path):
    first = run(service, local)
    path = tmp_path / f"warehouse-{D1}.csv"
    data = path.read_bytes()
    path.write_bytes(data.replace(b"PEN-04,WH1,0", b"PEN-04,WH1,"))
    with pytest.raises(ValueError, match="input changed"):
        run(service, local, prior=first, decisions=confirm(first))
    assert item(run(service, local), "PEN-04")["status"] == "review"
    path.write_bytes(data.replace(b"SKU,", b"id,"))
    with pytest.raises(ValueError, match="SKU"):
        run(service, local)
    path.write_bytes(sample_bytes("warehouse", D2))
    with pytest.raises(ValueError, match="Row 2 expected"):
        run(service, local)
    for invalid in ("../shop.csv", "shop-*.csv", "x.csv:secret", "NUL.csv"):
        local.shop.path = invalid
        with pytest.raises(ValueError, match="exact relative"):
            run(service, local)


def test_missing_previous_risk_requires_review_even_if_both_sides_disappear(service, local, tmp_path):
    first = run(service, local)
    for side in ("shop", "warehouse"):
        path = tmp_path / f"{side}-{D2}.csv"
        path.write_bytes(b"".join(line for line in path.read_bytes().splitlines(True) if b"PEN-04" not in line))
    second = run(service, local, D2, first)
    assert item(second, "PEN-04")["status"] == "review"
    assert not second["counts"].get("recovered")


def test_runtime_cleanup_removes_rows_but_keeps_verified_rules_and_exports(service, local):
    first = run(service, local)
    saved = service.save(first["id"], "Daily", 0)
    binding = WorkflowBinding(workflow_id=saved["workflow_id"], version=1)
    second = run(service, local, D2, binding=binding)
    assert service.db.prune_report_results(max_age_days=30)["report_results_deleted"] == 0
    assert service.db.prune_report_results()["report_results_deleted"] == 2
    assert not service.history(binding.workflow_id)
    assert service.version(binding)["schedule_ready"]
    assert Path(second["output"]).is_file()


def test_interactive_confirmation_cannot_approve_a_scheduled_write(service, local, monkeypatch):
    from app.agent.permission_actions import ActionType
    from app.agent.run_context import set_current_interactive, reset_current_interactive

    def permissions(action, **kwargs):
        assert kwargs["allow_session_grants"] is False
        return SimpleNamespace(allowed=True, requires_confirmation=action == ActionType.MUTATE, reason="approval required")

    monkeypatch.setattr(report_files, "resolve_permission", permissions)
    run(service, local)
    token = set_current_interactive(False)
    try:
        with pytest.raises(ValueError, match="approval required"):
            run(service, local, D2)
    finally:
        reset_current_interactive(token)


def test_file_schedule_route_requires_trial_and_explicit_prompt_switch(service, local, monkeypatch):
    from fastapi import HTTPException
    from app.api.routes import scheduled_tasks as routes

    monkeypatch.setattr(routes, "get_db", lambda: service.db)
    monkeypatch.setattr(routes, "get_scheduled_task_service", lambda: None)
    first = run(service, local)
    saved = service.save(first["id"], "Daily", 0)
    binding = WorkflowBinding(workflow_id=saved["workflow_id"], version=1, date_offset=-1)
    create = routes.ScheduledTaskCreate(title="Daily", workflow_binding=binding, interval_seconds=3600)
    with pytest.raises(HTTPException, match="second business date"):
        asyncio.run(routes.create_scheduled_task(create))
    run(service, local, D2, binding=binding)
    task = asyncio.run(routes.create_scheduled_task(create))
    assert task["workflow_binding"] == binding and task["prompt"] == ""
    with pytest.raises(HTTPException, match="Explicitly select"):
        asyncio.run(routes.update_scheduled_task(task["id"], routes.ScheduledTaskUpdate(prompt="Never fallback")))
    prompt = routes.ScheduledTaskUpdate(workflow_binding=None, prompt="Manually chosen prompt")
    updated = asyncio.run(routes.update_scheduled_task(task["id"], prompt))
    assert updated["workflow_binding"] is None and updated["prompt"] == prompt.prompt


def test_xlsx_preserves_displayed_sku_and_date(tmp_path):
    from openpyxl import Workbook
    book = Workbook()
    sheet = book.active
    sheet.append(["SKU", "Location", "Quantity", "Unit", "Date"])
    sheet.append([17, "WH1", 3, "each", date.fromisoformat(D1)])
    sheet["A2"].number_format = "0000"
    path = tmp_path / "shop.xlsx"
    book.save(path)
    source = Source(path="shop.xlsx", sheet=sheet.title)
    assert read_source(path.read_bytes(), source, D1)[0]["sku"] == "0017"
    sheet["C2"] = "=2+1"
    book.save(path)
    with pytest.raises(ValueError, match="formula"):
        read_source(path.read_bytes(), source, D1)


def test_scoped_rules_do_not_cross_supplier():
    config = InventoryConfig()
    a, b = (read_source(sample_bytes(side, D1), getattr(config, side), D1) for side in ("shop", "warehouse"))
    results = compare(config, a, b, {})
    config.rules = {k: d.value for k, d in confirm({"findings": results}).items()}
    b[1]["supplier"] = "another vendor"
    assert item({"findings": compare(config, a, b, {})}, "TEA-06")["status"] == "review"


def test_no_silent_page_only_extraction():
    trace = {"trigger_intent": "extract data", "steps": [
        {"tool": "mcp__chrome-devtools__new_page", "args_template": {"url": "https://example.test"}}]}
    with pytest.raises(ValueError, match="extraction"):
        validate_compilable_trace(trace)
    trace["trigger_intent"] = "Open the page"
    assert len(validate_compilable_trace(trace)) == 1


def test_scheduled_runtime_does_not_plan_or_fallback(service, local, monkeypatch):
    first = run(service, local)
    saved = service.save(first["id"], "Local", 0)
    binding = WorkflowBinding(workflow_id=saved["workflow_id"], version=1)
    service.db.create_conversation("test-schedule", "Test", local.workspace_dir)
    with pytest.raises(ValueError, match="second business date"):
        service.scheduled(binding, date.fromisoformat(D2), local.workspace_dir)
    run(service, local, D2, binding=binding)
    assert service.version(binding)["schedule_ready"]
    for side in ("shop", "warehouse"):
        path = Path(local.workspace_dir) / f"{side}-2026-12-12.csv"
        path.write_bytes(sample_bytes(side, D1).replace(D1.encode(), b"2026-12-12"))
    monkeypatch.setattr(runtime, "get_db", lambda: service.db)
    monkeypatch.setattr(runtime, "get_runtime", lambda *_: pytest.fail("unexpected LLM planning"))

    async def replay():
        return [event async for event in runtime.run_agent_stream(
            "", "test-schedule", None, interactive=False, execution_source="scheduled",
            workflow_binding=binding, business_date=date(2026, 12, 12), durable_run_id="scheduled-42")]
    result = asyncio.run(replay())[0]["data"]
    assert "v1" in result["summary"] and result["notify"]
    link = service.result(result["report_run_id"])["export_run"]
    assert link["source"] == "scheduled" and link["conversation_id"] == "test-schedule"
    assert link["run_id"] == "scheduled-42"
    assert service.db.fetchone(
        "SELECT COUNT(*) FROM messages WHERE conversation_id=? AND role='assistant'", ("test-schedule",)
    )[0] == 1
    assert asyncio.run(replay())[0]["data"]["notify"] is False
    service.delete(binding.workflow_id)
    with pytest.raises(ValueError, match="unavailable"):
        asyncio.run(replay())


def test_accepted_run_keeps_version_timezone_and_parameters(service, local, monkeypatch):
    db = service.db
    first = run(service, local)
    saved = service.save(first["id"], "Daily", 0)
    binding = WorkflowBinding(workflow_id=saved["workflow_id"], version=1)
    run(service, local, D2, binding=binding)
    now = datetime(2026, 12, 10, 17, tzinfo=timezone.utc)
    monkeypatch.setattr(scheduler, "get_db", lambda: db)
    monkeypatch.setattr(scheduler, "_utc_now", lambda: now)
    db.create_scheduled_task({
        "id": "task", "title": "Daily", "prompt": "", "workflow_binding": binding.model_dump_json(),
        "timezone": "Asia/Kuala_Lumpur", "workspace_dir": local.workspace_dir,
        "schedule_kind": "interval", "interval_seconds": 3600,
    })
    calls = []

    async def runner(**kwargs):
        calls.append(kwargs)
        yield {"event": "done", "data": {"summary": "Verified", "notify": False}}

    async def dispatch():
        engine = scheduler.ScheduledTaskService(settings_factory=lambda: object(), runner=runner)
        accepted = engine._accept_occurrence("task", manual_key="manual:batch")
        assert accepted["business_date"] == D2
        db.update_scheduled_task("task", timezone="UTC", workflow_binding="", prompt="Changed to a prompt")
        engine._drain_pending()
        await asyncio.gather(*engine._run_tasks.values())
        assert engine._accept_occurrence("task", manual_key="manual:batch")["created"] is False
        await engine.stop()
    asyncio.run(dispatch())
    assert len(calls) == 1 and calls[0]["workflow_binding"] == binding and calls[0]["message"] == ""
    assert calls[0]["business_date"].isoformat() == D2 and calls[0]["interactive"] is False
    with pytest.raises(ValueError, match="lease expired"):
        calls[0]["workflow_guard"]()
    history = db.list_scheduled_task_runs("task")
    assert len(history) == 1 and history[0]["workflow_binding"] == binding.model_dump_json()


def test_upgrade_from_v122_preserves_prompt_tasks_history_and_playbooks(tmp_path, monkeypatch):
    from app.agent.migrations import runner
    from app.agent.playbooks import PlaybookStore

    old = tmp_path / "v122"
    old.mkdir()
    for migration in runner._migration_dir().glob("*.sql"):
        if int(migration.name[:4]) <= 34:
            copyfile(migration, old / migration.name)
    path = tmp_path / "old.db"
    db = Database(path)
    with monkeypatch.context() as patch:
        patch.setattr(runner, "_migration_dir", lambda: old)
        db.init_db()
    book = PlaybookStore(db).save({"name": "Old", "trigger_intent": "old task",
        "parameters_schema": {"type": "object", "properties": {}},
        "steps": [{"tool": "calculator", "args_template": {"expression": "1+1"}}]})
    db.execute("""INSERT INTO scheduled_tasks (id, title, prompt, schedule_kind, created_at, updated_at)
                  VALUES ('old', 'Daily', 'Original prompt', 'interval', '2026-12-01', '2026-12-01')""")
    db.create_scheduled_task_run(task_id="old", conversation_id="chat", started_at=D1, status="succeeded")
    db.close()
    db = Database(path)
    db.init_db()
    db.init_db()
    assert db.get_scheduled_task("old")["prompt"] == "Original prompt"
    assert db.get_scheduled_task("old")["workflow_binding"] == ""
    assert db.list_scheduled_task_runs("old")[0]["workflow_binding"] == ""
    assert PlaybookStore(db).get(book["id"])["steps"] == book["steps"]
    db.close()

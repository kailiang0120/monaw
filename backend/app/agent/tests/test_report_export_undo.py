"""Desktop report trials must use the same verified file and Undo flow as chat."""

import json
import os
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from app.agent import approval_broker, controller_policy, report_export, report_files, settings_store
from app.agent.database import get_db, reset_db
from app.agent.durable.journal import Journal
from app.agent.file_mutation import snapshot_store
from app.agent.inventory import SAMPLE_DATES, sample_bytes
from app.agent.settings_store import AgentSettings, PathRule, save_agent_settings
from app.api.routes import file_mutations
from app.main import app
from app.security.control_plane import ALL_SCOPES, mint_control_token


REPORTS = "/api/playbooks/reports"
DAY = SAMPLE_DATES[0]


def _headers(session="report-session", profile="report-owner"):
    token = mint_control_token(
        os.environ["MONAW_CONTROL_SECRET"], scopes=ALL_SCOPES, session_id=session, profile_id=profile
    )
    return {"Authorization": f"Bearer {token}"}


def _policy(root, *, write=True):
    settings = AgentSettings()
    settings.permissions.mode = "default"
    settings.permissions.blocked_roots = []
    settings.permissions.path_rules = [PathRule(path=str(root), read=True, write=write, delete=False)]
    settings.permissions.allow_delete = False
    settings.permissions.confirmations.mutate = True
    save_agent_settings(settings, settings_path=root.parent / "settings.json")


@pytest.fixture
def desktop(tmp_path, monkeypatch):
    root = tmp_path / "workspace"
    root.mkdir()
    policy = tmp_path / "policy"
    policy.mkdir()
    monkeypatch.setattr(controller_policy, "_POLICY_DIR", policy)
    monkeypatch.setattr(controller_policy, "_POLICY_FILE", policy / "controller_policy.md")
    monkeypatch.setattr(controller_policy, "_ALLOWLIST_FILE", policy / "allowlisted_apps.md")
    monkeypatch.setattr(settings_store, "_SETTINGS_FILE", tmp_path / "settings.json")
    monkeypatch.setattr(approval_broker, "_APPROVALS_DIR", tmp_path / "approvals")
    monkeypatch.setattr(snapshot_store, "RUNTIME_DIR", tmp_path / "runtime")
    monkeypatch.setattr(snapshot_store, "_DEFAULT_STORE", None)
    monkeypatch.setattr(file_mutations, "_UNDO_CONFIRMATIONS", {})
    _policy(root)
    originals = {root / f"{side}-{DAY}.csv": sample_bytes(side, DAY) for side in ("shop", "warehouse")}
    for path, data in originals.items():
        path.write_bytes(data)
    client = TestClient(app)
    yield client, root
    client.close()
    assert all(path.read_bytes() == data for path, data in originals.items())


def _trial(client, root, **overrides):
    return client.post(
        f"{REPORTS}/trial",
        headers=_headers(),
        json={
            "config": {"workspace_dir": str(root)},
            "business_date": DAY,
            "confirm_write": True,
            **overrides,
        },
    )


def _export(client, root):
    response = _trial(client, root)
    assert response.status_code == 200, response.text
    result = response.json()
    assert result["verification"] == "verified"
    output = Path(result["output"])
    assert output.parent == root and output.is_file()
    assert output.read_bytes() == client.get(f"{REPORTS}/results/{result['id']}/csv", headers=_headers()).content
    return result


def _undo_preview(client, link, headers):
    route = f"/api/file-mutations/{link['operation_id']}"
    ids = {key: link[key] for key in ("conversation_id", "run_id")}
    capability = client.get(f"{route}/undo-capability", params=ids, headers=headers)
    assert capability.status_code == 200, capability.text
    assert capability.json()["status"] == "available"
    revision = Journal(get_db()).snapshot(link["run_id"])["revision"]
    body = {**ids, "expected_revision": revision}
    preview = client.post(f"{route}/undo-preview", json=body, headers=headers)
    assert preview.status_code == 200, preview.text
    payload = preview.json()
    return f"{route}/undo", {**body, "confirmation_id": payload["confirmation_id"]}, payload["files"]


def _assert_no_source_rows_in_logs(db):
    # The report result may retain findings. A second copy must not leak to
    # chat, tool arguments, progress, the native journal or approval tickets.
    for table in ("messages", "tool_calls", "task_progress", "run_operations", "run_events"):
        for row in db.fetchall(f"SELECT * FROM {table}"):
            assert "PEN-04" not in str(dict(row)), table
    for log in (approval_broker._TICKETS_FILE, approval_broker._APPROVAL_LOG):
        assert "PEN-04" not in log.read_text(encoding="utf-8"), log.name


def test_report_export_links_verified_native_write_and_task_evidence(desktop):
    client, root = desktop
    result = _export(client, root)
    link = result["export_run"]
    assert link["source"] == "desktop"
    db = get_db()
    journal = Journal(db)
    run = journal.load_run_internal(link["run_id"])
    assert run["status"] == "completed" and run["execution_source"] == "desktop"
    assert run["conversation_id"] == link["conversation_id"]
    assert Path(run["workspace_dir"]) == root
    assert run["owner_principal_id"] == "report-owner" and run["control_session_id"] == "report-session"
    operation = journal.load_operation_internal(link["run_id"], link["operation_id"])
    assert operation["status"] == "verified"
    assert operation["operation_kind"] == "file_write"
    assert operation["effect_class"] == "verifiable_write"
    assert operation["snapshot_ref"]

    row = db.fetchone(
        "SELECT state_json FROM task_progress WHERE conversation_id=? AND active=1", (link["conversation_id"],)
    )
    task = json.loads(row["state_json"])
    assert task["status"] == "complete"
    (step,) = [s for s in task["steps"] if s["kind"] == "file_change"]
    assert step["status"] == "done"
    assert [root / path for path in step["targets"]] == [Path(result["output"])]
    (evidence,) = [e for e in task["evidence"] if e["id"] in step["evidence_ids"]]
    assert evidence["verified"] and evidence["mutates"]
    assert evidence["run_id"] == link["run_id"] and evidence["operation_id"] == link["operation_id"]
    assert evidence["paths"] == [os.path.normcase(result["output"])]
    _assert_no_source_rows_in_logs(db)

    duplicate = _trial(client, root, previous_run=result["id"]).json()
    assert duplicate["duplicate"] and duplicate["id"] == result["id"] and duplicate["export_run"] == link
    assert db.fetchone("SELECT count(*) FROM run_operations WHERE operation_kind='file_write'")[0] == 1
    assert list(root.glob("inventory-*.csv")) == [Path(result["output"])]


@pytest.mark.parametrize("failure", ["recheck", "commit"])
def test_failed_report_keeps_native_proof_without_completing_the_report(desktop, monkeypatch, failure):
    client, root = desktop
    db = get_db()
    persist = db.persist_turn_messages

    def fail_recheck(path, expected):
        assert path.read_bytes() == expected
        raise ValueError("Output verification failed")

    def fail_commit(*args, before_commit=None, **kwargs):
        def abort(conn):
            before_commit(conn)
            raise ValueError("Final commit failed")

        return persist(*args, before_commit=abort if before_commit else None, **kwargs)

    if failure == "recheck":
        monkeypatch.setattr(report_files, "verify_output", fail_recheck)
    else:
        monkeypatch.setattr(db, "persist_turn_messages", fail_commit)
    response = _trial(client, root)
    assert response.status_code == 422 and "failed" in response.json()["message"]
    assert not db.fetchone("SELECT 1 FROM report_runs")
    run = db.fetchone("SELECT * FROM agent_runs")
    assert run["status"] == "failed"
    operation = db.fetchone("SELECT * FROM run_operations WHERE run_id=?", (run["run_id"],))
    assert operation["status"] == "verified" and operation["snapshot_ref"]
    _assert_no_source_rows_in_logs(db)

    row = db.fetchone(
        "SELECT state_json FROM task_progress WHERE conversation_id=? AND active=1", (run["conversation_id"],)
    )
    task = json.loads(row["state_json"])
    assert task["status"] == "blocked"
    (step,) = [s for s in task["steps"] if s["kind"] == "file_change"]
    assert step["status"] == "failed"
    (evidence,) = [e for e in task["evidence"] if e["id"] in step["evidence_ids"]]
    assert evidence["run_id"] == run["run_id"] and evidence["operation_id"] == operation["operation_id"]
    assert evidence["verified"]
    (output,) = root.glob("inventory-*.csv")
    assert evidence["paths"] == [os.path.normcase(str(output))]


def test_confirmed_export_cannot_overwrite_a_file_created_during_approval(desktop, monkeypatch):
    client, root = desktop
    approve = report_export.approve_ticket

    def create_during_approval(ticket_id, **kwargs):
        assert approve(ticket_id, **kwargs)
        path = Path(approval_broker.get_ticket(ticket_id).target_path)
        assert path.parent == root
        with path.open("xb") as file:
            file.write(b"another process won the race\n")
        return True

    monkeypatch.setattr(report_export, "approve_ticket", create_during_approval)
    response = _trial(client, root)
    assert response.status_code == 422, response.text
    (output,) = root.glob("inventory-*.csv")
    assert output.read_bytes() == b"another process won the race\n"
    db = get_db()
    assert not db.fetchone("SELECT 1 FROM report_runs")
    assert not db.fetchone("SELECT 1 FROM run_operations WHERE status='verified'")
    _assert_no_source_rows_in_logs(db)


@pytest.mark.skipif(os.name != "nt", reason="Undo of a newly created file requires Windows")
def test_owner_can_undo_only_the_report_after_session_change_and_retry_cannot_recreate_it(desktop):
    client, root = desktop
    result = _export(client, root)
    output = Path(result["output"])
    csv_bytes = output.read_bytes()
    reset_db()  # Reopen the persisted run under a fresh session of the same profile.
    owner = _headers("new-session")
    route, body, files = _undo_preview(client, result["export_run"], owner)
    assert [(item["action"], Path(item["path"])) for item in files] == [("remove", output)]
    denied = client.post(
        route,
        json=body,
        headers={**_headers("other-session", "other-profile"), "Idempotency-Key": "other-profile-undo"},
    )
    assert denied.status_code == 403
    assert output.read_bytes() == csv_bytes
    response = client.post(route, json=body, headers={**owner, "Idempotency-Key": "owner-undo"})
    assert response.status_code == 200, response.text
    assert response.json()["status"] == "undone"
    assert not output.exists()
    reset_db()
    restored = client.get(f"{REPORTS}/results/{result['id']}", headers=owner).json()
    assert restored["output_undone"] and restored["export_run"] == result["export_run"]
    assert client.get(f"{REPORTS}/results/{result['id']}/csv", headers=owner).content == csv_bytes
    duplicate = _trial(client, root, previous_run=result["id"])
    assert duplicate.status_code == 422 and "undone" in duplicate.json()["message"].lower()
    assert not list(root.glob("inventory-*.csv"))
    assert get_db().delete_conversation(result["export_run"]["conversation_id"])
    detached = client.get(f"{REPORTS}/results/{result['id']}", headers=owner).json()
    assert "export_run" not in detached and detached["output_undone"]
    assert client.get(f"{REPORTS}/results/{result['id']}/csv", headers=owner).content == csv_bytes
    assert _trial(client, root, previous_run=result["id"]).status_code == 422


def test_chat_deletion_preserves_a_verified_csv_without_stale_undo_links(desktop):
    client, root = desktop
    result = _export(client, root)
    assert get_db().delete_conversation(result["export_run"]["conversation_id"])
    duplicate = _trial(client, root, previous_run=result["id"]).json()
    assert duplicate["duplicate"] and "export_run" not in duplicate and not duplicate["output_undone"]
    assert Path(result["output"]).is_file()


@pytest.mark.skipif(os.name != "nt", reason="Undo of a newly created file requires Windows")
def test_report_undo_preserves_user_edits_after_preview(desktop):
    client, root = desktop
    result = _export(client, root)
    owner = _headers()
    route, body, _ = _undo_preview(client, result["export_run"], owner)
    output = Path(result["output"])
    output.write_bytes(b"my subsequent edit\n")
    response = client.post(route, json=body, headers={**owner, "Idempotency-Key": "changed-export"})
    assert response.status_code == 409
    assert response.json()["code"] == "undo_conflict"
    assert output.read_bytes() == b"my subsequent edit\n"
    assert not client.get(f"{REPORTS}/results/{result['id']}", headers=owner).json().get("output_undone")


@pytest.mark.skipif(os.name != "nt", reason="Undo of a newly created file requires Windows")
def test_report_undo_checks_write_permission_again_after_preview(desktop):
    client, root = desktop
    result = _export(client, root)
    owner = _headers()
    route, body, _ = _undo_preview(client, result["export_run"], owner)
    output = Path(result["output"])
    before = output.read_bytes()
    _policy(root, write=False)
    response = client.post(route, json=body, headers={**owner, "Idempotency-Key": "revoked-export"})
    assert response.status_code == 403
    assert response.json()["code"] == "permission_denied"
    assert output.read_bytes() == before


@pytest.mark.parametrize("write,confirm", [(True, False), (False, True)])
def test_export_requires_both_write_permission_and_confirmation(desktop, write, confirm):
    client, root = desktop
    _policy(root, write=write)
    response = _trial(client, root, confirm_write=confirm)
    assert response.status_code == 422, response.text
    assert "permission" in response.json()["message"].lower()
    assert not list(root.glob("inventory-*.csv"))
    assert not get_db().fetchone("SELECT 1 FROM report_runs")
    assert not get_db().fetchone("SELECT 1 FROM task_progress")


def test_sample_trials_have_no_workspace_write_or_undo_link(desktop):
    client, root = desktop
    response = _trial(client, root, config={"sample": True}, confirm_write=False)
    assert response.status_code == 200, response.text
    assert not response.json()["output"] and not response.json().get("export_run")
    assert not list(root.glob("inventory-*.csv"))
    assert not get_db().fetchone("SELECT 1 FROM run_operations")

from __future__ import annotations

import json
import re
import shutil
import sqlite3
from pathlib import Path

import pytest

from app.agent.database import ConversationHasUnresolvedRunError, Database
from app.agent.migrations import runner as migration_runner


def _v17_migration_directory(tmp_path: Path) -> Path:
    """Copy the repository's real migration history, stopping at schema v17."""
    source = Path(migration_runner.__file__).resolve().parent
    destination = tmp_path / "migrations-v17"
    destination.mkdir()
    for path in source.glob("*.sql"):
        match = re.match(r"^(\d{4})_", path.name)
        if match and int(match.group(1)) <= 17:
            shutil.copyfile(path, destination / path.name)
    return destination


def test_v17_database_upgrades_in_place_and_retains_history_workspace_and_tasks(tmp_path, monkeypatch):
    database_path = tmp_path / "agent.db"
    v17_migrations = _v17_migration_directory(tmp_path)
    latest_migrations = migration_runner._migration_dir
    monkeypatch.setattr(migration_runner, "_migration_dir", lambda: v17_migrations)

    old_db = Database(database_path)
    old_db.init_db()
    assert [row["version"] for row in old_db.fetchall("SELECT version FROM schema_migrations ORDER BY version")] == list(
        range(5, 18)
    )

    workspace = tmp_path / "legacy-workspace"
    workspace.mkdir()
    (workspace / "keep.txt").write_text("existing workspace data", encoding="utf-8")
    old_db.create_conversation("legacy-chat", "Legacy chat", workspace_dir=str(workspace))
    user_message = old_db.execute(
        "INSERT INTO messages (conversation_id, role, content, created_at) VALUES (?, ?, ?, ?)",
        ("legacy-chat", "user", "keep this historical request", "2026-10-30T00:00:00Z"),
    )
    assistant_message = old_db.execute(
        "INSERT INTO messages (conversation_id, role, content, created_at) VALUES (?, ?, ?, ?)",
        ("legacy-chat", "assistant", "keep this historical reply", "2026-10-30T00:00:01Z"),
    )
    user_message_id = int(user_message.lastrowid)
    assistant_message_id = int(assistant_message.lastrowid)
    old_db.execute(
        "INSERT INTO turn_checkpoints (turn_id, conversation_id, user_message_ids) VALUES (?, ?, ?)",
        ("legacy-turn", "legacy-chat", json.dumps([user_message_id])),
    )
    # Seed the historical schema directly; today's writer includes newer columns.
    old_db.execute(
        """INSERT INTO scheduled_tasks
           (id, title, prompt, schedule_kind, cron_expr, enabled, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)""",
        ("legacy-scheduled-task", "Keep this task", "Never run during migration verification.",
         "cron", "0 9 * * 1", 0, "2026-10-30T00:00:00Z", "2026-10-30T00:00:00Z"),
    )
    old_db.commit()
    old_db.close()

    # Reopening with the current runner applies only the new forward migrations.
    monkeypatch.setattr(migration_runner, "_migration_dir", latest_migrations)
    upgraded = Database(database_path)
    upgraded.init_db()

    assert upgraded.fetchone("SELECT workspace_dir FROM conversations WHERE id = 'legacy-chat'")[0] == str(workspace)
    assert (workspace / "keep.txt").read_text(encoding="utf-8") == "existing workspace data"
    assert [row["content"] for row in upgraded.get_messages("legacy-chat")] == [
        "keep this historical request",
        "keep this historical reply",
    ]
    assert upgraded.fetchone(
        "SELECT content FROM messages WHERE id = ?", (assistant_message_id,)
    )[0] == "keep this historical reply"
    assert upgraded.fetchone("SELECT user_message_ids FROM turn_checkpoints WHERE turn_id = 'legacy-turn'")[0] == json.dumps(
        [user_message_id]
    )
    task = upgraded.get_scheduled_task("legacy-scheduled-task")
    assert task is not None
    assert task["title"] == "Keep this task"
    assert task["enabled"] == 0
    # Existing history is not fabricated into new durable Runs during migration.
    assert upgraded.fetchone("SELECT COUNT(*) FROM agent_runs")[0] == 0
    versions = [row["version"] for row in upgraded.fetchall("SELECT version FROM schema_migrations ORDER BY version")]
    assert versions[:13] == list(range(5, 18))
    assert versions[13:] == list(range(18, 38))
    assert task["workflow_binding"] == ""
    assert upgraded.fetchone("SELECT COUNT(*) FROM report_versions")[0] == 0
    assert upgraded.fetchone("SELECT COUNT(*) FROM connector_accounts")[0] == 0
    assert upgraded.fetchone("SELECT COUNT(*) FROM task_progress")[0] == 0
    assert all(row["provider_history_json"] == row["notice"] == "" for row in upgraded.get_messages("legacy-chat"))
    assert task["workspace_dir"] == task["model_provider"] == task["model_name"] == ""
    assert upgraded.fetchone("SELECT COUNT(*) FROM scheduled_notifications")[0] == 0
    assert upgraded.fetchone("SELECT COUNT(*) FROM playbooks")[0] == 0
    upgraded.close()


def test_v32_database_adds_playbooks_without_reapplying_main_migrations(tmp_path, monkeypatch):
    migrations = Path(migration_runner.__file__).resolve().parent
    old_migrations = tmp_path / "migrations-v32"
    old_migrations.mkdir()
    for path in migrations.glob("*.sql"):
        if int(path.name[:4]) <= 32:
            shutil.copyfile(path, old_migrations / path.name)
    db = Database(tmp_path / "agent.db")
    with monkeypatch.context() as legacy:
        legacy.setattr(migration_runner, "_migration_dir", lambda: old_migrations)
        db.init_db()
    db.create_conversation("main-history", "Preserve main history")
    db.init_db()
    db.init_db()
    assert db.get_conversation("main-history")["title"] == "Preserve main history"
    assert db.fetchone("SELECT name FROM schema_migrations WHERE version=26")[0] == "task_context_and_notifications"
    assert db.fetchone("SELECT name FROM schema_migrations WHERE version=33")[0] == "playbooks"
    assert db.fetchone("SELECT COUNT(*) FROM playbooks")[0] == 0
    assert db.fetchone("SELECT COUNT(*) FROM playbook_runs")[0] == 0
    db.close()


def test_v33_playbook_upgrade_keeps_existing_records(tmp_path, monkeypatch):
    migrations = Path(migration_runner.__file__).resolve().parent
    old_migrations = tmp_path / "migrations-v33"
    old_migrations.mkdir()
    for path in migrations.glob("*.sql"):
        if int(path.name[:4]) <= 33:
            shutil.copyfile(path, old_migrations / path.name)
    db = Database(tmp_path / "agent.db")
    with monkeypatch.context() as legacy:
        legacy.setattr(migration_runner, "_migration_dir", lambda: old_migrations)
        db.init_db()
    db.execute("INSERT INTO playbooks (id,name,trigger_intent,parameters_schema,steps_json,created_at,updated_at) VALUES (?,?,?,?,?,?,?)",
               ("existing", "Existing", "check status", '{"type":"object","properties":{}}',
                '[{"tool":"datetime","args_template":{}}]', "2026-01-01", "2026-01-01"))
    db.init_db()
    from app.agent.playbooks import PlaybookStore
    existing = PlaybookStore(db).get("existing")
    assert existing["trigger_examples"] == []
    assert existing["trigger_intent"] == "check status"
    assert existing["steps"][0]["tool"] == "datetime"
    db.close()


def test_durable_tables_enforce_constraints_and_cascade_on_conversation_delete(tmp_path):
    db = Database(tmp_path / "agent.db")
    db.init_db()
    db.create_conversation("durable-chat", "Durable chat", workspace_dir="C:/work")
    now = "2026-11-03T00:00:00Z"

    db.execute(
        """
        INSERT INTO agent_runs (
            run_id, conversation_id, workspace_dir, execution_source,
            attempt, revision, last_seq, status, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        """,
        ("run-1", "durable-chat", "C:/work", "desktop", 1, 0, 0, "running", now, now),
    )
    db.execute(
        "INSERT INTO run_attempts (run_id, attempt, turn_id, created_at) VALUES (?, ?, ?, ?)",
        ("run-1", 1, "turn-run-1", now),
    )
    db.execute(
        """
        INSERT INTO run_operations (
            operation_id, run_id, attempt, sequence_no, operation_kind,
            tool_name,
            effect_class, status, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        """,
        ("op-1", "run-1", 1, 1, "file_mutation", "write_file", "verifiable_write", "prepared", now, now),
    )
    db.execute(
        """
        INSERT INTO run_operations (
            operation_id, run_id, attempt, sequence_no, operation_kind,
            tool_name, effect_class, status, related_operation_id, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        """,
        ("op-2", "run-1", 1, 2, "undo", "undo_file", "verifiable_write", "prepared", "op-1", now, now),
    )
    db.execute(
        "INSERT INTO run_events (run_id, seq, event_type, created_at, payload_json) VALUES (?, ?, ?, ?, ?)",
        ("run-1", 1, "run.created", now, "{}"),
    )
    db.commit()

    for table, key, value in (
        ("agent_runs", "run_id", "run-1"),
        ("run_operations", "operation_id", "op-1"),
        ("run_operations", "operation_id", "op-2"),
        ("run_events", "run_id", "run-1"),
        ("run_attempts", "run_id", "run-1"),
    ):
        assert db.fetchone(f"SELECT 1 FROM {table} WHERE {key} = ?", (value,)) is not None

    with pytest.raises(sqlite3.IntegrityError):
        db.execute(
            "INSERT INTO agent_runs (run_id, conversation_id, execution_source, attempt, revision, last_seq, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
            ("bad-attempt", "durable-chat", "desktop", 0, 0, 0, "running", now, now),
        )
    with pytest.raises(sqlite3.IntegrityError):
        db.execute(
            "INSERT INTO agent_runs (run_id, conversation_id, execution_source, attempt, revision, last_seq, status, created_at, updated_at) VALUES (NULL, ?, ?, ?, ?, ?, ?, ?, ?)",
            ("durable-chat", "desktop", 1, 0, 0, "running", now, now),
        )
    with pytest.raises(sqlite3.IntegrityError):
        db.execute(
            "INSERT INTO run_events (run_id, seq, event_type, created_at, payload_json) VALUES (?, ?, ?, ?, ?)",
            ("run-1", 1, "duplicate", now, "{}"),
        )
    with pytest.raises(sqlite3.IntegrityError):
        db.execute(
            "INSERT INTO run_operations (operation_id, run_id, attempt, sequence_no, operation_kind, tool_name, effect_class, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
            ("op-duplicate", "run-1", 1, 1, "file_mutation", "write_file", "verifiable_write", "prepared", now, now),
        )
    with pytest.raises(sqlite3.IntegrityError):
        db.execute(
            "INSERT INTO run_operations (operation_id, run_id, attempt, sequence_no, operation_kind, tool_name, effect_class, status, created_at, updated_at) VALUES (NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
            ("run-1", 1, 2, "file_mutation", "write_file", "verifiable_write", "prepared", now, now),
        )
    with pytest.raises(sqlite3.IntegrityError):
        db.execute(
            "INSERT INTO run_operations (operation_id, run_id, attempt, sequence_no, operation_kind, tool_name, effect_class, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
            ("op-missing-attempt", "run-1", 2, 3, "file_mutation", "write_file", "verifiable_write", "prepared", now, now),
        )
    with pytest.raises(sqlite3.IntegrityError):
        db.execute(
            "INSERT INTO run_events (run_id, seq, event_type, created_at, payload_json) VALUES (?, ?, ?, ?, ?)",
            ("missing-run", 1, "run.created", now, "{}"),
        )
    db.conn.rollback()

    assert db.fetchone("SELECT 1 FROM agent_runs WHERE run_id = 'run-1'") is not None
    assert db.fetchone("SELECT 1 FROM run_operations WHERE operation_id = 'op-1'") is not None
    assert db.fetchone("SELECT 1 FROM run_operations WHERE operation_id = 'op-2' AND related_operation_id = 'op-1'") is not None
    assert db.fetchone("SELECT 1 FROM run_events WHERE run_id = 'run-1' AND seq = 1") is not None
    assert db.fetchone("SELECT 1 FROM run_attempts WHERE run_id = 'run-1' AND attempt = 1") is not None

    with pytest.raises(ConversationHasUnresolvedRunError):
        db.delete_conversation("durable-chat")
    assert db.fetchone("SELECT 1 FROM conversations WHERE id = 'durable-chat'") is not None
    db.execute("UPDATE agent_runs SET status = 'failed', finished_at = ? WHERE run_id = ?", (now, "run-1"))
    db.execute("UPDATE run_operations SET status = 'cancelled' WHERE run_id = ?", ("run-1",))
    db.commit()
    assert db.delete_conversation("durable-chat") is True
    for table in ("agent_runs", "run_operations", "run_events", "run_attempts"):
        assert db.fetchone(f"SELECT 1 FROM {table} WHERE run_id = 'run-1'") is None
    db.close()


def test_turn_checkpoint_retry_is_deduplicated_and_bound_to_its_conversation(tmp_path):
    db = Database(tmp_path / "agent.db")
    db.init_db()
    db.create_conversation("checkpoint-chat", "Checkpoint chat")
    db.create_conversation("other-chat", "Other chat")
    first_messages = [{"role": "user", "content": "first request"}, {"role": "assistant", "content": "done"}]

    first_ids, inserted = db.persist_turn_messages("turn-once", "checkpoint-chat", first_messages)
    retry_ids, inserted_on_retry = db.persist_turn_messages(
        "turn-once", "checkpoint-chat", [{"role": "user", "content": "different retry payload"}]
    )

    assert inserted is True
    assert inserted_on_retry is False
    assert retry_ids == first_ids
    assert len(db.get_messages("checkpoint-chat")) == 2
    with pytest.raises(ValueError, match="another conversation"):
        db.persist_turn_messages("turn-once", "other-chat", [{"role": "user", "content": "must not attach"}])
    assert db.get_messages("other-chat") == []
    db.close()


def test_a_schedule_of_the_former_single_local_server_keeps_using_it(tmp_path, monkeypatch):
    migrations = Path(migration_runner.__file__).resolve().parent
    old_migrations = tmp_path / "migrations-v36"
    old_migrations.mkdir()
    for path in migrations.glob("*.sql"):
        if int(path.name[:4]) <= 36:
            shutil.copyfile(path, old_migrations / path.name)
    db = Database(tmp_path / "agent.db")
    with monkeypatch.context() as legacy:
        legacy.setattr(migration_runner, "_migration_dir", lambda: old_migrations)
        db.init_db()
    conn = sqlite3.connect(tmp_path / "agent.db")
    for provider in ("local", "openai", ""):
        conn.execute(
            """INSERT INTO scheduled_tasks (id, title, prompt, schedule_kind, cron_expr, enabled, created_at, updated_at, model_provider)
               VALUES (?, 'Task', 'Prompt', 'cron', '0 9 * * 1', 0, '2026-10-30T00:00:00Z', '2026-10-30T00:00:00Z', ?)""",
            (f"task-{provider}", provider),
        )
    conn.commit()
    conn.close()
    db.init_db()
    assert {row["id"]: row["model_provider"] for row in db.fetchall("SELECT id, model_provider FROM scheduled_tasks")} == {
        "task-local": "local:default", "task-openai": "openai", "task-": "",
    }
    db.close()

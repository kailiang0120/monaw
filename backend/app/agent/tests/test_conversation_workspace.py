import asyncio
import json
import uuid
from pathlib import Path
from datetime import datetime
from types import SimpleNamespace

import pytest
from fastapi.testclient import TestClient

from app.agent import conversation_workspace as workspace
from app.agent import database, memory_manager, workspace_instructions
from app.agent.runtime import AgentRuntime
from app.agent.steering import SteeringInbox, register_steering, unregister_steering
from app.main import app
from app.skills.exec import tools as exec_tools
from app.skills.filesystem import file_ops


@pytest.fixture
def db(tmp_path, monkeypatch):
    """Keep conversation history and generated working folders inside the fixture."""
    instance = database.Database(tmp_path / "agent.db")
    instance.init_db()
    monkeypatch.setattr(database, "_db", instance)
    monkeypatch.setattr(memory_manager, "peek_memory_manager", lambda: None)
    monkeypatch.setattr(workspace, "DEFAULT_CHAT_WORKSPACE_ROOT", tmp_path / "Documents" / "monaw")
    yield instance
    instance.close()


def test_saved_folder_survives_reopen_and_can_be_reset(db, tmp_path):
    """Custom working folders persist and can return to the daily default."""
    client = TestClient(app)
    project = tmp_path / "project"
    project.mkdir()
    created = client.post("/api/conversations", json={"title": "Project", "workspace_dir": str(project)})
    assert created.status_code == 200
    assert created.json()["workspace_is_default"] is False
    conv_id = created.json()["id"]
    db.close()
    assert db.get_conversation(conv_id)["workspace_dir"] == str(project.resolve())
    listed = client.get("/api/conversations").json()
    assert listed[0]["workspace_dir"] == str(project.resolve())
    renamed = client.patch(f"/api/conversations/{conv_id}", json={"title": "Renamed"})
    assert renamed.json()["workspace_dir"] == str(project.resolve())
    reset = client.patch(f"/api/conversations/{conv_id}", json={"workspace_dir": ""})
    assert reset.status_code == 200
    assert Path(reset.json()["workspace_dir"]).is_dir()
    assert reset.json()["workspace_dir"] != str(project.resolve())
    assert reset.json()["title"] == "Renamed"
    assert reset.json()["workspace_is_default"] is True


@pytest.mark.parametrize("status,lease,operation_status,can_discard", [
    ("needs_review", None, "uncertain", True),
    ("paused", None, "failed", True),
    ("running", None, "uncertain", False),
    ("needs_review", "2999-01-01T00:00:00+00:00", "uncertain", False),
    ("needs_review", None, "executing", False),
])
def test_delete_requires_explicit_discard_and_never_deletes_active_work(db, status, lease, operation_status, can_discard):
    db.create_conversation("review-chat", "Review chat")
    now = "2026-01-01T00:00:00+00:00"
    with db.transaction() as conn:
        conn.execute("""INSERT INTO agent_runs (run_id, conversation_id, execution_source,
            attempt, revision, last_seq, status, owner_instance_id, lease_expires_at, created_at, updated_at)
            VALUES ('review-run', 'review-chat', 'desktop', 1, 0, 0, ?, ?, ?, ?, ?)""",
            (status, 'other-worker' if lease else None, lease, now, now))
        conn.execute("INSERT INTO run_attempts (run_id, attempt, turn_id, created_at) VALUES ('review-run', 1, 'turn', ?)", (now,))
        conn.execute("""INSERT INTO run_operations (operation_id, run_id, attempt, sequence_no,
            tool_name, operation_kind, effect_class, status, created_at, updated_at)
            VALUES ('review-op', 'review-run', 1, 1, 'tool_call', 'tool_call', 'opaque_effect', ?, ?, ?)""",
            (operation_status, now, now))
    client = TestClient(app)
    initial = client.delete('/api/conversations/review-chat')
    assert initial.status_code == 409
    assert initial.json()['details']['can_discard_stopped_runs'] is can_discard
    assert db.get_conversation('review-chat') is not None
    explicit = client.delete('/api/conversations/review-chat?discard_stopped_runs=true')
    assert explicit.status_code == (200 if can_discard else 409)
    assert (db.get_conversation('review-chat') is None) is can_discard
    assert (db.fetchone("SELECT 1 FROM run_operations WHERE operation_id='review-op'") is None) is can_discard


def test_history_search_reaches_old_chats_and_cursor_handles_equal_timestamps(db):
    """History remains reachable beyond the sidebar's first hundred chats."""
    timestamp = "2026-01-01T00:00:00+00:00"
    with db.transaction() as conn:
        conn.executemany(
            "INSERT INTO conversations (id, title, created_at, updated_at) VALUES (?, ?, ?, ?)",
            [(f"chat-{index:03}", f"Chat {index}", timestamp, timestamp) for index in range(105)],
        )
    db.add_message("chat-000", "user", "find-this-old-message")
    with db.transaction() as conn:
        conn.execute("UPDATE conversations SET updated_at = ?", (timestamp,))
    client = TestClient(app)
    first = client.get("/api/conversations").json()
    assert len(first) == 100
    second = client.get("/api/conversations", params={
        "before_updated_at": first[-1]["updated_at"], "before_id": first[-1]["id"],
    }).json()
    assert len(second) == 5
    assert len({chat["id"] for chat in first + second}) == 105
    found = client.get("/api/conversations", params={"search": "find-this-old-message"}).json()
    assert [chat["id"] for chat in found] == ["chat-000"]


def test_default_chats_share_their_creation_date_folder_and_reuse_it(db, tmp_path, monkeypatch):
    """A day's chats work directly in its shared folder, including after reset."""
    root = tmp_path / "Documents" / "monaw"
    monkeypatch.setattr(workspace, "DEFAULT_CHAT_WORKSPACE_ROOT", root)
    client = TestClient(app)
    first = client.post("/api/conversations", json={"title": "First"}).json()
    second = client.post("/api/conversations", json={"title": "Second"}).json()
    folder = Path(first["workspace_dir"])
    assert folder == root / datetime.fromisoformat(first["created_at"]).astimezone().date().isoformat()
    assert folder.is_dir() and Path(second["workspace_dir"]).is_dir()
    assert folder == Path(second["workspace_dir"])
    assert first["workspace_is_default"] is True
    assert second["workspace_is_default"] is True
    other_day = workspace.create_default_chat_workspace("another-day", "2025-01-01T12:00:00")
    assert Path(other_day) == root / "2025-01-01"
    (folder / "notes.txt").write_text("Keep this chat's files")
    saved = db.get_conversation(first["id"])
    client.patch(f"/api/conversations/{first['id']}", json={"workspace_dir": ""})
    assert db.get_conversation(first["id"])["updated_at"] == saved["updated_at"]
    client.patch(f"/api/conversations/{first['id']}", json={"title": "Renamed"})
    db.close()
    assert db.get_conversation(first["id"])["workspace_dir"] == str(folder)
    project = tmp_path / "project"
    project.mkdir()
    client.patch(f"/api/conversations/{first['id']}", json={"workspace_dir": str(project)})
    reset = client.patch(f"/api/conversations/{first['id']}", json={"workspace_dir": ""})
    assert reset.json()["workspace_dir"] == str(folder)
    assert (folder / "notes.txt").read_text() == "Keep this chat's files"


def test_api_identifies_default_folders_without_relabeling_custom_projects(db, tmp_path):
    """Legacy generated folders stay usable without exposing their IDs as projects."""
    root = workspace.DEFAULT_CHAT_WORKSPACE_ROOT
    legacy_name = "chat-" + uuid.uuid5(uuid.NAMESPACE_URL, "legacy").hex
    paths = {
        "empty": ("", True),
        "root": (str(root), True),
        "daily": (str(root / "2026-11-26"), True),
        "legacy": (str(root / "2026-11-26" / legacy_name), True),
        "outside": (str(tmp_path / "project" / "2026-11-26"), False),
        "invalid-date": (str(root / "2026-02-30"), False),
        "custom-child": (str(root / "2026-11-26" / "project"), False),
        "other-chat": (str(root / "2026-11-26" / legacy_name), False),
    }
    for conv_id, (path, _expected) in paths.items():
        db.create_conversation(conv_id, conv_id, path)
    listed = TestClient(app).get("/api/conversations").json()
    assert {row["id"]: row["workspace_is_default"] for row in listed} == {
        conv_id: expected for conv_id, (_path, expected) in paths.items()
    }
    assert db.get_conversation("legacy")["workspace_dir"] == paths["legacy"][0]


def test_older_conversations_keep_default_after_migration(db):
    """Upgrade an actual pre-workspace schema and backfill its search index."""
    for table in ('conversations', 'messages'):
        for operation in ('insert', 'update', 'delete'):
            db.conn.execute(f'DROP TRIGGER {table}_search_{operation}')
    db.conn.execute('DROP TABLE conversation_search')
    db.conn.execute('DROP TABLE message_search')
    db.conn.execute('DELETE FROM schema_migrations WHERE version = 27')
    db.conn.execute("ALTER TABLE conversations DROP COLUMN workspace_dir")
    db.conn.execute("DELETE FROM schema_migrations WHERE version = 13")
    db.conn.execute("INSERT INTO conversations (id, title, created_at, updated_at) VALUES ('old', 'Old chat', 'now', 'now')")
    db.conn.commit()
    db.init_db()
    db.init_db()
    assert db.get_conversation("old")["workspace_dir"] == ""
    assert db.list_conversations()[0]["workspace_dir"] == ""
    assert [row['id'] for row in db.list_conversations(search='Old chat')] == ['old']


def test_history_index_tracks_edits_deletes_and_literal_search(db):
    """Index maintenance follows the same transactions as persisted history."""
    db.create_conversation('indexed', 'Original heading', '/projects/sample')
    message_id = db.add_message('indexed', 'user', 'literal "quotes" OR punctuation 中文测试')
    for query in ('original', 'sample', '"quotes" OR', '中文测试', '中文'):
        assert [row['id'] for row in db.list_conversations(search=query)] == ['indexed']
    assert db.list_conversations(search='heading OR missing') == []
    db.update_conversation('indexed', title='Replacement heading')
    assert db.list_conversations(search='Original') == []
    with db.transaction() as conn:
        conn.execute('UPDATE messages SET content = ? WHERE id = ?', ('edited message', message_id))
    assert db.list_conversations(search='punctuation') == []
    db.close()
    assert [row['id'] for row in db.list_conversations(search='edited')] == ['indexed']
    with pytest.raises(RuntimeError), db.transaction() as conn:
        conn.execute('UPDATE messages SET content = ? WHERE id = ?', ('rolled back', message_id))
        raise RuntimeError('rollback fixture')
    assert db.list_conversations(search='rolled back') == []
    assert db.delete_conversation('indexed') is True
    assert db.list_conversations(search='edited') == []
    # External-content integrity checks also find orphaned index entries.
    db.execute("INSERT INTO message_search(message_search, rank) VALUES ('integrity-check', 1)")
    db.execute("INSERT INTO conversation_search(conversation_search, rank) VALUES ('integrity-check', 1)")
    db.commit()


def test_invalid_folders_are_rejected_without_changing_saved_folder(db, tmp_path):
    client = TestClient(app)
    db.create_conversation("chat", "Chat", str(tmp_path))
    file = tmp_path / "file.txt"
    file.write_text("test")
    for path in ("relative/path", str(tmp_path / "missing"), str(file)):
        assert client.patch("/api/conversations/chat", json={"workspace_dir": path}).status_code == 422
        assert client.post("/api/conversations", json={"workspace_dir": path}).status_code == 422
        assert client.post("/api/conversations/workspace-validation", json={"workspace_dir": path}).status_code == 422
    validation = client.post("/api/conversations/workspace-validation", json={"workspace_dir": str(tmp_path)})
    assert validation.json() == {"workspace_dir": str(tmp_path.resolve())}
    assert len(db.list_conversations()) == 1
    assert db.get_conversation("chat")["workspace_dir"] == str(tmp_path)
    assert client.patch("/api/conversations/chat", json={}).status_code == 422


def test_workspace_files_are_found_by_name_without_generated_linked_or_credential_files(tmp_path, monkeypatch):
    from app.agent import workspace_files

    monkeypatch.setattr(workspace_files, "_cache", None)
    for name in ("readme.md", "docs/api.md", "docs/reading list.txt", "src/app/main.py", "node_modules/readme/index.js",
                 ".git/readme", ".env", "keys/server.pem"):
        path = tmp_path / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text("x")
    client = TestClient(app)

    def found(query=""):
        response = client.post("/api/conversations/workspace-files", json={"workspace_dir": str(tmp_path), "query": query})
        assert response.status_code == 200
        return [item["path"] + ("/" if item["folder"] else "") for item in response.json()["files"]]

    everything = found()
    assert everything[:4] == ["docs/", "keys/", "readme.md", "src/"]  # the nearest come first
    assert not [path for path in everything if "node_modules" in path or ".git" in path or ".env" in path or ".pem" in path]
    assert found("read") == ["readme.md", "docs/reading list.txt"]
    assert found("APP\\ma") == ["src/app/main.py"]
    assert found("nothing") == []
    missing = client.post("/api/conversations/workspace-files", json={"workspace_dir": str(tmp_path / "missing")})
    assert missing.status_code == 422


def test_a_large_folder_stops_at_the_limit_and_says_so(tmp_path, monkeypatch):
    from app.agent import workspace_files

    monkeypatch.setattr(workspace_files, "_cache", None)
    monkeypatch.setattr(workspace_files, "_MAX_ENTRIES", 3)
    for index in range(5):
        (tmp_path / f"{index}.txt").write_text("x")
    result = workspace_files.search_workspace_files(str(tmp_path), "")
    assert (len(result["files"]), result["complete"]) == (3, False)


def test_running_chat_cannot_change_folder(db, tmp_path):
    db.create_conversation("chat", "Chat")
    inbox = SteeringInbox("chat", "session")
    register_steering(inbox)
    try:
        response = TestClient(app).patch("/api/conversations/chat", json={"workspace_dir": str(tmp_path)})
        assert response.status_code == 409
        assert db.get_conversation("chat")["workspace_dir"] == ""
    finally:
        unregister_steering(inbox)


def test_first_message_saves_folder_before_starting_agent(db, tmp_path, monkeypatch):
    from app.agent import runtime

    calls = []

    async def fake_stream(**kwargs):
        calls.append(db.get_conversation(kwargs["conversation_id"]))
        yield {"event": "done", "data": {"conversation_id": kwargs["conversation_id"]}}

    monkeypatch.setattr(runtime, "run_agent_stream", fake_stream)
    client = TestClient(app)
    response = client.post("/api/chat", json={"message": "Build my project", "workspace_dir": str(tmp_path)})
    assert response.status_code == 200
    assert calls[0]["workspace_dir"] == str(tmp_path.resolve())
    assert calls[0]["title"] == "Build my project"
    conv_id = calls[0]["id"]
    response = client.post("/api/chat", json={"message": "Continue", "conversation_id": conv_id})
    assert response.status_code == 200
    assert calls[1]["workspace_dir"] == str(tmp_path.resolve())
    response = client.post("/api/chat", json={"message": "Continue", "conversation_id": conv_id, "workspace_dir": ""})
    assert response.status_code == 409
    assert len(calls) == 2


def test_first_message_without_project_saves_default_before_starting_agent(db, monkeypatch):
    """The first task and later turns receive the same daily working folder."""
    from app.agent import runtime

    calls = []

    async def fake_stream(**kwargs):
        calls.append(db.get_conversation(kwargs["conversation_id"]))
        yield {"event": "done", "data": {"conversation_id": kwargs["conversation_id"]}}

    monkeypatch.setattr(runtime, "run_agent_stream", fake_stream)
    client = TestClient(app)
    response = client.post("/api/chat", json={"message": "Write notes"})
    assert response.status_code == 200
    folder = Path(calls[0]["workspace_dir"])
    assert folder.is_dir()
    assert folder.parent == workspace.DEFAULT_CHAT_WORKSPACE_ROOT
    response = client.post("/api/chat", json={"message": "Continue", "conversation_id": calls[0]["id"]})
    assert response.status_code == 200
    assert calls[1]["workspace_dir"] == str(folder)


def test_concurrent_runtime_turns_keep_commands_files_and_instructions_in_their_folder(db, tmp_path, monkeypatch):
    default = tmp_path / "default"
    default.mkdir()
    monkeypatch.setattr(workspace_instructions, "WORKSPACE_DIR", default)
    projects = []
    for name in ("one", "two"):
        project = tmp_path / name
        project.mkdir()
        (project / "AGENTS.md").write_text(f"Instruction for {name}")
        (project / "notes.txt").write_text(name)
        db.create_conversation(name, name, str(project))
        projects.append(project)

    async def fake_turn(_message, conversation_id, *, system_prompt, **_kwargs):
        await asyncio.sleep(0)
        assert workspace.current_workspace_dir() == tmp_path / conversation_id
        assert exec_tools._effective_workdir("") == str(tmp_path / conversation_id)
        assert exec_tools._effective_workdir("subdir") == str(tmp_path / conversation_id / "subdir")
        assert file_ops._resolve_path("notes.txt").read_text() == conversation_id
        assert str(file_ops._policy_target_path("notes.txt")) == str(tmp_path / conversation_id / "notes.txt")
        prompt = system_prompt()
        assert f"Instruction for {conversation_id}" in prompt
        other = "two" if conversation_id == "one" else "one"
        assert f"Instruction for {other}" not in prompt
        assert str(tmp_path / conversation_id) in prompt
        assert file_ops._resolve_path(str(tmp_path / other)) == tmp_path / other
        yield {"event": "done", "data": {"conversation_id": conversation_id}}

    runtime = AgentRuntime.__new__(AgentRuntime)
    runtime._active_runs = 0
    runtime._retired = False
    runtime.turn_loop = SimpleNamespace(run=fake_turn)
    runtime.settings = SimpleNamespace()
    runtime.skills = []
    runtime.tool_registry = SimpleNamespace(revision=1, get_all_tools=lambda **_kwargs: [])
    runtime.system_prompt = runtime._compose_system_prompt(set())
    runtime._system_prompt_revision = 1
    runtime._workspace_instruction_revision = workspace_instructions.workspace_instruction_fingerprint()

    async def collect(conv_id):
        return [event async for event in runtime.run("Work", conv_id)]

    async def run_both():
        return await asyncio.gather(collect("one"), collect("two"))

    results = asyncio.run(run_both())
    assert len(results) == 2
    assert workspace.selected_workspace_dir() == ""
    assert runtime._active_runs == 0
    assert Path.cwd() != projects[0]


def test_approval_pins_relative_paths_to_original_project(tmp_path, monkeypatch):
    from app.agent import approval_broker

    token = workspace.set_workspace_dir(str(tmp_path))
    try:
        result = file_ops._pending_approval_result(
            SimpleNamespace(reason="Approve", reason_code="confirmation_required", policy_source="test"), tool_name="file_write", action_type="mutate",
            path=str(tmp_path / "notes.txt"), action_description="Write notes",
            payload_args={"path": "notes.txt", "content": "Hello"},
        )
        ticket = approval_broker.get_ticket(json.loads(result)["ticket_id"])
        assert ticket.payload["args"]["path"] == str(tmp_path / "notes.txt")
        assert ticket.payload["args"]["content"] == "Hello"
    finally:
        workspace.reset_workspace_dir(token)


def test_paths_expand_environment_variables_before_resolving_workspace(tmp_path, monkeypatch):
    monkeypatch.setenv("MONAW_TEST_PROJECT", str(tmp_path))
    token = workspace.set_workspace_dir(str(tmp_path / "other"))
    try:
        assert workspace.workspace_path("%MONAW_TEST_PROJECT%/notes.txt") == tmp_path / "notes.txt"
        assert workspace.validate_workspace_dir("%MONAW_TEST_PROJECT%") == str(tmp_path.resolve())
    finally:
        workspace.reset_workspace_dir(token)

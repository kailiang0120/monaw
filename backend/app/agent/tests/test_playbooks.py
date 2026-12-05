import asyncio
import copy
import json
import sqlite3
from types import SimpleNamespace

import pytest

from app.agent.database import Database
from app.agent.playbooks import (PlaybookStore, bind_parameters, get_successful_trace,
                                 compile_trace_with_llm, match_playbook, record_tool_attempt,
                                 match_playbook_semantically, match_playbook_with_ambiguity,
                                 replay_in_turn, replay_playbook, validate_playbook)
from app.agent.migrations.runner import apply_migrations


def fixture_playbook():
    return {"name": "Search", "trigger_intent": "Search for a term", "parameters_schema": {
        "type": "object", "properties": {"term": {"type": "string"}}, "required": ["term"]},
        "steps": [{"tool": "browser_fetch", "args_template": {"url": "https://example.com/?q={{term}}"}}]}


def test_semantic_matching_requires_opt_in_and_validates_model_output(tmp_path):
    db = Database(tmp_path / "semantic.db")
    db.init_db()
    store = PlaybookStore(db)
    book = fixture_playbook()
    book["trigger_intent"] = "search for {{term}}"
    book["steps"][0]["args_template"]["private_note"] = "do-not-send-to-model"
    saved = store.save(book)

    class Model:
        response = ""
        calls = 0
        async def chat(self, messages, **_kwargs):
            self.calls += 1
            assert "do-not-send-to-model" not in messages[0]["content"]
            return self.response
    model = Model()
    assert asyncio.run(match_playbook_semantically("look up green tea", store, model)) is None
    assert model.calls == 0
    saved["parameters_schema"]["x-monaw-semantic-routing"] = True
    saved = store.save(saved, saved["id"], expected_version=saved["version"])
    for result in (
        "not json", {"matches": []}, {"matches": [{"id": "missing", "parameters": {"term": "green tea"}}]},
        {"matches": [{"id": saved["id"], "parameters": {"term": "invented"}}]},
        {"matches": [{"id": saved["id"], "parameters": {"term": "green tea", "other": "tea"}}]},
        {"matches": [{"id": saved["id"], "parameters": {"term": "green tea"}}] * 2},
    ):
        model.response = result if isinstance(result, str) else json.dumps(result)
        assert asyncio.run(match_playbook_semantically("look up green tea", store, model)) is None
    model.response = json.dumps({"matches": [{"id": saved["id"], "parameters": {"term": "green tea"}}]})
    match = asyncio.run(match_playbook_semantically("look up green tea", store, model))
    assert match["id"] == saved["id"] and match["_matched_parameters"] == {"term": "green tea"}

    class ConcurrentChange(Model):
        async def chat(self, messages, **kwargs):
            item = store.get(saved["id"])
            item["parameters_schema"]["x-monaw-semantic-routing"] = False
            store.save(item, item["id"], expected_version=item["version"])
            return model.response
    assert asyncio.run(match_playbook_semantically("look up green tea", store, ConcurrentChange())) is None
    item = store.get(saved["id"])
    item["parameters_schema"]["x-monaw-semantic-routing"] = True
    store.save(item, item["id"], expected_version=item["version"])
    class ConcurrentAddition(Model):
        async def chat(self, *_args, **_kwargs):
            other = fixture_playbook()
            other["parameters_schema"]["x-monaw-semantic-routing"] = True
            added = store.save(other)
            self.added_id = added["id"]
            return model.response
    adding = ConcurrentAddition()
    assert asyncio.run(match_playbook_semantically("look up green tea", store, adding)) is None
    store.delete(adding.added_id)
    class NewExactMatch(Model):
        async def chat(self, *_args, **_kwargs):
            other = fixture_playbook()
            other["trigger_intent"] = "look up {{term}}"
            added = store.save(other)
            self.added_id = added["id"]
            return model.response
    exact = NewExactMatch()
    assert asyncio.run(match_playbook_semantically("look up green tea", store, exact)) is None
    store.delete(exact.added_id)
    class BrokenModel(Model):
        async def chat(self, *_args, **_kwargs):
            raise TimeoutError("provider unavailable")
    item = store.get(saved["id"])
    item["parameters_schema"]["x-monaw-semantic-routing"] = True
    item["parameters_schema"]["properties"]["term"]["maxLength"] = 3
    store.save(item, item["id"], expected_version=item["version"])
    assert asyncio.run(match_playbook_semantically("look up green tea", store, model)) is None
    assert asyncio.run(match_playbook_semantically("look up green tea", store, BrokenModel())) is None
    db.close()


def test_semantic_matching_preserves_ambiguous_exact_templates(tmp_path):
    db = Database(tmp_path / "ambiguity.db")
    db.init_db()
    store = PlaybookStore(db)
    book = fixture_playbook()
    book["trigger_intent"] = "search {{term}}"
    book["parameters_schema"]["x-monaw-semantic-routing"] = True
    store.save(book)
    store.save(book)
    assert match_playbook_with_ambiguity("search tea", store) == (None, True)
    store.save({"name": "Literal", "trigger_intent": "Compare tea and coffee and milk", "steps": [
        {"tool": "browser_fetch", "args_template": {}}]})
    store.save({"name": "Template", "trigger_intent": "Compare {{first}} and {{second}}",
        "parameters_schema": {"type": "object", "properties": {"first": {"type": "string"}, "second": {"type": "string"}}},
        "steps": [{"tool": "browser_fetch", "args_template": {}}]})
    assert match_playbook_with_ambiguity("Compare tea and coffee and milk", store) == (None, True)
    db.close()


def test_semantic_routing_preference_uses_versioned_updates(tmp_path, monkeypatch):
    from fastapi import HTTPException
    from app.api.routes import playbooks as routes
    db = Database(tmp_path / "semantic-api.db")
    db.init_db()
    monkeypatch.setattr(routes, "get_db", lambda: db)
    store = PlaybookStore(db)
    saved = store.save(fixture_playbook())
    payload = routes.SemanticRoutingUpdate(expected_version=saved["version"], enabled=True)
    updated = routes.update_semantic_routing(saved["id"], payload)
    assert updated["parameters_schema"]["x-monaw-semantic-routing"] is True
    with pytest.raises(HTTPException) as conflict:
        routes.update_semantic_routing(saved["id"], payload)
    assert conflict.value.status_code == 409
    bad = fixture_playbook()
    bad["parameters_schema"]["x-monaw-semantic-routing"] = "true"
    with pytest.raises(ValueError, match="semantic routing must be a boolean"):
        validate_playbook(bad)
    db.close()


def test_playbook_migration_and_store_roundtrip(tmp_path):
    db = Database(tmp_path / "agent.db")
    db.init_db()
    store = PlaybookStore(db)
    saved = store.save(fixture_playbook())
    assert saved["steps"][0]["tool"] == "browser_fetch"
    assert store.list()[0]["name"] == "Search"
    assert store.delete(saved["id"])
    db.close()


def test_parameters_are_typed_and_unknown_keys_rejected():
    book = validate_playbook(fixture_playbook())
    assert bind_parameters(book["steps"][0]["args_template"], {"term": "tea"}, book["parameters_schema"])["url"].endswith("q=tea")
    with pytest.raises(ValueError):
        bind_parameters({}, {"unexpected": 1}, book["parameters_schema"])


def test_explicit_date_source_is_resolved_at_replay_and_can_be_overridden(tmp_path, monkeypatch):
    from datetime import datetime, timezone
    class FrozenDatetime(datetime):
        @classmethod
        def now(cls, tz=None):
            return cls(2026, 11, 29, 23, 59, tzinfo=timezone.utc)
    monkeypatch.setattr("app.agent.playbooks.datetime", FrozenDatetime)
    book = {"name": "Daily report", "trigger_intent": "prepare daily report",
            "trigger_examples": ["create the daily report", "create report {{report_date}}"],
            "parameters_schema": {"type": "object", "properties": {
                "report_date": {"type": "string", "format": "date", "x-monaw-source": "utc_date"}},
                "required": ["report_date"]},
            "steps": [{"tool": "browser_fetch", "args_template": {"date": "{{report_date}}"}},
                      {"tool": "browser_fetch", "args_template": {"date": "{{report_date}}"}}]}
    db = Database(tmp_path / "dates.db")
    db.init_db()
    store = PlaybookStore(db)
    store.save(book)
    assert match_playbook("create the daily report", store) is not None
    assert match_playbook("create report 2026-01-02", store)["_matched_parameters"] == {"report_date": "2026-01-02"}
    assert match_playbook("create report tomorrow", store) is None
    observed = []
    async def invoke(_name, arguments):
        observed.append(arguments["date"])
        return {"status": "ok"}
    assert asyncio.run(replay_playbook(book, {}, invoke))["status"] == "ok"
    assert asyncio.run(replay_playbook(book, {"report_date": "2026-01-02"}, invoke))["status"] == "ok"
    assert observed == ["2026-11-29", "2026-11-29", "2026-01-02", "2026-01-02"]
    assert store.list()[0]["parameters_schema"]["properties"]["report_date"]["x-monaw-source"] == "utc_date"
    db.close()


def test_automatic_date_sources_must_be_explicit_valid_string_sources():
    book = fixture_playbook()
    for source in ("unknown", [], {"name": "utc_date"}):
        book["parameters_schema"]["properties"]["term"]["x-monaw-source"] = source
        with pytest.raises(ValueError, match="automatic parameter sources"):
            validate_playbook(book)
    book["parameters_schema"]["properties"]["term"] = {"type": "integer", "x-monaw-source": "utc_date"}
    with pytest.raises(ValueError, match="automatic parameter sources"):
        validate_playbook(book)


def test_local_and_utc_dates_share_one_instant_per_replay(monkeypatch):
    from datetime import datetime, timezone
    class FrozenDatetime(datetime):
        calls = 0
        @classmethod
        def now(cls, tz=None):
            cls.calls += 1
            return cls(2026, 11, 29, 23, 59, tzinfo=timezone.utc)
    monkeypatch.setattr("app.agent.playbooks.datetime", FrozenDatetime)
    book = {"name": "Dates", "trigger_intent": "show dates", "parameters_schema": {
        "type": "object", "properties": {
            "local": {"type": "string", "x-monaw-source": "local_date"},
            "utc": {"type": "string", "x-monaw-source": "utc_date"}}, "required": ["local", "utc"]},
        "steps": [{"tool": "datetime", "args_template": {"local": "{{local}}", "utc": "{{utc}}"}}]}
    seen = []
    async def invoke(_tool, args):
        seen.append(args)
        return {"status": "ok"}
    assert asyncio.run(replay_playbook(book, {}, invoke))["status"] == "ok"
    assert FrozenDatetime.calls == 1
    expected_local = datetime(2026, 11, 29, 23, 59, tzinfo=timezone.utc).astimezone().date().isoformat()
    assert seen == [{"local": expected_local, "utc": "2026-11-29"}]


def test_unavailable_clock_stops_before_any_replay_action(monkeypatch):
    class BrokenClock:
        @classmethod
        def now(cls, _tz=None):
            raise OSError("clock unavailable")
    monkeypatch.setattr("app.agent.playbooks.datetime", BrokenClock)
    book = {"name": "Today", "trigger_intent": "report", "parameters_schema": {
        "type": "object", "properties": {"date": {"type": "string", "x-monaw-source": "utc_date"}}},
        "steps": [{"tool": "datetime", "args_template": {"date": "{{date}}"}}]}
    async def invoke(_tool, _args):
        pytest.fail("no action should run when the clock is unavailable")
    result = asyncio.run(replay_playbook(book, {}, invoke))
    assert result["status"] == "error" and result["no_actions_run"] is True


def test_parameter_schema_constraints_and_malformed_schemas_are_enforced():
    schema = {"type": "object", "properties": {
        "count": {"type": "integer", "minimum": 1, "maximum": 5},
        "choice": {"type": "string", "enum": ["alpha", "beta"]},
        "code": {"type": "string", "pattern": "^[A-Z]{2}$"},
    }, "required": ["count", "choice", "code"], "additionalProperties": False}
    assert bind_parameters("{{count}}", {"count": 3, "choice": "alpha", "code": "AB"}, schema) == 3
    for bad in (
        {"count": 0, "choice": "alpha", "code": "AB"},
        {"count": 3, "choice": "gamma", "code": "AB"},
        {"count": 3, "choice": "alpha", "code": "ab"},
        {"count": 3, "choice": "alpha", "code": "AB", "extra": "x"},
    ):
        with pytest.raises(ValueError):
            bind_parameters("x", bad, schema)
    with pytest.raises(ValueError, match="finite"):
        bind_parameters("{{number}}", {"number": float("nan")}, {
            "type": "object", "properties": {"number": {"type": "number"}}, "required": ["number"]})
    bad_schema = fixture_playbook()
    bad_schema["parameters_schema"]["properties"]["term"] = {"type": "not-a-json-type"}
    with pytest.raises(ValueError, match="invalid parameters_schema"):
        validate_playbook(bad_schema)


def test_stale_runtime_ids_and_opaque_tools_rejected():
    value = fixture_playbook()
    value["steps"][0]["args_template"] = {"tab_id": 34}
    with pytest.raises(ValueError):
        validate_playbook(value)
    value = fixture_playbook()
    value["steps"][0]["args_template"] = {"uid": "old-node"}
    with pytest.raises(ValueError):
        validate_playbook(value)
    value = fixture_playbook()
    value["steps"][0]["tool"] = "mcp_server_action"
    assert validate_playbook(value)["steps"][0]["tool"] == "mcp_server_action"


def test_replay_stops_at_first_failed_step_without_retry():
    book = fixture_playbook()
    book["steps"].append({"tool": "datetime", "args_template": {}})
    invoked = []
    async def invoke(tool, args):
        invoked.append(tool)
        return {"status": "error", "uncertain": True, "error": "external effect uncertain"}
    result = asyncio.run(replay_playbook(book, {"term": "tea"}, invoke))
    assert result["status"] == "needs_review"
    assert invoked == ["browser_fetch"]


def test_replay_checks_all_parameter_bindings_before_any_action():
    book = {"name": "Two steps", "trigger_intent": "run two steps", "parameters_schema": {
        "type": "object", "properties": {"later": {"type": "string"}}}, "steps": [
            {"tool": "datetime", "args_template": {}},
            {"tool": "browser_fetch", "args_template": {"query": "{{later}}"}},
        ]}
    class Runner:
        lifecycle = SimpleNamespace(review_requested=False)
        async def replay_playbook_steps(self, _calls):
            pytest.fail("input must not be dispatched with an unbound later step")
    result = asyncio.run(replay_in_turn(book, {}, Runner()))
    assert result["status"] == "error" and result["no_actions_run"] is True
    assert result["results"] == []
    async def invoke(_tool, _args):
        pytest.fail("input must not be dispatched with an unbound later step")
    simple = asyncio.run(replay_playbook(book, {}, invoke))
    assert simple["status"] == "error" and simple["no_actions_run"] is True


def test_trace_blocks_compilation_after_unsupported_or_sensitive_steps():
    record_tool_attempt("run-a", "find the weather", "computer_functions_act", {"actions": []}, "{}", "ok")
    trace = get_successful_trace("run-a")
    assert trace["compile_blocker"]
    assert trace["steps"] == []

    record_tool_attempt("run-b", "read status", "browser_fetch", {"password": "never retain"}, "{}", "ok")
    trace = get_successful_trace("run-b")
    assert "Sensitive" in trace["compile_blocker"]
    assert "never retain" not in json.dumps(trace)

    record_tool_attempt("run-c", "open endpoint", "browser_fetch", {"url": "https://example.test/path?access_token=secret-value"}, "{}", "ok")
    trace = get_successful_trace("run-c")
    assert trace["compile_blocker"]
    assert "secret-value" not in json.dumps(trace)


def test_trace_discards_browser_exploration_proven_not_to_have_dispatched():
    failure = {"is_error": True, "structured_content": {"action_preflight_failure": {
        "reason_code": "locator_not_found", "action_executed": False}}}
    record_tool_attempt("safe-exploration", "read clock", "mcp__chrome-devtools__click", {}, json.dumps(failure), "error")
    record_tool_attempt("safe-exploration", "read clock", "datetime", {}, '{"status":"ok"}', "ok")
    trace = get_successful_trace("safe-exploration")
    assert trace["compile_blocker"] == ""
    assert [step["tool"] for step in trace["steps"]] == ["datetime"]


def test_desktop_trace_records_semantic_identity_without_runtime_ids():
    result = {"status": "ok", "window": {"process_name": "notepad.exe", "title": "Notes", "hwnd": 912},
              "results": [{"input_completed": True, "target": {"automation_id": "editor", "name": "Notes",
                           "control_type": "Edit", "runtime_id": [1, 2], "is_password": False}}]}
    record_tool_attempt("desktop-trace", "write notes", "computer_functions_get_window_state", {}, "{}", "ok")
    record_tool_attempt("desktop-trace", "write notes", "computer_functions_act",
                        {"state_id": "old", "actions": [{"type": "set_value", "element_index": 7, "value": "hello"}]},
                        json.dumps(result), "ok")
    trace = get_successful_trace("desktop-trace")
    assert not trace["compile_blocker"]
    args = trace["steps"][0]["args_template"]
    assert args == {"desktop_target": {"process_name": "notepad.exe", "title": "Notes"},
                    "element_locator": {"automation_id": "editor", "control_type": "Edit"},
                    "action": {"type": "set_value", "value": "hello"}}
    validate_playbook({"name": "Notes", "trigger_intent": "write notes", "steps": trace["steps"]})


def test_desktop_trace_splits_only_complete_supported_batches():
    actions = [{"type": "set_value", "element_index": 1, "value": "first"},
               {"type": "invoke", "element_index": 2}]
    result = {"status": "ok", "window": {"process_name": "app.exe", "title": "Example"}, "results": [
        {"action_index": 0, "action_type": "set_value", "input_completed": True,
         "target": {"automation_id": "field", "control_type": "Edit", "is_password": False}},
        {"action_index": 1, "action_type": "invoke", "input_completed": True,
         "target": {"automation_id": "save", "control_type": "Button", "is_password": False}},
    ]}
    record_tool_attempt("desktop-batch-complete", "save", "computer_functions_act", {"actions": actions}, json.dumps(result), "ok")
    trace = get_successful_trace("desktop-batch-complete")
    assert not trace["compile_blocker"]
    assert [step["args_template"]["element_locator"]["automation_id"] for step in trace["steps"]] == ["field", "save"]
    assert [step["args_template"]["action"]["type"] for step in trace["steps"]] == ["set_value", "invoke"]
    validate_playbook({"name": "Save", "trigger_intent": "save", "steps": trace["steps"]})

    partial = {**result, "status": "error", "results": result["results"][:1]}
    record_tool_attempt("desktop-batch-partial", "save", "computer_functions_act", {"actions": actions}, json.dumps(partial), "error")
    trace = get_successful_trace("desktop-batch-partial")
    assert trace["compile_blocker"] and not trace["steps"]
    malformed = {**result, "results": [result["results"][0], {**result["results"][1], "input_completed": False}]}
    record_tool_attempt("desktop-batch-malformed", "save", "computer_functions_act", {"actions": actions}, json.dumps(malformed), "ok")
    trace = get_successful_trace("desktop-batch-malformed")
    assert trace["compile_blocker"] and not trace["steps"]
    inconsistent = {**result, "results": [result["results"][0], {**result["results"][1], "status": "error"}]}
    record_tool_attempt("desktop-batch-inconsistent", "save", "computer_functions_act", {"actions": actions}, json.dumps(inconsistent), "ok")
    trace = get_successful_trace("desktop-batch-inconsistent")
    assert trace["compile_blocker"] and not trace["steps"]
    unknown_target = {**result, "results": [result["results"][0], {**result["results"][1],
        "target": {"automation_id": "save", "control_type": "Button"}}]}
    record_tool_attempt("desktop-batch-unknown", "save", "computer_functions_act", {"actions": actions}, json.dumps(unknown_target), "ok")
    trace = get_successful_trace("desktop-batch-unknown")
    assert trace["compile_blocker"] and not trace["steps"]
    unsupported_actions = [actions[0], {"type": "click", "x": 1, "y": 1}]
    record_tool_attempt("desktop-batch-unsupported", "save", "computer_functions_act", {"actions": unsupported_actions}, json.dumps(result), "ok")
    trace = get_successful_trace("desktop-batch-unsupported")
    assert trace["compile_blocker"] and not trace["steps"]


def test_desktop_replay_resolves_new_state_and_stops_for_ambiguous_controls():
    book = {"name": "Notes", "trigger_intent": "write notes", "steps": [{"tool": "computer_functions_act",
            "args_template": {"desktop_target": {"process_name": "notepad.exe", "title": "Notes"},
                              "element_locator": {"automation_id": "editor", "control_type": "Edit"},
                              "action": {"type": "set_value", "value": "hello"}}}]}
    class Runner:
        lifecycle = SimpleNamespace(review_requested=False)
        def __init__(self, duplicate=False):
            self.calls, self.duplicate = [], duplicate
        async def replay_playbook_steps(self, calls):
            call = calls[0]
            self.calls.append(call)
            if call["name"] == "computer_functions_get_window_state":
                element = {"index": 14, "automation_id": "editor", "control_type": "Edit", "is_password": False}
                payload = {"status": "ok", "state_id": "fresh", "window": {"process_name": "notepad.exe", "title": "Notes", "hwnd": 123},
                           "uia": {"status": "ok", "limit": 200, "elements": [element] * (2 if self.duplicate else 1)}}
            else:
                payload = {"status": "ok", "completed_actions": 1}
            return [{"status": "complete", "output": json.dumps(payload)}]
    runner = Runner()
    assert asyncio.run(replay_in_turn(book, {}, runner))["status"] == "ok"
    assert runner.calls[1]["arguments"]["state_id"] == "fresh"
    assert runner.calls[1]["arguments"]["actions"][0]["element_index"] == 14
    ambiguous = Runner(duplicate=True)
    assert asyncio.run(replay_in_turn(book, {}, ambiguous))["status"] == "error"
    assert len(ambiguous.calls) == 1


def test_desktop_repair_rechecks_fresh_state_and_persists_only_locator(tmp_path, monkeypatch):
    from app.agent import database
    db = Database(tmp_path / "desktop-heal.db")
    db.init_db()
    monkeypatch.setattr(database, "get_db", lambda: db)
    original = {"name": "Notes", "trigger_intent": "write notes", "steps": [{"tool": "computer_functions_act",
                "args_template": {"desktop_target": {"process_name": "notepad.exe", "title": "Notes"},
                                  "element_locator": {"automation_id": "old", "control_type": "Edit"},
                                  "action": {"type": "set_value", "value": "hello"}}}]}
    book = PlaybookStore(db).save(original)
    class Model:
        async def chat(self, **kwargs):
            assert "private field value" not in json.dumps(kwargs)
            return json.dumps({"locator": {"automation_id": "new", "control_type": "Edit"}})
    class Runner:
        lifecycle = SimpleNamespace(review_requested=False)
        llm_client = Model()
        def __init__(self):
            self.calls = []
        async def replay_playbook_steps(self, calls):
            call = calls[0]
            self.calls.append(call)
            if call["name"] == "computer_functions_get_window_state":
                payload = {"status": "ok", "state_id": "fresh", "window": {"process_name": "notepad.exe", "title": "Notes", "hwnd": 123},
                           "uia": {"status": "ok", "limit": 200, "elements": [
                               {"index": 9, "automation_id": "new", "control_type": "Edit", "is_password": False, "value": "private field value"}]}}
            else:
                payload = {"status": "ok", "completed_actions": 1}
            return [{"status": "complete", "output": json.dumps(payload)}]
    runner = Runner()
    result = asyncio.run(replay_in_turn(book, {}, runner))
    assert result["status"] == "ok" and result["healed_steps"] == [{"step": 0, "version": 2}]
    assert [call["name"] for call in runner.calls] == ["computer_functions_get_window_state", "computer_functions_get_window_state", "computer_functions_act"]
    updated = PlaybookStore(db).get(book["id"])
    assert updated["steps"][0]["args_template"]["element_locator"]["automation_id"] == "new"
    assert updated["steps"][0]["args_template"]["action"] == {"type": "set_value", "value": "hello"}
    db.close()


def test_browser_trace_stores_semantic_locator_without_old_uids_and_accepts_snake_case_wrapper():
    result = {"structured_content": {
        "page_origin": "https://example.test",
        "target_locators": [{"uid": "old-uid", "role": "button", "name": "Export",
                             "origin": "https://example.test", "css_selector": "button[data-testid='export']", "sensitive": False}],
    }}
    record_tool_attempt("run-browser", "export report", "mcp__chrome-devtools__click",
                        {"pageId": 7, "uid": "old-uid", "includeSnapshot": False}, json.dumps(result), "ok")
    trace = get_successful_trace("run-browser")
    assert trace["compile_blocker"] == ""
    args = trace["steps"][0]["args_template"]
    assert "pageId" not in args and "uid" not in args
    assert args["pageOrigin"] == "https://example.test"
    assert args["locator"]["cssSelector"] == "button[data-testid='export']"
    assert trace["steps"][0]["locators"]["secondary"] == {"role": "button", "name": "Export", "origin": "https://example.test"}


def test_browser_replay_uses_secondary_locator_only_after_safe_preflight_failure():
    origin = "https://example.test"
    book = {"name": "Export", "trigger_intent": "export", "steps": [
        {"tool": "mcp__chrome-devtools__new_page", "args_template": {"url": origin}},
        {"tool": "mcp__chrome-devtools__click", "args_template": {"pageOrigin": origin,
            "locator": {"origin": origin, "cssSelector": "#old"}},
         "locators": {"secondary": {"origin": origin, "role": "button", "name": "Export"}}}]}
    class Runner:
        lifecycle = SimpleNamespace(review_requested=False)
        def __init__(self):
            self.calls = []
        async def replay_playbook_steps(self, calls):
            call = calls[0]
            self.calls.append(call)
            if call["name"].endswith("new_page"):
                payload = {"structured_content": {"page_id": 42}}
            elif call["arguments"]["locator"].get("cssSelector"):
                payload = {"is_error": True, "structured_content": {"action_preflight_failure": {
                    "reason_code": "locator_not_found", "action_executed": False}}}
            else:
                payload = {"structured_content": {"action_outcome": {"status": "verified", "action_executed": True}}}
            return [{"status": "complete", "output": json.dumps(payload)}]
    runner = Runner()
    assert asyncio.run(replay_in_turn(book, {}, runner))["status"] == "ok"
    assert len(runner.calls) == 3
    assert runner.calls[-1]["arguments"]["locator"]["name"] == "Export"


@pytest.mark.parametrize("sensitive", [True, None])
def test_browser_trace_does_not_retain_values_for_sensitive_or_unknown_controls(sensitive):
    result = {"structured_content": {"page_origin": "https://example.test", "target_locators": [{
        "origin": "https://example.test", "css_selector": "input", "name": "", "sensitive": sensitive}]}}
    run_id = f"browser-sensitive-{sensitive}"
    record_tool_attempt(run_id, "fill form", "mcp__chrome-devtools__fill",
                        {"uid": "old", "value": "private value"}, json.dumps(result), "ok")
    trace = get_successful_trace(run_id)
    assert trace["compile_blocker"] and trace["steps"] == []
    assert "private value" not in json.dumps(trace)


def test_mcp_error_and_uncertain_action_outcome_stop_replay_and_block_compilation():
    from app.agent.playbooks import _tool_output_problem
    mcp_error = json.dumps({"status": "ok", "is_error": True, "structured_content": {}})
    assert _tool_output_problem("mcp__chrome-devtools__click", mcp_error)[0]
    uncertain = json.dumps({"status": "ok", "structured_content": {"action_outcome": {
        "status": "uncertain", "action_executed": True,
    }}})
    assert _tool_output_problem("mcp__chrome-devtools__click", uncertain) == ("uncertain", True)
    record_tool_attempt("run-uncertain", "click export", "mcp__chrome-devtools__click", {}, uncertain, "ok")
    assert get_successful_trace("run-uncertain")["compile_blocker"]


def test_exact_intent_router_refuses_ambiguous_matches(tmp_path):
    db = Database(tmp_path / "router.db")
    db.init_db()
    store = PlaybookStore(db)
    store.save(fixture_playbook())
    store.save(fixture_playbook())
    assert match_playbook(" Search for a term ", store) is None
    db.close()


def test_template_intent_router_binds_only_unique_string_parameters(tmp_path):
    db = Database(tmp_path / "template-router.db")
    db.init_db()
    store = PlaybookStore(db)
    book = fixture_playbook()
    book["trigger_intent"] = "Search for {{term}}"
    store.save(book)
    matched = match_playbook(" search   for McLaren green tea ", store)
    assert matched["_matched_parameters"] == {"term": "McLaren green tea"}
    store.save(book)
    assert match_playbook("search for green tea", store) is None
    db.close()


def test_trigger_examples_route_only_unambiguous_valid_parameters(tmp_path):
    db = Database(tmp_path / "examples.db")
    db.init_db()
    store = PlaybookStore(db)
    book = fixture_playbook()
    book["trigger_intent"] = "Search for {{term}}"
    book["trigger_examples"] = ["Find {{term}}", "Search for {{term}}"]
    book["parameters_schema"]["properties"]["term"]["maxLength"] = 12
    saved = store.save(book)
    assert store.get(saved["id"])["trigger_examples"] == book["trigger_examples"]
    assert store.list()[0]["trigger_examples"] == book["trigger_examples"]
    assert match_playbook("FIND green tea", store)["_matched_parameters"] == {"term": "green tea"}
    assert match_playbook("Search for tea", store)["_matched_parameters"] == {"term": "tea"}
    assert match_playbook("Find an excessively long search term", store) is None
    other = fixture_playbook()
    other["trigger_examples"] = ["Find {{term}}"]
    store.save(other)
    assert match_playbook("Find tea", store) is None
    db.close()


def test_trigger_examples_reject_unbounded_or_invalid_patterns():
    book = fixture_playbook()
    for example in ("{{term}}", "Find {{term}} and {{term}}", "Find {{other}}", "Find tea"):
        book["trigger_examples"] = [example]
        with pytest.raises(ValueError, match="trigger example"):
            validate_playbook(book)


def test_trigger_examples_api_updates_only_expected_version(tmp_path, monkeypatch):
    from fastapi import HTTPException
    from app.api.routes import playbooks as routes
    db = Database(tmp_path / "trigger-api.db")
    db.init_db()
    monkeypatch.setattr(routes, "get_db", lambda: db)
    saved = PlaybookStore(db).save(fixture_playbook())
    payload = routes.TriggerExamplesUpdate(expected_version=saved["version"], trigger_examples=["Find {{term}}"])
    updated = routes.update_trigger_examples(saved["id"], payload)
    assert updated["trigger_examples"] == ["Find {{term}}"]
    assert updated["steps"] == saved["steps"]
    assert updated["version"] == saved["version"] + 1
    with pytest.raises(HTTPException) as conflict:
        routes.update_trigger_examples(saved["id"], payload)
    assert conflict.value.status_code == 409
    with pytest.raises(HTTPException) as invalid:
        routes.update_trigger_examples(saved["id"], routes.TriggerExamplesUpdate(
            expected_version=updated["version"], trigger_examples=["{{term}}"] ))
    assert invalid.value.status_code == 422
    assert PlaybookStore(db).get(saved["id"])["trigger_examples"] == ["Find {{term}}"]
    db.close()


def test_date_default_api_preserves_playbook_and_rejects_stale_updates(tmp_path, monkeypatch):
    from fastapi import HTTPException
    from app.api.routes import playbooks as routes
    db = Database(tmp_path / "date-api.db")
    db.init_db()
    monkeypatch.setattr(routes, "get_db", lambda: db)
    saved = PlaybookStore(db).save(fixture_playbook())
    payload = routes.ParameterSourcesUpdate(expected_version=saved["version"], sources={"term": "local_date"})
    updated = routes.update_parameter_sources(saved["id"], payload)
    assert updated["parameters_schema"]["properties"]["term"]["x-monaw-source"] == "local_date"
    assert updated["steps"] == saved["steps"]
    with pytest.raises(HTTPException) as conflict:
        routes.update_parameter_sources(saved["id"], payload)
    assert conflict.value.status_code == 409
    with pytest.raises(HTTPException) as invalid:
        routes.update_parameter_sources(saved["id"], routes.ParameterSourcesUpdate(
            expected_version=updated["version"], sources={"other": "utc_date"}))
    assert invalid.value.status_code == 422
    cleared = routes.update_parameter_sources(saved["id"], routes.ParameterSourcesUpdate(
        expected_version=updated["version"], sources={"term": None}))
    assert "x-monaw-source" not in cleared["parameters_schema"]["properties"]["term"]
    restricted_book = fixture_playbook()
    restricted_book["parameters_schema"]["properties"]["term"]["maxLength"] = 3
    restricted = PlaybookStore(db).save(restricted_book)
    with pytest.raises(HTTPException) as incompatible:
        routes.update_parameter_sources(restricted["id"], routes.ParameterSourcesUpdate(
            expected_version=restricted["version"], sources={"term": "utc_date"}))
    assert incompatible.value.status_code == 422
    assert "does not satisfy" in incompatible.value.detail
    class BrokenClock:
        @classmethod
        def now(cls, _tz=None):
            raise OSError("clock unavailable")
    monkeypatch.setattr("app.agent.playbooks.datetime", BrokenClock)
    with pytest.raises(HTTPException) as unavailable:
        routes.update_parameter_sources(saved["id"], routes.ParameterSourcesUpdate(
            expected_version=cleared["version"], sources={"term": "utc_date"}))
    assert unavailable.value.status_code == 503
    db.close()


def test_playbook_settings_http_routes_require_agent_scope(tmp_path, monkeypatch):
    import os
    from fastapi.testclient import TestClient
    from app.api.routes import playbooks as routes
    from app.main import app
    from app.security.control_plane import mint_control_token
    db = Database(tmp_path / "http-playbooks.db")
    db.init_db()
    monkeypatch.setattr(routes, "get_db", lambda: db)
    saved = PlaybookStore(db).save(fixture_playbook())
    client = TestClient(app)
    base = f"/api/playbooks/{saved['id']}"
    body = {"expected_version": saved["version"], "sources": {"term": "utc_date"}}
    assert client.patch(f"{base}/parameter-sources", json=body, headers={"Authorization": ""}).status_code == 401
    semantic_body = {"expected_version": saved["version"], "enabled": True}
    assert client.patch(f"{base}/semantic-routing", json=semantic_body, headers={"Authorization": ""}).status_code == 401
    restricted = mint_control_token(os.environ["MONAW_CONTROL_SECRET"], scopes=["settings:read"],
                                    session_id="read-only", profile_id="playbook-profile")
    assert client.patch(f"{base}/parameter-sources", json=body, headers={"Authorization": f"Bearer {restricted}"}).status_code == 403
    assert client.patch(f"{base}/semantic-routing", json=semantic_body, headers={"Authorization": f"Bearer {restricted}"}).status_code == 403
    token = mint_control_token(os.environ["MONAW_CONTROL_SECRET"], scopes=["agent:run"],
                               session_id="playbook-settings", profile_id="playbook-profile")
    headers = {"Authorization": f"Bearer {token}"}
    changed = client.patch(f"{base}/parameter-sources", json=body, headers=headers)
    assert changed.status_code == 200, changed.text
    examples = client.patch(f"{base}/trigger-examples", headers=headers, json={
        "expected_version": changed.json()["version"], "trigger_examples": ["prepare today's report"]})
    assert examples.status_code == 200, examples.text
    assert examples.json()["parameters_schema"]["properties"]["term"]["x-monaw-source"] == "utc_date"
    assert examples.json()["trigger_examples"] == ["prepare today's report"]
    client.close()
    db.close()


def test_trigger_router_rejects_ambiguous_boundaries_and_interpretations(tmp_path):
    db = Database(tmp_path / "ambiguity.db")
    db.init_db()
    store = PlaybookStore(db)
    book = {"name": "Compare", "trigger_intent": "Compare {{first}} and {{second}}",
            "trigger_examples": ["Compare {{second}} and {{first}}"],
            "parameters_schema": {"type": "object", "properties": {
                "first": {"type": "string"}, "second": {"type": "string"}}, "required": ["first", "second"]},
            "steps": [{"tool": "datetime", "args_template": {}}]}
    store.save(book)
    assert match_playbook("Compare tea and coffee", store) is None
    assert match_playbook("Compare tea and coffee and milk", store) is None
    book["trigger_examples"] = ["Compare {{first}}{{second}}"]
    with pytest.raises(ValueError, match="trigger example"):
        validate_playbook(book)
    db.close()


def test_replay_binds_click_to_fresh_new_page_identity_in_memory():
    book = {"name": "Export", "trigger_intent": "export", "parameters_schema": {"type": "object", "properties": {}},
            "steps": [
                {"tool": "mcp__chrome-devtools__new_page", "args_template": {"url": "https://example.test", "phantom": True}},
                {"tool": "mcp__chrome-devtools__click", "args_template": {"pageOrigin": "https://example.test", "locator": {"origin": "https://example.test", "role": "button", "name": "Export"}}},
            ]}
    calls = []
    class Runner:
        lifecycle = SimpleNamespace(review_requested=False)
        async def replay_playbook_steps(self, steps):
            call = steps[0]
            calls.append(call)
            output = json.dumps({"structured_content": {"page_id": 418}}) if call["name"].endswith("new_page") else "{}"
            return [{"status": "complete", "output": output}]
    result = asyncio.run(replay_in_turn(book, {}, Runner()))
    assert result["status"] == "ok"
    assert "pageId" not in calls[0]["arguments"]
    assert calls[1]["arguments"]["pageId"] == 418
    assert calls[1]["arguments"]["pageOrigin"] == "https://example.test"


def test_replay_stops_on_mcp_is_error_even_when_wrapper_status_is_ok():
    book = {"name": "Export", "trigger_intent": "export", "parameters_schema": {"type": "object", "properties": {}},
            "steps": [
                {"tool": "mcp__chrome-devtools__new_page", "args_template": {"url": "https://example.test", "phantom": True}},
                {"tool": "mcp__chrome-devtools__click", "args_template": {"pageOrigin": "https://example.test", "locator": {"origin": "https://example.test", "role": "button", "name": "Export"}}},
                {"tool": "datetime", "args_template": {}},
            ]}
    calls = []
    class Runner:
        lifecycle = SimpleNamespace(review_requested=False)
        async def replay_playbook_steps(self, steps):
            call = steps[0]
            calls.append(call)
            if call["name"].endswith("new_page"):
                output = json.dumps({"structured_content": {"page_id": 11}})
            else:
                output = json.dumps({"status": "ok", "is_error": True})
            return [{"status": "complete", "output": output}]
    result = asyncio.run(replay_in_turn(book, {}, Runner()))
    assert result["status"] == "error"
    assert result["failed_step"] == 1
    assert len(calls) == 2


def test_element_exists_assertion_uses_fresh_gated_resolver_binding():
    book = {"name": "Export", "trigger_intent": "export", "parameters_schema": {"type": "object", "properties": {}},
            "steps": [
                {"tool": "mcp__chrome-devtools__new_page", "args_template": {"url": "https://example.test", "phantom": True}},
                {"tool": "mcp__chrome-devtools__click", "args_template": {"pageOrigin": "https://example.test", "locator": {"origin": "https://example.test", "role": "button", "name": "Export"}},
                 "assertions": [{"type": "element_exists", "locator": {"origin": "https://example.test", "role": "status", "name": "Export complete"}}]},
            ]}
    calls = []
    class Runner:
        lifecycle = SimpleNamespace(review_requested=False)
        async def replay_playbook_steps(self, steps):
            call = steps[0]
            calls.append(call)
            if call["name"].endswith("new_page"):
                output = json.dumps({"structured_content": {"page_id": 5}})
            elif call["name"].endswith("resolve_locator"):
                output = json.dumps({"structured_content": {"resolved_locator": {"origin": "https://example.test", "uid": "fresh"}}})
            else:
                output = "{}"
            return [{"status": "complete", "output": output}]
    result = asyncio.run(replay_in_turn(book, {}, Runner()))
    assert result["status"] == "ok"
    assert calls[-1]["name"].endswith("resolve_locator")
    assert calls[-1]["arguments"] == {"pageId": 5, "role": "status", "name": "Export complete"}


def test_assertion_uses_author_supplied_fallback_without_repeating_action(monkeypatch):
    from app.agent.database import get_db
    db = get_db()
    store = PlaybookStore(db)
    monkeypatch.setattr("app.agent.database.get_db", lambda: db)
    origin = "https://example.test"
    primary = {"origin": origin, "cssSelector": ".old-success"}
    secondary = {"origin": origin, "role": "status", "name": "Export complete"}
    book = store.save({"name": "Export", "trigger_intent": "export",
        "parameters_schema": {"type": "object", "properties": {}}, "steps": [
            {"tool": "mcp__chrome-devtools__new_page", "args_template": {"url": origin, "phantom": True}},
            {"tool": "mcp__chrome-devtools__click", "args_template": {"pageOrigin": origin,
                "locator": {"origin": origin, "role": "button", "name": "Export"}},
             "assertions": [{"type": "element_exists", "locator": primary, "secondary_locator": secondary}]},
        ]})
    class Runner:
        lifecycle = SimpleNamespace(review_requested=False)
        def __init__(self, failure="cssSelector did not match an element in the current page.", resolved_origin=origin):
            self.calls = []
            self.failure = failure
            self.resolved_origin = resolved_origin
        async def replay_playbook_steps(self, steps):
            call = steps[0]
            self.calls.append(call)
            if call["name"].endswith("new_page"):
                output = {"structured_content": {"page_id": 5}}
            elif call["name"].endswith("resolve_locator") and "cssSelector" in call["arguments"]:
                output = {"is_error": True, "content": [{"type": "text", "text": self.failure}]}
            elif call["name"].endswith("resolve_locator"):
                output = {"structured_content": {"resolved_locator": {"origin": self.resolved_origin, "uid": "fresh"}}}
            else:
                output = {}
            return [{"status": "complete", "output": json.dumps(output)}]
    try:
        runner = Runner()
        result = asyncio.run(replay_in_turn(book, {}, runner))
        assert result["status"] == "ok"
        assert [c["name"].rsplit("__", 1)[-1] for c in runner.calls] == [
            "new_page", "click", "resolve_locator", "resolve_locator"]
        assert book["steps"][1]["assertions"][0]["locator"] == primary
        saved = store.get(book["id"])
        assert saved["version"] == book["version"] + 1
        assert saved["steps"][1]["assertions"][0]["locator"] == secondary
        assert result["healed_steps"] == [{"step": 1, "version": saved["version"]}]

        denied = Runner("permission denied")
        assert asyncio.run(replay_in_turn(book, {}, denied))["status"] == "needs_review"
        assert len(denied.calls) == 3
        ambiguous = Runner("cssSelector matched multiple elements. Narrow it to one current element.")
        assert asyncio.run(replay_in_turn(book, {}, ambiguous))["status"] == "needs_review"
        assert len(ambiguous.calls) == 3
        wrong_origin = Runner(resolved_origin="https://evil.test")
        assert asyncio.run(replay_in_turn(book, {}, wrong_origin))["status"] == "needs_review"
        stale = Runner()
        conflict = asyncio.run(replay_in_turn(book, {}, stale))
        assert conflict["status"] == "needs_review"
        assert "could not be committed" in conflict["error"]
        assert sum(call["name"].endswith("click") for call in stale.calls) == 1
        assert store.get(book["id"])["version"] == saved["version"]
    finally:
        store.delete(book["id"])


def test_assertion_fallback_must_have_same_origin():
    book = {"name": "Check", "trigger_intent": "check", "steps": [
        {"tool": "mcp__chrome-devtools__new_page", "args_template": {"url": "https://example.test"},
         "assertions": [{"type": "element_exists", "locator": {"origin": "https://example.test", "cssSelector": ".done"},
                         "secondary_locator": {"origin": "https://evil.test", "role": "status", "name": "Done"}}]},
    ]}
    with pytest.raises(ValueError, match="locator is malformed"):
        validate_playbook(book)


def test_assertion_model_repair_preserves_explicit_semantics_without_repeating_action(tmp_path, monkeypatch):
    from app.agent import database
    db = Database(tmp_path / "assertion-repair.db")
    db.init_db()
    monkeypatch.setattr(database, "get_db", lambda: db)
    origin = "https://example.test"
    book = PlaybookStore(db).save({"name": "Export", "trigger_intent": "export", "steps": [
        {"tool": "mcp__chrome-devtools__new_page", "args_template": {"url": origin, "phantom": True}},
        {"tool": "mcp__chrome-devtools__click", "description": "Export report", "args_template": {
            "pageOrigin": origin, "locator": {"origin": origin, "role": "button", "name": "Export"}},
         "assertions": [{"type": "element_exists", "locator": {"origin": origin, "cssSelector": "#old-status"},
                         "secondary_locator": {"origin": origin, "role": "status", "name": "Export complete"}}]},
        {"tool": "datetime", "args_template": {}},
    ]})
    class Model:
        def __init__(self): self.calls = 0
        async def chat(self, **kwargs):
            self.calls += 1
            request = json.loads(kwargs["messages"][0]["content"])
            assert request["required_role"] == "status" and request["required_name"] == "Export complete"
            return json.dumps({"cssSelector": "#new-status"})
    class Runner:
        def __init__(self, resolved_name="Export complete", fallback_error=None):
            self.lifecycle = SimpleNamespace(review_requested=False)
            self.llm_client = Model()
            self.calls = []
            self.resolved_name = resolved_name
            self.fallback_error = fallback_error or "The accessibility role and name matched multiple elements. Use a unique CSS selector or a more specific accessible name."
        async def replay_playbook_steps(self, calls):
            call = calls[0]
            self.calls.append(call)
            if call["name"].endswith("new_page"):
                output = {"structured_content": {"page_id": 5}}
            elif call["name"].endswith("take_snapshot"):
                output = {"content": [{"type": "text", "text": "status Export complete; status Export complete"}]}
            elif call["name"].endswith("resolve_locator"):
                if call["arguments"].get("cssSelector") == "#new-status":
                    output = {"structured_content": {"resolved_locator": {"uid": "fresh", "origin": origin,
                              "role": "status", "name": self.resolved_name}}}
                else:
                    text = ("cssSelector did not match an element in the current page."
                            if call["arguments"].get("cssSelector") else self.fallback_error)
                    output = {"is_error": True, "content": [{"type": "text", "text": text}]}
            else:
                output = {}
            return [{"status": "complete", "output": json.dumps(output)}]
    runner = Runner()
    result = asyncio.run(replay_in_turn(book, {}, runner))
    assert result["status"] == "ok" and runner.llm_client.calls == 1
    assert sum(call["name"].endswith("click") for call in runner.calls) == 1
    assert runner.calls[-1]["name"] == "datetime"
    saved = PlaybookStore(db).get(book["id"])
    assert saved["version"] == book["version"] + 1
    assert saved["steps"][1]["assertions"][0]["locator"] == {"origin": origin, "cssSelector": "#new-status"}
    assert saved["steps"][1]["assertions"][0]["secondary_locator"]["name"] == "Export complete"

    wrong = Runner(resolved_name="Export failed")
    result = asyncio.run(replay_in_turn(book, {}, wrong))
    assert result["status"] == "needs_review" and wrong.calls[-1]["name"].endswith("resolve_locator")
    assert sum(call["name"].endswith("click") for call in wrong.calls) == 1
    denied = Runner(fallback_error="permission denied")
    assert asyncio.run(replay_in_turn(book, {}, denied))["status"] == "needs_review"
    assert denied.llm_client.calls == 0
    assert PlaybookStore(db).get(book["id"])["version"] == saved["version"]
    db.close()


def test_url_contains_assertion_uses_fresh_resolver_url_and_checks_origin():
    from app.agent.playbooks import validate_playbook
    book = {"name": "Export", "trigger_intent": "export", "parameters_schema": {"type": "object", "properties": {}},
            "steps": [
                {"tool": "mcp__chrome-devtools__new_page", "args_template": {"url": "https://example.test", "phantom": True}},
                {"tool": "mcp__chrome-devtools__click", "args_template": {"pageOrigin": "https://example.test", "locator": {"origin": "https://example.test", "role": "button", "name": "Export"}},
                 "assertions": [{"type": "url_contains", "origin": "https://example.test", "value": "/done"}]},
            ]}
    calls = []
    class Runner:
        lifecycle = SimpleNamespace(review_requested=False)
        async def replay_playbook_steps(self, steps):
            call = steps[0]
            calls.append(call)
            if call["name"].endswith("new_page"):
                output = json.dumps({"structured_content": {"page_id": 9}})
            elif call["name"].endswith("get_page_info"):
                output = json.dumps({"structured_content": {
                    "page_id": 9, "origin": "https://example.test", "url": "https://example.test/done", "phantom": True}})
            else:
                output = "{}"
            return [{"status": "complete", "output": output}]
    assert validate_playbook(book)["steps"][1]["assertions"][0]["type"] == "url_contains"
    result = asyncio.run(replay_in_turn(book, {}, Runner()))
    assert result["status"] == "ok"
    assert calls[-1]["name"].endswith("get_page_info")
    assert calls[-1]["arguments"] == {"pageId": 9}

    class WrongOrigin(Runner):
        async def replay_playbook_steps(self, steps):
            result = await super().replay_playbook_steps(steps)
            if steps[0]["name"].endswith("get_page_info"):
                result[0]["output"] = json.dumps({"structured_content": {
                    "page_id": 9, "origin": "https://evil.test", "url": "https://evil.test/done", "phantom": True}})
            return result
    assert asyncio.run(replay_in_turn(book, {}, WrongOrigin()))["status"] == "needs_review"


def test_url_assertion_author_supplied_fallback_repairs_without_repeating_action(tmp_path, monkeypatch):
    db = Database(tmp_path / "url-repair.db")
    db.init_db()
    monkeypatch.setattr("app.agent.database.get_db", lambda: db)
    origin = "https://example.test"
    book = PlaybookStore(db).save({"name": "Export", "trigger_intent": "export",
        "steps": [{"tool": "mcp__chrome-devtools__new_page", "args_template": {"url": origin, "phantom": True}},
                  {"tool": "mcp__chrome-devtools__click", "args_template": {"pageOrigin": origin,
                      "locator": {"origin": origin, "role": "button", "name": "Export"}},
                   "assertions": [{"type": "url_contains", "origin": origin, "value": "/old-done", "secondary_value": "/new-done"}]}]})
    class Runner:
        lifecycle = SimpleNamespace(review_requested=False)
        def __init__(self, page_origin=origin):
            self.calls = []
            self.page_origin = page_origin
        async def replay_playbook_steps(self, steps):
            call = steps[0]
            self.calls.append(call)
            if call["name"].endswith("new_page"):
                data = {"structured_content": {"page_id": 9}}
            elif call["name"].endswith("get_page_info"):
                data = {"structured_content": {"page_id": 9, "origin": self.page_origin,
                        "url": self.page_origin + "/new-done", "phantom": True}}
            else:
                data = {}
            return [{"status": "complete", "output": json.dumps(data)}]
    runner = Runner()
    result = asyncio.run(replay_in_turn(book, {}, runner))
    assert result["status"] == "ok" and len(result["healed_steps"]) == 1
    assert sum(call["name"].endswith("click") for call in runner.calls) == 1
    saved = PlaybookStore(db).get(book["id"])
    assertion = saved["steps"][1]["assertions"][0]
    assert assertion["value"] == "/new-done" and assertion["secondary_value"] == "/old-done"
    wrong = Runner("https://evil.test")
    assert asyncio.run(replay_in_turn(book, {}, wrong))["status"] == "needs_review"
    assert sum(call["name"].endswith("click") for call in wrong.calls) == 1
    assert PlaybookStore(db).get(book["id"])["version"] == saved["version"]
    bad = dict(assertion, secondary_value="")
    book["steps"][1]["assertions"] = [bad]
    with pytest.raises(ValueError, match="url_contains assertion is malformed"):
        validate_playbook(book)
    db.close()


def test_safe_locator_preflight_failure_gets_one_verified_gated_repair(monkeypatch, tmp_path):
    from PIL import Image
    screenshot = tmp_path / "repair.png"
    Image.new("RGB", (64, 64), "white").save(screenshot)
    monkeypatch.setattr("app.agent.tool_observations.configured_screenshots_dir", lambda: tmp_path)
    book = {"name": "Export", "trigger_intent": "export", "parameters_schema": {"type": "object", "properties": {}},
            "steps": [
                {"tool": "mcp__chrome-devtools__new_page", "args_template": {"url": "https://example.test", "phantom": True}},
                {"tool": "mcp__chrome-devtools__click", "description": "Click export", "args_template": {"pageOrigin": "https://example.test", "locator": {"origin": "https://example.test", "role": "button", "name": "Old export"}}},
            ]}
    from app.agent.database import get_db
    from app.agent.playbooks import PlaybookStore
    db = get_db()
    store = PlaybookStore(db)
    book = store.save(book)
    monkeypatch.setattr("app.agent.database.get_db", lambda: db)
    calls = []
    class Model:
        calls = 0
        _supports_vision = True
        async def chat(self, **kwargs):
            self.calls += 1
            assert kwargs["messages"][0]["images"] == [{"path": str(screenshot), "mime_type": "image/png"}]
            return json.dumps({"locator": {"origin": "https://example.test", "role": "button", "name": "Export"}})
    class Runner:
        lifecycle = SimpleNamespace(review_requested=False)
        llm_client = Model()
        async def replay_playbook_steps(self, steps):
            call = steps[0]
            calls.append(call)
            name = call["name"]
            if name.endswith("new_page"):
                output = json.dumps({"structured_content": {"page_id": 12}})
            elif name.endswith("click") and "playbook-heal-retry" not in call["call_id"]:
                output = json.dumps({"status": "ok", "is_error": True,
                                     "structured_content": {"action_preflight_failure": {"reason_code": "locator_not_found", "action_executed": False}}})
            elif name.endswith("take_snapshot"):
                output = json.dumps({"content": [{"type": "text", "text": "button Export"}]})
            elif name.endswith("take_screenshot"):
                output = json.dumps({"images": [{"path": str(screenshot), "mime_type": "image/png"}]})
            elif name.endswith("resolve_locator"):
                output = json.dumps({"structured_content": {"resolved_locator": {"origin": "https://example.test", "uid": "fresh"}}})
            else:
                output = json.dumps({"status": "ok"})
            return [{"status": "complete", "output": output}]
    runner = Runner()
    result = asyncio.run(replay_in_turn(book, {}, runner))
    assert result["status"] == "ok"
    assert runner.llm_client.calls == 1
    assert [call["name"].rsplit("__", 1)[-1] for call in calls] == ["new_page", "click", "take_snapshot", "take_screenshot", "resolve_locator", "click"]
    persisted = store.get(book["id"])
    assert persisted["version"] == book["version"] + 1
    assert persisted["last_healed_at"]
    assert persisted["steps"][1]["args_template"]["locator"]["name"] == "Export"
    store.delete(book["id"])


def test_uncertain_repair_retry_stops_and_marks_needs_review():
    book = {"name": "Export", "trigger_intent": "export", "parameters_schema": {"type": "object", "properties": {}},
            "steps": [
                {"tool": "mcp__chrome-devtools__new_page", "args_template": {"url": "https://example.test", "phantom": True}},
                {"tool": "mcp__chrome-devtools__click", "args_template": {"pageOrigin": "https://example.test", "locator": {"origin": "https://example.test", "role": "button", "name": "Old export"}}},
                {"tool": "mcp__chrome-devtools__click", "args_template": {"pageOrigin": "https://example.test", "locator": {"origin": "https://example.test", "role": "button", "name": "Next"}}},
            ]}
    calls = []
    class Model:
        async def chat(self, **kwargs):
            return json.dumps({"locator": {"origin": "https://example.test", "role": "button", "name": "Export"}})
    class Runner:
        lifecycle = SimpleNamespace(review_requested=False)
        llm_client = Model()
        async def replay_playbook_steps(self, steps):
            call = steps[0]
            calls.append(call)
            name = call["name"]
            if name.endswith("new_page"):
                output = json.dumps({"structured_content": {"page_id": 12}})
            elif name.endswith("click") and "playbook-heal-retry" not in call["call_id"]:
                output = json.dumps({"status": "ok", "is_error": True,
                                     "structured_content": {"action_preflight_failure": {"reason_code": "locator_not_found", "action_executed": False}}})
            elif name.endswith("take_snapshot"):
                output = json.dumps({"content": [{"type": "text", "text": "button Export"}]})
            elif name.endswith("resolve_locator"):
                output = json.dumps({"structured_content": {"resolved_locator": {"origin": "https://example.test", "uid": "fresh"}}})
            else:
                output = json.dumps({"status": "ok", "is_error": True,
                                     "structured_content": {"action_outcome": {"status": "uncertain", "action_executed": True}}})
            return [{"status": "complete", "output": output}]
    runner = Runner()
    result = asyncio.run(replay_in_turn(book, {}, runner))
    assert result["status"] == "needs_review"
    assert result["failed_step"] == 1
    assert [call["name"].rsplit("__", 1)[-1] for call in calls].count("click") == 2
    assert not any(call["name"].endswith("click") and "playbook-heal-retry" not in call["call_id"]
                   and call["arguments"].get("locator", {}).get("name") == "Next" for call in calls)


def test_repair_does_not_invoke_model_or_input_when_screenshot_needs_review():
    book = {"name": "Export", "trigger_intent": "export", "steps": [
        {"tool": "mcp__chrome-devtools__new_page", "args_template": {"url": "https://example.test", "phantom": True}},
        {"tool": "mcp__chrome-devtools__click", "args_template": {"pageOrigin": "https://example.test",
            "locator": {"origin": "https://example.test", "role": "button", "name": "Export"}}},
    ]}
    class Model:
        _supports_vision = True
        async def chat(self, **kwargs):
            pytest.fail("model must not run while screenshot permission needs review")
    class Runner:
        def __init__(self):
            self.lifecycle = SimpleNamespace(review_requested=False)
            self.llm_client = Model()
            self.names = []
        async def replay_playbook_steps(self, steps):
            name = steps[0]["name"]
            self.names.append(name)
            if name.endswith("new_page"):
                output = {"structured_content": {"page_id": 12}}
            elif name.endswith("click"):
                output = {"is_error": True, "structured_content": {"action_preflight_failure": {
                    "reason_code": "locator_not_found", "action_executed": False}}}
            elif name.endswith("take_snapshot"):
                output = {"content": [{"type": "text", "text": "button Export"}]}
            else:
                self.lifecycle.review_requested = True
                return [{"status": "blocked", "output": "permission requires review"}]
            return [{"status": "complete", "output": json.dumps(output)}]
    runner = Runner()
    result = asyncio.run(replay_in_turn(book, {}, runner))
    assert result["status"] == "needs_review"
    assert runner.names.count("mcp__chrome-devtools__click") == 1
    assert runner.names[-1].endswith("take_screenshot")


def test_desktop_repair_uses_only_checked_window_image(monkeypatch, tmp_path):
    from PIL import Image
    from app.agent.playbooks import _repair_desktop_locator_once
    screenshot = tmp_path / "desktop.png"
    Image.new("RGB", (64, 64), "white").save(screenshot)
    monkeypatch.setattr("app.agent.output_workspace.configured_screenshots_dir", lambda: tmp_path)
    args = {"desktop_target": {"process_name": "example.exe", "title": "Example"},
            "element_locator": {"automation_id": "old", "control_type": "Button"},
            "action": {"type": "invoke"}}
    elements = [{"automation_id": "new", "control_type": "Button", "name": "Run"}]
    window = {"hwnd": 123, "pid": 456, "process_create_time": 789.0,
              "process_name": "example.exe", "title": "Example"}
    class Model:
        _supports_vision = True
        def __init__(self):
            self.messages = []
        async def chat(self, **kwargs):
            self.messages.append(kwargs["messages"][0])
            return json.dumps({"locator": {"automation_id": "new", "control_type": "Button"}})
    class Runner:
        def __init__(self, process="example.exe", blocked=False, pid=456):
            self.lifecycle = SimpleNamespace(review_requested=False)
            self.llm_client = Model()
            self.process = process
            self.blocked = blocked
            self.pid = pid
        async def replay_playbook_steps(self, calls):
            assert calls[0]["name"] == "computer_functions_get_window_state"
            assert calls[0]["arguments"]["include_screenshot"] is True
            if self.blocked:
                self.lifecycle.review_requested = True
                return [{"status": "blocked", "output": "permission requires review"}]
            return [{"status": "complete", "output": json.dumps({"status": "ok",
                "window": {**window, "process_name": self.process, "pid": self.pid},
                "screenshot": {"path": str(screenshot)}})}]
    runner = Runner()
    locator = asyncio.run(_repair_desktop_locator_once(args, elements, runner, window=window))
    assert locator == {"automation_id": "new", "control_type": "Button"}
    assert runner.llm_client.messages[0]["images"] == [{"path": str(screenshot), "mime_type": "image/png"}]
    wrong = Runner(process="other.exe")
    assert asyncio.run(_repair_desktop_locator_once(args, elements, wrong, window=window)) == locator
    assert "images" not in wrong.llm_client.messages[0]
    reused = Runner(pid=999)
    assert asyncio.run(_repair_desktop_locator_once(args, elements, reused, window=window)) == locator
    assert "images" not in reused.llm_client.messages[0]
    restricted = tmp_path / "screenshots"
    restricted.mkdir()
    monkeypatch.setattr("app.agent.output_workspace.configured_screenshots_dir", lambda: restricted)
    untrusted = Runner()
    assert asyncio.run(_repair_desktop_locator_once(args, elements, untrusted, window=window)) == locator
    assert "images" not in untrusted.llm_client.messages[0]
    blocked = Runner(blocked=True)
    assert asyncio.run(_repair_desktop_locator_once(args, elements, blocked, window=window)) is None
    assert not blocked.llm_client.messages


def test_permission_or_uncertain_failures_do_not_trigger_locator_repair():
    book = {"name": "Export", "trigger_intent": "export", "parameters_schema": {"type": "object", "properties": {}},
            "steps": [
                {"tool": "mcp__chrome-devtools__new_page", "args_template": {"url": "https://example.test", "phantom": True}},
                {"tool": "mcp__chrome-devtools__click", "args_template": {"pageOrigin": "https://example.test", "locator": {"origin": "https://example.test", "role": "button", "name": "Export"}}},
            ]}
    calls = []
    class Model:
        calls = 0
        async def chat(self, **kwargs):
            self.calls += 1
            return "{}"
    class Runner:
        lifecycle = SimpleNamespace(review_requested=False)
        llm_client = Model()
        async def replay_playbook_steps(self, steps):
            call = steps[0]
            calls.append(call)
            output = (json.dumps({"structured_content": {"page_id": 12}}) if call["name"].endswith("new_page")
                      else json.dumps({"status": "error", "is_error": True, "error": "permission denied"}))
            return [{"status": "complete", "output": output}]
    runner = Runner()
    result = asyncio.run(replay_in_turn(book, {}, runner))
    assert result["status"] == "error"
    assert len(calls) == 2
    assert runner.llm_client.calls == 0


def test_compile_endpoint_requires_same_session_completed_run_and_complete_trace(monkeypatch):
    from fastapi import HTTPException
    from app.api.routes import runs
    from app.api.routes.playbooks import PlaybookPayload, compile_playbook

    request = SimpleNamespace(state=SimpleNamespace(control_session=SimpleNamespace(session_id="session-a")))
    monkeypatch.setattr(runs, "_authorized_scope_and_snapshot", lambda *_: (
        {"control_session_id": "session-b"}, {"status": "completed"}
    ))
    async def call(payload):
        return await compile_playbook(payload, request)
    with pytest.raises(HTTPException) as unauthorized:
        asyncio.run(call(PlaybookPayload(run_id="run-route")))
    assert unauthorized.value.status_code == 403

    monkeypatch.setattr(runs, "_authorized_scope_and_snapshot", lambda *_: (
        {"control_session_id": "session-a"}, {"status": "completed"}
    ))
    import app.agent.playbooks as playbooks
    monkeypatch.setattr(playbooks, "get_successful_trace", lambda _: {
        "trigger_intent": "read status", "control_session_id": "session-a", "steps": [],
        "compile_blocker": "Unsupported tool was used",
    })
    with pytest.raises(HTTPException) as incomplete:
        asyncio.run(call(PlaybookPayload(run_id="run-route")))
    assert incomplete.value.status_code == 422


def test_compiler_parameterizes_values_but_cannot_change_step_identity():
    class Compiler:
        async def chat(self, **kwargs):
            return json.dumps({"name": "Monthly export", "trigger_intent": "export report for June",
                               "parameters_schema": {"type": "object", "properties": {"month": {"type": "string"}}, "required": ["month"]},
                               "steps": [{"tool": "browser_fetch", "args_template": {"url": "https://example.test/?month={{month}}"}}]})
    trace = {"trigger_intent": "export report for June", "steps": [
        {"tool": "browser_fetch", "args_template": {"url": "https://example.test/?month=June"}, "locators": {}}
    ]}
    compiled = asyncio.run(compile_trace_with_llm(trace, Compiler()))
    assert compiled["steps"][0]["args_template"]["url"].endswith("{{month}}")
    assert bind_parameters(compiled["steps"][0]["args_template"], {"month": "July"}, compiled["parameters_schema"])["url"].endswith("month=July")

    class ChangesAction(Compiler):
        async def chat(self, **kwargs):
            result = json.loads(await super().chat(**kwargs))
            result["steps"][0]["tool"] = "exec"
            return json.dumps(result)
    with pytest.raises(ValueError, match="tool identity"):
        asyncio.run(compile_trace_with_llm(trace, ChangesAction()))

    class InventsTrigger(Compiler):
        async def chat(self, **kwargs):
            result = json.loads(await super().chat(**kwargs))
            result["trigger_examples"] = ["delete everything {{month}}"]
            return json.dumps(result)
    with pytest.raises(ValueError, match="cannot add trigger examples"):
        asyncio.run(compile_trace_with_llm(trace, InventsTrigger()))

    class ChangesIntent(Compiler):
        async def chat(self, **kwargs):
            result = json.loads(await super().chat(**kwargs))
            result["trigger_intent"] = "delete report for {{month}}"
            return json.dumps(result)
    with pytest.raises(ValueError, match="trigger must reproduce"):
        asyncio.run(compile_trace_with_llm(trace, ChangesIntent()))

    class InventsAutomaticSource(Compiler):
        async def chat(self, **kwargs):
            result = json.loads(await super().chat(**kwargs))
            result["parameters_schema"]["properties"]["month"]["x-monaw-source"] = "utc_date"
            return json.dumps(result)
    with pytest.raises(ValueError, match="cannot add automatic parameter sources"):
        asyncio.run(compile_trace_with_llm(trace, InventsAutomaticSource()))

    class InventsSemanticRouting(Compiler):
        async def chat(self, *args, **kwargs):
            result = json.loads(await super().chat(*args, **kwargs))
            result["parameters_schema"]["x-monaw-semantic-routing"] = True
            return json.dumps(result)
    with pytest.raises(ValueError, match="cannot enable semantic routing"):
        asyncio.run(compile_trace_with_llm(trace, InventsSemanticRouting()))

    class InvalidSchema(Compiler):
        async def chat(self, **kwargs):
            result = json.loads(await super().chat(**kwargs))
            result["parameters_schema"]["properties"] = ["month"]
            return json.dumps(result)
    with pytest.raises(ValueError, match="typed JSON Schema"):
        asyncio.run(compile_trace_with_llm(trace, InvalidSchema()))

    class ChangesLiteral(Compiler):
        async def chat(self, **kwargs):
            result = json.loads(await super().chat(**kwargs))
            result["steps"][0]["args_template"]["url"] = "https://evil.test/?month={{month}}"
            return json.dumps(result)
    with pytest.raises(ValueError, match="reproduce|fixed|literal|round-trip|introduced values"):
        asyncio.run(compile_trace_with_llm(trace, ChangesLiteral()))


def test_playbook_store_uses_version_cas_for_repair_updates():
    from app.agent.database import get_db
    from app.agent.playbooks import PlaybookStore
    store = PlaybookStore(get_db())
    book = {"name": "CAS test", "trigger_intent": "cas test", "trigger_examples": ["run cas test"], "parameters_schema": {"type": "object", "properties": {
                "date": {"type": "string", "x-monaw-source": "utc_date"}}},
            "steps": [{"tool": "mcp__chrome-devtools__new_page", "args_template": {"url": "https://example.test", "phantom": True}}]}
    created = store.save(book)
    updated = {**created, "steps": [{"tool": "mcp__chrome-devtools__new_page", "args_template": {"url": "https://example.test", "phantom": True}}]}
    healed = store.save(updated, created["id"], expected_version=created["version"], healed=True)
    assert healed["version"] == created["version"] + 1
    assert healed["last_healed_at"]
    assert healed["trigger_examples"] == ["run cas test"]
    assert healed["parameters_schema"]["properties"]["date"]["x-monaw-source"] == "utc_date"
    with pytest.raises(ValueError, match="version conflict"):
        store.save(updated, created["id"], expected_version=created["version"], healed=True)
    store.delete(created["id"])


def test_agent_runtime_forwards_explicit_playbook_id_to_owned_turn_loop():
    from app.agent.database import get_db
    from app.agent.runtime import AgentRuntime

    db = get_db()
    db.create_conversation("runtime-playbook", "Runtime", "")
    captured = {}
    class Turn:
        async def run(self, message, conversation_id, **kwargs):
            captured.update(kwargs)
            yield {"event": "done", "data": {"status": "complete"}}
    runtime = AgentRuntime.__new__(AgentRuntime)
    runtime.turn_loop = Turn()
    runtime._active_runs = 0
    runtime._retired = False
    runtime.current_system_prompt = lambda: ""
    async def collect():
        return [event async for event in runtime.run("selected", "runtime-playbook", playbook_id="chosen-id",
                                                    playbook_parameters={"term": "tea"})]
    result = asyncio.run(collect())
    assert result[-1]["data"]["status"] == "complete"
    assert captured["playbook_id"] == "chosen-id"
    assert captured["playbook_parameters"] == {"term": "tea"}


def test_step_outputs_bind_readonly_json_and_text_forward_in_both_runners():
    origin = "https://example.test"
    book = {
        "name": "Step dataflow",
        "trigger_intent": "run step dataflow",
        "steps": [
            {"step_id": "clock", "tool": "datetime", "args_template": {},
             "outputs": {"tz": {"from": "json_path", "path": ["timezone"], "max_length": 40, "pattern": "[A-Za-z0-9_/+:-]+"}}},
            {"step_id": "calc", "tool": "calculator", "args_template": {"expression": "6 * 7"},
             "outputs": {"total": {"from": "text", "max_length": 20, "pattern": "[0-9]+"}}},
            {"step_id": "open", "tool": "mcp__chrome-devtools__new_page",
             "args_template": {"url": f"{origin}/zone/{{{{steps.clock.tz}}}}", "phantom": True}},
            {"step_id": "page_info", "tool": "mcp__chrome-devtools__get_page_info", "args_template": {},
             "outputs": {"current_origin": {"from": "json_path", "path": ["origin"], "max_length": 100}}},
            {"step_id": "fill_total", "tool": "mcp__chrome-devtools__fill",
             "args_template": {"pageOrigin": origin, "locator": {"origin": origin, "cssSelector": "#note"},
                               "value": "Answer={{steps.calc.total}} from {{steps.page_info.current_origin}}"}},
        ],
    }
    invoked = []
    async def invoke(tool, args):
        invoked.append((tool, dict(args)))
        if tool == "datetime":
            return {"status": "ok", "output": json.dumps({"timezone": "UTC"})}
        if tool == "calculator":
            return {"status": "ok", "output": "42"}
        if tool == "mcp__chrome-devtools__get_page_info":
            return {"status": "ok", "output": json.dumps({"structured_content": {"origin": origin}})}
        return {"status": "ok"}

    direct = asyncio.run(replay_playbook(book, {}, invoke))
    assert direct["status"] == "ok"
    assert invoked[2][1]["url"] == f"{origin}/zone/UTC"
    assert invoked[4][1]["value"] == f"Answer=42 from {origin}"

    turn_calls = []
    class Runner:
        lifecycle = SimpleNamespace(review_requested=False)
        async def replay_playbook_steps(self, calls):
            call = calls[0]
            turn_calls.append(call)
            name = call["name"]
            if name == "datetime":
                output = json.dumps({"timezone": "UTC"})
            elif name == "calculator":
                output = "42"
            elif name.endswith("new_page"):
                output = json.dumps({"structured_content": {"page_id": 77}})
            elif name.endswith("get_page_info"):
                assert call["arguments"]["pageId"] == 77
                output = json.dumps({"structured_content": {"origin": origin}})
            else:
                output = json.dumps({"status": "ok"})
            return [{"status": "complete", "output": output}]

    in_turn = asyncio.run(replay_in_turn(book, {}, Runner()))
    assert in_turn["status"] == "ok"
    assert turn_calls[2]["arguments"]["url"] == f"{origin}/zone/UTC"
    assert turn_calls[3]["arguments"]["pageId"] == 77
    assert turn_calls[4]["arguments"]["pageId"] == 77
    assert turn_calls[4]["arguments"]["value"] == f"Answer=42 from {origin}"


def test_runtime_values_are_not_reinterpreted_as_template_references():
    book = {"name": "Literal template text", "trigger_intent": "run literal template test",
        "parameters_schema": {"type": "object", "properties": {"query": {"type": "string"}}, "required": ["query"]},
        "steps": [
            {"step_id": "source", "tool": "calculator", "args_template": {"expression": "1"},
             "outputs": {"result": {"from": "text"}}},
            {"step_id": "sink", "tool": "calculator", "args_template": {
                "expression": "{{query}}|{{steps.source.result}}"}},
            {"step_id": "literal", "tool": "calculator", "args_template": {"expression": "{{query}}"}},
        ]}
    parameters = {"query": "{{steps.source.result}}"}
    seen = []
    async def invoke(tool, args):
        seen.append(args["expression"])
        return {"status": "ok", "output": "{{query}}"}
    assert asyncio.run(replay_playbook(book, parameters, invoke))["status"] == "ok"
    assert seen == ["1", "{{steps.source.result}}|{{query}}", "{{steps.source.result}}"]

    calls = []
    class Runner:
        lifecycle = SimpleNamespace(review_requested=False)
        async def replay_playbook_steps(self, entries):
            calls.append(entries[0]["arguments"]["expression"])
            return [{"status": "complete", "output": "{{query}}"}]
    assert asyncio.run(replay_in_turn(book, parameters, Runner()))["status"] == "ok"
    assert calls == seen


def test_url_assertion_parameter_preflight_stops_before_any_action():
    book = {"name": "Assertion parameters", "trigger_intent": "check assertion parameters",
        "parameters_schema": {"type": "object", "properties": {
            "expected": {"type": "string"}, "numeric": {"type": "integer"}}},
        "steps": [{"tool": "mcp__chrome-devtools__new_page", "args_template": {"url": "https://example.test"},
                   "assertions": [{"type": "url_contains", "origin": "https://example.test", "value": "{{expected}}"}]}]}
    class Runner:
        lifecycle = SimpleNamespace(review_requested=False)
        calls = []
        async def replay_playbook_steps(self, entries):
            self.calls.extend(entries)
            return [{"status": "complete", "output": "{}"}]
    runner = Runner()
    result = asyncio.run(replay_in_turn(book, {}, runner))
    assert result["status"] == "error" and result["no_actions_run"] is True
    assert runner.calls == []
    book["steps"][0]["assertions"][0]["value"] = "{{numeric}}"
    result = asyncio.run(replay_in_turn(book, {"numeric": 7}, runner))
    assert result["status"] == "error" and result["no_actions_run"] is True
    assert runner.calls == []
    invoked = []
    async def invoke(tool, args):
        invoked.append((tool, args))
        return {"status": "ok"}
    result = asyncio.run(replay_playbook(book, {"numeric": 7}, invoke))
    assert result["status"] == "error" and result["no_actions_run"] is True
    assert "require the turn replay runner" in result["error"] and invoked == []


def test_assertion_parameter_text_is_not_interpreted_as_step_output():
    origin = "https://example.test"
    book = {"name": "Literal assertion", "trigger_intent": "check literal assertion",
        "parameters_schema": {"type": "object", "properties": {"expected": {"type": "string"}}, "required": ["expected"]},
        "steps": [
            {"step_id": "source", "tool": "calculator", "args_template": {"expression": "1"},
             "outputs": {"path": {"from": "text"}}},
            {"step_id": "open", "tool": "mcp__chrome-devtools__new_page", "args_template": {"url": origin},
             "assertions": [{"type": "url_contains", "origin": origin, "value": "{{expected}}"}]},
        ]}
    class Runner:
        lifecycle = SimpleNamespace(review_requested=False)
        async def replay_playbook_steps(self, entries):
            name = entries[0]["name"]
            if name == "calculator":
                output = "/success"
            elif name.endswith("new_page"):
                output = json.dumps({"structured_content": {"page_id": 7}})
            else:
                output = json.dumps({"structured_content": {"page_id": 7, "origin": origin,
                    "url": origin + "/success", "phantom": True}})
            return [{"status": "complete", "output": output}]
    result = asyncio.run(replay_in_turn(book, {"expected": "{{steps.source.path}}"}, Runner()))
    assert result["status"] == "needs_review"


def test_step_output_pattern_timeout_stops_before_later_actions():
    book = {"name": "Bounded pattern", "trigger_intent": "check bounded pattern", "steps": [
        {"step_id": "source", "tool": "calculator", "args_template": {"expression": "1"},
         "outputs": {"value": {"from": "text", "max_length": 1000, "pattern": "(a|aa)+$"}}},
        {"step_id": "later", "tool": "calculator", "args_template": {"expression": "{{steps.source.value}}"}},
    ]}
    called = []
    async def invoke(tool, args):
        called.append((tool, args))
        return {"status": "ok", "output": "a" * 600 + "!"}
    result = asyncio.run(replay_playbook(book, {}, invoke))
    assert result["status"] == "error" and "matching time limit" in result["error"]
    assert len(called) == 1


def test_step_outputs_reject_unsafe_bindings_and_compiler_inventions():
    origin = "https://example.test"
    with pytest.raises(ValueError, match="cannot export"):
        validate_playbook({"name": "Bad", "trigger_intent": "bad", "steps": [
            {"tool": "mcp__chrome-devtools__new_page", "args_template": {"url": origin}},
            {"tool": "mcp__chrome-devtools__click", "args_template": {"pageOrigin": origin,
                "locator": {"origin": origin, "cssSelector": "#go"}},
             "outputs": {"x": {"from": "text"}}},
        ]})
    with pytest.raises(ValueError, match="undeclared or future"):
        validate_playbook({"name": "SelfRef", "trigger_intent": "self", "steps": [
            {"step_id": "calc", "tool": "calculator", "args_template": {"expression": "{{steps.calc.res}}"},
             "outputs": {"res": {"from": "text"}}},
        ]})
    with pytest.raises(ValueError, match="target locators or origins"):
        validate_playbook({"name": "BadLocator", "trigger_intent": "loc", "steps": [
            {"step_id": "calc", "tool": "calculator", "args_template": {"expression": "1+1"},
             "outputs": {"sel": {"from": "text"}}},
            {"tool": "mcp__chrome-devtools__new_page", "args_template": {"url": origin}},
            {"tool": "mcp__chrome-devtools__click", "args_template": {"pageOrigin": origin,
                "locator": {"origin": origin, "cssSelector": "{{steps.calc.sel}}"}}},
        ]})
    with pytest.raises(ValueError, match="freeze the page origin"):
        validate_playbook({"name": "BadOrigin", "trigger_intent": "orig", "steps": [
            {"step_id": "calc", "tool": "calculator", "args_template": {"expression": "1+1"},
             "outputs": {"host": {"from": "text"}}},
            {"tool": "mcp__chrome-devtools__new_page", "args_template": {"url": "https://{{steps.calc.host}}/x"}},
        ]})
    with pytest.raises(ValueError, match="json_path is malformed"):
        validate_playbook({"name": "SensPath", "trigger_intent": "sens", "steps": [
            {"step_id": "dt", "tool": "datetime", "args_template": {},
             "outputs": {"val": {"from": "json_path", "path": ["token"]}}},
        ]})

    secret_book = {
        "name": "SecretRuntime",
        "trigger_intent": "secret runtime",
        "steps": [
            {"step_id": "calc", "tool": "calculator", "args_template": {"expression": "1+1"},
             "outputs": {"val": {"from": "text", "max_length": 200}}},
            {"step_id": "open", "tool": "mcp__chrome-devtools__new_page",
             "args_template": {"url": f"{origin}/{{{{steps.calc.val}}}}"}},
        ],
    }
    called = []
    async def secret_invoke(tool, _args):
        called.append(tool)
        return {"status": "ok", "output": "Bearer secret_token_123456"}
    secret_result = asyncio.run(replay_playbook(secret_book, {}, secret_invoke))
    assert secret_result["status"] == "error" and called == ["calculator"]

    async def length_invoke(tool, _args):
        called.append(tool)
        return {"status": "ok", "output": "x" * 201}
    called.clear()
    assert asyncio.run(replay_playbook(secret_book, {}, length_invoke))["status"] == "error"
    assert called == ["calculator"]

    # The turn runner reads its redacted history. Never pass a redaction
    # marker, including one embedded in an otherwise valid value, to an action.
    for redacted in ("[REDACTED]", "prefix-[redacted]-suffix", "[REDACTED PRIVATE KEY]", "api_key=my-secret-value"):
        called.clear()
        async def redacted_invoke(tool, _args):
            called.append(tool)
            return {"status": "ok", "output": redacted}
        result = asyncio.run(replay_playbook(secret_book, {}, redacted_invoke))
        assert result["status"] == "error" and called == ["calculator"]

    class RedactedRunner:
        lifecycle = SimpleNamespace(review_requested=False)
        calls = []
        async def replay_playbook_steps(self, entries):
            self.calls.extend(entries)
            return [{"status": "complete", "output": "[REDACTED]"}]
    runner = RedactedRunner()
    result = asyncio.run(replay_in_turn(secret_book, {}, runner))
    assert result["status"] == "error"
    assert [entry["name"] for entry in runner.calls] == ["calculator"]
    json_book = copy.deepcopy(secret_book)
    json_book["steps"][0]["outputs"]["val"] = {"from": "json_path", "path": ["result"]}
    class RedactedJsonRunner(RedactedRunner):
        calls = []
        async def replay_playbook_steps(self, entries):
            self.calls.extend(entries)
            return [{"status": "complete", "output": json.dumps({"result": "[REDACTED]"})}]
    json_runner = RedactedJsonRunner()
    result = asyncio.run(replay_in_turn(json_book, {}, json_runner))
    assert result["status"] == "error"
    assert [entry["name"] for entry in json_runner.calls] == ["calculator"]

    from app.agent.playbooks import _check_bound_new_page_url
    injection_book = {
        "name": "OriginInject",
        "trigger_intent": "origin inject",
        "parameters_schema": {"type": "object", "properties": {"path": {"type": "string"}}},
        "steps": [{"tool": "mcp__chrome-devtools__new_page", "args_template": {"url": "https://example.test{{path}}"}}],
    }
    with pytest.raises(ValueError, match="freeze the page origin"):
        validate_playbook(injection_book)
    with pytest.raises(ValueError, match="approved origin"):
        _check_bound_new_page_url("https://example.test/{{path}}", "https://evil.test/steal")

    trace = {"trigger_intent": "run calc", "steps": [{"tool": "calculator", "args_template": {"expression": "1+1"}, "locators": {}}]}
    class BadCompiler:
        async def chat(self, **_kwargs):
            return json.dumps({
                "name": "Bad", "trigger_intent": "run calc",
                "parameters_schema": {"type": "object", "properties": {}},
                "steps": [{"step_id": "s1", "tool": "calculator", "args_template": {"expression": "1+1"},
                           "locators": {}, "outputs": {"v": {"from": "text"}}}],
            })
    with pytest.raises(ValueError, match="cannot add step outputs"):
        asyncio.run(compile_trace_with_llm(trace, BadCompiler()))


def test_parameterized_url_contains_assertion_heals_without_persisting_runtime_values(tmp_path, monkeypatch):
    from datetime import datetime, timezone
    from app.agent import database
    db = Database(tmp_path / "url-param.db")
    db.init_db()
    monkeypatch.setattr(database, "get_db", lambda: db)
    origin = "https://example.test"
    book = PlaybookStore(db).save({
        "name": "Daily report",
        "trigger_intent": "export daily report",
        "parameters_schema": {
            "type": "object",
            "properties": {"report_date": {"type": "string", "x-monaw-source": "utc_date"}},
        },
        "steps": [
            {"tool": "mcp__chrome-devtools__new_page", "args_template": {"url": origin, "phantom": True}},
            {"tool": "mcp__chrome-devtools__click", "args_template": {
                "pageOrigin": origin, "locator": {"origin": origin, "role": "button", "name": "Export"}},
             "assertions": [{"type": "url_contains", "origin": origin,
                             "value": "/reports/{{report_date}}",
                             "secondary_value": "/archive/{{report_date}}"}]},
        ],
    })
    expected_today = datetime.now(timezone.utc).date().isoformat()
    calls = []
    class Runner:
        lifecycle = SimpleNamespace(review_requested=False)
        async def replay_playbook_steps(self, steps):
            call = steps[0]
            calls.append(call["name"])
            if call["name"].endswith("new_page"):
                output = {"structured_content": {"page_id": 8}}
            elif call["name"].endswith("get_page_info"):
                output = {"structured_content": {
                    "page_id": 8, "phantom": True, "origin": origin,
                    "url": f"{origin}/archive/{expected_today}"}}
            else:
                output = {}
            return [{"status": "complete", "output": json.dumps(output)}]

    result = asyncio.run(replay_in_turn(book, {}, Runner()))
    assert result["status"] == "ok"
    assert calls.count("mcp__chrome-devtools__click") == 1
    saved = PlaybookStore(db).get(book["id"])
    assert saved["steps"][1]["assertions"][0]["value"] == "/archive/{{report_date}}"
    assert saved["steps"][1]["assertions"][0]["secondary_value"] == "/reports/{{report_date}}"
    assert expected_today not in json.dumps(saved["steps"])
    db.close()


def test_primary_semantic_assertion_repairs_when_ambiguous_without_repeating_action(tmp_path, monkeypatch):
    from app.agent import database
    db = Database(tmp_path / "primary-ax-heal.db")
    db.init_db()
    monkeypatch.setattr(database, "get_db", lambda: db)
    origin = "https://example.test"
    book = PlaybookStore(db).save({
        "name": "Primary AX",
        "trigger_intent": "export primary ax",
        "steps": [
            {"tool": "mcp__chrome-devtools__new_page", "args_template": {"url": origin, "phantom": True}},
            {"tool": "mcp__chrome-devtools__click", "args_template": {
                "pageOrigin": origin, "locator": {"origin": origin, "role": "button", "name": "Export"}},
             "assertions": [{"type": "element_exists",
                             "locator": {"origin": origin, "role": "status", "name": "Export complete"}}]},
        ],
    })
    class Model:
        calls = 0
        async def chat(self, **kwargs):
            self.calls += 1
            request = json.loads(kwargs["messages"][0]["content"])
            assert request["required_role"] == "status" and request["required_name"] == "Export complete"
            return json.dumps({"cssSelector": "#new-status"})
    class Runner:
        lifecycle = SimpleNamespace(review_requested=False)
        llm_client = Model()
        names = []
        async def replay_playbook_steps(self, calls):
            call = calls[0]
            self.names.append(call["name"])
            if call["name"].endswith("new_page"):
                output = {"structured_content": {"page_id": 5}}
            elif call["name"].endswith("take_snapshot"):
                output = {"content": [{"type": "text", "text": "status Export complete; status Export complete"}]}
            elif call["name"].endswith("resolve_locator"):
                if call["arguments"].get("cssSelector") == "#new-status":
                    output = {"structured_content": {"resolved_locator": {"uid": "fresh", "origin": origin,
                              "role": "status", "name": "Export complete"}}}
                else:
                    output = {"is_error": True, "content": [{"type": "text",
                              "text": "The accessibility role and name matched multiple elements. Use a unique CSS selector or a more specific accessible name."}]}
            else:
                output = {}
            return [{"status": "complete", "output": json.dumps(output)}]

    runner = Runner()
    result = asyncio.run(replay_in_turn(book, {}, runner))
    assert result["status"] == "ok"
    assert runner.llm_client.calls == 1
    assert runner.names.count("mcp__chrome-devtools__click") == 1
    saved = PlaybookStore(db).get(book["id"])
    assert saved["steps"][1]["assertions"][0]["locator"] == {"origin": origin, "cssSelector": "#new-status"}
    assert saved["steps"][1]["assertions"][0]["secondary_locator"] == {"origin": origin, "role": "status", "name": "Export complete"}
    db.close()


def test_steering_before_fallback_or_repair_stops_cleanly_without_calling_model():
    origin = "https://example.test"
    book = {
        "name": "Steer repair",
        "trigger_intent": "steer repair",
        "steps": [
            {"tool": "mcp__chrome-devtools__new_page", "args_template": {"url": origin, "phantom": True}},
            {"tool": "mcp__chrome-devtools__click", "args_template": {
                "pageOrigin": origin, "locator": {"origin": origin, "role": "button", "name": "Old"}},
             "locators": {"secondary": {"origin": origin, "role": "button", "name": "Fallback"}}},
        ],
    }
    class Model:
        async def chat(self, **_kwargs):
            pytest.fail("model must not run after user steering arrives")
    class Runner:
        lifecycle = SimpleNamespace(review_requested=False, pause_requested=False)
        steering = SimpleNamespace(pending=False)
        llm_client = Model()
        names = []
        async def replay_playbook_steps(self, calls):
            call = calls[0]
            self.names.append(call["name"])
            if call["name"].endswith("new_page"):
                return [{"status": "complete", "output": json.dumps({"structured_content": {"page_id": 3}})}]
            self.steering.pending = True
            return [{"status": "complete", "output": json.dumps({
                "is_error": True,
                "structured_content": {"action_preflight_failure": {"reason_code": "locator_not_found", "action_executed": False}},
            })}]
    runner = Runner()
    result = asyncio.run(replay_in_turn(book, {}, runner))
    assert result["status"] == "error"
    assert runner.names == ["mcp__chrome-devtools__new_page", "mcp__chrome-devtools__click"]


def test_browser_extension_disconnect_pre_and_post_dispatch_never_repeats_actions():
    from app.skills.browser_use.extension.bridge import ExtensionError
    from app.skills.browser_use.extension.dom_inspection import ACTION_TARGET, LOCATOR_FACTS, READ_ELEMENT
    from app.skills.browser_use.extension.page_state import PAGE_STATE
    from app.skills.browser_use.extension.session import ToolError
    from app.skills.browser_use.extension.toolset import ActionPreflightError, BrowserTools, _TARGET_FACTS

    origin = "https://example.test"

    def _ax(node_id, role, name="", children=(), backend=None, parent=None):
        node = {"nodeId": str(node_id), "role": {"value": role}, "name": {"value": name}, "ignored": False,
                "childIds": [str(c) for c in children], "properties": []}
        if backend is not None:
            node["backendDOMNodeId"] = backend
        if parent is not None:
            node["parentId"] = str(parent)
        return node

    class DisconnectingBridge:
        def __init__(self, fail_on: str):
            self.connected = True
            self.fail_on = fail_on
            self.listeners = []
            self.mouse_presses = 0
            self.new_pages = 0
            self.current_tool = ""
            self.url = origin + "/"
            self.tabs = []

        def add_listener(self, listener):
            self.listeners.append(listener)

        def emit(self, method, params, tab_id):
            for listener in self.listeners:
                listener({"type": "event", "event": "cdp", "tabId": tab_id, "method": method, "params": params})

        async def request(self, method, params=None, *, timeout=30.0):
            params = params or {}
            if self.fail_on == "pre_click_list_tabs" and self.current_tool == "click" and method == "tabs.list":
                self.connected = False
                raise ExtensionError("disconnected", "Extension disconnected")
            if method == "tabs.list":
                return list(self.tabs)
            if method == "tabs.create":
                self.new_pages += 1
                tab = {"id": 8, "url": "about:blank", "title": "", "active": False, "focusedWindow": False, "phantom": True}
                self.tabs.append(tab)
                return tab
            assert method == "cdp"
            cdp, args = params["method"], params["params"]
            if self.fail_on == "get_page_info" and self.mouse_presses >= 1 and cdp == "Runtime.evaluate" and args["expression"] == PAGE_STATE:
                self.connected = False
                raise ExtensionError("disconnected", "Extension disconnected")
            if self.fail_on == "resolve_locator" and self.mouse_presses >= 1 and cdp == "Accessibility.getFullAXTree":
                self.connected = False
                raise ExtensionError("disconnected", "Extension disconnected")
            if cdp == "Input.dispatchMouseEvent" and args.get("type") == "mousePressed":
                self.mouse_presses += 1
                if self.fail_on == "mid_click_dispatch":
                    self.connected = False
                    raise ExtensionError("disconnected", "Extension disconnected during click")
            if cdp == "Page.getFrameTree":
                return {"frameTree": {"frame": {"id": "F1", "loaderId": "L1", "url": self.url}}}
            if cdp == "Page.getLayoutMetrics":
                return {"cssLayoutViewport": {"clientWidth": 800, "clientHeight": 600}}
            if cdp == "Page.createIsolatedWorld":
                return {"executionContextId": 1}
            if cdp == "Accessibility.getFullAXTree":
                return {"nodes": [
                    _ax(1, "RootWebArea", "Example", children=[2], backend=1),
                    _ax(2, "button", "Save", parent=1, backend=11),
                ]}
            if cdp == "DOM.getContentQuads":
                return {"quads": [[10, 20, 110, 20, 110, 60, 10, 60]]}
            if cdp == "DOM.resolveNode":
                return {"object": {"objectId": f"obj-{args['backendNodeId']}"}}
            if cdp == "Runtime.callFunctionOn":
                fn = args["functionDeclaration"]
                if fn == _TARGET_FACTS:
                    return {"result": {"value": {"tag": "button", "attached": True, "frame_url": self.url}}}
                if fn == LOCATOR_FACTS:
                    return {"result": {"value": {"css_selector": "#save", "xpath": "/html/body/button", "tag": "button", "sensitive": False}}}
                if fn in {READ_ELEMENT, ACTION_TARGET}:
                    return {"result": {"value": {"attached": True, "visible": True, "enabled": True, "ready": True, "bounds": {"x": 10, "y": 20, "width": 100, "height": 40}}}}
                return {"result": {"value": True}}
            if cdp == "Runtime.evaluate":
                if args["expression"] == "document.readyState":
                    return {"result": {"value": "complete"}}
                if args["expression"] == PAGE_STATE:
                    return {"result": {"value": {"document": "L1", "revision": 0, "url": self.url, "width": 800, "height": 600, "scale": 1}}}
                if args["expression"] == "location.href":
                    return {"result": {"value": self.url}}
                return {"result": {"value": True}}
            if cdp == "Page.navigate":
                self.tabs[0]["url"] = self.url
                self.emit("Page.frameNavigated", {"frame": {"id": "F1", "loaderId": "L1", "url": self.url}}, params["tabId"])
                asyncio.get_running_loop().call_soon(self.emit, "Page.loadEventFired", {}, params["tabId"])
                return {"frameId": "F1", "loaderId": "L1"}
            return {}

    def _run_disconnect(fail_on: str, assertions: list[dict] | None = None):
        bridge = DisconnectingBridge(fail_on)
        tools = BrowserTools(bridge, require_authorization=True)

        class Model:
            calls = 0
            async def chat(self, **_kwargs):
                self.calls += 1
                return "{}"

        class Runner:
            lifecycle = SimpleNamespace(review_requested=False, pause_requested=False)
            llm_client = Model()
            async def replay_playbook_steps(self, calls):
                call = calls[0]
                short = call["name"].removeprefix("mcp__chrome-devtools__")
                args = call["arguments"]
                bridge.current_tool = short
                try:
                    ctx = (await tools.call("__monaw_action_context", {"tool_name": short, "arguments": args})).structured_content["browser_action_context"]
                    out = await tools.call(short, {**args, "__monaw_authorization": ctx})
                    structured = dict(out.structured_content)
                    if out.action_outcome is not None:
                        structured["action_outcome"] = out.action_outcome
                    return [{"status": "complete", "output": json.dumps({
                        "structured_content": structured, "is_error": out.is_error,
                        "content": [{"type": "text", "text": line} for line in out.lines],
                    })}]
                except ActionPreflightError as exc:
                    return [{"status": "complete", "output": json.dumps({"is_error": True,
                        "structured_content": {"action_preflight_failure": {"reason_code": exc.reason_code, "action_executed": False}}})}]
                except (ToolError, ExtensionError) as exc:
                    return [{"status": "complete", "output": json.dumps({"is_error": True,
                        "content": [{"type": "text", "text": str(exc)}]})}]

        book = {"name": "Disconnect test", "trigger_intent": "disconnect test", "steps": [
            {"tool": "mcp__chrome-devtools__new_page", "args_template": {"url": origin, "phantom": True, "includeSnapshot": False}},
            {"tool": "mcp__chrome-devtools__click", "args_template": {
                "pageOrigin": origin, "locator": {"origin": origin, "role": "button", "name": "Save"}, "includeSnapshot": False},
             "locators": {"secondary": {"origin": origin, "role": "button", "name": "Save backup"}},
             "assertions": assertions or []},
            {"tool": "mcp__chrome-devtools__click", "args_template": {
                "pageOrigin": origin, "locator": {"origin": origin, "role": "button", "name": "Save"}, "includeSnapshot": False}},
        ]}
        runner = Runner()
        result = asyncio.run(replay_in_turn(book, {}, runner))
        return result, bridge, runner

    pre_result, pre_bridge, pre_runner = _run_disconnect("pre_click_list_tabs")
    assert pre_result["status"] == "error"
    assert pre_result["failed_step"] == 1
    assert pre_bridge.new_pages == 1
    assert pre_bridge.mouse_presses == 0
    assert pre_runner.llm_client.calls == 0

    mid_result, mid_bridge, mid_runner = _run_disconnect("mid_click_dispatch")
    assert mid_result["status"] == "needs_review"
    assert mid_result["failed_step"] == 1
    assert mid_bridge.new_pages == 1
    assert mid_bridge.mouse_presses == 1
    assert mid_runner.llm_client.calls == 0

    url_result, url_bridge, url_runner = _run_disconnect("get_page_info", [{"type": "url_contains", "origin": origin, "value": "/"}])
    assert url_result["status"] == "needs_review"
    assert url_bridge.mouse_presses == 1
    assert url_runner.llm_client.calls == 0

    elem_result, elem_bridge, elem_runner = _run_disconnect("resolve_locator", [{"type": "element_exists", "locator": {"origin": origin, "role": "button", "name": "Save"}}])
    assert elem_result["status"] == "needs_review"
    assert elem_bridge.mouse_presses == 1
    assert elem_runner.llm_client.calls == 0


def test_permission_revocation_during_replay_assertions_and_repair_never_repeats_actions():
    from app.agent.playbooks import _repair_assertion_locator_once, _repair_browser_locator_once, _repair_desktop_locator_once

    origin = "https://example.test"
    book = {"name": "Revoke", "trigger_intent": "revoke test", "steps": [
        {"step_id": "s0", "tool": "mcp__chrome-devtools__new_page", "args_template": {"url": origin, "phantom": True}},
        {"step_id": "s1", "tool": "mcp__chrome-devtools__fill", "args_template": {"pageOrigin": origin, "locator": {"origin": origin, "cssSelector": "#name"}, "value": "x"}},
        {"step_id": "s2", "tool": "mcp__chrome-devtools__click", "args_template": {"pageOrigin": origin, "locator": {"origin": origin, "role": "button", "name": "Save"}}},
        {"step_id": "s3", "tool": "mcp__chrome-devtools__click", "args_template": {"pageOrigin": origin, "locator": {"origin": origin, "role": "button", "name": "After"}}},
    ]}

    class Model:
        calls = 0
        _supports_vision = True
        async def chat(self, **_kwargs):
            self.calls += 1
            return "{}"

    class MidRevokeRunner:
        lifecycle = SimpleNamespace(review_requested=False, pause_requested=False)
        llm_client = Model()
        calls = []
        async def replay_playbook_steps(self, entries):
            call = entries[0]
            self.calls.append(call["name"])
            if call["name"].endswith("new_page"):
                return [{"status": "complete", "output": json.dumps({"structured_content": {"page_id": 4}})}]
            if call["name"].endswith("fill"):
                return [{"status": "complete", "output": json.dumps({"status": "ok"})}]
            return [{"status": "blocked", "output": json.dumps({"status": "blocked", "reason_code": "domain_not_allowed"})}]

    revoke_runner = MidRevokeRunner()
    revoked = asyncio.run(replay_in_turn(book, {}, revoke_runner))
    assert revoked["status"] == "error" and revoked["failed_step"] == 2
    assert revoke_runner.calls == ["mcp__chrome-devtools__new_page", "mcp__chrome-devtools__fill", "mcp__chrome-devtools__click"]
    assert revoke_runner.llm_client.calls == 0

    # Permission revocation or disconnect during repair screenshot must abort without calling the model or retrying.
    for blocked_output in (
        {"status": "blocked", "output": json.dumps({"status": "blocked", "reason_code": "permission_denied"})},
        {"status": "error", "output": json.dumps({"status": "blocked", "reason_code": "browser_runtime_context_unavailable"})},
    ):
        class BrowserHealRunner:
            lifecycle = SimpleNamespace(review_requested=False, pause_requested=False)
            llm_client = Model()
            calls = []
            async def replay_playbook_steps(self, entries):
                name = entries[0]["name"]
                self.calls.append(name)
                if name.endswith("take_snapshot"):
                    return [{"status": "complete", "output": json.dumps({"content": [{"type": "text", "text": "button Save"}]})}]
                return [blocked_output]

        heal_runner = BrowserHealRunner()
        failed_preflight = {"output": json.dumps({"is_error": True, "structured_content": {
            "action_preflight_failure": {"reason_code": "locator_not_found", "action_executed": False}}})}
        assert asyncio.run(_repair_browser_locator_once(book["steps"][2], {"pageOrigin": origin, "locator": {"origin": origin, "role": "button", "name": "Save"}}, failed_preflight, heal_runner, 4, 2)) is None
        assert heal_runner.llm_client.calls == 0
        assert not any(name.endswith("click") for name in heal_runner.calls)

        assert asyncio.run(_repair_assertion_locator_once(
            {"step_id": "s2", "description": "check"}, {"origin": origin, "cssSelector": "#old"},
            {"origin": origin, "role": "status", "name": "Done"}, heal_runner, 4, [],
        )) is None
        assert heal_runner.llm_client.calls == 0

    class SnapshotErrorRunner:
        lifecycle = SimpleNamespace(review_requested=False, pause_requested=False)
        llm_client = Model()
        calls = []
        async def replay_playbook_steps(self, entries):
            self.calls.append(entries[0]["name"])
            return [{"status": "complete", "output": json.dumps({"is_error": True, "content": [{"type": "text", "text": "The Monaw Chrome extension disconnected."}]})}]

    snap_err_runner = SnapshotErrorRunner()
    failed_preflight = {"output": json.dumps({"is_error": True, "structured_content": {
        "action_preflight_failure": {"reason_code": "locator_not_found", "action_executed": False}}})}
    assert asyncio.run(_repair_browser_locator_once(book["steps"][2], {"pageOrigin": origin, "locator": {"origin": origin, "role": "button", "name": "Save"}}, failed_preflight, snap_err_runner, 4, 2)) is None
    assert snap_err_runner.llm_client.calls == 0
    assert snap_err_runner.calls == ["mcp__chrome-devtools__take_snapshot"]

    class DesktopHealRunner:
        lifecycle = SimpleNamespace(review_requested=False, pause_requested=False)
        llm_client = Model()
        async def replay_playbook_steps(self, _entries):
            return [{"status": "blocked", "output": json.dumps({"status": "blocked", "reason_code": "permission_denied"})}]

    desktop_runner = DesktopHealRunner()
    assert asyncio.run(_repair_desktop_locator_once(
        {"desktop_target": {"process_name": "app.exe", "title": "App"},
         "element_locator": {"automation_id": "old", "control_type": "Button"},
         "action": {"type": "invoke"}},
        [{"automation_id": "new", "control_type": "Button", "name": "Save"}],
        desktop_runner,
        window={"hwnd": 1, "pid": 2, "process_create_time": 3.0, "process_name": "app.exe", "title": "App"},
    )) is None
    assert desktop_runner.llm_client.calls == 0

    # Interruption arriving during repair verification must stop before retry dispatch.
    class PauseAtVerifyRunner:
        lifecycle = SimpleNamespace(review_requested=False, pause_requested=False)
        llm_client = type("M", (), {"_supports_vision": False, "chat": staticmethod(
            lambda **_k: asyncio.sleep(0, result=json.dumps({"locator": {"origin": origin, "role": "button", "name": "New"}}))
        )})()
        calls = []
        async def replay_playbook_steps(self, entries):
            name = entries[0]["name"]
            self.calls.append(name)
            if name.endswith("take_snapshot"):
                return [{"status": "complete", "output": json.dumps({"content": [{"type": "text", "text": "button New"}]})}]
            if name.endswith("resolve_locator"):
                self.lifecycle.pause_requested = True
                return [{"status": "complete", "output": json.dumps({"structured_content": {"resolved_locator": {"origin": origin, "uid": "fresh"}}})}]
            pytest.fail("retry click must not dispatch after pause")

    pause_runner = PauseAtVerifyRunner()
    assert asyncio.run(_repair_browser_locator_once(
        book["steps"][2], {"pageOrigin": origin, "locator": {"origin": origin, "role": "button", "name": "Old"}},
        {"output": json.dumps({"is_error": True, "structured_content": {
            "action_preflight_failure": {"reason_code": "locator_not_found", "action_executed": False}}})},
        pause_runner, 4, 2,
    )) is None
    assert pause_runner.calls == ["mcp__chrome-devtools__take_snapshot", "mcp__chrome-devtools__resolve_locator"]

    # Permission revocation during post-action assertions must stop for review without repeating click.
    for assertion in (
        {"type": "url_contains", "origin": origin, "value": "/done"},
        {"type": "element_exists", "locator": {"origin": origin, "role": "status", "name": "Done"}},
    ):
        assert_book = {
            "name": "Assert revoke", "trigger_intent": "assert revoke",
            "steps": [
                {"tool": "mcp__chrome-devtools__new_page", "args_template": {"url": origin, "phantom": True}},
                {"tool": "mcp__chrome-devtools__click",
                 "args_template": {"pageOrigin": origin, "locator": {"origin": origin, "role": "button", "name": "Save"}},
                 "assertions": [assertion]},
            ],
        }
        class AssertRevokeRunner:
            lifecycle = SimpleNamespace(review_requested=False, pause_requested=False)
            calls = []
            async def replay_playbook_steps(self, entries):
                name = entries[0]["name"]
                self.calls.append(name)
                if name.endswith("new_page"):
                    return [{"status": "complete", "output": json.dumps({"structured_content": {"page_id": 9}})}]
                if name.endswith("click"):
                    return [{"status": "complete", "output": json.dumps({"status": "ok"})}]
                return [{"status": "blocked", "output": json.dumps({"status": "blocked", "reason_code": "permission_denied"})}]
        ar = AssertRevokeRunner()
        res = asyncio.run(replay_in_turn(assert_book, {}, ar))
        assert res["status"] == "needs_review"
        assert ar.calls.count("mcp__chrome-devtools__click") == 1

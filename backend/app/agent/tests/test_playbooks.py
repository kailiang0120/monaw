import asyncio
import json
import sqlite3
from types import SimpleNamespace

import pytest

from app.agent.database import Database
from app.agent.playbooks import (PlaybookStore, bind_parameters, get_successful_trace,
                                 compile_trace_with_llm, match_playbook, record_tool_attempt,
                                 replay_in_turn, replay_playbook, validate_playbook)
from app.agent.migrations.runner import apply_migrations


def fixture_playbook():
    return {"name": "Search", "trigger_intent": "Search for a term", "parameters_schema": {
        "type": "object", "properties": {"term": {"type": "string"}}, "required": ["term"]},
        "steps": [{"tool": "browser_fetch", "args_template": {"url": "https://example.com/?q={{term}}"}}]}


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
                               {"index": 9, "automation_id": "new", "control_type": "Edit", "value": "private field value"}]}}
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


def test_safe_locator_preflight_failure_gets_one_verified_gated_repair(monkeypatch):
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
        async def chat(self, **kwargs):
            self.calls += 1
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
                output = json.dumps({"status": "ok"})
            return [{"status": "complete", "output": output}]
    runner = Runner()
    result = asyncio.run(replay_in_turn(book, {}, runner))
    assert result["status"] == "ok"
    assert runner.llm_client.calls == 1
    assert [call["name"].rsplit("__", 1)[-1] for call in calls] == ["new_page", "click", "take_snapshot", "resolve_locator", "click"]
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
    book = {"name": "CAS test", "trigger_intent": "cas test", "parameters_schema": {"type": "object", "properties": {}},
            "steps": [{"tool": "mcp__chrome-devtools__new_page", "args_template": {"url": "https://example.test", "phantom": True}}]}
    created = store.save(book)
    updated = {**created, "steps": [{"tool": "mcp__chrome-devtools__new_page", "args_template": {"url": "https://example.test", "phantom": True}}]}
    healed = store.save(updated, created["id"], expected_version=created["version"], healed=True)
    assert healed["version"] == created["version"] + 1
    assert healed["last_healed_at"]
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

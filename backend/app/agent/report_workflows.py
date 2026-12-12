"""Versioned, explicit report workflows. Only a verified local trial can become a revision."""
from __future__ import annotations

import json
import threading
import uuid
from collections import Counter
from collections.abc import Callable
from datetime import date, datetime, timezone
from pathlib import Path

from pydantic import Field

from app.agent.database import Database
from app.agent.inventory import Decision, InventoryConfig, StrictModel, compare, digest
from app.agent.report_files import evidence_csv, prepare, prepare_result, verify_output

# Each native operation journals its own transactions. Serialize publication
# without holding an open SQLite transaction across the filesystem operation.
_publication_lock = threading.Lock()


class WorkflowBinding(StrictModel):
    workflow_id: str = Field(pattern="^[0-9a-f]{32}$")
    version: int = Field(ge=1)
    date_offset: int = Field(default=0, ge=-31, le=0)


class Trial(StrictModel):
    config: InventoryConfig
    business_date: date
    previous_run: str = ""
    binding: WorkflowBinding | None = None
    input_id: str = ""
    decisions: dict[str, Decision] = Field(default_factory=dict, max_length=500)
    confirm_write: bool = False


def _now():
    return datetime.now(timezone.utc).isoformat()


def _changes(findings, previous):
    open_risks = set(previous.get("open_risks", []))
    current_keys = {(row["sku"], row["location"]) for row in findings}
    for old in previous.get("findings", []):
        key = (old["sku"], old["location"])
        if key not in current_keys and digest(key) in open_risks:
            findings.append({"sku": key[0], "location": key[1], "shop": [], "warehouse": [], "rules": [],
                             "reason": "Previous stockout is missing from both reports.", "status": "review"})
    counts = Counter()
    for item in findings:
        key = digest([item["sku"], item["location"]])
        change = ""
        if item["status"] == "risk":
            change = "ongoing" if key in open_risks else "new"
            open_risks.add(key)
        elif key in open_risks and item["status"] != "review":
            change = "recovered"
            open_risks.remove(key)
        item["change"] = change
        counts[item["status"]] += 1
        if change:
            counts[change] += 1
    order = {"risk": 1, "difference": 2, "review": 3, "match": 4}
    findings.sort(key=lambda i: (0 if i["change"] == "new" else order[i["status"]], i["sku"]))
    return dict(counts), sorted(open_risks)


def summary(result):
    counts = result["counts"]
    baseline = result["baseline"] or "first batch"
    return (f"{result['business_date']} · Verified {len(result['findings'])} keys (baseline {baseline}). "
            f"{counts.get('new', 0)} new stockouts, {counts.get('ongoing', 0)} ongoing, "
            f"{counts.get('recovered', 0)} recovered, {counts.get('difference', 0)} other differences, "
            f"{counts.get('review', 0)} to review.")


def _version_doc(row):
    return {**dict(row), "config": InventoryConfig.model_validate_json(row["config"]).model_dump(mode="json"),
            "schedule_ready": bool(row["schedule_ready"])}


class ReportWorkflows:
    def __init__(self, db: Database):
        self.db = db

    def version(self, binding: WorkflowBinding):
        row = self.db.fetchone("SELECT * FROM report_versions WHERE workflow_id=? AND version=?",
                               (binding.workflow_id, binding.version))
        if not row:
            raise ValueError("This workflow version is unavailable. Select a verified version in the library.")
        return _version_doc(row)

    def versions(self):
        rows = self.db.fetchall("SELECT * FROM report_versions ORDER BY created_at DESC")
        return [_version_doc(row) for row in rows]

    def result(self, run_id: str):
        row = self.db.fetchone("SELECT result FROM report_runs WHERE id=?", (run_id,))
        if not row:
            raise ValueError("This verified result is unavailable. Run the comparison again.")
        result = json.loads(row["result"])
        if link := result.get("export_run"):
            result["output_undone"] = self.db.report_output_undone(link["run_id"], link["operation_id"])
        return result

    def history(self, workflow_id):
        rows = self.db.fetchall(
            """SELECT id, business_date, base_version, created_at, json_extract(result, '$.summary') AS summary
               FROM report_runs WHERE workflow_id=? ORDER BY created_at DESC LIMIT 50""", (workflow_id,))
        return [dict(row) for row in rows]

    def _baseline(self, workflow_id, key, day):
        row = self.db.fetchone(
            """SELECT result FROM report_runs WHERE workflow_id=? AND comparison_key=? AND business_date < ?
               ORDER BY business_date DESC, created_at DESC LIMIT 1""", (workflow_id, key, day))
        return json.loads(row["result"]) if row else {}

    def run(self, trial: Trial, *, guard: Callable[[], None] | None = None,
            scheduled_chat: str = "", scheduled_run_id: str | None = None):
        binding, config = trial.binding, trial.config
        verified = self.version(binding) if binding else None
        previous = self.result(trial.previous_run) if trial.previous_run else None
        workflow_id = (binding.workflow_id if binding else previous["workflow_id"] if previous else uuid.uuid4().hex)
        version = binding.version if binding else 0
        if previous and previous["workflow_id"] != workflow_id:
            raise ValueError("Reopen this workflow version before continuing.")
        allowed = previous["config"]["rules"] if previous else verified["config"]["rules"] if verified else {}
        if any(allowed.get(k) != v for k, v in config.rules.items()):
            raise ValueError("Confirm new rules against the current input rows first.")
        day = trial.business_date.isoformat()
        try:
            config, names, rows, hashes, directory = prepare(config, day, trial.confirm_write)
            input_id = digest([day, names, hashes, config.model_dump(exclude={"rules"})])
            if trial.decisions and trial.input_id != input_id:
                raise ValueError("The input changed. Run again and confirm the current rows.")
            findings = compare(config, rows["shop"], rows["warehouse"], trial.decisions)
            remembered = dict(config.rules)
            for key, decision in trial.decisions.items():
                if decision.remember:
                    remembered[key] = decision.value
                else:
                    remembered.pop(key, None)
            if len(remembered) > 500:
                raise ValueError("This workflow already has 500 rules.")
            config = config.model_copy(update={"rules": dict(sorted(remembered.items()))})
            one_off = {k: d.value for k, d in trial.decisions.items() if not d.remember}
            key = digest([config.model_dump(exclude={"output_dir"}), one_off])
            batch = digest([workflow_id, input_id, key])
            with _publication_lock:
                if guard:
                    guard()
                if binding:
                    self.version(binding)
                existing = self.db.fetchone("SELECT id FROM report_runs WHERE batch=?", (batch,))
                if existing:
                    cached = self.result(existing["id"])
                    if cached.get("output_undone"):
                        raise ValueError("The CSV was undone. Download the verified CSV from history instead.")
                    if cached["output"]:
                        verify_output(Path(cached["output"]), evidence_csv(cached))
                    with self.db.transaction() as conn:
                        if guard:
                            guard()
                        conn.execute("UPDATE report_runs SET tested_version=max(tested_version, ?) WHERE batch=?",
                                     (version, batch))
                    return {**cached, "duplicate": True}
                baseline = self._baseline(workflow_id, key, day)
                counts, open_risks = _changes(findings, baseline)
                result = {
                    "id": scheduled_run_id or uuid.uuid4().hex, "workflow_id": workflow_id, "base_version": version,
                    "business_date": day, "input_id": input_id, "config": config.model_dump(mode="json"),
                    "sources": names, "findings": findings, "counts": counts, "open_risks": open_risks,
                    "baseline": baseline.get("business_date", ""), "one_off": bool(one_off),
                    "status": "completed", "verification": "verified", "duplicate": False,
                }
                result["summary"] = summary(result)
                path, expected = prepare_result(directory, result, batch, trial.confirm_write)

                def save_result(conn):
                    if guard:
                        guard()
                    if binding:
                        self.version(binding)
                    config_json = json.dumps(result["config"], sort_keys=True)
                    conn.execute(
                        """INSERT INTO report_runs
                           (id, workflow_id, base_version, tested_version, business_date, created_at, config,
                            comparison_key, batch, result) VALUES (?,?,?,?,?,?,?,?,?,?)""",
                        (result["id"], workflow_id, version, version, day, _now(), config_json, key, batch,
                         json.dumps(result, ensure_ascii=False)))
                    if not one_off:
                        conn.execute("""UPDATE report_versions SET schedule_ready=1
                                     WHERE workflow_id=? AND config=? AND verified_date<>? AND schedule_ready=0""",
                                     (workflow_id, config_json, day))

                if path is None:
                    with self.db.transaction() as conn:
                        save_result(conn)
                else:
                    from app.agent.report_export import publish_export
                    publish_export(self.db, result, path, expected, save_result, confirm=trial.confirm_write,
                                   scheduled_chat=scheduled_chat, guard=guard)
                return result
        except (OSError, ValueError) as exc:
            baseline = self._baseline(workflow_id, digest([config.model_dump(exclude={"output_dir"}), {}]), day)
            suffix = f" Last valid date: {baseline['business_date']}." if baseline else ""
            raise ValueError(f"{exc}{suffix}") from exc

    def save(self, run_id: str, name: str, expected_version: int):
        result = self.result(run_id)
        if result["one_off"]:
            raise ValueError("Run again without temporary decisions to verify the rules you want to save.")
        workflow_id = result["workflow_id"]
        if not name.strip():
            raise ValueError("Name this workflow.")
        with self.db.transaction() as conn:
            current = conn.execute(
                "SELECT * FROM report_versions WHERE workflow_id=? ORDER BY version DESC LIMIT 1",
                (workflow_id,)).fetchone()
            if current and current["verified_run"] == run_id:
                return self.version(WorkflowBinding(workflow_id=workflow_id, version=current["version"]))
            proof = conn.execute("SELECT tested_version FROM report_runs WHERE id=?", (run_id,)).fetchone()
            if (current["version"] if current else 0) != expected_version or not proof or proof[0] != expected_version:
                raise ValueError("The workflow changed. Open the latest version and test again.")
            version = expected_version + 1
            config_json = json.dumps(result["config"], sort_keys=True)
            day = result["business_date"]
            ready = conn.execute("""SELECT 1 FROM report_runs WHERE workflow_id=? AND config=?
                                 AND business_date<>? AND json_extract(result, '$.one_off')=0 LIMIT 1""",
                                 (workflow_id, config_json, day)).fetchone()
            conn.execute("""INSERT INTO report_versions
                         (workflow_id, version, name, config, verified_run, verified_date, schedule_ready, created_at)
                         VALUES (?,?,?,?,?,?,?,?)""",
                         (workflow_id, version, name.strip(), config_json, run_id, day, bool(ready), _now()))
        return self.version(WorkflowBinding(workflow_id=workflow_id, version=version))

    def delete(self, workflow_id):
        with _publication_lock, self.db.transaction() as conn:
            conn.execute("DELETE FROM report_versions WHERE workflow_id=?", (workflow_id,))
            conn.execute("DELETE FROM report_runs WHERE workflow_id=?", (workflow_id,))

    def scheduled(self, binding: WorkflowBinding, day: date, workspace: str, *,
                  guard: Callable[[], None] | None = None, conversation_id: str = "",
                  durable_run_id: str | None = None):
        version = self.version(binding)
        config = InventoryConfig.model_validate(version["config"])
        if config.sample or not workspace or config.workspace_dir != workspace:
            raise ValueError("Select a verified file workflow with the same workspace.")
        if not version["schedule_ready"]:
            raise ValueError("Test this workflow on a second business date before scheduling.")
        result = self.run(Trial(binding=binding, config=config, business_date=day), guard=guard,
                          scheduled_chat=conversation_id, scheduled_run_id=durable_run_id)
        return {
            "summary": f"{version['name']} v{binding.version} · {result['summary']}\n{result['output']}",
            "notify": not result["duplicate"] and bool(result["counts"].get("new") or result["counts"].get("review")),
            "report_run_id": result["id"],
            "duplicate": result["duplicate"],
        }

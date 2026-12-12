ALTER TABLE scheduled_tasks ADD COLUMN workflow_binding TEXT NOT NULL DEFAULT '';
ALTER TABLE scheduled_task_runs ADD COLUMN workflow_binding TEXT NOT NULL DEFAULT '';
ALTER TABLE scheduled_task_runs ADD COLUMN business_date TEXT NOT NULL DEFAULT '';

CREATE TABLE report_versions (
    workflow_id TEXT NOT NULL,
    version INTEGER NOT NULL,
    name TEXT NOT NULL,
    config TEXT NOT NULL,
    verified_run TEXT NOT NULL,
    verified_date TEXT NOT NULL,
    schedule_ready INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    PRIMARY KEY (workflow_id, version)
);

CREATE TABLE report_runs (
    id TEXT PRIMARY KEY,
    workflow_id TEXT NOT NULL,
    base_version INTEGER NOT NULL,
    tested_version INTEGER NOT NULL,
    business_date TEXT NOT NULL,
    created_at TEXT NOT NULL,
    config TEXT NOT NULL,
    comparison_key TEXT NOT NULL,
    batch TEXT NOT NULL UNIQUE,
    result TEXT NOT NULL
);
CREATE INDEX report_history ON report_runs(workflow_id, comparison_key, business_date DESC, created_at DESC);
CREATE INDEX report_retention ON report_runs(created_at);

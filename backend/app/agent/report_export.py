"""Publish a deterministic CSV through the native write, task and Undo journals."""
from __future__ import annotations

import json
from dataclasses import dataclass
from pathlib import Path

from app.agent import report_files, run_context
from app.agent.approval_broker import approve_ticket, get_ticket, ticket_validation_error
from app.agent.conversation_workspace import reset_workspace_dir, set_workspace_dir
from app.agent.durable.operation_execution import (
    prepare_tool_operation, reset_current_operation_execution, set_current_operation_execution,
)
from app.agent.durable.turn_run import create_durable_run
from app.agent.harness.task_progress import TaskProgress
from app.agent.harness.tool_protocol import ToolCallResult
from app.agent.harness.workers import resource_lock
from app.agent.inventory import digest
from app.agent.ui_events import publish_ui_event
from app.skills.filesystem import file_ops


@dataclass(frozen=True)
class _ExportCall:
    operation_id: str
    call_id: str
    arguments: dict
    tool_name: str = "fs_write"


def _write_csv(operation, path: Path, expected: bytes, confirm: bool, guard):
    """Allow only a create. Bind any explicit desktop confirmation to these exact bytes."""
    resolved = file_ops._resolve_path(str(path))
    if resolved != path or path.exists():
        raise ValueError(f"Cannot create {path.name}. Check the output folder and existing files.")
    request = dict(path=str(path), content=expected.decode("utf-8"), overwrite=False,
                   create_parents=False, encoding="utf-8", dry_run=False)
    plan, _, _ = file_ops._p3_plan_file_write(
        path=path, operation="write", request=request, after_bytes=expected, encoding="utf-8", read_authorized=True,
    )
    if plan.operands[0].before.exists:
        raise ValueError(f"Cannot replace an existing file: {path.name}.")

    def write():
        if guard:
            guard()
        operation.begin_effect()
        return file_ops.file_write(**request, _expected_binding_digest=plan.binding_digest)

    raw = write()
    payload = json.loads(raw)
    if payload.get("status") in {"pending_approval", "pending_access_grant"}:
        accepted = operation.note_pending_preflight(raw)
        ticket = get_ticket(payload.get("ticket_id", ""))
        if not (
            accepted and confirm and run_context.current_interactive()
            and run_context.current_execution_source() == "desktop"
            and payload.get("status") == "pending_approval" and payload.get("preview") == plan.to_preview_dict()
            and ticket and not ticket_validation_error(
                ticket, expected_session_id=run_context.current_control_session_id(),
                expected_conversation_id=run_context.current_conversation_id(), expected_execution_source="desktop",
            )
            and approve_ticket(payload["ticket_id"], resolved_by="manual_report_export")
        ):
            operation.preflight_rejected("approval_rejected")
            raise ValueError("Check the current file permissions and confirm this export again.")
        raw = write()
        payload = json.loads(raw)
    operation.settle(raw)
    if payload.get("status") != "ok" or payload.get("verification_result") != "completed":
        raise ValueError(f"CSV write was not verified ({payload.get('reason_code') or 'operation failed'}). "
                         "Check the export chat and file permissions.")


def _export_chat(db, result, workspace, owner, scheduled_chat):
    if run_context.current_execution_source() == "scheduled":
        chat = db.get_conversation(scheduled_chat)
        if not chat or chat["workspace_dir"] != workspace or run_context.current_interactive():
            raise ValueError("The scheduled export workspace is unavailable.")
        return scheduled_chat
    if scheduled_chat or run_context.current_execution_source() != "desktop" or not run_context.current_interactive():
        raise ValueError("Use the desktop report workflow to start this export.")
    chat_id = "report_" + digest([result["workflow_id"], workspace, owner])[:32]
    chat = db.create_conversation(chat_id, f"Inventory comparison · {result['business_date']}", workspace)
    # A user may have continued in that conversation or moved it to a different workspace.
    active = db.fetchone("""SELECT 1 FROM task_progress WHERE conversation_id=? AND active=1
                            AND json_extract(state_json,'$.status') <> 'complete'""", (chat_id,))
    if chat["workspace_dir"] != workspace or active:
        chat_id = "report_" + result["id"]
        db.create_conversation(chat_id, f"Inventory comparison · {result['business_date']}", workspace)
    return chat_id


def publish_export(db, result, path, expected, save_result, *, confirm, scheduled_chat, guard):
    workspace = result["config"]["workspace_dir"]
    session = run_context.current_control_session_id()
    owner = run_context.current_principal_id() or session
    source = run_context.current_execution_source()
    chat_id = _export_chat(db, result, workspace, owner, scheduled_chat)
    # A shared, server-generated ID lets chat deletion detach this report
    # before removing the underlying operations and snapshots.
    run = create_durable_run(
        db=db, run_id=result["id"], conversation_id=chat_id, execution_source=source, principal_id=owner,
        control_session_id=session, workspace_dir=workspace, checkpoint_files=False,
    )
    chat_token = run_context.set_current_conversation_id(chat_id)
    workspace_token = set_workspace_dir(workspace)
    goal = f"Compare inventory for {result['business_date']} and save the verified CSV."
    progress = None
    proof_ids = []
    step = {
        "id": "export", "kind": "file_change", "description": goal, "targets": [str(path)],
        "criteria": "The saved CSV matches the verified comparison.",
    }
    try:
        run.persist_recovery_input(chat_id, goal)
        progress = TaskProgress(db, chat_id, goal, workspace)
        progress.update([step], new_task=bool(progress.data["steps"]))
        operation = prepare_tool_operation(run, tool_name="fs_write", trusted_builtin=True)
        with resource_lock("filesystem"):
            token = set_current_operation_execution(operation)
            try:
                _write_csv(operation, path, expected, confirm, guard)
            except Exception:
                operation.settle(None, cancelled=True)
                raise
            finally:
                reset_current_operation_execution(token)
        call = _ExportCall(operation.operation_id, operation.operation_id, {"path": str(path)})
        # Keep source rows and generated CSV bytes out of chat, tool history and task state.
        output = {"status": "ok", "path": str(path), "verification_result": "completed", **result["evidence"]}
        response = ToolCallResult(call.call_id, call.tool_name, "ok", json.dumps(output), normalized_output=output)
        proof_ids.append(progress.record(call, response, run)["id"])
        report_files.verify_output(path, expected)
        result["export_run"] = dict(run_id=run.run_id, conversation_id=chat_id,
                                    operation_id=operation.operation_id, source=source)

        def complete(conn):
            progress.update([{**step, "status": "done", "evidence_ids": proof_ids}], connection=conn)
            save_result(conn)
            run.finalize_in_transaction(conn, "complete")

        with progress.completion_commit():
            db.persist_turn_messages(run.turn_id, chat_id, [
                {"role": "user", "content": goal},
                {"role": "assistant", "content": f"{result['summary']}\n{path}", "tool_calls": [
                    {"tool_name": call.tool_name, "input": json.dumps(call.arguments), "output": response.output},
                ]},
            ], before_commit=complete)
    except Exception:
        reason = "Report verification did not finish. Check the export folder before retrying."
        try:
            if progress:
                progress.update([{**step, "status": "failed", "reason": reason, "evidence_ids": proof_ids}],
                                status="blocked", reason=reason)
                db.persist_turn_messages(run.turn_id, chat_id, [
                    {"role": "user", "content": goal}, {"role": "assistant", "content": reason, "status": "error"},
                ])
        finally:
            run.finalize("error", checkpoint_files=False)
        raise
    finally:
        reset_workspace_dir(workspace_token)
        run_context.reset_current_conversation_id(chat_token)
    publish_ui_event("conversation.changed", {"conversation_id": chat_id, "run_id": run.run_id,
                                              "action": "messages_changed"})

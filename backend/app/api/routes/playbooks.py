from __future__ import annotations

from fastapi import APIRouter, HTTPException, Request
from fastapi.responses import JSONResponse
from pydantic import BaseModel

from app.agent.database import get_db
from app.agent.playbooks import PlaybookStore, compile_trace_with_llm, validate_playbook

router = APIRouter(prefix="/playbooks", tags=["playbooks"])


class PlaybookPayload(BaseModel):
    run_id: str | None = None
    name: str | None = None
    trigger_intent: str | None = None
    parameters_schema: dict | None = None
    steps: list[dict] | None = None


@router.get("")
def list_playbooks():
    return PlaybookStore(get_db()).list()


@router.get("/compile-eligibility/{run_id}")
def compile_eligibility(run_id: str, request: Request):
    from app.api.routes.runs import _authorized_scope_and_snapshot
    from app.agent.playbooks import get_successful_trace

    scope, snapshot = _authorized_scope_and_snapshot(run_id, request)
    session_id = str(request.state.control_session.session_id or "")
    if scope.get("control_session_id") != session_id:
        raise HTTPException(403, "Compile this run from the control session that created it")
    if str(snapshot.get("status") or "") != "completed":
        return {"eligible": False, "reason": "Run has not completed successfully"}
    trace = get_successful_trace(run_id)
    if trace is None or trace.get("control_session_id") != session_id:
        return {"eligible": False, "reason": "No recent successful tool trace is available"}
    if trace.get("compile_blocker"):
        return {"eligible": False, "reason": trace["compile_blocker"]}
    if not trace.get("steps"):
        return {"eligible": False, "reason": "Run has no supported actions to compile"}
    try:
        validate_playbook({"name": "Eligibility check", "trigger_intent": trace["trigger_intent"],
                           "parameters_schema": {"type": "object", "properties": {}}, "steps": trace["steps"]})
    except ValueError as exc:
        return {"eligible": False, "reason": str(exc)}
    return {"eligible": True, "reason": ""}


@router.get("/{playbook_id}")
def get_playbook(playbook_id: str):
    item = PlaybookStore(get_db()).get(playbook_id)
    if item is None:
        raise HTTPException(404, "Playbook not found")
    return item


@router.post("/compile")
async def compile_playbook(payload: PlaybookPayload, request: Request):
    try:
        body = payload.model_dump(exclude_none=True)
        if payload.run_id:
            from app.api.routes.runs import _authorized_scope_and_snapshot
            from app.agent.playbooks import get_successful_trace
            scope, snapshot = _authorized_scope_and_snapshot(payload.run_id, request)
            if scope.get("control_session_id") != str(request.state.control_session.session_id or ""):
                raise HTTPException(403, "Compile this run from the control session that created it")
            if str(snapshot.get("status") or "") != "completed":
                raise HTTPException(409, "Only successfully completed runs can be compiled")
            trace = get_successful_trace(payload.run_id)
            if not trace:
                raise HTTPException(404, "No recent successful tool trace is available for this run")
            if trace.get("compile_blocker"):
                raise HTTPException(422, f"This run cannot be compiled: {trace['compile_blocker']}")
            if not trace.get("steps"):
                raise HTTPException(404, "No recent successful tool trace is available for this run")
            if trace.get("control_session_id") != scope.get("control_session_id"):
                raise HTTPException(403, "Trace belongs to a different control session")
            intent = payload.trigger_intent or trace["trigger_intent"]
            from app.agent.runtime import get_runtime
            from app.agent.settings_store import build_runtime_namespace, load_agent_settings
            from app.config import settings

            runtime = get_runtime(build_runtime_namespace(settings, load_agent_settings(settings)))
            body = await compile_trace_with_llm(
                trace,
                runtime.turn_loop.llm_client,
                name=payload.name or (intent[:160] or "Compiled playbook"),
                trigger_intent=intent,
            )
            if payload.parameters_schema:
                body["parameters_schema"] = payload.parameters_schema
        return PlaybookStore(get_db()).save(body)
    except ValueError as exc:
        raise HTTPException(422, str(exc)) from exc


@router.post("/import")
def import_playbook(payload: dict):
    try:
        return PlaybookStore(get_db()).save(payload)
    except ValueError as exc:
        raise HTTPException(422, str(exc)) from exc


@router.get("/{playbook_id}/export")
def export_playbook(playbook_id: str):
    item = PlaybookStore(get_db()).get(playbook_id)
    if item is None:
        raise HTTPException(404, "Playbook not found")
    return JSONResponse(item, headers={"Content-Disposition": f'attachment; filename="{playbook_id}.playbook.json"'})


@router.delete("/{playbook_id}")
def delete_playbook(playbook_id: str):
    if not PlaybookStore(get_db()).delete(playbook_id):
        raise HTTPException(404, "Playbook not found")
    return {"deleted": True}

"""Explicit desktop actions for local report trials, verified revisions and evidence."""
from fastapi import APIRouter, HTTPException, Request, Response
from pydantic import Field

from app.agent.database import get_db
from app.agent.inventory import StrictModel
from app.agent.report_files import evidence_csv
from app.agent.report_workflows import ReportWorkflows, Trial
from app.agent import run_context
from app.agent.runtime_paths import WORKSPACE_DIR

router = APIRouter(prefix="/reports")


class SaveVersion(StrictModel):
    run_id: str
    name: str = Field(min_length=1, max_length=120)
    expected_version: int = Field(ge=0)


@router.get("/library")
def library():
    return {"versions": ReportWorkflows(get_db()).versions(), "workspace_dir": str(WORKSPACE_DIR)}


@router.post("/trial")
def trial(body: Trial, request: Request):
    session = request.state.control_session
    session_token = run_context.set_current_control_session_id(session.session_id)
    owner_token = run_context.set_current_principal_id(session.profile_id or session.session_id)
    profile_token = run_context.set_current_permission_profile_id("desktop-current")
    try:
        return ReportWorkflows(get_db()).run(body)
    except (ValueError, OSError) as exc:
        raise HTTPException(422, str(exc)) from exc
    finally:
        run_context.reset_current_permission_profile_id(profile_token)
        run_context.reset_current_principal_id(owner_token)
        run_context.reset_current_control_session_id(session_token)


@router.post("/versions")
def save_version(body: SaveVersion):
    try:
        return ReportWorkflows(get_db()).save(body.run_id, body.name, body.expected_version)
    except ValueError as exc:
        raise HTTPException(409, str(exc)) from exc


@router.get("/history/{workflow_id}")
def history(workflow_id: str):
    return ReportWorkflows(get_db()).history(workflow_id)


@router.get("/results/{run_id}")
def result(run_id: str):
    try:
        return ReportWorkflows(get_db()).result(run_id)
    except ValueError as exc:
        raise HTTPException(404, str(exc)) from exc


@router.get("/results/{run_id}/csv")
def download(run_id: str):
    return Response(evidence_csv(result(run_id)), media_type="text/csv",
                    headers={"Content-Disposition": 'attachment; filename="inventory.csv"'})


@router.delete("/versions/{workflow_id}", status_code=204)
def delete_workflow(workflow_id: str):
    ReportWorkflows(get_db()).delete(workflow_id)
    return Response(status_code=204)

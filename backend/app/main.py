import asyncio
from contextlib import asynccontextmanager
import logging
from app import __version__
from app.agent.action_security.sensitive_data import install_logging_redaction

install_logging_redaction()
import uuid

from fastapi import FastAPI, Request
from fastapi import HTTPException
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware

from app.api.errors import (
    http_exception_handler,
    unhandled_exception_handler,
    validation_exception_handler,
)
from app.api.routes import router
from app.config import settings
from app.agent.data_lifecycle import enforce_runtime_retention
from app.agent.output_workspace import configured_screenshots_dir
from app.agent.observability.recorder import get_observability_recorder, install_logging_handler
from app.agent.workspace_instructions import ensure_workspace_instruction_file
from app.agent.settings_store import load_agent_settings
from app.security.request_limits import RequestSizeLimitMiddleware
from app.startup_security import validate_startup_security

logger = logging.getLogger(__name__)
install_logging_handler()
RETENTION_INTERVAL_SECONDS = 6 * 60 * 60


def _split_csv_setting(value: str) -> list[str]:
    return [part.strip() for part in str(value or "").split(",") if part.strip()]


async def _retention_loop(app: FastAPI, stop_event: asyncio.Event) -> None:
    while not stop_event.is_set():
        try:
            await asyncio.wait_for(stop_event.wait(), timeout=RETENTION_INTERVAL_SECONDS)
        except asyncio.TimeoutError:
            try:
                app.state.retention_status = await asyncio.to_thread(enforce_runtime_retention)
            except Exception:
                logger.exception("periodic runtime retention failed")
                app.state.retention_status = {"error": "runtime retention failed"}


async def _start_mcp_runtime(app: FastAPI) -> None:
    try:
        from app.skills.mcp_bridge.connection import restart_enabled_mcp_servers

        agent_settings = load_agent_settings(settings)
        statuses = await asyncio.to_thread(restart_enabled_mcp_servers, agent_settings)
        app.state.mcp_status = {
            "running": True,
            "state": "ready",
            "startup_error": "",
            "servers": statuses,
        }
    except Exception as exc:
        error = str(exc) or exc.__class__.__name__
        app.state.mcp_status = {
            "running": False,
            "state": "failed",
            "startup_error": error,
            "servers": [],
        }
        logger.exception("mcp: failed to start enabled servers")


@asynccontextmanager
async def lifespan(app: FastAPI):
    validate_startup_security()
    # Recovery must establish process ownership and hand off provably dead
    # durable runs before any background worker can dispatch new work.
    from app.agent.durable.recovery import get_owner_instance_id, recover_startup_runs

    owner_instance_id = get_owner_instance_id()
    app.state.durable_recovery_status = {
        "state": "complete",
        "owner_instance_id": owner_instance_id,
        "report": recover_startup_runs(recovery_owner_instance_id=owner_instance_id),
    }
    ensure_workspace_instruction_file()
    try:
        configured_screenshots_dir()
    except OSError:
        logger.exception("could not create the browser screenshots folder")
    try:
        app.state.retention_status = enforce_runtime_retention()
    except Exception:
        app.state.retention_status = {"error": "runtime retention failed"}
        logger.exception("runtime retention failed")
    retention_stop = asyncio.Event()
    retention_task = asyncio.create_task(_retention_loop(app, retention_stop), name="runtime-retention")
    scheduler_service = None
    app.state.scheduler_status = {"running": False, "startup_error": ""}
    app.state.telegram_status = {"configured": bool(settings.telegram_bot_token), "running": False, "startup_error": ""}
    app.state.mcp_status = {"running": False, "state": "starting", "startup_error": "", "servers": []}
    mcp_startup_task = asyncio.create_task(_start_mcp_runtime(app), name="mcp-runtime-startup")
    try:
        from app.agent.scheduler import ScheduledTaskService
        from app.integrations.telegram.agent_bridge import build_runtime_settings

        scheduler_service = ScheduledTaskService(settings_factory=build_runtime_settings)
        await scheduler_service.start()
        app.state.scheduler_status = {"running": True, "startup_error": ""}
    except Exception:
        scheduler_service = None
        app.state.scheduler_status = {"running": False, "startup_error": "scheduled task service failed to start"}
        logger.exception("scheduled-tasks: failed to start")

    telegram_started = False
    if settings.telegram_bot_token:
        try:
            from app.integrations.telegram.service import start_telegram_bot

            telegram_started = await start_telegram_bot(settings.telegram_bot_token)
            if not telegram_started:
                app.state.telegram_status = {
                    "configured": True,
                    "running": False,
                    "startup_error": "telegram bot did not start",
                }
                logger.error("Telegram bot did not start; check token, network, and allowlist settings.")
            else:
                app.state.telegram_status = {"configured": True, "running": True, "startup_error": ""}
        except Exception:
            telegram_started = False
            app.state.telegram_status = {
                "configured": True,
                "running": False,
                "startup_error": "telegram bot startup failed",
            }
            logger.exception("Telegram bot startup failed.")
    try:
        yield
    finally:
        retention_stop.set()
        retention_task.cancel()
        await asyncio.gather(retention_task, return_exceptions=True)
        mcp_startup_task.cancel()
        await asyncio.gather(mcp_startup_task, return_exceptions=True)
        try:
            from app.skills.mcp_bridge.connection import reset_mcp_runtime

            await asyncio.to_thread(reset_mcp_runtime)
        except Exception:
            logger.exception("mcp: failed to stop runtime")
        if scheduler_service is not None:
            await scheduler_service.stop()
        if telegram_started:
            try:
                from app.integrations.telegram.service import stop_telegram_bot

                await stop_telegram_bot()
            except Exception:
                logger.exception("Telegram bot shutdown failed.")


app = FastAPI(
    title="Monaw Agent API",
    version=__version__,
    lifespan=lifespan,
    docs_url=None,
    redoc_url=None,
    openapi_url=None,
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=_split_csv_setting(settings.cors_allow_origins),
    allow_origin_regex=settings.cors_allow_origin_regex or None,
    allow_credentials=False,
    allow_methods=["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
    # Idempotency-Key (scheduled Run now and file mutations) and Last-Event-ID
    # (resuming the event stream) are sent by the app; a missing header fails
    # the preflight and the browser reports "Failed to fetch".
    allow_headers=["Authorization", "Content-Type", "Idempotency-Key", "Last-Event-ID"],
)
app.add_middleware(RequestSizeLimitMiddleware)

app.add_exception_handler(HTTPException, http_exception_handler)
app.add_exception_handler(RequestValidationError, validation_exception_handler)
app.add_exception_handler(Exception, unhandled_exception_handler)

app.include_router(router, prefix="/api")


@app.middleware("http")
async def observability_exception_middleware(request: Request, call_next):
    request_id = request.headers.get("x-request-id", "").strip()[:128] or uuid.uuid4().hex
    request.state.request_id = request_id
    try:
        response = await call_next(request)
        response.headers["X-Request-Id"] = request_id
        return response
    except Exception as exc:
        get_observability_recorder().log_error(
            message=str(exc),
            logger_name=__name__,
            module="main",
            error_type=type(exc).__name__,
            metadata={
                "method": request.method,
                "path": request.url.path,
            },
        )
        raise


@app.get("/health")
async def health():
    return {"status": "ok"}


if __name__ == "__main__":
    import uvicorn
    uvicorn.run("app.main:app", host="127.0.0.1", port=settings.port, reload=False)

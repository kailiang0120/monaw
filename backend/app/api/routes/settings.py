import asyncio
import logging
from collections.abc import Coroutine
from typing import Any

from fastapi import APIRouter, HTTPException, Request

from app.agent.controller_policy import (
    AppEntry,
    PermissionMode,
    add_allowlisted_app,
    load_policy,
    remove_allowlisted_app,
    save_policy,
    set_permission_mode,
)
from app.agent.local_model_check import check_payload, discover_payload
from app.agent.model_catalog import model_options_payload
from app.agent.model_registry import FIRST_LOCAL_SERVICE_ID
from app.agent.settings_store import (
    api_settings_payload,
    check_local_services,
    load_agent_settings,
    local_api_keys,
    merge_agent_settings,
    save_agent_settings,
    settings_version,
    telegram_allowlists,
)
from app.agent.ui_events import publish_ui_event
from app.agent.speech_to_text import speech_to_text_status
from app.agent.workspace_instructions import (
    reset_workspace_instruction_file,
    save_workspace_instruction_content,
    workspace_instruction_payload,
)
from app.config import settings
from app.schemas import (
    AgentSettingsPayload,
    AppEntryCreate,
    AppEntryOut,
    ControllerPolicyOut,
    ControllerPolicyMarkdownPayload,
    ControllerPolicyUpdate,
    LocalModelDiscoveryPayload,
    LocalModelRequest,
    LocalModelTestPayload,
    LocalModelTestRequest,
    ModelOptionsPayload,
    OkResponse,
    SettingsUpdate,
    SpeechToTextStatusPayload,
    WorkspaceInstructionsPayload,
    WorkspaceInstructionsUpdate,
)
from app.skills.mcp_bridge.connection import restart_enabled_mcp_servers

router = APIRouter()
logger = logging.getLogger(__name__)
_TELEGRAM_ALLOWLISTS = ("telegram_allowed_user_ids", "telegram_allowed_chat_ids")


def reset_runtime_cache(*, reset_mcp: bool = True) -> None:
    from app.agent.runtime import reset_runtime_cache as runtime_reset

    runtime_reset(reset_mcp=reset_mcp)


def _browser_connection_changed(current, updated) -> bool:
    """The built-in browser server is started with the extension port."""
    return current.browser.extension_port != updated.browser.extension_port


def _normalize_permission_mode(value: str) -> str:
    return "custom" if value == "user_config" else value


def _settings_patch_from_body(body: SettingsUpdate) -> dict:
    patch: dict = {}
    if body.llm is not None:
        patch["llm"] = body.llm.model_dump(exclude_unset=True)
    if body.speech_to_text is not None:
        patch["speech_to_text"] = body.speech_to_text.model_dump(exclude_unset=True)
    if body.mcp is not None:
        patch["mcp"] = body.mcp.model_dump(exclude_unset=True)
    if body.browser is not None:
        patch["browser"] = body.browser.model_dump(exclude_unset=True)
    if body.memory is not None:
        patch["memory"] = body.memory.model_dump(exclude_unset=True)
    if body.tools is not None:
        patch["tools"] = body.tools.model_dump(exclude_unset=True)
    if body.permissions is not None:
        permissions = body.permissions.model_dump(exclude_unset=True)
        if "mode" in permissions:
            permissions["mode"] = _normalize_permission_mode(permissions["mode"])
        patch["permissions"] = permissions
    if body.sandbox is not None:
        patch["sandbox"] = body.sandbox.model_dump(exclude_unset=True)
    if body.identity is not None:
        patch["identity"] = body.identity.model_dump(exclude_unset=True)
    if body.execution_detail is not None:
        patch["execution_detail"] = body.execution_detail

    if (
        body.model_provider is not None
        or body.model_name is not None
        or body.reasoning_effort is not None
    ):
        patch.setdefault("llm", {})
        if body.model_provider is not None:
            patch["llm"]["provider"] = body.model_provider
        if body.model_name is not None:
            patch["llm"]["model_name"] = body.model_name
        if body.reasoning_effort is not None:
            patch["llm"]["reasoning_effort"] = body.reasoning_effort

    if body.controller_permission_mode is not None:
        patch.setdefault("permissions", {})
        patch["permissions"]["mode"] = _normalize_permission_mode(body.controller_permission_mode)

    return patch


@router.put("/settings", response_model=AgentSettingsPayload)
async def update_settings(body: SettingsUpdate):
    changed = False
    runtime_changed = False
    mcp_changed = False
    telegram_changed = False
    patch = _settings_patch_from_body(body)
    current = load_agent_settings(settings)
    current_version = settings_version(current)
    if body.expected_settings_version is not None and body.expected_settings_version != current_version:
        raise HTTPException(
            status_code=409,
            detail={
                "code": "settings_version_conflict",
                "message": "Settings were changed by another session. Reload settings and try again.",
                "details": {
                    "current_settings_version": current_version,
                },
            },
        )
    # The Settings dialog sends both lists on every save. Keep only a changed one,
    # so an untouched list goes on following the environment.
    for name, saved in zip(_TELEGRAM_ALLOWLISTS, telegram_allowlists(settings, current)):
        value = getattr(body, name)
        if value is None or value.strip() == saved.strip():
            continue
        from app.integrations.telegram.bridge import _parse_id_set
        try:
            _parse_id_set(value, setting_name=name)
        except RuntimeError as exc:
            raise HTTPException(400, str(exc)) from None
        patch[name] = value.strip()
        telegram_changed = True
    updated = current
    if patch:
        try:
            check_local_services((patch.get("llm") or {}).get("local_services") or [])
        except ValueError as exc:
            raise HTTPException(400, str(exc)) from None
        try:
            updated = merge_agent_settings(current, patch)
        except ValueError:
            raise HTTPException(400, "Invalid settings change; use MCP credential controls for secret fields and preserve server identity") from None
        if updated != current:
            save_agent_settings(updated)
            changed = True
            changed_sections = {
                section
                for section in patch
                if getattr(updated, section) != getattr(current, section)
            }
            # Execution detail affects the desktop presentation only, so it
            # should not flush the agent runtime cache or alter authorization.
            runtime_changed = bool(changed_sections - {"execution_detail", *_TELEGRAM_ALLOWLISTS})
            mcp_changed = "mcp" in changed_sections or _browser_connection_changed(current, updated)
            if "memory" in changed_sections:
                from app.agent.memory_store import get_memory_store
                get_memory_store(settings=updated)

    def assign_if_changed(name: str, value: str | None, *, default: str | None = None) -> bool:
        if value is None:
            return False
        next_value = value if value or default is None else default
        if getattr(settings, name) == next_value:
            return False
        setattr(settings, name, next_value)
        return True

    if body.model_provider is not None and assign_if_changed("model_provider", body.model_provider):
        changed = True
        runtime_changed = True
    if assign_if_changed("openai_api_key", body.openai_api_key):
        changed = True
        runtime_changed = True
    if assign_if_changed("google_api_key", body.google_api_key):
        changed = True
        runtime_changed = True
    if body.local_api_keys is not None:
        keys = {**settings.local_api_keys, **body.local_api_keys}
        if keys != settings.local_api_keys:
            settings.local_api_keys = keys
            changed = True
            runtime_changed = True
    if "local_services" in (patch.get("llm") or {}):
        # A removed service takes its key with it. IDs are not reused, except the first one.
        kept = {service.id for service in updated.llm.local_services}
        settings.local_api_keys = {key: value for key, value in settings.local_api_keys.items() if key in kept}
        if FIRST_LOCAL_SERVICE_ID not in kept:
            settings.local_api_key = ""
    if assign_if_changed("tavily_api_key", body.tavily_api_key):
        changed = True
        runtime_changed = True
    if assign_if_changed("keenable_api_key", body.keenable_api_key):
        changed = True
        runtime_changed = True
    if assign_if_changed("telegram_bot_token", body.telegram_bot_token):
        changed = True
        runtime_changed = True
        telegram_changed = True
    if assign_if_changed("model_name", body.model_name):
        changed = True
        runtime_changed = True
    if assign_if_changed("reasoning_effort", body.reasoning_effort):
        changed = True
        runtime_changed = True
    if body.controller_permission_mode is not None:
        mapped = (
            PermissionMode.USER_CONFIG
            if body.controller_permission_mode in {"custom", "user_config"}
            else PermissionMode(body.controller_permission_mode)
        )
        set_permission_mode(mapped)
    if changed:
        if mcp_changed:
            from app.security.mcp_credentials import prune_references
            prune_references(updated.mcp.servers)
        logger.info(
            "Settings updated provider=%s model=%s reasoning=%s runtime_changed=%s mcp_changed=%s",
            updated.llm.provider,
            updated.llm.model_name,
            updated.llm.reasoning_effort,
            runtime_changed,
            mcp_changed,
        )
        if runtime_changed or mcp_changed:
            reset_runtime_cache(reset_mcp=mcp_changed)
        if mcp_changed:
            mcp_statuses = restart_enabled_mcp_servers(updated) or []
            publish_ui_event(
                "mcp.changed",
                {
                    "reason": "settings_updated",
                    "servers": [
                        {
                            "name": item.get("name", ""),
                            "connected": bool(item.get("connected", False)),
                            "state": item.get("state", ""),
                            "tool_count": int(item.get("tool_count", 0) or 0),
                            "last_error": item.get("last_error"),
                            "unhealthy_reason": item.get("unhealthy_reason"),
                            "startup_phase": item.get("startup_phase", ""),
                        }
                        for item in mcp_statuses
                        if isinstance(item, dict)
                    ],
                },
            )
        if telegram_changed:
            try:
                from app.integrations.telegram.service import restart_telegram_bot

                await restart_telegram_bot(settings.telegram_bot_token)
            except Exception:
                logger.exception("Failed to restart Telegram bot after settings update.")
        publish_ui_event("settings.changed", {"settings_version": settings_version(updated)})
    return api_settings_payload(settings, updated)


@router.get("/settings", response_model=AgentSettingsPayload)
async def get_settings():
    return api_settings_payload(settings, load_agent_settings(settings))


@router.get("/settings/model-options", response_model=ModelOptionsPayload)
async def get_model_options():
    llm = load_agent_settings(settings).llm
    return await asyncio.to_thread(model_options_payload, llm.custom_models, settings=settings, llm=llm)


async def _until_disconnected(request: Request, check: Coroutine[Any, Any, dict]) -> dict:
    """Stop a check the user cancelled, so their model server stops working on it too."""
    async def disconnected() -> None:
        # Request.is_disconnected() never reports it behind the app's HTTP middleware.
        while (await request.receive())["type"] != "http.disconnect":
            pass
    task, gone = asyncio.create_task(check), asyncio.create_task(disconnected())
    try:
        await asyncio.wait({task, gone}, return_when=asyncio.FIRST_COMPLETED)
        if not task.done():
            raise HTTPException(499, "The check was cancelled.")
        return task.result()
    finally:
        task.cancel()
        gone.cancel()
        await asyncio.gather(task, gone, return_exceptions=True)


def _saved_local_service(service_id: str):
    service = next((item for item in load_agent_settings(settings).llm.local_services if item.id == service_id), None)
    return service, local_api_keys(settings).get(service_id, "") if service is not None else ""


@router.post("/settings/local-models/discover", response_model=LocalModelDiscoveryPayload)
async def discover_local_models(body: LocalModelRequest, request: Request):
    return await _until_disconnected(
        request, discover_payload(body, *_saved_local_service(body.service_id)),
    )


@router.post("/settings/local-models/test", response_model=LocalModelTestPayload)
async def test_local_model(body: LocalModelTestRequest, request: Request):
    """Load one model and check a reply and a tool call without running anything."""
    return await _until_disconnected(
        request, check_payload(body, *_saved_local_service(body.service_id)),
    )


@router.get("/settings/workspace-instructions", response_model=WorkspaceInstructionsPayload)
async def get_workspace_instructions():
    return workspace_instruction_payload()


@router.put("/settings/workspace-instructions", response_model=WorkspaceInstructionsPayload)
async def update_workspace_instructions(body: WorkspaceInstructionsUpdate):
    try:
        return save_workspace_instruction_content(body.content)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@router.delete("/settings/workspace-instructions", response_model=WorkspaceInstructionsPayload)
async def reset_workspace_instructions():
    return reset_workspace_instruction_file()


@router.get("/settings/speech-to-text", response_model=SpeechToTextStatusPayload)
async def get_speech_to_text_status():
    return speech_to_text_status()


@router.get("/settings/controller-policy", response_model=ControllerPolicyOut)
async def get_controller_policy():
    state = load_policy()
    return ControllerPolicyOut(
        mode=state.mode.value,
        permitted_roots=state.permitted_roots,
        blocked_roots=state.blocked_roots,
        allow_delete=state.allow_delete,
        dangerous_actions_require_confirm=state.dangerous_actions_require_confirm,
        allowlisted_apps=[
            AppEntryOut(
                alias=a.alias,
                display_name=a.display_name,
                exe_paths=a.exe_paths,
                added_at=a.added_at,
            )
            for a in state.allowlisted_apps
        ],
    )


@router.put("/settings/controller-policy", response_model=OkResponse)
async def update_controller_policy(body: ControllerPolicyUpdate):
    state = load_policy()
    if body.mode is not None:
        state.mode = PermissionMode.USER_CONFIG if body.mode in {"custom", "user_config"} else PermissionMode(body.mode)
    if body.permitted_roots is not None:
        state.permitted_roots = body.permitted_roots
    if body.blocked_roots is not None:
        state.blocked_roots = body.blocked_roots
    if body.allow_delete is not None:
        state.allow_delete = body.allow_delete
    if body.dangerous_actions_require_confirm is not None:
        state.dangerous_actions_require_confirm = body.dangerous_actions_require_confirm
    save_policy(state)
    return {"ok": True}


@router.get("/settings/allowlisted-apps", response_model=list[AppEntryOut])
async def list_allowlisted_apps():
    state = load_policy()
    return [
        AppEntryOut(
            alias=a.alias,
            display_name=a.display_name,
            exe_paths=a.exe_paths,
            added_at=a.added_at,
        )
        for a in state.allowlisted_apps
    ]


@router.post("/settings/allowlisted-apps", response_model=AppEntryOut)
async def create_allowlisted_app(body: AppEntryCreate):
    try:
        entry = AppEntry(
            alias=body.alias,
            display_name=body.display_name,
            exe_paths=body.exe_paths,
        )
        state = add_allowlisted_app(entry)
        added = next(a for a in state.allowlisted_apps if a.alias == body.alias)
        return AppEntryOut(
            alias=added.alias,
            display_name=added.display_name,
            exe_paths=added.exe_paths,
            added_at=added.added_at,
        )
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))


@router.delete("/settings/allowlisted-apps/{alias}", response_model=OkResponse)
async def delete_allowlisted_app(alias: str):
    remove_allowlisted_app(alias)
    return {"ok": True}


@router.get("/settings/controller-policy-markdown", response_model=ControllerPolicyMarkdownPayload)
async def get_controller_policy_markdown():
    from app.agent.controller_policy import _ALLOWLIST_FILE, _POLICY_FILE

    policy_md = _POLICY_FILE.read_text(encoding="utf-8") if _POLICY_FILE.exists() else ""
    allowlist_md = _ALLOWLIST_FILE.read_text(encoding="utf-8") if _ALLOWLIST_FILE.exists() else ""
    return {"policy_markdown": policy_md, "allowlist_markdown": allowlist_md}

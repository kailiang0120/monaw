import json
import uuid

from pathlib import Path

from fastapi import APIRouter, HTTPException, Query, Request

from app.agent.database import ConversationHasUnresolvedRunError, get_db
from app.agent.conversation_workspace import set_workspace_dir, validate_workspace_dir
from app.agent.context_usage import (
    build_context_usage_report,
    infer_context_query,
    model_compaction_threshold,
    model_context_token_limit,
)
from app.agent.message_attachments import displayed_message
from app.agent.memory_manager import (
    create_conversation_file,
    delete_conversation_file,
    list_conversation_metadata,
    peek_memory_manager,
)
from app.agent.response_attachments import (
    ATTACHMENT_HANDLE_PREFIX,
    attachment_is_available,
    collect_response_attachments,
    new_attachment_id,
    public_attachment_payload,
    register_attachment_path,
    reissue_attachment,
)
from app.agent.settings_store import build_runtime_namespace, load_agent_settings
from app.agent.ui_events import publish_ui_event
from app.config import settings
from app.schemas import (
    ConversationCreate,
    ConversationOut,
    ConversationRename,
    ConversationWorkspace,
    ContextUsagePayload,
    MessageOut,
    MessagesResponse,
    OkResponse,
    ToolCallOut,
    WorkspaceFileQuery,
    WorkspaceFiles,
)

router = APIRouter()

HISTORY_TOOL_PAYLOAD_PREVIEW_CHARS = 1200
HISTORY_TOOL_PAYLOAD_TRUNCATED_SUFFIX = "\n\n[history preview truncated]"
TOOL_CALL_MODE_NONE = "none"
TOOL_CALL_MODE_SUMMARY = "summary"
TOOL_CALL_MODE_FULL = "full"
HOST_BACKENDS = {"local_direct", "local_restricted"}
CONVERSATION_LIST_LIMIT_MAX = 200
MESSAGE_LIMIT_MAX = 200
MESSAGE_TOOL_CALL_LIMIT_MAX = 200
MESSAGE_TOOL_PAYLOAD_LIMIT_MAX = 20_000


def get_runtime(runtime_settings):
    from app.agent.runtime import get_runtime as runtime_get_runtime

    return runtime_get_runtime(runtime_settings)


def build_identity_prompt(runtime_settings) -> str:
    from app.agent.runtime import build_identity_prompt as runtime_build_identity_prompt

    return runtime_build_identity_prompt(runtime_settings)


def build_skill_prompt_sections(skills, visible_tool_names: set[str], switched_off=None) -> dict[str, str]:
    from app.agent.skill_prompt import build_skill_prompt_sections as skill_build_prompt_sections

    return skill_build_prompt_sections(skills, visible_tool_names, switched_off)


def _stored_response_attachments(
    raw_value: object,
    *,
    control_session_id: str = "",
    conversation_id: str = "",
) -> list[dict] | None:
    if not isinstance(raw_value, str) or not raw_value.strip():
        return None
    try:
        payload = json.loads(raw_value)
    except (json.JSONDecodeError, TypeError):
        return None
    if not isinstance(payload, list):
        return None
    attachments: list[dict] = []
    for item in payload:
        if not isinstance(item, dict):
            continue
        item_id = str(item.get("id") or "").strip()
        item_path = str(item.get("path") or "").strip()
        if item_id and item_path.startswith(ATTACHMENT_HANDLE_PREFIX):
            sanitized = dict(item)
            sanitized["path"] = f"{ATTACHMENT_HANDLE_PREFIX}{item_id}"
            sanitized.setdefault("conversation_id", conversation_id)
            attachments.append(sanitized)
            continue
        try:
            path = Path(item_path).expanduser().resolve(strict=False)
        except (OSError, RuntimeError):
            continue
        if not path.is_file():
            continue
        record = register_attachment_path(
            new_attachment_id(),
            path,
            control_session_id=control_session_id,
            principal_id=control_session_id,
            conversation_id=conversation_id,
            mime_type=str(item.get("mime_type") or ""),
            width=item.get("width") if isinstance(item.get("width"), int) else None,
            height=item.get("height") if isinstance(item.get("height"), int) else None,
        )
        if record is not None:
            attachments.append(public_attachment_payload(record))
    return attachments


def _history_tool_payload(value: object, limit: int) -> str:
    text = str(value or "")
    if limit <= 0:
        return ""
    if len(text) <= limit:
        return text
    return text[:limit].rstrip() + HISTORY_TOOL_PAYLOAD_TRUNCATED_SUFFIX


def _tool_call_mode(
    *,
    include_tool_calls: bool,
    tool_call_mode: str | None,
) -> str:
    requested = str(tool_call_mode or "").strip().lower()
    if requested in {TOOL_CALL_MODE_NONE, TOOL_CALL_MODE_SUMMARY, TOOL_CALL_MODE_FULL}:
        return requested
    return TOOL_CALL_MODE_FULL if include_tool_calls else TOOL_CALL_MODE_NONE


def _tool_call_preview(preview: object, original_length: object, limit: int) -> str:
    text = str(preview or "")
    try:
        length = max(0, int(original_length or 0))
    except (TypeError, ValueError):
        length = len(text)
    if limit <= 0:
        return ""
    if length <= limit:
        return text
    return text.rstrip() + HISTORY_TOOL_PAYLOAD_TRUNCATED_SUFFIX


def _ran_on_host(on_host: object, backend: object) -> bool:
    """Same rule as the client: older results without on_host fall back to the backend."""
    return bool(on_host) if on_host is not None else str(backend or "") in HOST_BACKENDS


def _output_ran_on_host(output: str) -> bool:
    if '"execution_environment"' not in output:
        return False
    try:
        environment = json.loads(output)["sandbox"]["execution_environment"]
        return _ran_on_host(environment.get("on_host"), environment.get("backend"))
    except (ValueError, TypeError, KeyError, AttributeError):
        return False


def _browser_outcome(tool_name: str, outcome) -> dict | None:
    """What the bundled browser adapter recorded, without anything another tool may claim."""
    if not tool_name.startswith("mcp__chrome-devtools__") or not outcome:
        return None
    try:
        value = json.loads(outcome) if isinstance(outcome, str) else outcome
    except ValueError:
        return None
    if not isinstance(value, dict):
        return None
    if "status" not in value:
        structured = value.get("structured_content")
        value = value.get("action_outcome") or (structured.get("action_outcome") if isinstance(structured, dict) else None)
    if not isinstance(value, dict):
        return None
    return {key: value[key] for key in ("status", "action_executed", "action_id", "verification", "recovery") if key in value}


def _full_tool_calls(rows, *, limit: int | None) -> list[ToolCallOut]:
    tool_calls: list[ToolCallOut] = []
    for tc in rows:
        input_text = str(tc.get("input") or "")
        output_text = str(tc.get("output") or "")
        input_truncated = limit is not None and len(input_text) > limit
        output_truncated = limit is not None and len(output_text) > limit
        tool_calls.append(
            ToolCallOut(
                id=int(tc["id"]),
                tool_name=str(tc["tool_name"]),
                input=input_text if limit is None else _history_tool_payload(input_text, limit),
                output=output_text if limit is None else _history_tool_payload(output_text, limit),
                status=str(tc["status"]),
                preview_only=input_truncated or output_truncated,
                has_full_input=not input_truncated,
                has_full_output=not output_truncated,
                on_host=_output_ran_on_host(output_text),
                browser_outcome=_browser_outcome(str(tc["tool_name"]), output_text),
            )
        )
    return tool_calls


def _summary_tool_calls(db, *, message_id: int, limit: int) -> list[ToolCallOut]:
    rows = db.fetchall(
        """
        SELECT
            id,
            tool_name,
            status,
            CASE
                WHEN ? <= 0 THEN ''
                ELSE substr(COALESCE(input, ''), 1, ?)
            END AS input_preview,
            CASE
                WHEN ? <= 0 THEN ''
                ELSE substr(COALESCE(output, ''), 1, ?)
            END AS output_preview,
            length(COALESCE(input, '')) AS input_length,
            length(COALESCE(output, '')) AS output_length,
            CASE
                WHEN instr(output, '"execution_environment"') > 0 AND json_valid(output)
                THEN json_extract(output, '$.sandbox.execution_environment.on_host')
            END AS on_host,
            CASE
                WHEN instr(output, '"execution_environment"') > 0 AND json_valid(output)
                THEN json_extract(output, '$.sandbox.execution_environment.backend')
            END AS host_backend,
            CASE
                WHEN tool_name LIKE 'mcp__chrome-devtools__%' AND instr(output, '"action_outcome"') > 0 AND json_valid(output)
                THEN COALESCE(json_extract(output, '$.structured_content.action_outcome'),
                              json_extract(output, '$.action_outcome'))
            END AS browser_outcome
        FROM tool_calls
        WHERE message_id = ?
        ORDER BY id
        """,
        (limit, limit, limit, limit, message_id),
    )
    return [
        ToolCallOut(
            id=int(row["id"]),
            tool_name=str(row["tool_name"]),
            input=_tool_call_preview(row["input_preview"], row["input_length"], limit),
            output=_tool_call_preview(row["output_preview"], row["output_length"], limit),
            status=str(row["status"]),
            preview_only=True,
            has_full_input=int(row["input_length"] or 0) > len(str(row["input_preview"] or "")),
            has_full_output=int(row["output_length"] or 0) > len(str(row["output_preview"] or "")),
            on_host=_ran_on_host(row["on_host"], row["host_backend"]),
            browser_outcome=_browser_outcome(str(row["tool_name"]), row["browser_outcome"]),
        )
        for row in rows
    ]


@router.get("/conversations", response_model=list[ConversationOut])
async def list_conversations(
    limit: int = Query(100, ge=1, le=CONVERSATION_LIST_LIMIT_MAX),
    offset: int = Query(0, ge=0),
    search: str = Query("", max_length=200),
    before_updated_at: str = Query("", max_length=80),
    before_id: str = Query("", max_length=120),
):
    from app.agent.steering import conversation_is_running
    from app.agent.turn_loop import conversation_turn_running

    if bool(before_updated_at) != bool(before_id):
        raise HTTPException(status_code=400, detail="Both conversation cursor fields are required.")
    conversations = list_conversation_metadata(
        limit=limit, offset=offset, search=search,
        before_updated_at=before_updated_at, before_id=before_id,
    )
    return [
        {**conversation, "running": conversation_is_running(conversation["id"]) or conversation_turn_running(conversation["id"])}
        for conversation in conversations
    ]


@router.post("/conversations/workspace-validation", response_model=ConversationWorkspace)
async def validate_conversation_workspace(body: ConversationWorkspace):
    try:
        return {"workspace_dir": validate_workspace_dir(body.workspace_dir)}
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc


@router.post("/conversations/workspace-files", response_model=WorkspaceFiles)
def list_workspace_files(body: WorkspaceFileQuery):
    """Name the working folder's files for the message box; contents are never read."""
    from app.agent.workspace_files import search_workspace_files

    try:
        return search_workspace_files(validate_workspace_dir(body.workspace_dir), body.query)
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc


@router.post("/conversations", response_model=ConversationOut)
async def create_conversation(body: ConversationCreate):
    conv_id = str(uuid.uuid4())
    try:
        workspace_dir = validate_workspace_dir(body.workspace_dir)
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    conversation = create_conversation_file(conv_id, body.title, workspace_dir)
    publish_ui_event("conversation.changed", {"conversation_id": conv_id, "action": "created"})
    return conversation


@router.get("/conversations/{conv_id}/context-usage", response_model=ContextUsagePayload)
async def get_context_usage(conv_id: str):
    from app.agent.harness.essential_tools import ESSENTIAL_TOOLS_PROMPT, EssentialToolRegistry
    from app.agent.harness.tool_modes import CHAT_ONLY_PROMPT, turn_tool_mode
    from app.agent.turn_text import completion_protocol_prompt
    from app.agent.workspace_instructions import build_workspace_instruction_prompt

    db = get_db()
    conversation = db.get_conversation(conv_id)
    if conversation is None:
        raise HTTPException(status_code=404, detail="Conversation not found")
    tool_call_counter = getattr(db, "count_tool_calls_for_conversation", None)
    tool_call_count = int(tool_call_counter(conv_id)) if callable(tool_call_counter) else 0
    runtime_settings = build_runtime_namespace(settings, load_agent_settings(settings))
    runtime = get_runtime(runtime_settings)
    visible_tools = runtime.tool_registry.get_all_tools(visible_only=True)
    from app.agent.harness.user_input import USER_INPUT_TOOL
    from app.agent.runtime import current_autonomy_prompt
    # Estimate the next interactive desktop request, including its turn-local control.
    model_tools = [*visible_tools, USER_INPUT_TOOL]
    # Uses what the last turn or check learned; showing usage never contacts a local server.
    tool_mode = "full"
    if getattr(runtime.llm_client, "provider", "") == "local":
        tool_mode, _ = turn_tool_mode(runtime.llm_client, runtime.current_system_prompt, runtime.tool_registry)
    if tool_mode != "full":
        model_tools = visible_tools = EssentialToolRegistry(
            runtime.tool_registry, runtime.llm_client.context_token_limit,
        ).get_all_tools() if tool_mode == "essential" else []
    all_tools = runtime.tool_registry.get_all_tools(visible_only=False)
    visible_names = {str(tool.get("name", "")) for tool in visible_tools}
    hidden_tools = [tool for tool in all_tools if str(tool.get("name", "")) not in visible_names]

    skill_sections = build_skill_prompt_sections(
        runtime.skills,
        {str(tool.get("name", "")) for tool in visible_tools},
        getattr(runtime, "switched_off_skills", None),
    )
    from app.agent.conversation_workspace import reset_workspace_dir
    token = set_workspace_dir(conversation.get("workspace_dir", ""))
    try:
        workspace_prompt = build_workspace_instruction_prompt()
    finally:
        reset_workspace_dir(token)
    runtime_prompt_text = "\n\n".join(
        part
        for part in [
            build_identity_prompt(runtime_settings),
            skill_sections.get("runtime_rules", ""),
            skill_sections.get("browser_policy", ""),
            skill_sections.get("computer_use_policy", ""),
            workspace_prompt,
            current_autonomy_prompt(),
            completion_protocol_prompt("", can_request_input=True),
        ]
        if part
    )
    skill_prompt_text = "\n\n".join(
        part
        for part in [
            skill_sections.get("capability_checklist", ""),
            skill_sections.get("skills_available", ""),
        ]
        if part
    )
    if tool_mode != "full":
        skill_prompt_text = ""
        mode_prompt = ESSENTIAL_TOOLS_PROMPT if tool_mode == "essential" else CHAT_ONLY_PROMPT
        runtime_prompt_text = "\n\n".join(
            part for part in (build_identity_prompt(runtime_settings), workspace_prompt, mode_prompt) if part
        )
    long_term_query = infer_context_query(runtime.memory, conv_id)
    long_term_context = runtime.memory.build_long_term_memory_context(
        long_term_query,
        conversation_id=conv_id,
        workspace=conversation.get("workspace_dir", ""),
    )

    return build_context_usage_report(
        memory=runtime.memory,
        llm_client=runtime.llm_client,
        conversation_id=conv_id,
        runtime_prompt_text=runtime_prompt_text,
        skill_prompt_text=skill_prompt_text,
        long_term_context=long_term_context,
        visible_tools=model_tools,
        hidden_tools=hidden_tools,
        tool_call_count=tool_call_count,
        limit=model_context_token_limit(runtime.llm_client),
        compaction_at=model_compaction_threshold(runtime.llm_client),
    )


@router.patch("/conversations/{conv_id}", response_model=ConversationOut)
async def rename_conversation(conv_id: str, body: ConversationRename):
    db = get_db()
    conversation = db.get_conversation(conv_id)
    if conversation is None:
        raise HTTPException(status_code=404, detail="Conversation not found")
    fields = {}
    if body.title is not None:
        fields["title"] = body.title.strip()
    if body.workspace_dir is not None:
        from app.agent.job_manager import list_jobs
        from app.agent.steering import conversation_is_running
        from app.agent.harness.workers import unfinished_workers
        from app.agent.turn_loop import conversation_turn_running

        if conversation_is_running(conv_id) or conversation_turn_running(conv_id) or unfinished_workers(conv_id) or any(
            job.conversation_id == conv_id and job.status in {"pending", "running"}
            for job in list_jobs()
        ):
            raise HTTPException(status_code=409, detail="Wait for the current task to finish before changing its working folder.")
        try:
            fields["workspace_dir"] = validate_workspace_dir(body.workspace_dir)
            if not fields["workspace_dir"]:
                from app.agent.conversation_workspace import create_default_chat_workspace

                fields["workspace_dir"] = create_default_chat_workspace(conv_id, conversation["created_at"])
        except ValueError as exc:
            raise HTTPException(status_code=422, detail=str(exc)) from exc
    fields = {key: value for key, value in fields.items() if conversation.get(key) != value}
    if not fields:
        return conversation
    db.update_conversation(conv_id, **fields)
    conv = db.get_conversation(conv_id)
    publish_ui_event("conversation.changed", {"conversation_id": conv_id, "action": "renamed"})
    return conv


@router.delete("/conversations/{conv_id}", response_model=OkResponse)
async def delete_conversation(conv_id: str, discard_stopped_runs: bool = False):
    memory_manager = peek_memory_manager()
    try:
        if discard_stopped_runs:
            from app.agent.durable.turn_run import get_active_lifecycle

            runs = get_db().fetchall("SELECT run_id FROM agent_runs WHERE conversation_id = ?", (conv_id,))
            if any(get_active_lifecycle(str(run["run_id"])) is not None for run in runs):
                raise ConversationHasUnresolvedRunError("Stop the running task before deleting this conversation.")
        options = {"discard_stopped_runs": True} if discard_stopped_runs else {}
        found = memory_manager.delete(conv_id, **options) if memory_manager is not None else delete_conversation_file(conv_id, **options)
    except ConversationHasUnresolvedRunError as exc:
        raise HTTPException(status_code=409, detail={
            "code": "conversation_has_unresolved_runs", "message": str(exc),
            "details": {"can_discard_stopped_runs": exc.can_discard},
        }) from exc
    if not found:
        raise HTTPException(status_code=404, detail="Conversation not found")
    publish_ui_event("conversation.changed", {"conversation_id": conv_id, "action": "deleted"})
    return {"ok": True}


@router.get("/conversations/{conv_id}/messages", response_model=MessagesResponse)
async def get_conversation_messages(
    request: Request,
    conv_id: str,
    limit: int = Query(50, ge=1, le=MESSAGE_LIMIT_MAX),
    before_id: int | None = Query(None),
    tool_payload_limit: int | None = Query(None, ge=0, le=MESSAGE_TOOL_PAYLOAD_LIMIT_MAX),
    include_tool_calls: bool = Query(True),
    tool_call_mode: str | None = Query(
        None,
        pattern="^(none|summary|full)$",
    ),
):
    """Retrieve messages for a conversation with cursor-based pagination."""
    db = get_db()
    conv = db.get_conversation(conv_id)
    if conv is None:
        raise HTTPException(status_code=404, detail="Conversation not found")
    # Replies may link to files relative to the chat's folder. This lasts for this request only.
    set_workspace_dir(conv.get("workspace_dir") or "")
    resolved_tool_call_mode = _tool_call_mode(
        include_tool_calls=include_tool_calls,
        tool_call_mode=tool_call_mode,
    )
    preview_tool_payload_limit = (
        HISTORY_TOOL_PAYLOAD_PREVIEW_CHARS
        if tool_payload_limit is None
        else tool_payload_limit
    )

    raw_messages = db.get_messages(conv_id, limit=limit + 1, before_id=before_id)
    has_more = len(raw_messages) > limit
    if has_more:
        raw_messages = raw_messages[1:]

    result = []
    for msg in raw_messages:
        message_id = int(msg["id"])
        # Fetch this message's full tool-call rows at most once and reuse them for
        # both the ToolCallOut list (full mode) and attachment collection, instead
        # of querying tool_calls twice for the same message.
        full_tool_call_rows = None
        if resolved_tool_call_mode == TOOL_CALL_MODE_FULL:
            full_tool_call_rows = db.get_tool_calls_for_message(message_id)
            tool_calls = _full_tool_calls(full_tool_call_rows, limit=None)
        elif resolved_tool_call_mode == TOOL_CALL_MODE_SUMMARY:
            tool_calls = _summary_tool_calls(db, message_id=message_id, limit=preview_tool_payload_limit)
        else:
            tool_calls = []
        control_session_id = request.state.control_session.session_id
        stored_attachments = _stored_response_attachments(
            msg.get("attachments_json"),
            control_session_id=control_session_id,
            conversation_id=conv_id,
        )
        attachments = stored_attachments
        # IDs saved before a restart no longer open anything, so give the reply's files new ones.
        scope = {"control_session_id": control_session_id, "conversation_id": conv_id}
        if msg["role"] == "assistant" and stored_attachments:
            stored_attachments = [
                item if attachment_is_available(item["id"], **scope) else reissue_attachment(item["id"], **scope) or item
                for item in stored_attachments
            ]
            attachments = stored_attachments
        # Records last a week; after that, look for the files the reply names.
        expired = msg["role"] == "assistant" and any(
            not attachment_is_available(item["id"], **scope) for item in stored_attachments or []
        )
        if attachments is None or expired:
            if full_tool_call_rows is None:
                full_tool_call_rows = db.get_tool_calls_for_message(message_id)
            attachment_tool_calls = [dict(tc) for tc in full_tool_call_rows]
            attachments = (
                collect_response_attachments(
                    content=msg["content"],
                    tool_calls=attachment_tool_calls,
                    control_session_id=control_session_id,
                    principal_id=control_session_id,
                    conversation_id=conv_id,
                )
                if attachment_tool_calls
                else collect_response_attachments(
                    content=msg["content"],
                    control_session_id=control_session_id,
                    principal_id=control_session_id,
                    conversation_id=conv_id,
                )
            )
        if expired:
            found = {item["name"]: item for item in attachments}
            attachments = [
                item if attachment_is_available(item["id"], **scope)
                else found.get(item.get("name"), item)
                for item in stored_attachments
            ]
        result.append(
            MessageOut(
                id=message_id,
                role=msg["role"],
                content=displayed_message(msg["content"]) if msg["role"] == "user" else msg["content"],
                thinking=msg.get("thinking", ""),
                status=msg.get("status", "complete"),
                response_duration_ms=msg.get("response_duration_ms"),
                notice=msg.get("notice") or "",
                tool_calls=tool_calls,
                attachments=attachments,
                created_at=msg["created_at"],
            )
        )

    next_before_id = result[0].id if result else None
    return MessagesResponse(messages=result, has_more=has_more, next_before_id=next_before_id)


@router.get("/messages/{message_id}/tool-calls", response_model=list[ToolCallOut])
async def get_message_tool_calls(
    message_id: int,
    limit: int = Query(100, ge=1, le=MESSAGE_TOOL_CALL_LIMIT_MAX),
    offset: int = Query(0, ge=0, le=10_000),
    tool_payload_limit: int | None = Query(
        None,
        ge=0,
        le=MESSAGE_TOOL_PAYLOAD_LIMIT_MAX,
    ),
):
    db = get_db()
    message = db.fetchone("SELECT id FROM messages WHERE id = ?", (message_id,))
    if message is None:
        raise HTTPException(status_code=404, detail="Message not found")
    rows = db.get_tool_calls_for_message(int(message["id"]))
    rows = rows[offset:offset + limit]
    return _full_tool_calls(rows, limit=tool_payload_limit)

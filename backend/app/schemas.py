import re
from typing import Annotated, Any, Literal, Optional

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

from app.agent.identity import DEFAULT_AGENT_NAME
from app.agent.llm_constants import DEFAULT_MAX_TOKENS_PER_TURN, DEFAULT_OPENAI_CHAT_MODEL
from app.agent.local_models import DEFAULT_LOCAL_BASE_URL
from app.agent.model_registry import LOCAL_SERVICE_ID_PATTERN, ProviderId

# M3: Allowed conversation_id pattern — alphanumeric, hyphens, underscores, 1-64 chars.
# Rejects path traversal characters and empty strings.
_CONV_ID_RE = re.compile(r'^[A-Za-z0-9_-]{1,64}$')


class ChatRequest(BaseModel):
    message: str
    conversation_id: Optional[str] = None
    # Chosen by the client so it can stop the turn before turn_started arrives.
    run_id: Optional[str] = None
    playbook_id: Optional[str] = Field(default=None, min_length=1, max_length=80, pattern=r"^[A-Za-z0-9_-]+$")
    playbook_parameters: dict[str, Any] = Field(default_factory=dict)
    workspace_dir: str | None = Field(default=None, max_length=4096)
    attachments: list["AttachmentRef"] = Field(default_factory=list)

    @field_validator("conversation_id", "run_id")
    @classmethod
    def validate_conversation_id(cls, v: Optional[str]) -> Optional[str]:
        if v is not None and not _CONV_ID_RE.match(v):
            raise ValueError(
                "conversation_id and run_id must be 1-64 alphanumeric characters, hyphens, or underscores"
            )
        return v


class ChatStopRequest(BaseModel):
    run_id: str = Field(..., min_length=1, max_length=64)


class AttachmentRef(BaseModel):
    id: str
    name: str
    path: str = ""
    mime_type: str = ""
    size: int = Field(0, ge=0)
    width: int | None = Field(default=None, ge=1)
    height: int | None = Field(default=None, ge=1)
    conversation_id: str = ""
    expires_at: int | None = None
    # A screenshot shared from the mascot goes with one message, to one destination.
    kind: Literal["", "screen_snapshot"] = ""
    shared_with: str = ""
    allow_tools: bool = False


class ChatSteerRequest(BaseModel):
    run_id: str = Field(..., min_length=1, max_length=64)
    message_id: str = Field(..., min_length=1, max_length=64)
    input_request_id: str | None = Field(default=None, min_length=1, max_length=64)
    message: str = Field(..., min_length=1, max_length=20000)
    attachments: list[AttachmentRef] = Field(default_factory=list, max_length=8)

    @field_validator("message")
    @classmethod
    def nonempty_message(cls, value: str) -> str:
        if not value.strip():
            raise ValueError("A steering message must contain text")
        return value.strip()


class ChatRunOut(BaseModel):
    run_id: str
    conversation_id: str
    message: str
    attachments: list[dict] = Field(default_factory=list)
    started_at: float
    continuation: bool = False
    user_message_id: int | None = None


class ChatSteerResponse(BaseModel):
    message_id: str
    conversation_id: str
    status: str


class AttachmentUploadRequest(BaseModel):
    filename: str = Field(..., min_length=1, max_length=255)
    data_base64: str = Field(..., min_length=1)
    mime_type: str = ""
    conversation_id: Optional[str] = None
    kind: Literal["", "screen_snapshot"] = ""
    # The destination shown to the user (`key` from /api/screen/destination). Required for a screenshot.
    shared_with: str = Field("", max_length=2048)
    # Whether the reply to this screenshot may use tools. Approvals still apply.
    allow_tools: bool = False

    @field_validator("conversation_id")
    @classmethod
    def validate_conversation_id(cls, v: Optional[str]) -> Optional[str]:
        if v is not None and not _CONV_ID_RE.match(v):
            raise ValueError(
                "conversation_id must be 1-64 alphanumeric characters, hyphens, or underscores"
            )
        return v

    @model_validator(mode="after")
    def validate_screenshot(self):
        if self.kind and not (self.shared_with and self.mime_type.startswith("image/")):
            raise ValueError("A screenshot must be an image and name the destination it was shared with")
        if not self.kind and (self.shared_with or self.allow_tools):
            raise ValueError("shared_with and allow_tools apply only to a screenshot")
        return self


class ScreenSnapshotRequest(BaseModel):
    """Bounds of one display in physical pixels."""

    x: int = Field(..., ge=-100_000, le=100_000)
    y: int = Field(..., ge=-100_000, le=100_000)
    width: int = Field(..., ge=1, le=100_000)
    height: int = Field(..., ge=1, le=100_000)


class ScreenSnapshotOut(BaseModel):
    data_url: str
    width: int
    height: int
    # Windows blacked out because their app can show passwords or commands.
    hidden_windows: int


class ScreenDestinationOut(BaseModel):
    key: str
    provider: str
    connection: str
    model: str
    model_label: str
    local: bool
    # The other computer that runs a local model, or "" for this one and for cloud models.
    host: str
    # Whether this model can use Monaw's tools at all.
    tools: bool
    # Why a screenshot cannot be sent now, or "".
    problem: str


class AttachmentUploadResponse(AttachmentRef):
    pass


class SpeechToTextTranscriptionRequest(BaseModel):
    filename: str = Field(..., min_length=1, max_length=255)
    data_base64: str = Field(..., min_length=1)
    mime_type: str = ""


class SpeechToTextTranscriptionResponse(BaseModel):
    text: str


class ConversationWorkspace(BaseModel):
    workspace_dir: str = Field(default="", max_length=4096)


class WorkspaceFileQuery(ConversationWorkspace):
    query: str = Field(default="", max_length=200)


class WorkspaceFile(BaseModel):
    path: str
    folder: bool


class WorkspaceFiles(BaseModel):
    files: list[WorkspaceFile]
    complete: bool


class ConversationCreate(ConversationWorkspace):
    title: str = "New Conversation"


class ConversationRename(BaseModel):
    title: str | None = Field(default=None, min_length=1, max_length=200)
    workspace_dir: str | None = Field(default=None, max_length=4096)

    @model_validator(mode="after")
    def require_change(self):
        if self.title is None and self.workspace_dir is None:
            raise ValueError("Provide a title or working folder.")
        if self.title is not None and not self.title.strip():
            raise ValueError("The title cannot be blank.")
        return self


class ConversationOut(BaseModel):
    id: str
    title: str
    created_at: str
    # Last activity, so the sidebar can put the most recent project first.
    updated_at: str = ""
    workspace_dir: str = ""
    workspace_is_default: bool = False
    # A turn is running in it now (a chat, scheduled task or Telegram message).
    running: bool = False

    @model_validator(mode="after")
    def identify_default_workspace(self):
        """Expose folder intent without asking renderers to recognize internal paths."""
        from app.agent.conversation_workspace import is_default_chat_workspace

        self.workspace_is_default = is_default_chat_workspace(self.workspace_dir, self.id)
        return self


class ContextUsageBreakdownItemPayload(BaseModel):
    key: str
    label: str
    tokens: int
    percentage: float
    kind: str = Field("used", pattern="^(used|reserved|free|excluded)$")
    detail: str = ""
    count: int = 0


class ContextUsagePayload(BaseModel):
    used: int
    limit: int
    compaction_at: int
    percentage: float
    free_tokens: int = 0
    compaction_buffer_tokens: int = 0
    tool_call_count: int = 0
    loaded_tool_count: int = 0
    estimator: str = ""
    breakdown: list[ContextUsageBreakdownItemPayload] = Field(default_factory=list)
    notes: str = ""


class OkResponse(BaseModel):
    ok: bool = True


class StorageCategory(BaseModel):
    id: str
    label: str
    description: str
    bytes: int
    cleanable_bytes: int = 0
    # "backend" cleans through the API, "app" through the desktop app, None not at all.
    clean: Optional[Literal["backend", "app"]] = None
    clean_label: str = ""
    warning: str = ""


class StorageUsage(BaseModel):
    location: str
    total_bytes: int
    categories: list[StorageCategory]


class StorageCleanResult(BaseModel):
    freed_bytes: int
    usage: StorageUsage


class ChatJobCreateResponse(BaseModel):
    job_id: str
    conversation_id: str


class ChatJobOut(BaseModel):
    job_id: str
    conversation_id: str
    status: str
    started_at: float
    workflow_engine: str = ""
    active_graph_node: str = ""
    checkpoint_status: str = ""
    last_resume_reason: str = ""
    dropped_subscriber_events: int = 0


VALID_REASONING_EFFORTS = {"none", "minimal", "low", "medium", "high", "xhigh", "max", "ultra"}


class ConfirmationSettingsPayload(BaseModel):
    mutate: bool = True
    delete: bool = True
    launch_app: bool = True
    click: bool = True
    type: bool = True


class PathRulePayload(BaseModel):
    path: str
    read: bool = True
    write: bool = True
    delete: bool = True
    launch: bool = False
    require_confirmation: bool = False
    enabled: bool = True


class AppRulePayload(BaseModel):
    alias: str
    display_name: str = ""
    exe_paths: list[str] = Field(default_factory=list)
    launch_allowed: bool = True
    uia_allowed: bool = True
    screen_fallback_allowed: bool = False
    require_confirmation: bool = False
    enabled: bool = True


class PermissionProfilePayload(BaseModel):
    confirmations: ConfirmationSettingsPayload = Field(default_factory=ConfirmationSettingsPayload)
    blocked_roots: list[str] = Field(default_factory=list)
    path_rules: list[PathRulePayload] = Field(default_factory=list)
    app_rules: list[AppRulePayload] = Field(default_factory=list)
    allow_delete: bool = False
    dangerous_actions_require_confirm: bool = True
    allow_screen_fallback: bool = False


class LocalModelOptionsPayload(BaseModel):
    # full: every enabled tool; essential: find, read and edit files; chat: none.
    tool_mode: Literal["full", "essential", "chat"] = "full"
    tools: Literal["auto", "on"] = "auto"
    vision: Literal["auto", "on", "off"] = "auto"
    context_tokens: int = Field(0, ge=0, le=4_000_000)


class LocalServicePayload(BaseModel):
    # Chosen once by the client; the connection is then "local:<id>".
    id: str = Field(..., pattern=rf"^{LOCAL_SERVICE_ID_PATTERN}$")
    name: str = Field("", max_length=60)
    base_url: str = Field(DEFAULT_LOCAL_BASE_URL, max_length=500)
    models: list[str] = Field(default_factory=list, max_length=50)
    options: dict[str, LocalModelOptionsPayload] = Field(default_factory=dict)


class LLMSettingsPayload(BaseModel):
    provider: ProviderId = "openai"
    model_name: str = DEFAULT_OPENAI_CHAT_MODEL
    reasoning_effort: str = Field("medium", pattern="^(none|minimal|low|medium|high|xhigh|max)$")
    max_iterations_per_turn: int = Field(0, ge=0, le=500)
    custom_models: dict[str, list[str]] = Field(default_factory=dict)
    # The user's own model servers. Omit to keep them; send the whole list to change it.
    local_services: list[LocalServicePayload] = Field(default_factory=list)
    max_turn_seconds: int = Field(7200, ge=30, le=14400)
    max_llm_call_seconds: int = Field(600, ge=30, le=1800)
    max_tokens_per_turn: int = Field(DEFAULT_MAX_TOKENS_PER_TURN, ge=0, le=100_000_000)


class SpeechToTextSettingsPayload(BaseModel):
    provider: str = Field("auto", pattern="^(auto|openai|gemini)$")


class MCPServerConfigPayload(BaseModel):
    server_id: str = Field("", pattern=r"^(?:[a-f0-9]{32})?$")
    name: str = Field(..., pattern=r"^[a-zA-Z0-9_-]{1,32}$")
    enabled: bool = True
    transport: str = Field("stdio", pattern="^(stdio|streamable_http)$")
    command: str = ""
    args: list[str] = Field(default_factory=list)
    env: dict[str, str] = Field(default_factory=dict)
    cwd: str = ""
    url: str = ""
    headers: dict[str, str] = Field(default_factory=dict)
    credential_refs: dict[Literal["env", "headers"], dict[str, str]] = Field(default_factory=dict)
    legacy_secret_fields: dict[str, list[str]] = Field(default_factory=dict)
    startup_timeout_ms: int = 8000
    call_timeout_ms: int = 30000
    reconnect_on_unhealthy: bool = True
    allow_list: list[str] = Field(default_factory=list)
    trusted_tools: list[str] = Field(default_factory=list)
    tool_risk_overrides: dict[str, Literal["low", "medium", "high"]] = Field(default_factory=dict)
    description: str = ""


class MCPSettingsPayload(BaseModel):
    enabled: bool = True
    servers: list[MCPServerConfigPayload] = Field(default_factory=list)

    @model_validator(mode="after")
    def server_names_must_be_unique(self) -> "MCPSettingsPayload":
        names = [server.name for server in self.servers]
        if len(names) != len(set(names)):
            raise ValueError("MCP server names must be unique")
        return self


class BrowserUseSettingsPayload(BaseModel):
    screenshots_dir: str = ""
    extension_port: int = Field(8436, ge=1024, le=65535)
    allowed_domains: list[str] = Field(default_factory=list)


class MemorySettingsPayload(BaseModel):
    enabled: bool = True
    auto_learn: bool = True
    retrieval_limit: int = Field(6, ge=1, le=20)
    max_injected_chars: int = Field(2500, ge=500, le=10000)
    min_relevance_score: float = Field(0.15, ge=0.0, le=1.0)
    semantic_search: Literal["auto", "off", "openai", "gemini", "local"] = "auto"
    embedding_model: str = ""
    embedding_endpoint: str = ""
    embedding_timeout: float = Field(5.0, ge=1.0, le=30.0)


class ToolSettingsPayload(BaseModel):
    skills: dict[str, bool] = Field(default_factory=dict)


class SkillDescriptorPayload(BaseModel):
    slug: str
    name: str
    display_name: str
    summary: str
    description: str
    version: str
    enabled_by_default: bool
    enabled: bool
    available: bool
    always: bool = False
    unavailable_reason: str = ""
    load_error: str = ""
    tier: str = Field("recommended", pattern="^(internal|recommended|optional)$")
    recommended: bool = True
    hidden: bool = False


class PermissionSettingsPayload(BaseModel):
    mode: str = Field("default", pattern="^(default|full_access|auto_review|custom|user_config)$")
    confirmations: ConfirmationSettingsPayload = Field(default_factory=ConfirmationSettingsPayload)
    blocked_roots: list[str] = Field(default_factory=list)
    path_rules: list[PathRulePayload] = Field(default_factory=list)
    app_rules: list[AppRulePayload] = Field(default_factory=list)
    allow_delete: bool = False
    dangerous_actions_require_confirm: bool = True
    allow_screen_fallback: bool = False
    custom_profile: PermissionProfilePayload = Field(default_factory=PermissionProfilePayload)


class SandboxResourceLimitsPayload(BaseModel):
    timeout_seconds: int = Field(120, ge=1, le=14400)
    memory_mb: int = Field(1024, ge=128, le=32768)
    cpus: float = Field(1.0, ge=0.1, le=16.0)
    pids: int = Field(128, ge=16, le=4096)
    max_output_bytes: int = Field(1048576, ge=4096, le=104857600)
    max_copy_in_bytes: int = Field(104857600, ge=1048576, le=1073741824)
    max_copy_out_bytes: int = Field(104857600, ge=1048576, le=1073741824)


class SandboxNetworkSettingsPayload(BaseModel):
    default: str = Field("deny", pattern="^(deny|allow_with_approval|allow)$")


class SandboxDockerSettingsPayload(BaseModel):
    enabled: bool = True
    image: str = "python:3.12-slim@sha256:2c941e860699f878900b0edc2403613c234d4b32eda3cc9fa7036991a2a63c4a"
    pull_policy: str = Field("missing", pattern="^(never|missing|always)$")
    read_only_root: bool = True
    no_new_privileges: bool = True


class SandboxLocalRestrictedSettingsPayload(BaseModel):
    enabled: bool = True


class SandboxSettingsPayload(BaseModel):
    enabled: bool = True
    mode: str = Field("auto", pattern="^(off|disabled|auto|enforce|host|docker|local_restricted)$")
    default_profile: str = Field("standard", pattern="^(standard|untrusted|host_required)$")
    default_write_strategy: str = Field("copy_out", pattern="^(discard|copy_out|direct_rw)$")
    allowed_bind_roots: list[str] = Field(default_factory=list)
    blocked_bind_roots: list[str] = Field(default_factory=list)
    preserve_artifacts_days: int = Field(14, ge=1, le=365)
    resources: SandboxResourceLimitsPayload = Field(default_factory=SandboxResourceLimitsPayload)
    network: SandboxNetworkSettingsPayload = Field(default_factory=SandboxNetworkSettingsPayload)
    docker: SandboxDockerSettingsPayload = Field(default_factory=SandboxDockerSettingsPayload)
    local_restricted: SandboxLocalRestrictedSettingsPayload = Field(
        default_factory=SandboxLocalRestrictedSettingsPayload
    )


class IdentitySettingsPayload(BaseModel):
    agent_name: str = Field(DEFAULT_AGENT_NAME, max_length=80)
    user_name: str = Field("", max_length=80)
    user_identity: str = Field("", max_length=1000)
    communication_style: str = Field("", max_length=1000)


class ApiKeyStatusPayload(BaseModel):
    has_openai_key: bool
    has_google_key: bool
    # IDs of the local services that have a saved key.
    local_services: list[str] = Field(default_factory=list)
    has_tavily_key: bool = False
    has_keenable_key: bool = False
    has_telegram_bot_token: bool = False
    has_telegram_allowlist: bool = False


class AgentSettingsPayload(BaseModel):
    permissions_config_path: str = ""
    llm: LLMSettingsPayload
    speech_to_text: SpeechToTextSettingsPayload
    mcp: MCPSettingsPayload
    browser: BrowserUseSettingsPayload
    memory: MemorySettingsPayload
    tools: ToolSettingsPayload
    permissions: PermissionSettingsPayload
    sandbox: SandboxSettingsPayload
    identity: IdentitySettingsPayload
    execution_detail: Literal["simple", "detailed", "developer"] = "simple"
    settings_version: str = ""
    available_skills: list[SkillDescriptorPayload] = Field(default_factory=list)
    api_keys: ApiKeyStatusPayload | None = None
    telegram_allowed_user_ids: str = ""
    telegram_allowed_chat_ids: str = ""


class LocalModelCapabilitiesPayload(BaseModel):
    """What a chat will use, after the server's report and the user's choices."""

    tools: bool
    vision: bool
    context_tokens: int
    context_known: bool
    # The mode chosen for this model, and the one chats use. They differ only when the
    # chosen tools do not work with this model; chats then have no tools.
    chosen_mode: Literal["full", "essential", "chat"]
    tool_mode: Literal["full", "essential", "chat"]
    # The context each mode's own instructions and tools need.
    full_context_tokens: int
    essential_context_tokens: int
    # False until the server has been asked about this model.
    checked: bool = False


class LocalModelRequest(BaseModel):
    """An endpoint to check, which may still be an unsaved draft."""

    model_config = ConfigDict(extra="forbid")

    service_id: str = Field("", pattern=rf"^(?:{LOCAL_SERVICE_ID_PATTERN})?$")
    base_url: str = Field("", max_length=500)
    # Omit to use this service's saved key, which is only sent to its saved server.
    api_key: Optional[str] = Field(None, max_length=4096)


class LocalModelTestRequest(LocalModelRequest):
    model: str = Field(..., min_length=1, max_length=200)
    options: LocalModelOptionsPayload = Field(default_factory=LocalModelOptionsPayload)


class LocalModelInfoPayload(BaseModel):
    """Reported facts; null means the server does not say."""

    id: str
    tools: Optional[bool] = None
    vision: Optional[bool] = None
    reasoning: Optional[bool] = None
    context_tokens: Optional[int] = None
    max_context_tokens: Optional[int] = None
    # Set when the server only forwards this model to another host.
    remote_host: str = ""


class LocalModelDiscoveryPayload(BaseModel):
    ok: bool
    base_url: str = ""
    on_this_computer: bool = False
    server: str = ""
    lists_models: bool = False
    models: list[LocalModelInfoPayload] = Field(default_factory=list)
    error_code: str = ""
    error: str = ""


class LocalModelTestPayload(BaseModel):
    ok: bool
    base_url: str = ""
    model: Optional[LocalModelInfoPayload] = None
    capabilities: Optional[LocalModelCapabilitiesPayload] = None
    # passed: a real tool call was returned; failed: it was not; skipped: tools are off.
    tool_check: Literal["passed", "failed", "skipped"] = "skipped"
    tool_detail: str = ""
    duration_ms: int = 0
    error_code: str = ""
    error: str = ""


class ModelProviderOptionPayload(BaseModel):
    id: str
    connection_id: str
    label: str
    protocol: str
    # Credential readiness only; this is not a live service health check.
    available: bool
    unavailable_reason: str = ""
    models: list[str] = Field(default_factory=list)
    # Display names and supported reasoning levels, where the provider lists them.
    labels: dict[str, str] = Field(default_factory=dict)
    reasoning_efforts: dict[str, list[str]] = Field(default_factory=dict)
    # "account" when the list came from the signed-in ChatGPT account.
    source: str = "built_in"
    # Local services only: whether the server is this computer, its host otherwise, and
    # what is known about each model from the last time the server was asked.
    on_this_computer: bool = False
    host: str = ""
    capabilities: dict[str, LocalModelCapabilitiesPayload] = Field(default_factory=dict)


class ModelOptionsPayload(BaseModel):
    providers: list[ModelProviderOptionPayload] = Field(default_factory=list)


class WorkspaceInstructionsPayload(BaseModel):
    path: str
    content: str


class SpeechToTextStatusPayload(BaseModel):
    provider: str
    active_provider: str = ""
    model: str = ""
    configured: bool = False


class ControllerPolicyMarkdownPayload(BaseModel):
    policy_markdown: str
    allowlist_markdown: str


class SettingsUpdate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    expected_settings_version: Optional[str] = Field(None, min_length=1, max_length=128)
    llm: Optional[LLMSettingsPayload] = None
    speech_to_text: Optional[SpeechToTextSettingsPayload] = None
    mcp: Optional[MCPSettingsPayload] = None
    browser: Optional[BrowserUseSettingsPayload] = None
    memory: Optional[MemorySettingsPayload] = None
    tools: Optional[ToolSettingsPayload] = None
    permissions: Optional[PermissionSettingsPayload] = None
    sandbox: Optional[SandboxSettingsPayload] = None
    identity: Optional[IdentitySettingsPayload] = None
    execution_detail: Optional[Literal["simple", "detailed", "developer"]] = None
    model_provider: Optional[ProviderId] = None
    openai_api_key: Optional[str] = None
    google_api_key: Optional[str] = None
    # By service ID; an empty key removes the saved one. Other services keep theirs.
    local_api_keys: Optional[dict[Annotated[str, Field(pattern=rf"^{LOCAL_SERVICE_ID_PATTERN}$")],
                                  Annotated[str, Field(max_length=4096)]]] = None
    tavily_api_key: Optional[str] = None
    keenable_api_key: Optional[str] = None
    telegram_bot_token: Optional[str] = None
    telegram_allowed_user_ids: Optional[str] = None
    telegram_allowed_chat_ids: Optional[str] = None
    model_name: Optional[str] = None
    reasoning_effort: Optional[str] = Field(None, pattern="^(none|minimal|low|medium|high|xhigh|max)$")
    controller_permission_mode: Optional[str] = Field(
        None, pattern="^(default|full_access|auto_review|custom|user_config)$"
    )


class WorkspaceInstructionsUpdate(BaseModel):
    content: str = Field("", max_length=20_000)


class AppEntryCreate(BaseModel):
    alias: str
    display_name: str = ""
    exe_paths: list[str] = Field(default_factory=list)


class AppEntryOut(BaseModel):
    alias: str
    display_name: str
    exe_paths: list[str]
    added_at: str


class ControllerPolicyOut(BaseModel):
    mode: str
    permitted_roots: list[str]
    blocked_roots: list[str]
    allow_delete: bool
    dangerous_actions_require_confirm: bool
    allowlisted_apps: list[AppEntryOut]


class ControllerPolicyUpdate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    mode: Optional[str] = Field(None, pattern="^(default|full_access|auto_review|custom|user_config)$")
    permitted_roots: Optional[list[str]] = None
    blocked_roots: Optional[list[str]] = None
    allow_delete: Optional[bool] = None
    dangerous_actions_require_confirm: Optional[bool] = None


class RuntimeFileStatusPayload(BaseModel):
    path: str = ""
    exists: bool
    size_bytes: int = 0


class DiagnosticsBackendPayload(BaseModel):
    name: str
    version: str
    port: int
    runtime_dir: str = ""
    database: RuntimeFileStatusPayload


class DiagnosticsSchedulerPayload(BaseModel):
    running: bool = False
    stopping: bool = False
    inflight_tasks: int = 0
    startup_error: str = ""


class DiagnosticsTelegramPayload(BaseModel):
    configured: bool = False
    running: bool = False
    startup_error: str = ""


class DiagnosticsMcpSummaryPayload(BaseModel):
    enabled: bool
    configured_servers: int
    runtime_servers: int
    connected_servers: int
    unhealthy_servers: int
    state: str = ""
    startup_error: str = ""


class DiagnosticsBrowserSummaryPayload(BaseModel):
    chrome_found: bool
    devtools_state: str
    devtools_connected: bool
    last_error: str


class SandboxBackendCapabilityPayload(BaseModel):
    backend: str
    enabled: bool
    available: bool
    security_label: str
    network_enforcement: str
    version: str = ""
    reason: str = ""


class SandboxStatusPayload(BaseModel):
    execution_environment: dict = Field(default_factory=dict)
    enabled: bool
    mode: str
    default_profile: str
    default_network: str
    default_write_strategy: str
    selected_backend: str = ""
    isolation: str = "none"
    reason_code: str = ""
    reason: str = ""
    representative_shell: str = ""
    representative_profile: str = "standard"
    fallback_backend: str = ""
    fallback_isolation: str = "none"
    fallback_reason_code: str = ""
    fallback_reason: str = ""
    python_import_support: str = "unavailable"
    python_import_detail: str = ""
    backends: dict[str, SandboxBackendCapabilityPayload]


class SandboxResolveImagePayload(BaseModel):
    image: str = Field(..., min_length=1, max_length=512)


class SandboxResolveImageResponse(BaseModel):
    image: str
    detail: str = ""
    sandbox: SandboxStatusPayload


class DiagnosticsSummaryPayload(BaseModel):
    backend: DiagnosticsBackendPayload
    scheduler: DiagnosticsSchedulerPayload
    telegram: DiagnosticsTelegramPayload
    mcp: DiagnosticsMcpSummaryPayload
    browser: DiagnosticsBrowserSummaryPayload
    sandbox: SandboxStatusPayload


class MCPServerDiagnosticsOut(BaseModel):
    name: str
    enabled: bool = False
    transport: str = "stdio"
    connected: bool = False
    state: str = ""
    tool_count: int = 0
    last_error: str | None = None
    unhealthy_reason: str | None = None
    description: str = ""
    command: str = ""
    args: list[str] = Field(default_factory=list)
    cwd: str = ""
    url: str = ""
    resolved_executable: str = ""
    startup_phase: str = ""
    pid: int | None = None
    started_at: str | None = None
    connected_at: str | None = None
    disconnected_at: str | None = None
    stderr_tail: str = ""
    last_call_started_at: str | None = None
    last_call_duration_ms: int | float | None = None
    failed_call_count: int = 0
    remote_tool_names: list[str] = Field(default_factory=list)
    reflected_tool_names: list[str] = Field(default_factory=list)
    feature_enabled: bool = False
    feature_available: bool = False
    feature_unavailable_reason: str = ""


# ── Approval ticket schemas ───────────────────────────────────────────────────


class ApprovalTicketOut(BaseModel):
    action_descriptor: dict = Field(default_factory=dict)
    review_decision: str = ""
    review_reason: str = ""
    id: str
    conversation_id: str
    control_session_id: str = ""
    execution_source: str = "desktop"
    action_type: str
    tool_name: str
    target_path: str
    target_app: str
    risk_level: str
    reason: str
    action_description: str
    payload: dict = Field(default_factory=dict)
    payload_hash: str
    status: str
    created_at: str
    expires_at: str = ""
    superseded_by: str = ""
    resolved_at: str
    resolved_by: str
    execution_result: str


class ApprovalDecisionIn(BaseModel):
    resolved_by: Optional[str] = "user"


class PendingApprovalEvent(BaseModel):
    ticket_id: str
    action_description: str
    risk_level: str
    tool_name: str
    target_path: str
    target_app: str


# ── Message retrieval schemas ─────────────────────────────────────────────────


class ToolCallOut(BaseModel):
    id: int
    tool_name: str
    input: str = ""
    output: str = ""
    status: str = "complete"
    preview_only: bool = False
    has_full_input: bool = False
    has_full_output: bool = False
    # Read from the full output, so a truncated preview keeps its host badge.
    on_host: bool = False
    # Same for what a browser action verified, so an unverified action still says so.
    browser_outcome: dict | None = None


class MessageOut(BaseModel):
    id: int
    role: str
    content: str
    thinking: str = ""
    status: str = Field("complete", pattern="^(complete|paused|error)$")
    response_duration_ms: int | None = None
    # A limit that applied to this reply, such as a local model without tools.
    notice: str = ""
    tool_calls: list[ToolCallOut] = Field(default_factory=list)
    attachments: list[AttachmentRef] = Field(default_factory=list)
    created_at: str


class MessagesResponse(BaseModel):
    messages: list[MessageOut]
    has_more: bool
    next_before_id: int | None = None


# ── Access grant schemas ──────────────────────────────────────────────────────


class AccessGrantTicketOut(BaseModel):
    id: str
    conversation_id: str
    control_session_id: str = ""
    execution_source: str = "desktop"
    target_type: str
    target_identifier: str
    display_name: str
    action_context: str
    requested_access: str = "read"
    status: str
    created_at: str
    expires_at: str = ""
    payload_hash: str = ""
    superseded_by: str = ""
    resolved_at: str = ""


class AccessGrantDecisionIn(BaseModel):
    decision: str = Field(..., pattern="^(once|session|always|deny)$")


class AccessGrantEvent(BaseModel):
    ticket_id: str
    target_type: str
    target_identifier: str
    display_name: str
    action_context: str
    requested_access: str = "read"


# ── New orchestration event schemas ──────────────────────────────────────────


class ThinkingEvent(BaseModel):
    content: str


class PlanStepOut(BaseModel):
    step_id: str
    description: str
    tool_hints: list[str] = Field(default_factory=list)
    depends_on: list[str] = Field(default_factory=list)
    success_criteria: str
    status: str = "pending"


class PlanEvent(BaseModel):
    plan_id: str
    original_message: str
    steps: list[PlanStepOut]


class StepStartEvent(BaseModel):
    step_id: str
    description: str


class StepCompleteEvent(BaseModel):
    step_id: str
    status: str  # "done" | "failed"


class ObservationEvent(BaseModel):
    step_id: str
    verified: bool
    detail: str


class RetryEvent(BaseModel):
    step_id: str
    reason: str
    attempt: int


class BrowserDevToolsStatusOut(BaseModel):
    """State of the built-in browser server (the chrome-devtools MCP server the extension serves)."""

    server: str
    # False until the server has been started (it starts with the backend).
    running: bool = False
    connected: bool = False
    state: str = "stopped"
    startup_phase: str = ""
    tool_count: int = 0
    last_error: str = ""
    unhealthy_reason: str = ""
    connected_at: str | None = None


class BrowserExtensionStatusOut(BaseModel):
    """The Monaw Chrome extension: installed copy, pairing, and live connection."""

    installed: bool = False
    paired: bool = False
    installed_version: str = ""
    bundled_version: str = ""
    update_available: bool = False
    # The built-in browser server is running.
    server_running: bool = False
    connected: bool = False
    connected_version: str = ""
    last_error: str = ""


class BrowserUseDiagnosticsOut(BaseModel):
    skill_enabled: bool
    skill_available: bool
    skill_unavailable_reason: str = ""
    chrome_found: bool
    # Always "": local paths are not returned by diagnostics.
    chrome_executable: str = ""
    devtools: BrowserDevToolsStatusOut
    extension: BrowserExtensionStatusOut = Field(default_factory=BrowserExtensionStatusOut)
    last_error: str = ""


class BrowserExtensionInstallOut(BaseModel):
    # The folder to pick in Chrome's "Load unpacked" dialog. This is the one
    # diagnostics response that returns a local path, because the user needs it.
    folder: str
    version: str
    folder_opened: bool = False
    extensions_page_opened: bool = False
    status: BrowserUseDiagnosticsOut


class ObservabilityUsageOut(BaseModel):
    input_tokens: int = 0
    output_tokens: int = 0
    reasoning_tokens: int = 0
    cached_tokens: int = 0
    image_tokens: int = 0
    total_tokens: int = 0
    source: str = ""


class ObservabilityTrendPointOut(BaseModel):
    day: str
    runs: int = 0
    tokens: int = 0
    average_duration_ms: float = 0


class ObservabilityReasonCountOut(BaseModel):
    reason: str
    count: int


class ObservabilityToolCountOut(BaseModel):
    tool_name: str
    count: int


class ObservabilityModelUsageOut(BaseModel):
    model: str
    provider: str
    runs: int = 0
    tokens: int = 0


class ObservabilitySummaryOut(BaseModel):
    total_runs: int = 0
    successful_runs: int = 0
    success_rate: float = 0
    failed_runs: int = 0
    total_tokens: int = 0
    estimated_cost_usd: float = 0
    average_duration_ms: float = 0
    tool_error_count: int = 0
    storage_path: str = ""
    token_usage_over_time: list[ObservabilityTrendPointOut] = Field(default_factory=list)
    duration_trend: list[ObservabilityTrendPointOut] = Field(default_factory=list)
    top_error_reasons: list[ObservabilityReasonCountOut] = Field(default_factory=list)
    top_failing_tools: list[ObservabilityToolCountOut] = Field(default_factory=list)
    model_usage: list[ObservabilityModelUsageOut] = Field(default_factory=list)
    storage_metrics: dict[str, Any] = Field(default_factory=dict)
    runtime_metrics: dict[str, Any] = Field(default_factory=dict)
    field_classification: dict[str, Any] = Field(default_factory=dict)


class ObservabilityRunOut(BaseModel):
    run_id: str
    conversation_id: str = ""
    message_id: str = ""
    source: str = ""
    model: str = ""
    provider: str = ""
    status: str = ""
    failure_reason: str = ""
    failure_pattern: str = ""
    started_at: str = ""
    finished_at: str = ""
    duration_ms: int = 0
    user_message: str = ""
    final_output: str = ""
    input_tokens: int = 0
    output_tokens: int = 0
    reasoning_tokens: int = 0
    cached_tokens: int = 0
    image_tokens: int = 0
    total_tokens: int = 0
    usage_source: str = ""
    estimated_cost_usd: float = 0
    cost_source: str = ""
    tool_count: int = 0
    tool_error_count: int = 0
    event_count: int = 0
    metadata_json: str = ""


class ObservabilityEventOut(BaseModel):
    event_id: str
    run_id: str
    conversation_id: str = ""
    message_id: str = ""
    event_type: str = ""
    level: str = ""
    status: str = ""
    source: str = ""
    model: str = ""
    provider: str = ""
    tool_name: str = ""
    error_code: str = ""
    error_message: str = ""
    duration_ms: int | float = 0
    input: Any = None
    output: Any = None
    tokens: ObservabilityUsageOut | None = None
    metadata: dict[str, Any] = Field(default_factory=dict)
    created_at: str = ""


class ObservabilityErrorOut(BaseModel):
    error_id: str
    run_id: str = ""
    conversation_id: str = ""
    message_id: str = ""
    level: str = ""
    logger_name: str = ""
    module: str = ""
    error_type: str = ""
    message: str = ""
    traceback: str = ""
    metadata: dict[str, Any] = Field(default_factory=dict)
    created_at: str = ""


class ObservabilityReplayOut(BaseModel):
    replay_id: str
    source_run_id: str
    replay_run_id: str = ""
    conversation_id: str = ""
    status_change: str = ""
    duration_delta_ms: int = 0
    token_delta: int = 0
    tool_sequence_diff: str = ""
    failure_reason_diff: str = ""
    metadata: dict[str, Any] = Field(default_factory=dict)
    created_at: str = ""


class ObservabilityRunDetailOut(ObservabilityRunOut):
    events: list[ObservabilityEventOut] = Field(default_factory=list)
    errors: list[ObservabilityErrorOut] = Field(default_factory=list)
    replays: list[ObservabilityReplayOut] = Field(default_factory=list)
    tool_sequence: list[str] = Field(default_factory=list)


class ObservabilitySupportModeOut(BaseModel):
    enabled: bool
    expires_at_epoch: float
    remaining_seconds: int


class ObservabilityBackendLogOut(BaseModel):
    path: str
    exists: bool
    size_bytes: int = 0
    lines: list[str] = Field(default_factory=list)
    truncated: bool = False
    error: str = ""


class ObservabilityReplayResultOut(BaseModel):
    source_run_id: str
    replay_run_id: str
    conversation_id: str
    status: str
    summary: str
    errors: list[str] = Field(default_factory=list)
    comparison: ObservabilityReplayOut


class ObservabilityDebugBundleOut(BaseModel):
    filename: str
    run_id: str
    size_bytes: int = 0
    encrypted: bool = False


class DataDeletionRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    confirm: bool = False


class DataDeletionResult(BaseModel):
    ok: bool = True
    deleted: dict[str, int] = Field(default_factory=dict)
    deleted_at: str = ""


# ── Memory schemas ──────────────────────────────────────────────────────────


class MemoryOut(BaseModel):
    id: str
    scope: str
    kind: str
    content: str
    importance: int = 5
    source: str = "user"
    created_at: str = ""
    updated_at: str = ""
    workspace: str = ""
    source_refs: list[str] = Field(default_factory=list)
    revision: int = 1
    supersedes_revision: int | None = None


class MemorySearchOut(MemoryOut):
    score: float = 0.0
    relevance: float = 0.0
    match_type: str = "keyword"


class MemoryCreate(BaseModel):
    content: str = Field(..., min_length=1, max_length=500)
    scope: str = Field("global", pattern="^(global|workspace)$")
    kind: str = Field("fact", pattern="^(rule|preference|fact)$")
    importance: int = Field(5, ge=1, le=10)
    workspace: str = Field("", max_length=1000)


class MemoryUpdate(BaseModel):
    content: Optional[str] = Field(None, min_length=1, max_length=500)
    kind: Optional[str] = Field(None, pattern="^(rule|preference|fact)$")
    importance: Optional[int] = Field(None, ge=1, le=10)


class MemoryWorkspaceOut(BaseModel):
    workspace: str
    path: str
    count: int

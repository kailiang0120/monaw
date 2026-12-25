import type { BrowserActionOutcome } from '../browserAction'

export interface ConversationWorkspace {
  workspace_dir: string
}

export interface Conversation {
  id: string
  title: string
  created_at: string
  /** Last activity. */
  updated_at?: string
  workspace_dir?: string
  /** A default working folder, including saved folders from earlier versions. */
  workspace_is_default?: boolean
  /** A turn is running in it now. */
  running?: boolean
}

export interface OkResponse {
  ok: boolean
}

export interface ChatJobCreateResponse {
  job_id: string
  conversation_id: string
}

export interface ChatSteerResponse {
  message_id: string
  conversation_id: string
  status: string
}

/** A turn still running, with what the user sent to start it. */
export interface ChatRun {
  run_id: string
  conversation_id: string
  message: string
  attachments: UploadedAttachment[]
  started_at: number
  /** A resumed Run: it continues the paused reply and has no user message of its own. */
  continuation?: boolean
  /** Persisted prompt, if the active run has already saved its recovery checkpoint. */
  user_message_id?: number | null
}

export interface TurnStartedEvent {
  run_id: string
  conversation_id: string
}

export interface SteeringAppliedEvent {
  message_id: string
  message: string
  attachments?: UploadedAttachment[]
  reset_response?: boolean
}

export interface ChatJob {
  job_id: string
  conversation_id: string
  status: string
  started_at: string
  workflow_engine: string
  active_graph_node: string
  checkpoint_status: string
  last_resume_reason: string
  dropped_subscriber_events: number
}

export type ScheduleKind = 'cron' | 'interval' | 'once'
export type ScheduledTaskOverlapPolicy = 'skip' | 'queue' | 'cancel_previous'

export interface ScheduledTask {
  workflowBinding?: WorkflowBinding | null
  id: string
  title: string
  prompt: string
  scheduleKind: ScheduleKind
  cronExpr: string
  intervalSeconds: number
  runAt: string
  timezone: string
  enabled: boolean
  overlapPolicy: ScheduledTaskOverlapPolicy
  notifyTelegram: boolean
  telegramChatId: string
  reuseConversation: boolean
  workspaceDir?: string
  modelProvider?: '' | ModelProvider
  modelName?: string
  modelReasoningEffort?: string
  lastRunAt: string
  lastRunStatus: string
  lastRunConversationId: string
  nextRunAt: string
  consecutiveFailures: number
  running: boolean
  queued?: boolean
  createdAt: string
  updatedAt: string
}

export interface ScheduledTaskRun {
  workflowBinding?: WorkflowBinding | null
  scheduledFor?: string
  businessDate?: string
  id: number
  taskId: string
  conversationId: string
  startedAt: string
  finishedAt: string
  status: 'running' | 'ok' | 'error' | 'skipped' | string
  finalText: string
  error: string
  notificationStatus?: 'not_requested' | 'pending' | 'sending' | 'sent' | 'failed' | 'blocked'
  notificationError?: string
}

export interface WorkflowBinding {
  workflow_id: string
  version: number
  date_offset: number
}

export interface ScheduledTaskInput {
  workflowBinding?: WorkflowBinding | null
  title: string
  prompt: string
  scheduleKind: ScheduleKind
  cronExpr?: string
  intervalSeconds?: number
  runAt?: string
  timezone?: string
  enabled?: boolean
  overlapPolicy?: ScheduledTaskOverlapPolicy
  notifyTelegram?: boolean
  telegramChatId?: string
  reuseConversation?: boolean
  workspaceDir?: string
  modelProvider?: '' | ModelProvider
  modelName?: string
  modelReasoningEffort?: string
}

export interface SchedulePreviewRequest {
  scheduleKind: ScheduleKind
  cronExpr?: string
  intervalSeconds?: number
  runAt?: string
  timezone?: string
}

export interface TelegramChatTarget {
  id: string
  label: string
}

export interface ContextUsage {
  used: number
  limit: number
  compaction_at: number
  percentage: number
  free_tokens: number
  compaction_buffer_tokens: number
  tool_call_count: number
  loaded_tool_count: number
  estimator: string
  breakdown: {
    key: string
    label: string
    tokens: number
    percentage: number
    kind: 'used' | 'reserved' | 'free' | 'excluded'
    detail: string
    count: number
  }[]
  notes: string
}

export interface UploadedAttachment {
  id: string
  name: string
  path: string
  mime_type: string
  size: number
  width?: number
  height?: number
  conversation_id?: string
  expires_at?: number | null
  /** A screen snapshot is shared with its own message only, and with one destination. */
  kind?: '' | 'screen_snapshot'
  shared_with?: string
  allow_tools?: boolean
}

export interface SavedMessage {
  id: number
  role: 'user' | 'assistant'
  content: string
  thinking: string
  status?: 'complete' | 'paused' | 'error'
  response_duration_ms?: number | null
  /** A limit that applied to this reply; absent or empty in older history. */
  notice?: string
  attachments?: UploadedAttachment[]
  tool_calls: {
    id: number
    tool_name: string
    input: string
    output: string
    status: string
    preview_only?: boolean
    has_full_input?: boolean
    has_full_output?: boolean
    on_host?: boolean
    browser_outcome?: BrowserActionOutcome | null
  }[]
  created_at: string
}

export interface MessagesResponse {
  messages: SavedMessage[]
  has_more: boolean
  next_before_id?: number | null
}

export interface AccessGrantTicket {
  id: string
  conversation_id: string
  target_type: string
  target_identifier: string
  display_name: string
  action_context: string
  requested_access: 'read' | 'write' | 'delete' | 'launch' | string
  status: string
  created_at: string
  resolved_at: string
}

export type AccessGrantDecision = 'once' | 'session' | 'always' | 'deny'

export interface ConfirmationSettings {
  mutate: boolean
  delete: boolean
  launch_app: boolean
  click: boolean
  type: boolean
}

export interface PathRule {
  path: string
  read: boolean
  write: boolean
  delete: boolean
  launch: boolean
  require_confirmation: boolean
  enabled: boolean
}

export interface AppRule {
  alias: string
  display_name: string
  exe_paths: string[]
  launch_allowed: boolean
  uia_allowed: boolean
  screen_fallback_allowed: boolean
  require_confirmation: boolean
  enabled: boolean
}

export interface PermissionProfile {
  confirmations: ConfirmationSettings
  blocked_roots: string[]
  path_rules: PathRule[]
  app_rules: AppRule[]
  allow_delete: boolean
  dangerous_actions_require_confirm: boolean
  allow_screen_fallback: boolean
}

export interface SkillDescriptor {
  slug: string
  name: string
  display_name: string
  summary: string
  description: string
  version: string
  enabled_by_default: boolean
  enabled: boolean
  available: boolean
  always: boolean
  unavailable_reason: string
  load_error: string
  tier: 'internal' | 'recommended' | 'optional'
  recommended: boolean
  hidden: boolean
}

export interface MCPServerConfig {
  server_id?: string
  credential_refs?: Partial<Record<'env' | 'headers', Record<string, string>>>
  legacy_secret_fields?: Partial<Record<'env' | 'headers', string[]>>
  name: string
  enabled: boolean
  transport: 'stdio' | 'streamable_http'
  command: string
  args: string[]
  env: Record<string, string>
  cwd: string
  url: string
  headers: Record<string, string>
  startup_timeout_ms: number
  call_timeout_ms: number
  reconnect_on_unhealthy: boolean
  allow_list: string[]
  trusted_tools: string[]
  tool_risk_overrides: Record<string, 'low' | 'medium' | 'high'>
  description: string
}

export interface MCPServerDiagnostics {
  name: string
  enabled: boolean
  transport: 'stdio' | 'streamable_http'
  connected: boolean
  state: string
  tool_count: number
  last_error: string | null
  unhealthy_reason: string | null
  description: string
  command: string
  args: string[]
  cwd: string
  url: string
  resolved_executable: string
  startup_phase: string
  pid: number | null
  started_at: string | null
  connected_at: string | null
  disconnected_at: string | null
  stderr_tail: string
  last_call_started_at: string | null
  last_call_duration_ms: number | null
  failed_call_count: number
  remote_tool_names: string[]
  reflected_tool_names: string[]
  feature_enabled: boolean
  feature_available: boolean
  feature_unavailable_reason: string
}

export interface BrowserDevToolsStatus {
  server: string
  running: boolean
  connected: boolean
  state: string
  startup_phase: string
  tool_count: number
  last_error: string
  unhealthy_reason: string
  connected_at: string | null
}

export interface BrowserExtensionStatus {
  installed: boolean
  paired: boolean
  installed_version: string
  bundled_version: string
  update_available: boolean
  server_running: boolean
  connected: boolean
  connected_version: string
  last_error: string
}

export interface BrowserUseDiagnostics {
  skill_enabled: boolean
  skill_available: boolean
  skill_unavailable_reason: string
  chrome_found: boolean
  chrome_executable: string
  /** The built-in browser server that the extension connects to. */
  devtools: BrowserDevToolsStatus
  extension?: BrowserExtensionStatus
  last_error: string
}

export interface BrowserExtensionInstallResult {
  /** The folder to pick in Chrome's "Load unpacked" dialog. */
  folder: string
  version: string
  folder_opened: boolean
  extensions_page_opened: boolean
  status: BrowserUseDiagnostics
}

export interface DiagnosticsSummary {
  backend: {
    name: string
    version: string
    port: number
    runtime_dir: string
    database: {
      path: string
      exists: boolean
      size_bytes: number
    }
  }
  scheduler: {
    running: boolean
    stopping?: boolean
    inflight_tasks?: number
    startup_error?: string
  }
  telegram: {
    configured: boolean
    running: boolean
    startup_error: string
  }
  mcp: {
    enabled: boolean
    configured_servers: number
    runtime_servers: number
    connected_servers: number
    unhealthy_servers: number
    state?: string
    startup_error?: string
  }
  browser: {
    chrome_found: boolean
    devtools_state: string
    devtools_connected: boolean
    last_error: string
  }
  sandbox: SandboxStatus
}

export interface ObservabilityUsage {
  input_tokens: number
  output_tokens: number
  reasoning_tokens: number
  cached_tokens: number
  image_tokens: number
  total_tokens: number
  source: string
}

export interface ObservabilitySummary {
  total_runs: number
  successful_runs: number
  success_rate: number
  failed_runs: number
  total_tokens: number
  estimated_cost_usd: number
  average_duration_ms: number
  tool_error_count: number
  storage_path: string
  token_usage_over_time: Array<{ day: string; runs: number; tokens: number; average_duration_ms: number }>
  duration_trend: Array<{ day: string; runs: number; tokens: number; average_duration_ms: number }>
  top_error_reasons: Array<{ reason: string; count: number }>
  top_failing_tools: Array<{ tool_name: string; count: number }>
  model_usage: Array<{ model: string; provider: string; runs: number; tokens: number }>
  storage_metrics: Record<string, unknown>
  runtime_metrics: Record<string, unknown>
  field_classification: Record<string, unknown>
}

export interface ObservabilityRun {
  run_id: string
  conversation_id: string
  message_id: string
  source: string
  model: string
  provider: string
  status: string
  failure_reason: string
  failure_pattern: string
  started_at: string
  finished_at: string
  duration_ms: number
  user_message: string
  final_output: string
  input_tokens: number
  output_tokens: number
  reasoning_tokens: number
  cached_tokens: number
  image_tokens: number
  total_tokens: number
  usage_source: string
  estimated_cost_usd: number
  cost_source: string
  tool_count: number
  tool_error_count: number
  event_count: number
  metadata_json?: string
}

export interface ObservabilityEvent {
  event_id: string
  run_id: string
  conversation_id: string
  message_id: string
  event_type: string
  level: string
  status: string
  source: string
  model: string
  provider: string
  tool_name: string
  error_code: string
  error_message: string
  duration_ms: number
  input: unknown
  output: unknown
  tokens: ObservabilityUsage | null
  metadata: Record<string, unknown>
  created_at: string
}

export interface ObservabilityError {
  error_id: string
  run_id: string
  conversation_id: string
  message_id: string
  level: string
  logger_name: string
  module: string
  error_type: string
  message: string
  traceback: string
  metadata: Record<string, unknown>
  created_at: string
}

export interface ObservabilityReplay {
  replay_id: string
  source_run_id: string
  replay_run_id: string
  conversation_id: string
  status_change: string
  duration_delta_ms: number
  token_delta: number
  tool_sequence_diff: string
  failure_reason_diff: string
  metadata: Record<string, unknown>
  created_at: string
}

export interface ObservabilityRunDetail extends ObservabilityRun {
  events: ObservabilityEvent[]
  errors: ObservabilityError[]
  replays: ObservabilityReplay[]
  tool_sequence: string[]
}

export interface ObservabilitySupportMode {
  enabled: boolean
  expires_at_epoch: number
  remaining_seconds: number
}

export interface ObservabilityBackendLog {
  path: string
  exists: boolean
  size_bytes?: number
  lines: string[]
  truncated: boolean
  error?: string
}

export interface ObservabilityReplayResult {
  source_run_id: string
  replay_run_id: string
  conversation_id: string
  status: string
  summary: string
  errors: string[]
  comparison: ObservabilityReplay
}

export interface ObservabilityDebugBundle {
  filename: string
  run_id: string
  size_bytes: number
  encrypted: boolean
}

export interface DataDeletionResult {
  ok: boolean
  deleted: Record<string, number>
  deleted_at: string
}

/** Each model server the user added is its own connection, "local:<service id>". */
export type LocalProvider = `local:${string}`
export type ModelProvider = 'openai' | 'gemini' | 'codex' | LocalProvider

/** full: every enabled tool; essential: find, read and edit files; chat: none. */
export type LocalToolMode = 'full' | 'essential' | 'chat'

/** "auto" uses what the server reports; 0 tokens uses its loaded context size. */
export interface LocalModelOptions {
  tool_mode: LocalToolMode
  tools: 'auto' | 'on'
  vision: 'auto' | 'on' | 'off'
  context_tokens: number
}

export interface LocalService {
  /** Never changes, so the default model, schedules and the saved key keep pointing here. */
  id: string
  name: string
  base_url: string
  models: string[]
  options: Record<string, LocalModelOptions>
}

/** What a chat will use, after the server's report and the user's choices. */
export interface LocalModelCapabilities {
  tools: boolean
  vision: boolean
  context_tokens: number
  context_known: boolean
  /** The mode the user chose, and the one chats use as the backend decides it. */
  chosen_mode: LocalToolMode
  tool_mode: LocalToolMode
  /** The context each mode's own instructions and tools need. */
  full_context_tokens: number
  essential_context_tokens: number
  /** False until the server has been asked about this model. */
  checked: boolean
}

/** Facts the server reports; null when it does not say. */
export interface LocalModelInfo {
  id: string
  tools: boolean | null
  vision: boolean | null
  reasoning: boolean | null
  context_tokens: number | null
  max_context_tokens: number | null
  /** Set when the server only forwards this model to another host. */
  remote_host: string
}

export interface LocalModelTarget {
  service_id: string
  base_url: string
  /** Omit to use the service's saved key, which is only sent to its saved address. */
  api_key?: string
}

export interface LocalModelDiscovery {
  ok: boolean
  base_url: string
  on_this_computer: boolean
  server: string
  lists_models: boolean
  models: LocalModelInfo[]
  error_code: string
  error: string
}

export interface LocalModelTest {
  ok: boolean
  base_url: string
  model: LocalModelInfo | null
  capabilities: LocalModelCapabilities | null
  tool_check: 'passed' | 'failed' | 'skipped'
  tool_detail: string
  duration_ms: number
  error_code: string
  error: string
}

export interface AgentSettings {
  permissions_config_path?: string
  llm: {
    provider: ModelProvider
    model_name: string
    reasoning_effort: 'none' | 'minimal' | 'low' | 'medium' | 'high' | 'xhigh' | 'max' | 'ultra'
    max_iterations_per_turn: number
    max_turn_seconds: number
    max_llm_call_seconds: number
    /** Model tokens one chat message may use before the task pauses; 0 is no limit. */
    max_tokens_per_turn: number
    /** Model names the user added, by provider. */
    custom_models?: Partial<Record<ModelProvider, string[]>>
    /** The user's own model server and per-model choices. */
    /** The user's own model servers. */
    local_services: LocalService[]
  }
  speech_to_text: {
    provider: SpeechToTextProvider
  }
  mcp: {
    enabled: boolean
    servers: MCPServerConfig[]
  }
  browser: {
    screenshots_dir: string
    extension_port?: number
    allowed_domains: string[]
  }
  memory: {
    enabled: boolean
    auto_learn: boolean
    retrieval_limit: number
    max_injected_chars: number
    min_relevance_score: number
    /** "auto" uses the saved OpenAI or Google key; "off" matches by keywords only. */
    semantic_search?: 'auto' | 'off' | 'openai' | 'gemini' | 'local'
    embedding_model?: string
    embedding_endpoint?: string
    embedding_timeout?: number
  }
  tools: {
    skills: Record<string, boolean>
  }
  permissions: {
    mode: 'default' | 'full_access' | 'auto_review' | 'custom'
    confirmations: ConfirmationSettings
    blocked_roots: string[]
    path_rules: PathRule[]
    app_rules: AppRule[]
    allow_delete: boolean
    dangerous_actions_require_confirm: boolean
    allow_screen_fallback: boolean
    custom_profile?: PermissionProfile
  }
  sandbox: {
    enabled: boolean
    mode: 'off' | 'disabled' | 'auto' | 'enforce' | 'host' | 'docker' | 'local_restricted'
    default_profile: 'standard' | 'untrusted' | 'host_required'
    default_write_strategy: 'discard' | 'copy_out' | 'direct_rw'
    allowed_bind_roots: string[]
    blocked_bind_roots: string[]
    preserve_artifacts_days: number
    resources: {
      timeout_seconds: number
      memory_mb: number
      cpus: number
      pids: number
      max_output_bytes: number
      max_copy_in_bytes: number
      max_copy_out_bytes: number
    }
    network: {
      default: 'deny' | 'allow_with_approval' | 'allow'
    }
    docker: {
      enabled: boolean
      image: string
      pull_policy: 'never' | 'missing' | 'always'
      read_only_root: boolean
      no_new_privileges: boolean
    }
    local_restricted: {
      enabled: boolean
    }
  }
  identity: {
    agent_name: string
    user_name: string
    user_identity: string
    communication_style: string
  }
  execution_detail: 'simple' | 'detailed' | 'developer'
  settings_version: string
  available_skills: SkillDescriptor[]
  api_keys: {
    has_openai_key: boolean
    has_google_key: boolean
    has_tavily_key: boolean
    has_keenable_key: boolean
    /** IDs of the local services that have a saved key. */
    local_services: string[]
    has_telegram_bot_token: boolean
    has_telegram_allowlist: boolean
  }
  telegram_allowed_user_ids: string
  telegram_allowed_chat_ids: string
}

export interface ModelOptions {
  providers: Array<{
    id: AgentSettings['llm']['provider']
    connection_id?: string
    protocol?: string
    available?: boolean
    unavailable_reason?: string
    label: string
    models: string[]
    /** Display names by model, where the provider gives them. */
    labels?: Record<string, string>
    /** Supported reasoning levels by model, where the provider lists them. */
    reasoning_efforts?: Record<string, Array<AgentSettings['llm']['reasoning_effort']>>
    /** "account" when the list came from the signed-in ChatGPT account. */
    source?: string
    /** Local services only: whether the address is this computer, and its host otherwise. */
    on_this_computer?: boolean
    host?: string
    /** Local connection only, by model. */
    capabilities?: Record<string, LocalModelCapabilities>
  }>
}

/** "auto" uses whichever OpenAI or Google key is saved. */
export type SpeechToTextProvider = 'auto' | 'openai' | 'gemini'

export interface StorageCategory {
  id: string
  label: string
  description: string
  bytes: number
  /** What cleaning would free; 0 when the category has no cleanup. */
  cleanable_bytes: number
  /** "backend" cleans through the API, "app" through the desktop app. */
  clean: 'backend' | 'app' | null
  clean_label: string
  /** Shown before a cleanup that cannot be undone. */
  warning: string
}

export interface StorageUsage {
  location: string
  total_bytes: number
  categories: StorageCategory[]
}

export interface StorageCleanResult {
  freed_bytes: number
  usage: StorageUsage
}

export interface SpeechToTextStatus {
  provider: SpeechToTextProvider
  /** The provider voice input uses now; empty when it has no key. */
  active_provider: '' | 'openai' | 'gemini'
  model: string
  configured: boolean
}

export interface SpeechToTextTranscription {
  text: string
}

export interface WorkspaceInstructions {
  path: string
  content: string
}

export interface SettingsUpdatePayload {
  expected_settings_version?: string
  llm?: AgentSettings['llm']
  speech_to_text?: AgentSettings['speech_to_text']
  mcp?: AgentSettings['mcp']
  browser?: AgentSettings['browser']
  memory?: AgentSettings['memory']
  tools?: AgentSettings['tools']
  permissions?: AgentSettings['permissions']
  sandbox?: AgentSettings['sandbox']
  identity?: AgentSettings['identity']
  execution_detail?: AgentSettings['execution_detail']
  openai_api_key?: string
  google_api_key?: string
  tavily_api_key?: string
  keenable_api_key?: string
  /** By service ID; '' removes the saved key. */
  local_api_keys?: Record<string, string>
  telegram_bot_token?: string
  telegram_allowed_user_ids?: string
  telegram_allowed_chat_ids?: string
  model_provider?: string
  model_name?: string
  reasoning_effort?: string
  controller_permission_mode?: string
}

export interface SandboxStatus {
  execution_environment?: ExecutionEnvironment
  enabled: boolean
  mode: AgentSettings['sandbox']['mode']
  default_profile: AgentSettings['sandbox']['default_profile']
  default_network: AgentSettings['sandbox']['network']['default']
  default_write_strategy: AgentSettings['sandbox']['default_write_strategy']
  selected_backend: string
  isolation: 'strong' | 'advisory' | 'none' | string
  reason_code: string
  reason: string
  representative_shell: string
  representative_profile: string
  fallback_backend: string
  fallback_isolation: string
  fallback_reason_code: string
  fallback_reason: string
  python_import_support: 'probed' | 'builtin_fallback' | 'unavailable' | string
  python_import_detail: string
  backends: Record<string, {
    backend: string
    enabled: boolean
    available: boolean
    security_label: string
    network_enforcement: string
    version?: string
    reason?: string
  }>
}

export interface AppEntry {
  alias: string
  display_name: string
  exe_paths: string[]
  added_at: string
}

export interface ControllerPolicy {
  mode: string
  permitted_roots: string[]
  blocked_roots: string[]
  allow_delete: boolean
  dangerous_actions_require_confirm: boolean
  allowlisted_apps: AppEntry[]
}

export interface ExecutionEnvironment {
  backend: string
  summary: string
  workspace: string
  execution_workspace: string
  shell: string
  image?: string
  filesystem: string
  network: string
  writes: string
  approval_required: boolean
  /** Absent on results saved before the field existed; fall back to the backend name. */
  on_host?: boolean
  always_ask?: boolean
  user_review_only?: boolean
  reason: string
  scope: string
}

/** Safe runtime facts supplied by the backend; never script bodies or form values. */
export interface ActionDescriptor {
  preview_required?: boolean
  authorization_binding?: string
  connector_preview?: Record<string, string | number | boolean>
  action_id: string
  run_id?: string
  operation_id?: string
  tool_name: string
  action_kind: string
  target?: { origin?: string; page_id?: number; app?: string; path?: string; server_id?: string }
  destination?: string
  data_scope?: {
    files?: { name?: string; path?: string; size_bytes?: number; sensitivity?: string[] }[]
    file_count?: number
    size_bytes?: number
    classification?: string
  }
  side_effect?: string
  risk_level?: string
  context_version?: string
  human_only?: boolean
  /** Monaw cannot observe everything this action sends or changes. */
  opaque?: boolean
  /** Other origins the action is known to contact, such as link ping URLs. */
  also_sends_to?: string[]
}

export interface ApprovalTicket {
  action_descriptor?: ActionDescriptor
  review_decision?: 'approve' | 'deny' | 'ask' | ''
  review_reason?: string
  id: string
  conversation_id: string
  action_type: string
  tool_name: string
  target_path: string
  target_app: string
  risk_level: string
  reason: string
  action_description: string
  payload: {
    args?: {
      env_keys?: string[]
      sandbox?: {
        execution_environment?: ExecutionEnvironment
        backend?: string
        selected_backend?: string
        security_label?: string
        env_inheritance?: string
        explicit_env_keys?: string[]
        blocked_env_keys?: string[]
      }
    }
  }
  payload_hash: string
  status: string
  created_at: string
  resolved_at: string
  resolved_by: string
  execution_result: string
}

export interface ApprovalEvent {
  action_descriptor?: ActionDescriptor
  execution_environment?: ExecutionEnvironment
  /** Optional planner preview for a supported native file approval. */
  file_preview?: unknown
  ticket_id: string
  action: string
  reason: string
  decision?: 'approve' | 'deny' | 'ask' | 'timed_out' | 'withdrawn' | 'unavailable'
  review_reason?: string
  resolved_by?: string
}

export interface PlanStep {
  step_id: string
  description: string
  tool_hints: string[]
  depends_on: string[]
  success_criteria: string
  status: 'pending' | 'active' | 'done' | 'failed' | 'retrying'
}

export interface PlanEvent {
  plan_id: string
  original_message: string
  steps: PlanStep[]
}

export interface StepEvent {
  step_id: string
  description?: string
  status?: string
  verified?: boolean
  detail?: string
  reason?: string
  attempt?: number
}

export interface AccessGrantRequiredEvent {
  ticket_id: string
  target_type: string
  target_identifier: string
  display_name: string
  action_context: string
  requested_access?: 'read' | 'write' | 'delete' | 'launch' | string
}

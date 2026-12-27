# API Route Reference

This file is generated from FastAPI route definitions. Update it with:

```powershell
uv run --project backend python scripts/generate-api-docs.py
```

The backend API is a privileged local control plane. All `/api` routes
require an Electron-minted bearer session. `/health` is the only
unauthenticated runtime endpoint.

| Method | Path | Required scope | Response model |
| --- | --- | --- | --- |
| `GET` | `/api/access-grants/pending` | `approval:resolve` | `list` |
| `POST` | `/api/access-grants/{ticket_id}/resolve` | `approval:resolve` | `AccessGrantTicketOut` |
| `GET` | `/api/approvals/history` | `approval:resolve` | `list` |
| `GET` | `/api/approvals/pending` | `approval:resolve` | `list` |
| `POST` | `/api/approvals/{ticket_id}/approve` | `approval:resolve` | `ApprovalTicketOut` |
| `GET` | `/api/approvals/{ticket_id}/preview` | `approval:resolve` | `dict` |
| `POST` | `/api/approvals/{ticket_id}/reject` | `approval:resolve` | `ApprovalTicketOut` |
| `POST` | `/api/chat` | `agent:run` | `stream/file/none` |
| `GET` | `/api/chat/jobs` | `agent:run` | `list` |
| `POST` | `/api/chat/jobs` | `agent:run` | `ChatJobCreateResponse` |
| `POST` | `/api/chat/jobs/{job_id}/cancel` | `agent:run` | `OkResponse` |
| `GET` | `/api/chat/jobs/{job_id}/stream` | `agent:run` | `stream/file/none` |
| `GET` | `/api/chat/runs` | `agent:run` | `list` |
| `GET` | `/api/chat/runs/{run_id}/events` | `agent:run` | `stream/file/none` |
| `POST` | `/api/chat/steer` | `agent:run` | `ChatSteerResponse` |
| `POST` | `/api/chat/stop` | `agent:run` | `OkResponse` |
| `GET` | `/api/connectors/accounts` | `settings:read` | `dict` |
| `DELETE` | `/api/connectors/accounts/{account_id}` | `settings:write` | `dict` |
| `PATCH` | `/api/connectors/accounts/{account_id}` | `settings:write` | `dict` |
| `POST` | `/api/connectors/accounts/{account_id}/disconnect` | `settings:write` | `dict` |
| `GET` | `/api/connectors/composio/configuration` | `settings:read` | `dict` |
| `DELETE` | `/api/connectors/composio/key` | `connectors:credentials` | `dict` |
| `PUT` | `/api/connectors/composio/key` | `connectors:credentials` | `dict` |
| `POST` | `/api/connectors/composio/login` | `settings:write` | `dict` |
| `DELETE` | `/api/connectors/composio/login/{login_id}` | `settings:write` | `dict` |
| `POST` | `/api/connectors/composio/login/{login_id}/poll` | `settings:write` | `dict` |
| `GET` | `/api/connectors/github/configuration` | `settings:read` | `dict` |
| `POST` | `/api/connectors/github/login` | `settings:write` | `dict` |
| `DELETE` | `/api/connectors/github/login/{login_id}` | `settings:write` | `dict` |
| `POST` | `/api/connectors/github/login/{login_id}/poll` | `settings:write` | `dict` |
| `POST` | `/api/connectors/github/token` | `connectors:credentials` | `dict` |
| `GET` | `/api/connectors/providers` | `settings:read` | `dict` |
| `GET` | `/api/conversations` | `agent:run` | `list` |
| `POST` | `/api/conversations` | `agent:run` | `ConversationOut` |
| `POST` | `/api/conversations/workspace-files` | `agent:run` | `WorkspaceFiles` |
| `POST` | `/api/conversations/workspace-validation` | `agent:run` | `ConversationWorkspace` |
| `DELETE` | `/api/conversations/{conv_id}` | `agent:run` | `OkResponse` |
| `PATCH` | `/api/conversations/{conv_id}` | `agent:run` | `ConversationOut` |
| `GET` | `/api/conversations/{conv_id}/context-usage` | `agent:run` | `ContextUsagePayload` |
| `GET` | `/api/conversations/{conv_id}/messages` | `agent:run` | `MessagesResponse` |
| `GET` | `/api/diagnostics/browser-use` | `diagnostics:read` | `BrowserUseDiagnosticsOut` |
| `POST` | `/api/diagnostics/browser-use/extension/install` | `diagnostics:control` | `BrowserExtensionInstallOut` |
| `POST` | `/api/diagnostics/browser-use/reset` | `diagnostics:control` | `BrowserUseDiagnosticsOut` |
| `GET` | `/api/diagnostics/mcp` | `diagnostics:read` | `list` |
| `POST` | `/api/diagnostics/mcp/{name}/reconnect` | `diagnostics:control` | `MCPServerDiagnosticsOut` |
| `GET` | `/api/diagnostics/summary` | `diagnostics:read` | `DiagnosticsSummaryPayload` |
| `GET` | `/api/diagnostics/support-report` | `diagnostics:read` | `stream/file/none` |
| `GET` | `/api/events` | `agent:run` | `stream/file/none` |
| `POST` | `/api/file-mutations/preview` | `files:mutate` | `stream/file/none` |
| `POST` | `/api/file-mutations/{mutation_id}/apply` | `files:mutate` | `stream/file/none` |
| `GET` | `/api/file-mutations/{operation_id}/undo-capability` | `files:mutate` | `stream/file/none` |
| `POST` | `/api/file-mutations/{operation_or_mutation_id}/undo` | `files:mutate` | `stream/file/none` |
| `POST` | `/api/file-mutations/{operation_or_mutation_id}/undo-preview` | `files:mutate` | `stream/file/none` |
| `GET` | `/api/files/{attachment_id}` | `files:read` | `stream/file/none` |
| `GET` | `/api/files/{attachment_id}/location` | `files:locate` | `stream/file/none` |
| `GET` | `/api/files/{attachment_id}/preview` | `files:read` | `stream/file/none` |
| `GET` | `/api/memories` | `agent:run` | `list` |
| `POST` | `/api/memories` | `agent:run` | `MemoryOut` |
| `GET` | `/api/memories/index/health` | `agent:run` | `stream/file/none` |
| `POST` | `/api/memories/index/rebuild` | `agent:run` | `stream/file/none` |
| `GET` | `/api/memories/inspect` | `agent:run` | `stream/file/none` |
| `GET` | `/api/memories/search` | `agent:run` | `list` |
| `GET` | `/api/memories/workspaces` | `agent:run` | `list` |
| `DELETE` | `/api/memories/{memory_id}` | `agent:run` | `OkResponse` |
| `PATCH` | `/api/memories/{memory_id}` | `agent:run` | `MemoryOut` |
| `GET` | `/api/messages/{message_id}/tool-calls` | `agent:run` | `list` |
| `GET` | `/api/observability/errors` | `diagnostics:read` | `list` |
| `GET` | `/api/observability/logs/backend` | `diagnostics:read` | `ObservabilityBackendLogOut` |
| `GET` | `/api/observability/runs` | `diagnostics:read` | `list` |
| `GET` | `/api/observability/runs/{run_id}` | `diagnostics:read` | `ObservabilityRunDetailOut` |
| `POST` | `/api/observability/runs/{run_id}/export-debug-bundle` | `diagnostics:control` | `ObservabilityDebugBundleOut` |
| `POST` | `/api/observability/runs/{run_id}/replay` | `diagnostics:control` | `ObservabilityReplayResultOut` |
| `GET` | `/api/observability/summary` | `diagnostics:read` | `ObservabilitySummaryOut` |
| `DELETE` | `/api/observability/support-mode` | `diagnostics:control` | `ObservabilitySupportModeOut` |
| `GET` | `/api/observability/support-mode` | `diagnostics:read` | `ObservabilitySupportModeOut` |
| `POST` | `/api/observability/support-mode` | `diagnostics:control` | `ObservabilitySupportModeOut` |
| `POST` | `/api/openai-account/login` | `settings:write` | `dict` |
| `POST` | `/api/openai-account/logout` | `settings:write` | `dict` |
| `GET` | `/api/openai-account/status` | `settings:read` | `dict` |
| `GET` | `/api/playbooks` | `agent:run` | `stream/file/none` |
| `POST` | `/api/playbooks/compile` | `agent:run` | `stream/file/none` |
| `GET` | `/api/playbooks/compile-eligibility/{run_id}` | `agent:run` | `stream/file/none` |
| `POST` | `/api/playbooks/import` | `agent:run` | `stream/file/none` |
| `GET` | `/api/playbooks/reports/history/{workflow_id}` | `files:read` | `stream/file/none` |
| `GET` | `/api/playbooks/reports/library` | `files:read` | `stream/file/none` |
| `GET` | `/api/playbooks/reports/results/{run_id}` | `files:read` | `stream/file/none` |
| `GET` | `/api/playbooks/reports/results/{run_id}/csv` | `files:read` | `stream/file/none` |
| `POST` | `/api/playbooks/reports/trial` | `files:mutate` | `stream/file/none` |
| `POST` | `/api/playbooks/reports/versions` | `files:mutate` | `stream/file/none` |
| `DELETE` | `/api/playbooks/reports/versions/{workflow_id}` | `files:mutate` | `stream/file/none` |
| `DELETE` | `/api/playbooks/{playbook_id}` | `agent:run` | `stream/file/none` |
| `GET` | `/api/playbooks/{playbook_id}` | `agent:run` | `stream/file/none` |
| `GET` | `/api/playbooks/{playbook_id}/export` | `agent:run` | `stream/file/none` |
| `PATCH` | `/api/playbooks/{playbook_id}/parameter-sources` | `agent:run` | `stream/file/none` |
| `PATCH` | `/api/playbooks/{playbook_id}/semantic-routing` | `agent:run` | `stream/file/none` |
| `PATCH` | `/api/playbooks/{playbook_id}/trigger-examples` | `agent:run` | `stream/file/none` |
| `POST` | `/api/privacy/delete-data` | `agent:run` | `DataDeletionResult` |
| `GET` | `/api/runs` | `runs:read` | `stream/file/none` |
| `GET` | `/api/runs/{run_id}` | `runs:read` | `stream/file/none` |
| `POST` | `/api/runs/{run_id}/acknowledge` | `runs:control` | `stream/file/none` |
| `GET` | `/api/runs/{run_id}/changes` | `files:read` | `stream/file/none` |
| `POST` | `/api/runs/{run_id}/changes/undo` | `files:mutate` | `stream/file/none` |
| `POST` | `/api/runs/{run_id}/changes/undo-preview` | `files:mutate` | `stream/file/none` |
| `GET` | `/api/runs/{run_id}/events` | `runs:read` | `stream/file/none` |
| `GET` | `/api/runs/{run_id}/events/stream` | `runs:read` | `stream/file/none` |
| `GET` | `/api/runs/{run_id}/live-view` | `runs:read` | `stream/file/none` |
| `GET` | `/api/runs/{run_id}/operations` | `runs:read` | `stream/file/none` |
| `POST` | `/api/runs/{run_id}/operations/{operation_id}/resolve` | `runs:control` | `stream/file/none` |
| `POST` | `/api/runs/{run_id}/pause` | `runs:control` | `stream/file/none` |
| `GET` | `/api/runs/{run_id}/recovery` | `runs:read` | `stream/file/none` |
| `POST` | `/api/runs/{run_id}/resume` | `runs:control` | `stream/file/none` |
| `POST` | `/api/runs/{run_id}/stop` | `runs:control` | `stream/file/none` |
| `POST` | `/api/sandbox/docker/resolve-image` | `settings:write` | `SandboxResolveImageResponse` |
| `GET` | `/api/sandbox/status` | `settings:read` | `SandboxStatusPayload` |
| `GET` | `/api/scheduled-tasks` | `agent:run` | `list` |
| `POST` | `/api/scheduled-tasks` | `agent:run` | `ScheduledTaskOut` |
| `POST` | `/api/scheduled-tasks/preview` | `agent:run` | `SchedulePreviewResponse` |
| `GET` | `/api/scheduled-tasks/telegram-chats` | `agent:run` | `TelegramChatsResponse` |
| `DELETE` | `/api/scheduled-tasks/{task_id}` | `agent:run` | `stream/file/none` |
| `PATCH` | `/api/scheduled-tasks/{task_id}` | `agent:run` | `ScheduledTaskOut` |
| `GET` | `/api/scheduled-tasks/{task_id}/operations/{operation_key}` | `agent:run` | `RunNowResponse` |
| `POST` | `/api/scheduled-tasks/{task_id}/run` | `agent:run` | `RunNowResponse` |
| `GET` | `/api/scheduled-tasks/{task_id}/runs` | `agent:run` | `list` |
| `POST` | `/api/scheduled-tasks/{task_id}/runs/{run_id}/notification/retry` | `agent:run` | `dict` |
| `GET` | `/api/screen/destination` | `agent:run` | `ScreenDestinationOut` |
| `POST` | `/api/screen/snapshot` | `screen:capture` | `ScreenSnapshotOut` |
| `GET` | `/api/settings` | `settings:read` | `AgentSettingsPayload` |
| `PUT` | `/api/settings` | `settings:write` | `AgentSettingsPayload` |
| `GET` | `/api/settings/allowlisted-apps` | `settings:read` | `list` |
| `POST` | `/api/settings/allowlisted-apps` | `settings:write` | `AppEntryOut` |
| `DELETE` | `/api/settings/allowlisted-apps/{alias}` | `settings:write` | `OkResponse` |
| `GET` | `/api/settings/controller-policy` | `settings:read` | `ControllerPolicyOut` |
| `PUT` | `/api/settings/controller-policy` | `settings:write` | `OkResponse` |
| `GET` | `/api/settings/controller-policy-markdown` | `settings:read` | `ControllerPolicyMarkdownPayload` |
| `POST` | `/api/settings/local-models/discover` | `settings:write` | `LocalModelDiscoveryPayload` |
| `POST` | `/api/settings/local-models/test` | `settings:write` | `LocalModelTestPayload` |
| `POST` | `/api/settings/mcp-credentials/commit` | `mcp:credentials` | `stream/file/none` |
| `POST` | `/api/settings/mcp-credentials/hydrate` | `mcp:credentials` | `stream/file/none` |
| `GET` | `/api/settings/mcp-credentials/inventory` | `mcp:credentials` | `stream/file/none` |
| `POST` | `/api/settings/mcp-credentials/prepare` | `mcp:credentials` | `stream/file/none` |
| `POST` | `/api/settings/mcp-credentials/revoke` | `mcp:credentials` | `stream/file/none` |
| `GET` | `/api/settings/model-options` | `settings:read` | `ModelOptionsPayload` |
| `GET` | `/api/settings/speech-to-text` | `settings:read` | `SpeechToTextStatusPayload` |
| `GET` | `/api/settings/storage` | `settings:read` | `StorageUsage` |
| `POST` | `/api/settings/storage/{category}/clean` | `settings:write` | `StorageCleanResult` |
| `DELETE` | `/api/settings/workspace-instructions` | `settings:write` | `WorkspaceInstructionsPayload` |
| `GET` | `/api/settings/workspace-instructions` | `settings:read` | `WorkspaceInstructionsPayload` |
| `PUT` | `/api/settings/workspace-instructions` | `settings:write` | `WorkspaceInstructionsPayload` |
| `POST` | `/api/skills/inspect` | `settings:write` | `SkillImportPreview` |
| `POST` | `/api/skills/install` | `settings:write` | `SkillInstallResult` |
| `POST` | `/api/speech-to-text/transcribe` | `agent:run` | `SpeechToTextTranscriptionResponse` |
| `POST` | `/api/uploads` | `agent:run` | `AttachmentUploadResponse` |
| `DELETE` | `/api/uploads/{upload_id}` | `agent:run` | `OkResponse` |
| `GET` | `/health` | `unauthenticated` | `stream/file/none` |

## Run and recovery routes

Run routes apply to desktop Runs owned by the signed Monaw profile. Each request checks the current profile and the conversation's workspace; `runs:read` and `runs:control` are separate scopes. Use `available_actions` and the current revision returned by the server as the authority for controls. Historical conversations are not backfilled into Runs during an upgrade.

Recovery verifies persisted state before offering Continue. It does not replay an interrupted tool call. Supported native file effects can be checked against private snapshots; Shell, Browser, MCP, and other opaque effects can remain `needs_review` until the user inspects them. A `verify` request is read-only. Run events and operation evidence are projected onto bounded public fields; file paths, file contents, snapshot references, and raw content hashes are not returned.

Run events are stored in `agent.db` and currently have no automatic age-based retention. The `410 events_expired` response means the requested sequence has a gap in the rows that remain; it is not evidence of a configured retention period. Deleting a conversation cascades its Run, operation, and event rows, while old unreferenced snapshot files are reclaimed separately by snapshot cleanup.

`DELETE /api/conversations/{conv_id}?discard_stopped_runs=true` also discards stopped recovery history. The desktop Delete action sends this flag immediately, without a confirmation or a separate recovery-error step. Active tasks, unexpired execution leases, and executing operations still block deletion. A plain API delete without the flag retains the recovery-history guard. A `409 conversation_has_unresolved_runs` response includes `details.can_discard_stopped_runs`; discarding history never retries or reverses earlier actions.

## File-mutation routes

Preview and Apply currently cover one ordinary file write in an active desktop Run. Preview records and their idempotency results are in memory, bound to the current control session, and expire after 15 minutes; they cannot be replayed after a backend restart. Apply checks current permissions and the preview's file identity and fingerprint before writing.

Undo is available only for a completed, verified, supported native file operation with live evidence and matching current file state. The current permission decision must allow the inverse without confirmation or an access grant; the API has no second approval path and does not reuse once/session grants from the forward operation. A conflict leaves the changed file untouched; a missing or expired snapshot makes Undo unavailable. Undo for deleting a newly created file is unavailable outside Windows. The routes do not provide general-purpose restore or Undo for Shell, Browser, MCP, Copy, the separate `fs_rename` tool, directory-tree, link, or unsupported metadata changes. See [operations.md](operations.md) for snapshot storage and retention limits.

`POST /api/privacy/delete-data` clears diagnostics and other retained runtime artifacts described in [operations.md](operations.md). It does not delete conversations, Run history, workspaces, settings, saved credentials, or recovery snapshots.

# Permissions And Approvals

Monaw uses multiple safety layers before local actions run.

## Safety Layers

| Layer | Purpose |
| --- | --- |
| Permission profile | Defines broad behavior for confirmations, paths, apps, deletes, and screen fallback. |
| Access grants | Lets the user allow an unknown app or private path once, for session, or always. |
| Approval tickets | Confirms sensitive actions before they execute. |
| Sandbox | Hardens shell execution after permission and approval checks. |
| Tool-specific policy | Individual tools can impose extra rules. |

These layers are additive. Sandbox mode does not replace approvals. Full access does not make blocked roots or blocked processes safe.

## Four permission modes

Settings and the chat dropdown show only four choices. Short cards have an info button for details; the selected mode has a clear list of behavior. There are no per-action switches or folder/app setup forms.

| Mode | Automatic | Approval behavior |
| --- | --- | --- |
| `default` | Read files, browse, open apps, click and type. | File changes, unknown mutating integration tools, commands and stopping processes ask the user. |
| `full_access` | File changes, browser actions, app control, MCP integrations, commands and stopping processes. | No action approval prompt, except an explicitly configured folder/app confirmation or private-path access grant. |
| `auto_review` | The same routine actions as Default. | A separate tool-free AI call reviews pending changes with conversation context. Clearly authorized actions resume; clear violations are denied; uncertain, malformed, timed-out or unavailable reviews ask the user. |
| `custom` | Defined in `permissions.custom_profile`. | Defined in the config file. |

Default asks before file deletion, Auto Review reviews it, and Full Access permits it without an action approval prompt. Custom can disable deletion entirely. Blocked processes, protected control files, blocked roots and unattended-run restrictions apply in every mode. Full Access never disables the sandbox or turns a strict container failure into host execution. Browser pages and arbitrary shell commands may have effects that action names cannot establish; the permission system is an approval policy, not semantic verification of every click or command.

MCP adapters resolve the active mode on every call, including after registry construction. Read-only hints and tool-name conventions classify actions; unknown tools require approval in Default and Auto Review. Delete and execution classifications take precedence over a read-only hint. Tool risk labels remain visible even when Full Access permits execution. Refreshing or reconnecting an enabled MCP server is routine app startup.

Auto Review receives the user's current request, recent direct user and assistant messages, a bounded background summary, visible progress, recent tool evidence and prior denials alongside the entire pending action. Hidden reasoning and image data are excluded. Summaries, assistant messages, tool output and review reasons are evidence, never user authorization. Oversized actions or requests require human approval rather than reviewing a truncated action. The reviewer uses the selected provider in a fresh call with no tools; it is Monaw's own implementation, not Codex's native Auto-review service.

The reviewer returns `approve`, `deny`, or `ask`, with a reason stored in approval history and shown in the chat. A denial retires the ticket without offering approval buttons. Identical denied tool arguments and exact ticket actions are blocked for the rest of that turn, even if the permission mode changes. The agent is instructed not to achieve the same denied outcome through another tool or route; it may choose a materially safer alternative or explain the blocker. Semantic equivalence across different actions remains an AI judgment, not a deterministic guarantee. Three consecutive denials or ten denials among the last fifty reviews pause the turn. A new user turn starts fresh review state, so the user can clarify authorization.

Auto Review cannot grant private-path/app access or override hard blocks. The complete ticket snapshot, identity, payload hash, expiry, pending status and selected mode are checked before applying a review decision. A new user instruction received during review cancels the pending action. Human or AI approval resumes the same stored action; changed permissions and MCP schemas are checked again before execution. Reviewer failures never become approval or a policy denial; they fall back to asking the user. Each review adds a model call and its associated latency and usage.

## Decisions and missing input in desktop chat

In Full Access, Monaw should make routine choices within the task you delegated and continue without an extra chat confirmation. The configured assistant name in Settings, **Monaw** by default, also applies to assistant profiles and proposed mailbox names. A specific alias you request for one account stays local to that account.

If Monaw needs a fact or decision that only you can provide, **Needs your input** appears above the message box and keeps the task open. Reply there to continue the same run. For sign-in or verification, complete the private step in Chrome and choose **Done in Chrome**. Keep passwords and codes out of chat. Monaw can then inspect the page again.

These replies supply information. They cannot approve tools, grant access to a folder or remove a policy restriction. The usual Pause, Stop and run time limits still apply. Scheduled and other unattended tasks cannot open an interactive question.

## Custom config

The Custom page shows the actual runtime `settings.json` path. Edit `permissions.custom_profile`, including `confirmations`, `path_rules`, `blocked_roots`, `app_rules`, `allow_delete`, `dangerous_actions_require_confirm` and `allow_screen_fallback`. Save the file, then reload Settings before making UI changes; tool permission checks read saved rules on subsequent calls. Preset switches preserve the saved Custom profile.

For example, within an existing `permissions.custom_profile`, set `confirmations.mutate` to `true` to ask before file changes. Set `dangerous_actions_require_confirm` to `true` to ask before shell commands. To permit deletion, set `allow_delete` to `true`; `confirmations.delete` controls whether it also asks. These are JSON booleans. Keep the surrounding existing config fields.

The legacy name `user_config` maps to `custom`.

## Blocked Roots

Default blocked roots:

```text
C:\Windows
C:\Program Files
C:\Program Files (x86)
C:\ProgramData
C:\$Recycle.Bin
%USERPROFILE%\AppData
```

Most blocked roots are hard blocks. User-private AppData roots can request an access grant for a specific task when appropriate.

Trusted Monaw runtime paths are handled separately so the app can use its own runtime folders.

## Blocked Processes

These sensitive processes cannot be allowlisted:

```text
keepass.exe
1password.exe
lastpass.exe
mmc.exe
secpol.msc
gpedit.msc
regedit.exe
taskmgr.exe
procexp.exe
cmd.exe
powershell.exe
pwsh.exe
windowsterminal.exe
wt.exe
codex.exe
monaw.exe
```

Aliases and executable paths are normalized before checking blocked process names.

## Path Rules

Path rules define what Monaw may do under specific roots.

| Field | Meaning |
| --- | --- |
| `path` | Root path. |
| `read` | Allows reads. |
| `write` | Allows writes and some exec/mutate actions. |
| `delete` | Allows deletes when delete behavior is enabled. |
| `launch` | Allows launch behavior from that root. |
| `require_confirmation` | Forces confirmation even when otherwise allowed. |
| `enabled` | Enables or disables the rule. |

When multiple path rules match, the most specific path wins.

## App Rules

App rules define what Monaw may do with applications.

| Field | Meaning |
| --- | --- |
| `alias` | User-facing app name or alias. |
| `display_name` | Friendly display name. |
| `exe_paths` | Optional executable paths. |
| `launch_allowed` | Allows launching the app. |
| `uia_allowed` | Allows UI automation for the app. |
| `screen_fallback_allowed` | Allows screen-based fallback control for the app. |
| `require_confirmation` | Forces confirmation for matching app actions. |
| `enabled` | Enables or disables the rule. |

Unknown app launches require an access grant in Custom. Presets allow routine app launches while enforcing sensitive-process and configured app blocks.

## Access Grants

Access grants are interactive decisions for unknown apps or private paths.

Decision options:

| Decision | Behavior |
| --- | --- |
| `once` | Allow this one action, then consume the grant. |
| `session` | Allow for the current app session. |
| `always` | Persist the app/path rule to runtime settings. |
| `deny` | Block the action. |

Access grant tickets are transient in memory. Session and once grants are stored in SQLite so the running app can consume them correctly.

Permanent app grants are written into settings as app rules. Permanent path grants add a narrowly scoped `PathRule` for the requested action and preserve all existing rule fields, including read/write/delete permissions and confirmation requirements. An `always` grant for a read action does not silently become a writable or deletable root.

Scheduled, Telegram, and other non-interactive runs cannot display an approval prompt. Their pending approval or access-grant request is automatically denied by the execution gate rather than waiting for the ten-minute interactive timeout.

## Approval Tickets

Approval tickets confirm sensitive actions before they execute.

Approval ticket fields include:

| Field | Meaning |
| --- | --- |
| `id` | Ticket id. |
| `conversation_id` | Conversation that requested the action. |
| `action_type` | Type of action. |
| `tool_name` | Tool requesting approval. |
| `action_id` | Server-generated identity of this concrete approval action. |
| `parent_action_id`, `parent_tool_name` | Local invocation that created the action. |
| `root_action_id`, `root_tool_name` | Original harness invocation that owns the continuation. |
| `target_path` | Path target, if any. |
| `target_app` | App target, if any. |
| `risk_level` | Low, medium, or high risk. |
| `reason` | Why approval is needed. |
| `action_description` | Human-readable action. |
| `payload_hash` | Hash of tool payload. |
| `status` | Ticket lifecycle status. |

Ticket statuses:

| Status | Meaning |
| --- | --- |
| `pending` | Waiting for user decision. |
| `approved` | User approved; execution may resume. |
| `rejected` | User rejected. |
| `cancelled` | Ticket was cancelled. |
| `applied` | Approved action finished. |
| `failed` | Approved action failed during execution. |
| `superseded` | A newer matching ticket replaced this ticket; the original waiter is woken and no action runs. |
| `expired` | The ticket passed its expiry time. |

The chat shows how a request ended: approved, rejected, timed out, or no longer waiting because the run stopped. A ticket nobody waits for any more is closed as `rejected` with `resolved_by` set to `system:no_longer_waiting`; approving it later does not run the action. When Monaw is in the background, a new request also shows a system notification if the operating system allows it.

A screenshot shared from the [mascot](companion.md) is answered without tools unless you allow them for that request. Text inside a picture or web page never counts as your approval.

Approval tickets are persisted as JSONL so pending and historical approvals survive restarts.

Pending shell and MCP approvals fetch a separate **Action details** preview from `GET /api/approvals/{ticket_id}/preview`. It contains the exact command/script or structured parameters bound to that action, with known credentials and all explicit environment values hidden. The endpoint rechecks the pending status, expiry, principal, permission profile, payload integrity, and owning control session. Its response is not cached. Ordinary tool inputs, audit events, approval history, and support reports continue to omit private action parameters.

These previews stay in bounded process memory for at most ten minutes. The Approve button stays unavailable until the preview loads and its action binding matches. If the process restarts, the preview expires, or the snapshot is evicted, approval is rejected: reject the old request and ask the agent to issue a fresh action. This avoids presenting an incomplete or reconstructed command as authoritative. Existing native file-change previews remain on their dedicated path.


The harness keeps a private binding from each live invocation to its exact approval and access-grant tickets. Ownership is checked before review, prompting, ticket retirement and replay; changed parent arguments, targets or payloads invalidate continuation. Calls to the same tool have different invocation identities and cannot reuse or supersede each other's tickets. Sharing a `computer_functions_` prefix grants no authority. Trusted adapter code must explicitly establish a delegated child invocation before creating a child action ticket; the child still applies its own permission checks.

These identities are generated locally, not accepted from model arguments or returned tool text. Restarting loses the live binding, so an old bound ticket cannot execute without its original parent invocation; a fresh action must go through its current checks. Legacy direct callers retain exact-tool checks, with no family-wide exception.

Files:

```text
%USERPROFILE%\.monaw\runtime\approvals\tickets.jsonl
%USERPROFILE%\.monaw\runtime\policy\approval_log.md
```

## Run Recovery And Undo

Run recovery is a separate desktop control surface. Run read and control
requests use the signed Monaw profile and recheck the current conversation
workspace. A historical chat from before durable Runs were introduced remains
readable, but does not gain a recovery timeline during upgrade. `available_actions`
from the server reflects the current Run state and evidence; a stale revision or
changed workspace is rejected.

Continue starts a new attempt from a safe checkpoint. It does not replay an
interrupted Shell, Browser, MCP, or other opaque tool call. An effect without
reliable evidence remains `needs_review`; inspect the external state before
retrying an equivalent action. A built-in tool that reports it changed nothing, or
a command that ran to its own non-zero exit, is a failed step and needs no review. File Verify is a read-only check against saved
file identity and fingerprints. It does not repair a file or override a denied
permission.

File Undo is offered only for supported, verified ordinary-file writes and
edits, deletes, and same-volume `fs_move` operations with a valid private snapshot and
no conflicting later change. The separate `fs_rename` tool is opaque and does
not have Undo. Undo rechecks current READ and MUTATE permissions, including
when its confirmed inverse removes a file created by the original operation. Folder
trees, links, batch copy, move and delete, cross-volume changes, Copy, and
Shell/Browser/MCP side effects do not have general Undo through the current API.
Undoing a file written into a new folder removes the file and leaves the folder. If a user edits or replaces the
target, changes its parent scope, or revokes permission, Monaw preserves the
current file and marks Undo conflicted or unavailable.

Undo has its own short-lived preview and confirmation, bound to the operation,
revision, workspace and file state. It does not reuse `once` or `session`
grants from the forward operation or override explicit permission denials.
Permission and file identity are checked again at the effect boundary. On non-Windows
platforms, deleting a newly created file as an Undo is unavailable because
Monaw cannot safely bind the deletion to the file identity.

Snapshots contain private before-image bytes and file identity/path metadata.
On Windows they are protected with DPAPI for the current Windows user. Each
before-image is limited to 4 MiB, a snapshot to 8 MiB of before-image bytes,
and the store to 512 MiB. Undo expires after 30 days. Active or unresolved Runs
keep their referenced evidence for recovery; deleting a terminal conversation
also queues its unshared snapshots for safe reclamation. The API exposes a snapshot-available flag, not snapshot
contents or paths. See [operations.md](operations.md) for backup, deletion, and
retention behavior.

## Settings And Generated Policy Files

The source of truth is:

```text
%USERPROFILE%\.monaw\runtime\settings.json
```

Compatibility and transparency files are generated under:

```text
%USERPROFILE%\.monaw\runtime\policy\controller_policy.json
%USERPROFILE%\.monaw\runtime\policy\controller_policy.md
%USERPROFILE%\.monaw\runtime\policy\allowlisted_apps.md
```

Do not treat generated markdown files as the authoritative settings store. Edits there can be overwritten by the UI or API.

## API Surface

Approvals:

| Endpoint | Purpose |
| --- | --- |
| `GET /api/approvals/pending` | List pending approvals. |
| `POST /api/approvals/{ticket_id}/approve` | Approve a pending ticket. |
| `POST /api/approvals/{ticket_id}/reject` | Reject a pending ticket. |
| `GET /api/approvals/history` | List resolved tickets. |

Access grants:

| Endpoint | Purpose |
| --- | --- |
| `GET /api/access-grants/pending` | List pending access grants. |
| `POST /api/access-grants/{ticket_id}/resolve` | Resolve a grant with `once`, `session`, `always`, or `deny`. |

Controller policy:

| Endpoint | Purpose |
| --- | --- |
| `GET /api/settings/controller-policy` | Read compatibility policy state. |
| `PUT /api/settings/controller-policy` | Update compatibility policy state. |
| `GET /api/settings/allowlisted-apps` | List allowlisted apps. |
| `POST /api/settings/allowlisted-apps` | Add an allowlisted app. |
| `DELETE /api/settings/allowlisted-apps/{alias}` | Remove an allowlisted app. |
| `GET /api/settings/controller-policy-markdown` | Read generated markdown policy files. |

## Relationship To Sandbox

Permission and approval checks happen before shell execution. The sandbox layer is applied after those gates.

See `docs\sandboxing.md` for sandbox modes and backend behavior.

## Troubleshooting

| Symptom | Check |
| --- | --- |
| Action keeps asking for access. | Use `session` or `always` instead of `once`, or confirm the exact app/path matches. |
| Approval does not resume. | Check the ticket is still pending, has not been superseded or expired, and that the desktop app is connected to the same conversation. |
| App cannot be allowlisted. | It may match a blocked process name. |
| Delete is blocked. | `allow_delete` is false or delete confirmation was rejected. |
| Path is blocked even in full access. | Blocked roots still apply. |
| Policy markdown changes disappear. | Edit Settings instead; markdown files are generated. |

## Explicit confirmation precedence

An enabled folder or app rule with **Require confirmation** takes precedence over Full Access. For example, a saved writable folder rule that requires confirmation still prompts before a shell command runs there after switching from Custom to Full Access. The controller marks the requirement as an explicit resource rule, and the shell/desktop adapters carry that fact through the central action policy. Generic prompts introduced by Default or Auto Review presets are distinct from those saved exceptions. Folder/app denials and protected paths continue to be checked before any approval.

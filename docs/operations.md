# Operations And Security

Monaw is a local desktop agent. Its backend API is a privileged local control
plane that can start agent runs, read local files allowed by policy, resolve
approvals, inspect diagnostics, and update settings. Treat access to the API as
access to the local agent.

## Local Control Plane

The desktop app starts the backend on loopback and authenticates `/api` requests
with short-lived bearer sessions minted by Electron. `/health` is the only
unauthenticated runtime endpoint.

Do not expose the backend through:

- port forwarding;
- reverse proxies;
- public or private tunnels;
- permissive firewall rules;
- non-loopback binds such as `0.0.0.0`.

Development browser sessions must opt in explicitly with
`MONAW_ALLOW_DEVELOPMENT_TOKEN=1` and a local `VITE_MONAW_CONTROL_TOKEN`. Do not
use that mode on shared machines.

## Startup Requirements

For the complete source-checkout workflow, including launcher stages and recovery commands, see [Windows source setup and startup](source-setup.md). Installed-app startup is covered in [installation](installation.md#if-monaw-does-not-start).

Startup must fail closed when security configuration is missing. The backend
requires `MONAW_CONTROL_SECRET` to be at least 32 characters, validates the
runtime directory, and rejects symlinked runtime roots. Electron generates the
control secret for normal desktop launches and passes it only through the
backend process environment.

The Windows launcher and Electron both default to `127.0.0.1`. A non-loopback
backend host is rejected unless `MONAW_ALLOW_UNSAFE_BACKEND_HOST=1` is set for a
deliberate local development experiment.

Launcher logs are stored under:

```text
%USERPROFILE%\.monaw\runtime\launcher\
```

Backend logs are stored under:

```text
%USERPROFILE%\.monaw\runtime\backend.log
```

Logs must not print control-plane secrets, provider keys, Telegram bot tokens,
or full environment dumps.

## Source Restrictions

Desktop sessions are interactive and can resolve approvals in the app. Telegram
and scheduled tasks are non-local entry points and run with source-specific
principals and restricted saved permission profiles.

Telegram:

- require a narrow user/chat allowlist;
- keep `telegram_allow_all` disabled except for private testing;
- keep risky action approvals enabled;
- avoid sending secrets through Telegram messages.

Scheduled tasks:

- store an owner principal and permission profile snapshot;
- use restricted scheduled-task permissions by default;
- recover expired leases on restart;
- should not receive broad persistent grants unless reviewed locally.

## Credentials

Provider API keys and the Telegram bot token are stored by Electron using
OS-backed `safeStorage`. Renderer code can set, delete, apply, and view boolean
status for credentials, but cannot read saved plaintext values.

On upgrade, legacy plaintext credential fields are migrated into the encrypted
store and verified before plaintext values are removed. If OS encryption is
unavailable, credential operations fail closed.

## Incident Response

If a secret or grant may be compromised:

1. Revoke provider API keys in the provider dashboard.
2. Rotate the Telegram bot token with BotFather.
3. Restart Monaw so a fresh control-plane secret is generated.
4. Delete persistent access grants or reset relevant permission settings.
5. Reject or clear pending approvals.
6. Use Settings -> Observability -> Delete Data to clear retained runtime
   diagnostics, logs, observability artifacts, memory files, approval history,
   attachment registry entries, browser/MCP diagnostics, and scheduled-task
   output.
7. Review `%USERPROFILE%\.monaw\runtime\backend.log` for local errors without
   sharing raw logs publicly. To share diagnostics, prepare a report in
   Settings -> Observability -> Support report. It is redacted and bounded, and
   it is shown in full before it can be saved.

## Backup And Restore

Close Monaw before making a full backup. Copy the Monaw home directory:

```text
%USERPROFILE%\.monaw\
```

Important data:

```text
runtime\agent.db          conversations, scheduled tasks, and app state
runtime\settings.json     local settings
runtime\file_mutation\snapshots\  private before-images for supported file Undo/recovery
memory\                   long-term memory markdown files
skills\                   skills you created or imported
browser\                  browser screenshots and extension-related files
runtime\electron\         Electron profile and encrypted credential state
```

New desktop chats without a project work directly in
`Documents\monaw\YYYY-MM-DD`. Chats created on the same day share that working
folder. Chat history stays in `.monaw\runtime\agent.db`.
The Documents location follows Windows
folder redirection; `AGENT_WORKSPACE_DIR` can override the root. The date is the
chat's local creation date, and its saved folder remains stable across restarts
and title changes. Existing chats keep their saved workspace (an empty legacy
workspace continues to use the shared root). Older generated `chat-…` folders
are still labeled **Default workspace**. Back up `Documents\monaw` and any
selected project folders separately from application data.
If Windows cannot provide Documents, the desktop app falls back to the
`workspace` folder inside Monaw home.

To restore, close Monaw, replace the target `.monaw` folder with the backup,
then start Monaw again. For partial restore, prefer copying `memory\`, your
workspace folders, and selected settings while leaving current credentials
managed by the local OS-backed store.

Windows file snapshots use DPAPI for the current Windows user. A full backup
does not make them portable to another Windows account or machine. Treat them
as private file contents when storing or sharing a backup.

## Run Recovery And File Snapshots

The database migration is forward-only. An existing schema-17 database keeps
its conversations, message history, workspace assignments, checkpoints, and
scheduled tasks as schema versions 18–22 are added. The migration does not
create durable Runs for historical conversations, so old chats have no Run
recovery timeline. Runs created by the new version are available to their
signed desktop profile only; the current profile and workspace are checked
again before reading recovery details, continuing, verifying, or undoing work.

After an unexpected exit, Monaw first checks that the previous Run owner is no
longer active. It then reads the journal and verifies supported file effects
without replaying tool calls. Continue is offered only when the checkpoint and
current scope are safe to restore. Shell, Browser, MCP, and other opaque effects
may remain `needs_review`; inspect their external state before starting another
action that could repeat them. The chat takes no new message until then: the card
above the message box names the action, and **I've checked it** ends that task so the
chat can go on. The record keeps the action as uncertain. A file operation can be verified only while its
private evidence is valid and the current file still matches the expected
identity and fingerprint.

Undo is limited to verified native operations on ordinary files: creating,
overwriting, editing (`fs_patch`), or adding to (`fs_append`) a file, deleting a
file, or moving a file on the same volume with `fs_move`. An edit of a file larger
than 4 MiB or of a linked file is saved without verification or Undo. It is not a general file restore. Copy, the separate `fs_rename`
tool, folders and folder trees, links, cross-volume moves, shell commands,
browser actions, MCP calls, and unsupported metadata changes do not have Undo
through the current API. Undo checks the current read/write/delete permissions
and the file's current identity, contents, and parent scope. If the file was
edited, replaced, moved, or its permissions changed, Monaw leaves it untouched
and reports a conflict or unavailable Undo. Restored bytes and supported
modified time do not guarantee the original file identity, creation time, or
all metadata.

The current permission decision must allow the inverse directly, without a
confirmation or access-grant prompt. Undo does not start a second approval
request and does not reuse `once` or `session` grants from the original file
change. In Default mode, where MUTATE or DELETE requires confirmation, Undo is
unavailable even if the forward change was approved. A policy decision that
allows the inverse without confirmation or a grant is required. On platforms
other than Windows, Undo that would delete a newly created file is unavailable;
the filesystem does not provide the conditional delete-by-identity operation
Monaw requires for that case.

Manual preview and Apply currently handle one ordinary file write in a live
desktop Run. Preview state is kept in backend memory for 15 minutes and is lost
on restart. Durable operation evidence and eligible Undo snapshots are kept
separately in the database and snapshot store.

The private snapshot store is:

```text
%USERPROFILE%\.monaw\runtime\file_mutation\snapshots\
```

The current limits are 4 MiB of before-image data per file, 8 MiB total
before-image data per operation, and 512 MiB for the snapshot store. A snapshot
expires for Undo after 30 days. Cleanup preserves snapshots referenced by active
or unresolved Runs; old unreferenced files are removed after the 30-day orphan
grace period. A missing, expired, unreadable, or quota-rejected snapshot does
not permit best-effort Undo. File changes are still subject to path policy and
approval before they run.

Run state, operation evidence, and events are stored in `runtime\agent.db`.
Terminal Run events are kept for up to 90 days, capped at the newest 500 events
per Run and 50,000 terminal events total. Events for active, paused, interrupted,
and `needs_review` Runs are retained. When a client cursor falls behind pruned
events, the API returns `410 events_expired`; Monaw reloads the atomic Run
snapshot and operation list. That restores the current status and operation
timeline, though older intermediate state changes may be gone.

Deleting a conversation removes its messages, the files and screenshots uploaded to
it, and its Run, operation, and event rows. An upload that another conversation
still uses is kept. Your original files are not touched. Monaw
returns `409` while the conversation has an active, paused, interrupted, or
`needs_review` Run, or an unresolved operation. Stop or resolve it before
deleting the conversation so recovery evidence is not lost. After deletion,
Monaw immediately queues snapshots that have no remaining Run reference for
safe reclamation. A snapshot shared by multiple Runs remains while any Run
still references it; a filesystem lock or unsafe file type can defer deletion
until the next retention pass. Deleting a conversation removes its Undo history,
but does not change workspace files.

`Settings -> Observability -> Delete Data` clears diagnostics, logs,
observability artifacts, memory files, approval/access-grant history,
attachment registry entries, browser/MCP diagnostics, and scheduled-task
outputs. It does not delete conversation messages, Run/operation/event history,
workspace files, saved settings or credentials, or file-mutation snapshots.
Deleting the `.monaw` folder manually also removes snapshots and any older
workspace stored inside it. It does not remove `Documents\monaw` or selected
project folders outside `.monaw`.

Files from conversations deleted by earlier versions, and uploads that were never
sent, are not removed automatically. **Settings > Storage** lists them under
**Uploads no chat uses**, where you can delete them.

## Retention And Full Local Deletion

Monaw enforces runtime retention on startup and every six hours for
observability data, debug bundles, backend logs, approval/access-grant history,
attachment registry data, browser/MCP diagnostics, scheduled-task output, report comparison history,
terminal Run events, pending snapshot deletions, and old unreferenced file
snapshots. Active/recoverable snapshots are preserved. Snapshot Undo evidence
expires after 30 days; once a conversation is deleted, its Run-scoped Undo
history is gone even if a shared snapshot file remains for another Run.

For app-managed deletion of retained diagnostics and support data, use:

```text
Settings -> Observability -> Delete Data
```

For manual deletion, close Monaw and remove:

```text
%USERPROFILE%\.monaw\
```

Manual deletion removes runtime data, memory, imported skills, browser screenshots,
local settings, and any older workspace files stored inside `.monaw`.
Default workspaces under `Documents\monaw` and selected project folders outside
`.monaw` remain on their own paths. Your Chrome profile lives in Chrome's own folder and is not
affected. Revoke external provider keys and Telegram tokens separately because
local deletion cannot revoke third-party credentials.

## Generated API Reference

The endpoint table in [api.md](api.md) is generated from FastAPI route
definitions:

```powershell
uv run --project backend python scripts/generate-api-docs.py
uv run --project backend python scripts/generate-api-docs.py --check
```

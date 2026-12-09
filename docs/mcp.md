# MCP

Monaw includes an MCP bridge that connects configured MCP servers and exposes their tools to the agent runtime.

## What MCP Adds

MCP lets Monaw use external tools from local or remote servers. Typical examples are database tools or custom internal tools. Browser control is already built into the browser automation skill through the Monaw Chrome extension (see [browser-automation.md](browser-automation.md)), so you do not add it here.

The bridge has two parts:

| Part | Purpose |
| --- | --- |
| MCP control tools | Built-in status, reconnect, refresh, and list commands. |
| Reflected remote tools | Tools discovered from configured MCP servers and exposed as model-safe tool names. |

## Where To Configure

Open Settings -> Tools -> MCP.

The template menu offers custom stdio and Streamable HTTP connections. File tools are built in, so Filesystem is not offered as a template. Existing filesystem MCP connections remain editable.

MCP server configuration is saved in runtime settings under `%USERPROFILE%\.monaw\runtime\settings.json`.

Save the configuration, then use **Advanced → Encrypted credentials** for secrets. Explicitly migrate legacy fields with **Encrypt FIELD**. See [credential storage, migration and recovery](mcp-credentials.md) for the scoped vault, runtime hydration, headless handoff and compatibility rules.

## Supported Transports

| Transport | Use For | Required Fields |
| --- | --- | --- |
| `stdio` | Local MCP commands started by Monaw. | `name`, `command`, optional `args`, `env`, `cwd`. |
| `streamable_http` | HTTP MCP endpoints. | `name`, `url`, optional `headers`. |

Server names must match:

```text
^[a-zA-Z0-9_-]{1,32}$
```

Server names must be unique.

## Server Fields

| Field | Meaning |
| --- | --- |
| `name` | Editable local server name. Used in reflected tool names. |
| `server_id` | Stable credential identity, preserved when renaming a saved server. |
| `credential_refs` | Scoped encrypted credential references; managed through credential controls. |
| `enabled` | Whether Monaw should start/connect this server. |
| `transport` | `stdio` or `streamable_http`. |
| `command` | Local executable for `stdio`. |
| `args` | Command arguments for `stdio`. |
| `env` | Explicit nonsecret environment configuration for `stdio`; runtime essentials are inherited, other parent environment variables are filtered. |
| `cwd` | Working directory for `stdio`. |
| `url` | MCP HTTP URL for `streamable_http`. |
| `headers` | Nonsecret headers for `streamable_http`; authorization values belong in encrypted credentials. |
| `startup_timeout_ms` | Startup/connect timeout. Default is `8000`. |
| `call_timeout_ms` | Per-tool call timeout. Default is `30000`. |
| `reconnect_on_unhealthy` | Restart unhealthy servers before tool calls. |
| `allow_list` | Optional list of remote tool names to expose. Empty means expose all tools. |
| `trusted_tools` | Explicit remote tool names allowed without the reflected-tool approval prompt. Use sparingly. |
| `tool_risk_overrides` | Per-tool `low`, `medium`, or `high` risk label overrides. Overrides do not by themselves bypass approval. |
| `description` | Human-readable purpose. |

## Example Configs

Example `stdio` server:

```json
{
  "name": "filesystem",
  "enabled": true,
  "transport": "stdio",
  "command": "npx",
  "args": ["-y", "@modelcontextprotocol/server-filesystem", "C:\\Users\\KL\\Documents"],
  "env": {},
  "cwd": "",
  "startup_timeout_ms": 8000,
  "call_timeout_ms": 30000,
  "reconnect_on_unhealthy": true,
  "allow_list": [],
  "trusted_tools": ["list_directory"],
  "tool_risk_overrides": {},
  "description": "Filesystem MCP server"
}
```

Example `streamable_http` server:

```json
{
  "name": "internal_tools",
  "enabled": true,
  "transport": "streamable_http",
  "url": "http://127.0.0.1:9000/mcp",
  "headers": {},
  "startup_timeout_ms": 8000,
  "call_timeout_ms": 30000,
  "reconnect_on_unhealthy": true,
  "allow_list": [],
  "description": "Local internal tools"
}
```

Prefer the Settings UI over manual JSON edits.

For the HTTP example, save the server and add `Authorization` with its complete value through **Encrypted credentials**. It is resolved only into that connection's HTTP state.

Example `streamable_http` server (Floo):

Floo is a platform that runs agents' web apps in production: hosting, Postgres, sign-in for people and agents, scheduled jobs, file storage, secrets, and logs, managed through its remote MCP server. See the [Floo MCP guide](https://getfloo.com/docs/guides/mcp) for details.

```json
{
  "name": "floo",
  "enabled": true,
  "transport": "streamable_http",
  "url": "https://api.getfloo.com/mcp",
  "headers": {},
  "startup_timeout_ms": 8000,
  "call_timeout_ms": 30000,
  "reconnect_on_unhealthy": true,
  "allow_list": [],
  "description": "Floo - build and run production web apps with your agent: hosting, Postgres, auth, scheduled jobs and storage, managed through MCP."
}
```

Save the server, then add `Authorization` with the value `Bearer <your Floo API key>` (your `FLOO_KEY`) through **Encrypted credentials**, the same way as the HTTP example above. Do not put the key in `headers`, the URL, or any other plain field. Once connected, Monaw can use Floo tools such as `list_apps`, `create_app`, `plan_deploy`, and `get_logs` to build and run production web apps.

## Runtime Lifecycle

When MCP is enabled, Monaw starts enabled servers and lists their tools. For `stdio`, Monaw starts the configured command. For `streamable_http`, Monaw connects to the configured URL.

Runtime states:

| State | Meaning |
| --- | --- |
| `stopped` | Server is not running or not connected. |
| `starting` | Monaw is opening transport and initializing. |
| `connected` | Server is initialized and tools were listed. |
| `unhealthy` | Server was connected but a call, refresh, or stop failed. |
| `failed` | Startup or initialization failed. |
| `credentials_unavailable` | Required credential references have not been hydrated; the connection is not launched. |

Diagnostics in the authenticated local UI include the configured command/arguments or URL, working directory, resolved executable, PID when available, startup phase, stderr tail, tool counts, reflected names, last error, unhealthy reason, and recent call duration. Environment-variable and HTTP-header values remain redacted and are never returned as diagnostic secrets.

Enabled servers are started during backend startup. A periodic MCP `list_tools` liveness probe detects a dead child or transport and changes the server to `unhealthy`; the UI receives an `mcp.changed` event and refreshes the card. Reconnect is explicit unless a subsequent tool call uses the configured recovery behavior.

## Reflected Tool Names

Remote MCP tool names are converted to safe local names:

```text
mcp__<server>__<tool>
```

Names are sanitized and shortened deterministically when needed. Use `mcp_list_tools` to map a reflected tool name back to its original server and tool.

## Built-In MCP Tools

| Tool | Purpose |
| --- | --- |
| `mcp_status` | Shows configured and active server status. |
| `mcp_list_tools` | Lists reflected tools and original mappings. |
| `mcp_refresh_tools` | Re-lists tools from one or all enabled servers. Follows app-startup permissions. |
| `mcp_reconnect_server` | Restarts one configured server and refreshes tools. Follows app-startup permissions. |

Reflected tools follow the selected permission mode. Routine reads and browsing run automatically in Default; changes and commands ask for approval. Full Access removes action approval prompts, Auto Review reviews pending actions, and Custom follows the config file. `trusted_tools` suppresses the additional server risk prompt; it cannot override the selected mode's action confirmations or hard blocks. Risk overrides only change labels.

## Approval Behavior

MCP tool annotations are treated as hints, not proof.

Monaw labels a reflected tool as low risk when it has a read-like name such as `get`, `list`, `read`, `search`, `query`, `find`, `inspect`, `status`, or `describe`, or when MCP annotations indicate read-only.

Names, descriptions and annotations produce risk labels. The shared action policy then determines whether to execute, ask, review or block. Delete and execution classifications take precedence over read-only hints; unknown actions ask in Default and Auto Review.

## Troubleshooting

| Symptom | Check |
| --- | --- |
| No MCP tools appear. | Check Settings -> Tools -> MCP enabled state, server enabled state, and `mcp_status`. |
| `mcp package is not installed`. | Run `uv sync --locked` from the `backend` directory. |
| Server startup times out. | Increase `startup_timeout_ms`, verify `command`, `args`, `cwd`, and `env`. |
| `stdio` command not found. | Use an absolute command path or confirm it is on PATH for the backend Python process. |
| HTTP server fails. | Verify `url`, headers, and that the server supports streamable HTTP MCP. |
| Tool call returns `mcp_timeout`. | Increase `call_timeout_ms`, reconnect the server, or narrow the tool input. |
| Tool list is stale. | Run `mcp_refresh_tools` after changing server capabilities. |
| A server is unhealthy. | Run `mcp_reconnect_server` and check stderr tail in diagnostics. |

## Security Notes

MCP servers can expose powerful tools. Keep the allow list narrow when using servers you do not fully trust.

Keep secrets out of ordinary `env`, `headers`, arguments and URLs. Use encrypted credential fields. Existing likely secret fields are hidden from settings readback and preserved during unrelated edits; migration remains explicit so arbitrary nonsecret environment values are not misclassified. Deleting a stored credential closes the connection and retains its required reference until a value is restored or the server is removed.

Remote MCP tools can request external network or file actions. Their own filesystem and network capabilities are not contained by Monaw's shell sandbox. Approval behavior follows the selected mode.

## Shared permission modes

MCP tool approvals use the same four modes as built-in tools: Default, Full Access, Auto Review, and Custom. Routine browsing, reads and app startup run automatically in the presets; Default asks before unknown mutating actions and execution. Full Access permits MCP calls without an extra server-specific approval; Auto Review checks pending changes against the user's current request. Custom follows `permissions.custom_profile` in the runtime config. Blocked actions remain blocked, and risk overrides only change labels. Exact approval payloads and schemas are validated again on resume.

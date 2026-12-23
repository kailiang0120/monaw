import { Icon } from '../../components/ui/Icon'
import { Dropdown } from '../../components/Dropdown'
import {
  FolderInput,
  Note,
  NumberRow,
  ReadOnlyValue,
  SettingRow,
  StackedRow,
  Switch,
  SwitchRow,
} from '../../components/ui/Panel'
import type { AgentSettings, MCPServerDiagnostics } from '../../lib/api/types'
import { McpCredentials } from './McpCredentials'
import { EditableList, KeyValueEditor } from './McpListEditors'
import { MCP_COPY } from './settingsCopy'

export function McpServerCard({
  server,
  index,
  diagnostic,
  statusText,
  reconnectError,
  bridgeEnabled,
  reconnectingServer,
  advancedOpen,
  onToggleAdvanced,
  onReconnect,
  onRemove,
  onUpdate,
  credentialsDisabled,
  onCredentialsChanged,
}: {
  server: AgentSettings['mcp']['servers'][number]
  index: number
  diagnostic?: MCPServerDiagnostics
  statusText: string
  reconnectError?: string
  bridgeEnabled: boolean
  reconnectingServer: string
  advancedOpen: boolean
  onToggleAdvanced: () => void
  onReconnect: () => void
  onRemove: () => void
  onUpdate: (updater: (server: AgentSettings['mcp']['servers'][number]) => AgentSettings['mcp']['servers'][number]) => void
  credentialsDisabled: boolean
  onCredentialsChanged: () => Promise<void>
}) {
  const dotClass = diagnostic?.connected
    ? 'st-dot st-dot-ok'
    : diagnostic?.last_error || diagnostic?.unhealthy_reason || diagnostic?.state === 'unhealthy'
      ? 'st-dot st-dot-warn'
      : 'st-dot'
  const isHttp = server.transport === 'streamable_http'

  return (
    <section className="st-card">
      <header className="st-card-head ui-gap-2">
        <span className={dotClass} />
        <input
          value={server.name}
          aria-label={`Server name ${index + 1}`}
          onChange={(e) => onUpdate((current) => ({ ...current, name: e.target.value }))}
          placeholder="Server name"
          className="st-input ui-min-w-0 ui-flex-1 ui-font-medium"
        />
        <Switch
          label={`Enable server ${index + 1}`}
          checked={server.enabled}
          onChange={(checked) => onUpdate((current) => ({ ...current, enabled: checked }))}
        />
        <button
          type="button"
          onClick={onRemove}
          className="st-btn st-btn-icon"
          aria-label={`Remove MCP server ${index + 1}`}
        >
          <Icon name="delete" size={14} />
        </button>
      </header>

      <SettingRow label="Connection type">
        <Dropdown<AgentSettings['mcp']['servers'][number]['transport']>
          ariaLabel={`Transport for server ${index + 1}`}
          value={server.transport}
          options={[
            { value: 'stdio', label: 'Run a local program' },
            { value: 'streamable_http', label: 'Connect to a URL' },
          ]}
          onChange={(transport) => onUpdate((current) => ({ ...current, transport }))}
        />
      </SettingRow>

      <StackedRow label={isHttp ? 'Server URL' : 'Command'}>
        <input
          value={isHttp ? server.url : server.command}
          aria-label={isHttp ? `Server URL ${index + 1}` : `Command ${index + 1}`}
          onChange={(e) => onUpdate((current) => isHttp
            ? { ...current, url: e.target.value }
            : { ...current, command: e.target.value })}
          placeholder={isHttp ? 'http://127.0.0.1:3000/mcp' : 'npx'}
          className="st-input ui-mono"
        />
      </StackedRow>

      {!isHttp && (
        <div className="st-row-stacked">
          <EditableList
            title="Arguments"
            emptyText="No arguments. Most servers need at least one."
            addLabel="Add argument"
            values={server.args}
            placeholder={(itemIndex) => `Argument ${itemIndex + 1}`}
            onAdd={() => onUpdate((current) => ({ ...current, args: [...current.args, ''] }))}
            onChange={(itemIndex, value) => onUpdate((current) => ({
              ...current,
              args: current.args.map((item, currentIndex) => currentIndex === itemIndex ? value : item),
            }))}
            onRemove={(itemIndex) => onUpdate((current) => ({
              ...current,
              args: current.args.filter((_, currentIndex) => currentIndex !== itemIndex),
            }))}
          />
        </div>
      )}

      {!isHttp && (
        <SettingRow label="Working folder" wide>
          <FolderInput
            value={server.cwd}
            ariaLabel={`Working directory ${index + 1}`}
            onChange={(cwd) => onUpdate((current) => ({ ...current, cwd }))}
            placeholder="Optional"
          />
        </SettingRow>
      )}

      <SettingRow label="Personal note" wide>
        <input
          value={server.description}
          aria-label={`Server description ${index + 1}`}
          onChange={(e) => onUpdate((current) => ({ ...current, description: e.target.value }))}
          placeholder="Optional"
          className="st-input"
        />
      </SettingRow>

      <div className="st-card-foot ui-flex ui-wrap ui-center ui-justify-between ui-gap-3">
        <div className="ui-min-w-0 ui-flex-1">
          <span
            className="st-hint ui-tabular"
            style={{
              color: diagnostic?.connected
                ? 'var(--ok)'
                : diagnostic?.last_error
                  ? 'var(--warn)'
                  : 'var(--ink-2)',
            }}
          >
            {statusText}
            {diagnostic?.state ? ` · ${diagnostic.state}` : ''}
          </span>
          {reconnectError && (
            <p role="alert" className="st-desc ui-mt-1 ui-danger-text">
              {reconnectError}
            </p>
          )}
        </div>
        <div className="ui-flex ui-center ui-gap-2">
          <button type="button" onClick={onToggleAdvanced} aria-expanded={advancedOpen} className="st-btn st-btn-ghost">
            {advancedOpen ? 'Hide advanced' : 'Advanced'}
          </button>
          <button
            type="button"
            onClick={onReconnect}
            disabled={!server.name || reconnectingServer === server.name || !bridgeEnabled}
            className="st-btn st-btn-secondary"
          >
            {reconnectingServer === server.name ? 'Reconnecting…' : 'Reconnect'}
          </button>
        </div>
      </div>

      {advancedOpen && (
        <div className="st-divider-t">
          <McpCredentials
            key={`${server.server_id}-${server.transport}`}
            server={server}
            disabled={credentialsDisabled}
            onChanged={onCredentialsChanged}
          />
          <NumberRow
            label="Startup timeout"
            ariaLabel={`Startup timeout for server ${index + 1}`}
            unit="ms"
            min={1000}
            value={server.startup_timeout_ms}
            onChange={(value) => onUpdate((current) => ({ ...current, startup_timeout_ms: Number(value || 0) }))}
          />
          <NumberRow
            label="Call timeout"
            ariaLabel={`Call timeout for server ${index + 1}`}
            unit="ms"
            min={1000}
            value={server.call_timeout_ms}
            onChange={(value) => onUpdate((current) => ({ ...current, call_timeout_ms: Number(value || 0) }))}
          />
          <SwitchRow
            label="Reconnect automatically"
            checked={server.reconnect_on_unhealthy}
            onChange={(checked) => onUpdate((current) => ({ ...current, reconnect_on_unhealthy: checked }))}
          />
          <div className="st-row-stacked">
            <EditableList
              title="Tool allow list"
              emptyText={MCP_COPY.allowList}
              addLabel="Add tool"
              values={server.allow_list}
              placeholder={() => 'Tool name'}
              onAdd={() => onUpdate((current) => ({ ...current, allow_list: [...current.allow_list, ''] }))}
              onChange={(toolIndex, value) => onUpdate((current) => ({
                ...current,
                allow_list: current.allow_list.map((item, currentIndex) => currentIndex === toolIndex ? value : item),
              }))}
              onRemove={(toolIndex) => onUpdate((current) => ({
                ...current,
                allow_list: current.allow_list.filter((_, currentIndex) => currentIndex !== toolIndex),
              }))}
            />
          </div>
          <div className="st-row-stacked">
            <EditableList
              title="Trusted tools"
              emptyText={MCP_COPY.trustedTools}
              addLabel="Add trusted tool"
              values={server.trusted_tools}
              placeholder={() => 'Remote tool name'}
              onAdd={() => onUpdate((current) => ({ ...current, trusted_tools: [...current.trusted_tools, ''] }))}
              onChange={(toolIndex, value) => onUpdate((current) => ({
                ...current,
                trusted_tools: current.trusted_tools.map((item, currentIndex) => currentIndex === toolIndex ? value : item),
              }))}
              onRemove={(toolIndex) => onUpdate((current) => ({
                ...current,
                trusted_tools: current.trusted_tools.filter((_, currentIndex) => currentIndex !== toolIndex),
              }))}
            />
          </div>
          <div className="st-row-stacked">
            <KeyValueEditor
              title="Tool risk overrides"
              addLabel="Add override"
              emptyText={MCP_COPY.riskOverrides}
              entries={server.tool_risk_overrides as Record<string, string>}
              keyPlaceholder="Remote tool name"
              valuePlaceholder="low, medium, or high"
              defaultValue="medium"
              valueOptions={[
                { value: 'low', label: 'Low' },
                { value: 'medium', label: 'Medium' },
                { value: 'high', label: 'High' },
              ]}
              onCommit={(next) => onUpdate((current) => ({
                ...current,
                tool_risk_overrides: next as AgentSettings['mcp']['servers'][number]['tool_risk_overrides'],
              }))}
            />
          </div>
          <div className="st-row-stacked">
            {isHttp ? (
              <KeyValueEditor
                title="HTTP headers"
                addLabel="Add header"
                emptyText="No headers configured."
                entries={server.headers}
                keyPlaceholder="Header"
                valuePlaceholder="Value"
                onCommit={(next) => onUpdate((current) => ({ ...current, headers: next }))}
              />
            ) : (
              <KeyValueEditor
                title="Environment variables"
                addLabel="Add variable"
                emptyText="No environment variables configured."
                entries={server.env}
                keyPlaceholder="Name"
                valuePlaceholder="Value"
                onCommit={(next) => onUpdate((current) => ({ ...current, env: next }))}
              />
            )}
          </div>
          {diagnostic && (
            <div className="st-row-stacked">
              <McpDiagnostics diagnostic={diagnostic} />
            </div>
          )}
        </div>
      )}
    </section>
  )
}

function McpDiagnostics({ diagnostic }: { diagnostic: MCPServerDiagnostics }) {
  return (
    <div className="ui-stack-2">
      <p className="st-label">Diagnostics</p>
      <div className="st-grid-2">
        <ReadOnlyValue
          label={diagnostic.transport === 'streamable_http' ? 'URL' : 'Command'}
          value={diagnostic.transport === 'streamable_http'
            ? diagnostic.url || ''
            : [diagnostic.command, ...(diagnostic.args || [])].filter(Boolean).join(' ')}
        />
        <ReadOnlyValue label="Working directory" value={diagnostic.cwd || ''} />
        <ReadOnlyValue label="Executable" value={diagnostic.resolved_executable || ''} />
        <ReadOnlyValue label="Process ID" value={diagnostic.pid ? String(diagnostic.pid) : ''} />
        <ReadOnlyValue label="Connected at" value={diagnostic.connected_at || ''} />
        <ReadOnlyValue
          label="Last call"
          value={diagnostic.last_call_duration_ms ? `${diagnostic.last_call_duration_ms} ms` : ''}
        />
        <ReadOnlyValue label="Failed calls" value={String(diagnostic.failed_call_count)} />
        <ReadOnlyValue label="Tools exposed" value={String(diagnostic.reflected_tool_names?.length ?? 0)} />
      </div>
      {diagnostic.unhealthy_reason && <Note tone="warn">{diagnostic.unhealthy_reason}</Note>}
      {(diagnostic.reflected_tool_names?.length ?? 0) > 0 && (
        <ReadOnlyValue label="Tool names" value={diagnostic.reflected_tool_names.join(', ')} />
      )}
      {diagnostic.stderr_tail && (
        <pre className="st-code ui-overflow-x-auto ui-pre-wrap" style={{ maxHeight: '8rem', overflowY: 'auto' }}>{diagnostic.stderr_tail}</pre>
      )}
    </div>
  )
}

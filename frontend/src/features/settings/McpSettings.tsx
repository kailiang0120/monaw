import { useRef, useState } from 'react'
import { AlertCircle, Plus } from 'lucide-react'
import { Dropdown } from '../../components/Dropdown'
import { Note, SettingsCard, SwitchRow } from '../../components/ui/Panel'
import { reconnectMCPServer } from '../../lib/api/diagnostics'
import type { AgentSettings, MCPServerDiagnostics } from '../../lib/api/types'
import { McpServerCard } from './McpServerCard'
import { MCP_SERVER_TEMPLATES, duplicateMcpServerNames, type MCPServerTemplateKey } from './settingsConfig'
import { MCP_COPY } from './settingsCopy'

type Mcp = AgentSettings['mcp']
type McpServer = Mcp['servers'][number]

interface Props {
  /** The draft's MCP settings. */
  mcp: Mcp
  /** Live connection state keyed by saved server name. */
  diagnostics: Record<string, MCPServerDiagnostics>
  onChange: (updater: (mcp: Mcp) => Mcp) => void
  onDiagnostic: (name: string, diagnostic: MCPServerDiagnostics) => void
  /** Credential operations apply immediately, so they wait for a clean, idle draft. */
  credentialsDisabled: boolean
  onCredentialsChanged: () => Promise<void>
}

export function McpSettings({
  mcp,
  diagnostics,
  onChange,
  onDiagnostic,
  credentialsDisabled,
  onCredentialsChanged,
}: Props) {
  const [mcpTemplate, setMcpTemplate] = useState<MCPServerTemplateKey>('custom')
  const [openMcpAdvanced, setOpenMcpAdvanced] = useState<Record<string, boolean>>({})
  const [reconnectingServer, setReconnectingServer] = useState('')
  const [reconnectErrors, setReconnectErrors] = useState<Record<string, string>>({})
  const serverKeyMapRef = useRef(new WeakMap<McpServer, string>())
  const nextServerKeyRef = useRef(0)

  const getServerKey = (server: McpServer): string => {
    if (server.server_id) return `id:${server.server_id}`
    let key = serverKeyMapRef.current.get(server)
    if (!key) {
      key = `local:${++nextServerKeyRef.current}`
      serverKeyMapRef.current.set(server, key)
    }
    return key
  }

  const mcpFeatureEnabled = !!mcp.enabled
  const mcpFeatureDiagnostics = Object.values(diagnostics)
  const mcpFeatureAvailable = mcpFeatureDiagnostics[0]?.feature_available ?? true
  const mcpFeatureUnavailableReason = mcpFeatureDiagnostics[0]?.feature_unavailable_reason ?? ''
  const duplicateMcpNames = duplicateMcpServerNames(mcp.servers)

  const updateServer = (index: number, updater: (server: McpServer) => McpServer) => {
    onChange((current) => ({
      ...current,
      servers: current.servers.map((server, serverIndex) => {
        if (serverIndex !== index) return server
        const nextServer = updater(server)
        const existingKey = getServerKey(server)
        serverKeyMapRef.current.set(nextServer, existingKey)
        return nextServer
      }),
    }))
  }

  const handleReconnectServer = async (name: string) => {
    if (!name) return
    setReconnectingServer(name)
    setReconnectErrors((current) => {
      if (!current[name]) return current
      const next = { ...current }
      delete next[name]
      return next
    })
    try {
      onDiagnostic(name, await reconnectMCPServer(name))
    } catch (error) {
      setReconnectErrors((current) => ({
        ...current,
        [name]: error instanceof Error && error.message ? error.message : 'Could not reconnect server.',
      }))
    } finally {
      setReconnectingServer('')
    }
  }

  return (
    <div role="tabpanel" id="settings-tools-panel-mcp" aria-labelledby="settings-tools-tab-mcp" className="space-y-4" tabIndex={0}>
      <SettingsCard
        title="External connections"
        description={MCP_COPY.intro}
        action={
          <div className="flex flex-wrap items-center gap-2">
            <Dropdown<MCPServerTemplateKey>
              ariaLabel="Server template"
              value={mcpTemplate}
              options={(Object.entries(MCP_SERVER_TEMPLATES) as Array<[MCPServerTemplateKey, { label: string; build: () => unknown }]>).map(
                ([key, template]) => ({ value: key, label: template.label }),
              )}
              onChange={setMcpTemplate}
              size="sm"
              className="min-w-44"
            />
            <button
              type="button"
              onClick={() => onChange((current) => ({
                ...current,
                servers: [...current.servers, MCP_SERVER_TEMPLATES[mcpTemplate].build()],
              }))}
              className="st-btn st-btn-primary st-btn-sm"
            >
              <Plus size={13} />
              Add server
            </button>
          </div>
        }
      >
        <SwitchRow
          label="Enable MCP servers"
          checked={mcpFeatureEnabled}
          onChange={(checked) => onChange((current) => ({ ...current, enabled: checked }))}
        />
      </SettingsCard>

      {!mcpFeatureAvailable && (
        <Note tone="warn" icon={AlertCircle}>
          The MCP bridge is built in, but the backend Python environment is missing the mcp package
          {mcpFeatureUnavailableReason ? ` (${mcpFeatureUnavailableReason})` : ''}.
        </Note>
      )}
      {duplicateMcpNames.length > 0 && (
        <Note tone="danger" icon={AlertCircle}>
          MCP server names must be unique. Duplicated: {duplicateMcpNames.join(', ')}
        </Note>
      )}

      {mcp.servers.length === 0 ? (
        <SettingsCard>
          <div className="p-8 text-center">
            <p className="st-label">No external connections</p>
            <p className="st-desc mx-auto mt-1.5">{MCP_COPY.intro}</p>
          </div>
        </SettingsCard>
      ) : (
        mcp.servers.map((server, index) => {
          const serverKey = getServerKey(server)
          const diagnostic = server.name ? diagnostics[server.name] : undefined
          const statusText = !mcpFeatureEnabled
            ? 'MCP bridge is off'
            : diagnostic?.feature_available === false
              ? 'Backend dependency missing'
              : diagnostic
                ? diagnostic.connected
                  ? `Connected — ${diagnostic.tool_count} tools`
                  : diagnostic.state === 'unhealthy'
                    ? `Unhealthy — ${diagnostic.unhealthy_reason || diagnostic.last_error || 'liveness check failed'}`
                    : diagnostic.last_error || 'Not connected'
                : 'Save or reconnect to check'

          return (
            <McpServerCard
              key={serverKey}
              server={server}
              index={index}
              diagnostic={diagnostic}
              statusText={statusText}
              reconnectError={server.name ? reconnectErrors[server.name] : ''}
              bridgeEnabled={mcpFeatureEnabled && (diagnostic?.feature_available ?? mcpFeatureAvailable)}
              reconnectingServer={reconnectingServer}
              advancedOpen={!!openMcpAdvanced[serverKey]}
              onToggleAdvanced={() => setOpenMcpAdvanced((current) => ({ ...current, [serverKey]: !current[serverKey] }))}
              onReconnect={() => handleReconnectServer(server.name)}
              onRemove={() => onChange((current) => ({
                ...current,
                servers: current.servers.filter((_, serverIndex) => serverIndex !== index),
              }))}
              onUpdate={(updater) => updateServer(index, updater)}
              credentialsDisabled={credentialsDisabled}
              onCredentialsChanged={onCredentialsChanged}
            />
          )
        })
      )}

      {mcp.servers.length > 0 && <Note tone="warn">{MCP_COPY.plaintextWarning}</Note>}
    </div>
  )
}

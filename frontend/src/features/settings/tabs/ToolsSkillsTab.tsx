import { useState } from 'react'
import { Icon } from '../../../components/ui/Icon'
import { ConnectorPanel } from '../../../components/ConnectorPanel'
import { Badge, Note, PageHeader, SegmentedControl, SettingsCard, Switch } from '../../../components/ui/Panel'
import type { AgentSettings, BrowserUseDiagnostics, MCPServerDiagnostics } from '../../../lib/api/types'
import { McpSettings } from '../McpSettings'
import { formatUnavailableReason } from '../settingsConfig'
import { PAGE_COPY, SKILLS_COPY } from '../settingsCopy'
import { SkillImport } from '../SkillImport'

export type ToolsTab = 'connectors' | 'skills' | 'mcp'

const TOOLS_TABS: Array<{ id: ToolsTab; label: string }> = [
  { id: 'connectors', label: 'Connectors' },
  { id: 'skills', label: 'Skills' },
  { id: 'mcp', label: 'MCP' },
]

export function ToolsSkillsTab({
  draft,
  toolsTab,
  onToolsTabChange,
  browserSkillEnabled,
  browserDiagnostics,
  mcpDiagnostics,
  credentialsDisabled,
  onReconcileInstalledSkills,
  onMcpDiagnostic,
  onRefreshMcpCredentials,
  onUpdateDraft,
}: {
  draft: AgentSettings
  toolsTab: ToolsTab
  onToolsTabChange: (tab: ToolsTab) => void
  browserSkillEnabled: boolean
  browserDiagnostics: BrowserUseDiagnostics | null
  mcpDiagnostics: Record<string, MCPServerDiagnostics>
  credentialsDisabled: boolean
  onReconcileInstalledSkills: (fresh: AgentSettings, installedNames: string[]) => void
  onMcpDiagnostic: (name: string, diagnostic: MCPServerDiagnostics) => void
  onRefreshMcpCredentials: () => Promise<void>
  onUpdateDraft: (updater: (current: AgentSettings) => AgentSettings) => void
}) {
  const [expandedSkill, setExpandedSkill] = useState<string | null>(null)
  const userSkills = draft.available_skills.filter((skill) => !skill.hidden && skill.tier !== 'internal')

  const getSkillHealth = (skill: AgentSettings['available_skills'][number]) => {
    if (!skill.available || skill.load_error) {
      return `Unavailable: ${formatUnavailableReason(skill.unavailable_reason, skill.load_error)}`
    }
    if (skill.name === 'browser-use') {
      if (!browserSkillEnabled) return draft.tools.skills['browser-use'] ? 'Unavailable' : 'Off'
      if (!browserDiagnostics) return 'Checking'
      if (!browserDiagnostics.chrome_found || browserDiagnostics.last_error) return 'Degraded'
      return 'Ready'
    }
    return skill.recommended ? 'On by default' : 'Optional'
  }

  const skillHealthTone = (skill: AgentSettings['available_skills'][number]) => {
    const health = getSkillHealth(skill)
    if (health.startsWith('Unavailable') || health === 'Degraded') return 'warn' as const
    if (['Ready', 'On by default'].includes(health)) return 'ok' as const
    return 'neutral' as const
  }

  return (
    <>
      <PageHeader title={PAGE_COPY.tools.label} description={PAGE_COPY.tools.blurb} />
      <SegmentedControl
        mode="tabs"
        ariaLabel="Tool types"
        className="ui-mb-4"
        value={toolsTab}
        onChange={onToolsTabChange}
        options={TOOLS_TABS.map((tab) => ({
          value: tab.id,
          label: tab.label,
          id: `settings-tools-tab-${tab.id}`,
          controlsId: `settings-tools-panel-${tab.id}`,
        }))}
      />

      {toolsTab === 'connectors' && (
        <div role="tabpanel" id="settings-tools-panel-connectors" aria-labelledby="settings-tools-tab-connectors" tabIndex={0}>
          <ConnectorPanel />
        </div>
      )}

      {toolsTab === 'skills' && (
        <div role="tabpanel" id="settings-tools-panel-skills" aria-labelledby="settings-tools-tab-skills" className="ui-stack-3" tabIndex={0}>
          <SkillImport onInstalled={onReconcileInstalledSkills} />
          <SettingsCard
            title={SKILLS_COPY.title}
            action={<Badge className="ui-tabular">{userSkills.length}</Badge>}
          >
            {userSkills.length === 0 ? (
              <p className="st-hint ui-p-4">{SKILLS_COPY.empty}</p>
            ) : (
              userSkills.map((skill) => {
                const effectiveEnabled = skill.available && !!draft.tools.skills[skill.name]
                const isExpanded = expandedSkill === skill.name
                return (
                  <div key={skill.name} className="st-row-stacked">
                    <div className="ui-flex ui-center ui-justify-between ui-gap-4">
                      <button
                        type="button"
                        onClick={() => setExpandedSkill(isExpanded ? null : skill.name)}
                        className="ui-flex ui-min-w-0 ui-flex-1 ui-center ui-gap-2 ui-text-left"
                        style={{ border: 0, background: 'transparent', padding: 0 }}
                      >
                        <span className="st-label ui-truncate">{skill.display_name}</span>
                        <Badge tone={skillHealthTone(skill)}>{getSkillHealth(skill)}</Badge>
                        <Icon
                          name="chevron-down"
                          size={14}
                          className="ui-shrink-0 ui-ink-2"
                          style={isExpanded ? { transform: 'rotate(180deg)', transition: 'transform var(--fast)' } : { transition: 'transform var(--fast)' }}
                        />
                      </button>
                      <Switch
                        label={skill.display_name}
                        checked={effectiveEnabled}
                        disabled={!skill.available || skill.always}
                        onChange={(checked) => onUpdateDraft((current) => ({
                          ...current,
                          tools: {
                            ...current.tools,
                            skills: { ...current.tools.skills, [skill.name]: checked },
                          },
                        }))}
                      />
                    </div>
                    <p className="st-desc ui-mt-2">
                      {skill.summary || skill.description || 'No description available.'}
                    </p>
                    {isExpanded && (
                      <div className="ui-mt-2 ui-stack-2">
                        {skill.description && <p className="st-hint">{skill.description}</p>}
                        {(!skill.available || skill.load_error) && (
                          <Note tone="warn">
                            {SKILLS_COPY.unavailable}{' '}
                            {formatUnavailableReason(skill.unavailable_reason, skill.load_error)}
                          </Note>
                        )}
                      </div>
                    )}
                  </div>
                )
              })
            )}
          </SettingsCard>
        </div>
      )}

      {toolsTab === 'mcp' && (
        <McpSettings
          mcp={draft.mcp}
          diagnostics={mcpDiagnostics}
          onChange={(updater) => onUpdateDraft((current) => ({ ...current, mcp: updater(current.mcp) }))}
          onDiagnostic={onMcpDiagnostic}
          credentialsDisabled={credentialsDisabled}
          onCredentialsChanged={onRefreshMcpCredentials}
        />
      )}
    </>
  )
}

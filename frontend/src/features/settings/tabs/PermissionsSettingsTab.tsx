import { Icon } from '../../../components/ui/Icon'
import { ChoiceCard, Disclosure, PageHeader, ReadOnlyValue, SettingsCard } from '../../../components/ui/Panel'
import type { AgentSettings } from '../../../lib/api/types'
import { PAGE_COPY, PERMISSION_MODE_COPY } from '../settingsCopy'

export function PermissionsSettingsTab({
  draft,
  onSelectMode,
}: {
  draft: AgentSettings
  onSelectMode: (mode: AgentSettings['permissions']['mode']) => void
}) {
  return (
    <>
      <PageHeader title={PAGE_COPY.permissions.label} />
      <div className="ui-stack-3">
        <SettingsCard title="Approval profile">
          <div className="st-grid-2 ui-p-4">
            {(['default', 'full_access', 'auto_review', 'custom'] as const).map((mode) => (
              <ChoiceCard
                key={mode}
                ariaLabel={PERMISSION_MODE_COPY[mode].title}
                title={PERMISSION_MODE_COPY[mode].title}
                summary={PERMISSION_MODE_COPY[mode].summary}
                description={PERMISSION_MODE_COPY[mode].description}
                hint={PERMISSION_MODE_COPY[mode].recommendation}
                tone={mode === 'default' ? 'ok' : mode === 'full_access' ? 'danger' : 'neutral'}
                selected={draft.permissions.mode === mode}
                onSelect={() => onSelectMode(mode)}
              />
            ))}
          </div>
        </SettingsCard>
        <SettingsCard title={`${PERMISSION_MODE_COPY[draft.permissions.mode].title} allows`}>
          <ul className="ui-stack-2 ui-p-4 ui-text-control ui-ink" style={{ listStyle: 'none' }}>
            {PERMISSION_MODE_COPY[draft.permissions.mode].rules.map((rule) => (
              <li key={rule} className="ui-flex ui-start ui-gap-2">
                <Icon name="success" size={14} className="ui-shrink-0" style={{ marginTop: 3 }} />
                <span>{rule}</span>
              </li>
            ))}
          </ul>
          <div className="st-desc ui-px-4" style={{ paddingBottom: 'var(--space-4)' }}>
            Folder and app restrictions apply in every mode. Sandbox isolation is configured separately.
          </div>
        </SettingsCard>
        {draft.permissions.mode === 'custom' && (
          <SettingsCard title="Custom config">
            <div className="ui-stack-3 ui-p-4">
              <p className="st-desc">Edit <code>permissions.custom_profile</code> in this file. Save it, then reload settings to see your changes.</p>
              <ReadOnlyValue label="Config file" value={draft.permissions_config_path || 'Runtime settings.json'} />
              <Disclosure
                summary="View current config"
                summaryClassName="st-disclosure-summary"
                contentClassName="ui-mt-3"
              >
                <pre className="st-code ui-overflow-x-auto" style={{ whiteSpace: 'pre' }}>
                  {JSON.stringify({ permissions: { mode: 'custom', custom_profile: draft.permissions.custom_profile } }, null, 2)}
                </pre>
              </Disclosure>
            </div>
          </SettingsCard>
        )}
      </div>
    </>
  )
}

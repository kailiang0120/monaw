import { CheckCircle2 } from 'lucide-react'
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
      <div className="space-y-3">
        <SettingsCard title="Approval profile">
          <div className="st-grid-2 gap-2 p-4">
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
          <ul className="space-y-2 p-4 text-sm" style={{ color: 'var(--st-text)' }}>
            {PERMISSION_MODE_COPY[draft.permissions.mode].rules.map((rule) => (
              <li key={rule} className="flex gap-2">
                <CheckCircle2 size={14} className="mt-0.5 shrink-0" aria-hidden="true" />
                {rule}
              </li>
            ))}
          </ul>
          <div className="st-desc px-4 pb-4">
            Folder and app restrictions apply in every mode. Sandbox isolation is configured separately.
          </div>
        </SettingsCard>
        {draft.permissions.mode === 'custom' && (
          <SettingsCard title="Custom config">
            <div className="space-y-3 p-4">
              <p className="st-desc">Edit <code>permissions.custom_profile</code> in this file. Save it, then reload settings to see your changes.</p>
              <ReadOnlyValue label="Config file" value={draft.permissions_config_path || 'Runtime settings.json'} />
              <Disclosure
                summary="View current config"
                summaryClassName="st-desc cursor-pointer flex items-center justify-between gap-2"
                contentClassName="pt-3"
              >
                <pre className="st-code overflow-x-auto whitespace-pre">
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

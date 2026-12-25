import { isLocalProvider } from '../../../lib/modelSelection'
import { useState } from 'react'
import { Icon, Spinner } from '../../../components/ui/Icon'
import { Badge, Note, PageHeader, SettingsCard, StackedRow } from '../../../components/ui/Panel'
import type { OpenAIAccountStatus } from '../../../lib/api/settings'
import type { AgentSettings, LocalService, ModelOptions } from '../../../lib/api/types'
import { ConnectionPortalPanel } from '../connectionPortals/ConnectionPortalPanel'
import type {
  ConnectionPortalId,
  ConnectionSecretId,
  ConnectionSecretStatuses,
  ConnectionSecretValues,
} from '../connectionPortals/connectionPortalConfig'
import { LocalModelsCard } from '../LocalModelsCard'
import { parseModelNames, providerLabel } from '../settingsConfig'
import { MODEL_COPY, PAGE_COPY } from '../settingsCopy'

function accountUsageWindowLabel(minutes: number | null, window: 'primary' | 'secondary'): string {
  if (!minutes || minutes <= 0) return window === 'primary' ? 'Primary limit' : 'Secondary limit'
  if (minutes === 7 * 24 * 60) return 'Weekly limit'
  if (minutes % (24 * 60) === 0) return `${minutes / (24 * 60)}-day limit`
  if (minutes % 60 === 0) return `${minutes / 60}-hour limit`
  return `${minutes}-minute limit`
}

function accountResetTime(timestamp: number | null): string {
  if (!timestamp || !Number.isFinite(timestamp)) return 'Reset time unavailable'
  return `Resets ${new Date(timestamp * 1000).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })}`
}

function CustomModelsRow({ label, hint, names, onChange }: {
  label: string
  hint: string
  names: string[]
  onChange: (names: string[]) => void
}) {
  const [text, setText] = useState(names.join(', '))
  return (
    <StackedRow label={label} description={hint || undefined}>
      <input
        value={text}
        aria-label={`Extra ${label} models`}
        onChange={(event) => {
          setText(event.target.value)
          onChange(parseModelNames(event.target.value))
        }}
        onBlur={() => setText(names.join(', '))}
        placeholder="model-name, another-model"
        className="st-input"
      />
    </StackedRow>
  )
}

export function ConnectionsSettingsTab({
  draft,
  savedLocalServices,
  modelOptions,
  openaiAccount,
  openaiAccountBusy,
  refreshingOpenAIUsage,
  openaiAccountError,
  openaiAccountAuthUrl,
  onSignInOpenAI,
  onSignOutOpenAI,
  onRefreshOpenAIUsage,
  activeConnectionPortal,
  onPortalChange,
  connectionSecretValues,
  connectionSecretStatuses,
  connectionClearedSecrets,
  showKey,
  onSecretChange,
  onClearSecret,
  onUndoClearSecret,
  onToggleSecrets,
  onUpdateDraft,
}: {
  draft: AgentSettings
  savedLocalServices: LocalService[]
  modelOptions: ModelOptions
  openaiAccount: OpenAIAccountStatus | null
  openaiAccountBusy: boolean
  refreshingOpenAIUsage: boolean
  openaiAccountError: string
  openaiAccountAuthUrl: string
  onSignInOpenAI: () => void
  onSignOutOpenAI: () => void
  onRefreshOpenAIUsage: () => void
  activeConnectionPortal: ConnectionPortalId
  onPortalChange: (portal: ConnectionPortalId) => void
  connectionSecretValues: ConnectionSecretValues
  connectionSecretStatuses: ConnectionSecretStatuses
  connectionClearedSecrets: Set<ConnectionSecretId>
  showKey: boolean
  onSecretChange: (secretId: ConnectionSecretId, value: string) => void
  onClearSecret: (secretId: ConnectionSecretId) => void
  onUndoClearSecret: (secretId: ConnectionSecretId) => void
  onToggleSecrets: () => void
  onUpdateDraft: (updater: (current: AgentSettings) => AgentSettings) => void
}) {
  const telegramAllowlistConfigured = Boolean(
    draft.telegram_allowed_user_ids.trim() || draft.telegram_allowed_chat_ids.trim(),
  )

  return (
    <>
      <PageHeader title={PAGE_COPY.apiKeys.label} />
      <div className="ui-stack-3">
        <SettingsCard
          title="OpenAI account"
          description="Use your ChatGPT paid plan for Monaw’s model requests, instead of an API key."
          action={
            <Badge tone={openaiAccount?.connected && openaiAccount.plan_usage !== false ? 'ok' : 'warn'}>
              {openaiAccount?.connected
                ? `Connected${openaiAccount.email ? ` · ${openaiAccount.email}` : openaiAccount.plan ? ` · ${openaiAccount.plan}` : ''}`
                : 'Not connected'}
            </Badge>
          }
        >
          <div className="ui-flex ui-wrap ui-center ui-gap-3 ui-p-4">
            {openaiAccount?.connected && openaiAccount.plan_usage !== false ? (
              <>
                <button type="button" className="st-btn st-btn-secondary" disabled={openaiAccountBusy} onClick={onSignOutOpenAI}>
                  Sign out
                </button>
                {openaiAccount.limits?.length ? (
                  <button type="button" className="st-btn st-btn-ghost" disabled={refreshingOpenAIUsage} onClick={onRefreshOpenAIUsage}>
                    {refreshingOpenAIUsage ? <Spinner size={12} /> : <Icon name="undo" size={14} />}
                    Refresh usage
                  </button>
                ) : openaiAccount.usage_url ? (
                  <a className="st-btn st-btn-secondary" href={openaiAccount.usage_url} target="_blank" rel="noopener noreferrer">Manage usage</a>
                ) : null}
              </>
            ) : (
              <>
                <button type="button" className="st-btn st-btn-primary" disabled={openaiAccountBusy || !!openaiAccountAuthUrl} onClick={onSignInOpenAI}>
                  {openaiAccountBusy ? 'Opening sign-in…' : openaiAccountAuthUrl ? 'Waiting for sign-in…' : 'Continue with ChatGPT'}
                </button>
                {openaiAccount?.connected && (
                  <button type="button" className="st-btn st-btn-ghost" disabled={openaiAccountBusy} onClick={onSignOutOpenAI}>
                    Sign out
                  </button>
                )}
              </>
            )}
            {openaiAccountAuthUrl && !openaiAccount?.connected && (
              <a className="st-btn st-btn-secondary" href={openaiAccountAuthUrl} target="_blank" rel="noopener noreferrer">Open sign-in page</a>
            )}
            {openaiAccountError && (
              <div role="alert" className="ui-w-full">
                <Note tone="danger">{openaiAccountError}</Note>
              </div>
            )}
          </div>
          {openaiAccount?.connected && (
            <div className="ui-px-4" style={{ paddingBottom: 'var(--space-4)' }}>
              {openaiAccount.limits?.length ? (
                <div className="st-grid-2">
                  {openaiAccount.limits.map((limit) => {
                    const remaining = limit.used_percent == null
                      ? null
                      : Math.max(0, Math.round(100 - limit.used_percent))
                    return (
                      <div className="st-usage-window" key={`${limit.limit_id}-${limit.window}`}>
                        <div className="ui-flex ui-center ui-justify-between ui-gap-3">
                          <span className="st-label">
                            {openaiAccount.limits.some((other) => other.limit_id !== limit.limit_id) ? `${limit.limit_name} · ` : ''}
                            {accountUsageWindowLabel(limit.window_duration_mins, limit.window)}
                          </span>
                          <strong className="ui-text-s ui-font-strong ui-tabular ui-accent-text">
                            {remaining == null ? '—' : `${remaining}% left`}
                          </strong>
                        </div>
                        {remaining != null && (
                          <div
                            className="st-usage-track"
                            role="progressbar"
                            aria-label={accountUsageWindowLabel(limit.window_duration_mins, limit.window)}
                            aria-valuemin={0}
                            aria-valuemax={100}
                            aria-valuenow={remaining}
                          >
                            <div className="st-usage-fill" style={{ width: `${remaining}%` }} />
                          </div>
                        )}
                        <p className="st-hint ui-mt-2 ui-tabular">{accountResetTime(limit.resets_at)}</p>
                      </div>
                    )
                  })}
                </div>
              ) : (
                <p className="st-hint">{openaiAccount.usage_error || 'Requests use your ChatGPT plan. Usage is shown in ChatGPT under Settings > Usage.'}</p>
              )}
            </div>
          )}
        </SettingsCard>

        <LocalModelsCard
          llm={draft.llm}
          modelOptions={modelOptions}
          savedServices={savedLocalServices}
          secrets={{
            value: (id) => connectionSecretValues[id] ?? '',
            saved: (serviceId) => (draft.api_keys.local_services ?? []).includes(serviceId),
            pendingClear: (id) => connectionClearedSecrets.has(id),
            show: showKey,
            onChange: onSecretChange,
            onClear: onClearSecret,
            onUndoClear: onUndoClearSecret,
            onToggle: onToggleSecrets,
          }}
          onChange={(updater) => onUpdateDraft((current) => ({ ...current, llm: updater(current.llm) }))}
        />

        <SettingsCard>
          <div className="ui-p-4">
            <ConnectionPortalPanel
              selectedPortal={activeConnectionPortal}
              values={connectionSecretValues}
              statuses={connectionSecretStatuses}
              clearedSecrets={connectionClearedSecrets}
              showSecrets={showKey}
              onPortalChange={onPortalChange}
              onSecretChange={onSecretChange}
              onClearSecret={onClearSecret}
              onUndoClearSecret={onUndoClearSecret}
              onToggleSecrets={onToggleSecrets}
            />
          </div>
        </SettingsCard>

        {activeConnectionPortal === 'telegram' && (
          <SettingsCard
            title="Who may talk to the agent on Telegram"
            description="Leave both lists empty to block all messages."
            action={
              <Badge tone={telegramAllowlistConfigured ? 'ok' : 'warn'}>
                {telegramAllowlistConfigured ? 'Configured' : 'Required'}
              </Badge>
            }
          >
            <StackedRow label="Allowed user IDs" description="Numeric IDs, separated by commas.">
              <input
                value={draft.telegram_allowed_user_ids}
                aria-label="Allowed user IDs"
                onChange={(e) => {
                  const ids = e.target.value
                  onUpdateDraft((current) => ({ ...current, telegram_allowed_user_ids: ids }))
                }}
                placeholder="123456789, 987654321"
                className="st-input"
              />
            </StackedRow>
            <StackedRow label="Allowed chat IDs" description="Group IDs usually start with -100.">
              <input
                value={draft.telegram_allowed_chat_ids}
                aria-label="Allowed chat IDs"
                onChange={(e) => {
                  const ids = e.target.value
                  onUpdateDraft((current) => ({ ...current, telegram_allowed_chat_ids: ids }))
                }}
                placeholder="-1001234567890"
                className="st-input"
              />
            </StackedRow>
          </SettingsCard>
        )}

        <SettingsCard title="Extra models" description={MODEL_COPY.customModels}>
          {modelOptions.providers.filter((catalog) => !isLocalProvider(catalog.id)).map((catalog) => {
            const provider = catalog.id
            const fromAccount = provider === 'codex' && catalog?.source === 'account'
            return (
              <CustomModelsRow
                key={provider}
                label={providerLabel(provider, modelOptions)}
                hint={fromAccount
                  ? `${catalog.models.length - (draft.llm.custom_models?.codex?.length ?? 0)} models loaded from your ChatGPT account.`
                  : provider === 'codex' ? 'Sign in to load the models your ChatGPT plan offers.' : ''}
                names={draft.llm.custom_models?.[provider] ?? []}
                onChange={(names) => onUpdateDraft((current) => ({
                  ...current,
                  llm: { ...current.llm, custom_models: { ...current.llm.custom_models, [provider]: names } },
                }))}
              />
            )
          })}
        </SettingsCard>
      </div>
    </>
  )
}

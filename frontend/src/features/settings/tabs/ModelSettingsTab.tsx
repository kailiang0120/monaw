import { isLocalProvider } from '../../../lib/modelSelection'
import { Icon } from '../../../components/ui/Icon'
import { Dropdown } from '../../../components/Dropdown'
import { ModelPicker } from '../../../components/ModelPicker'
import { Badge, PageHeader, SettingRow, SettingsCard } from '../../../components/ui/Panel'
import { refreshModelCatalog } from '../../../hooks/useModelCatalog'
import type { AgentSettings, ModelOptions } from '../../../lib/api/types'
import { activeKeyProvider, formatTokenLimit, TOKEN_LIMIT_OPTIONS } from '../settingsConfig'
import { MODEL_COPY, PAGE_COPY } from '../settingsCopy'

export function ModelSettingsTab({
  draft,
  modelOptions,
  modelCatalogLoading,
  onUpdateDraft,
}: {
  draft: AgentSettings
  modelOptions: ModelOptions
  modelCatalogLoading: boolean
  onUpdateDraft: (updater: (current: AgentSettings) => AgentSettings) => void
}) {
  const speechProvider = activeKeyProvider(
    draft.speech_to_text.provider,
    {
      openai: draft.api_keys.has_openai_key,
      gemini: draft.api_keys.has_google_key,
    },
    draft.llm.provider,
  )
  const speechProviderName = speechProvider === 'openai' ? 'OpenAI' : 'Google'
  const speechKeyNeeded = draft.speech_to_text.provider === 'openai'
    ? 'Save an OpenAI API key in Connections.'
    : draft.speech_to_text.provider === 'gemini'
      ? 'Save a Google API key in Connections.'
      : isLocalProvider(draft.llm.provider)
        ? 'Automatic keeps recordings off cloud services while your chat model is local. Choose OpenAI or Google to use voice input.'
        : 'Save an OpenAI or Google API key in Connections.'

  return (
    <>
      <PageHeader title={PAGE_COPY.model.label} />
      <div className="ui-stack-3">
        <SettingsCard>
          <div className="ui-p-4">
            <ModelPicker
              label="Default model"
              value={draft.llm}
              catalog={modelOptions}
              loading={modelCatalogLoading}
              onRetry={() => { void refreshModelCatalog(true) }}
              onChange={(selection) => onUpdateDraft((current) => ({
                ...current,
                llm: { ...current.llm, ...selection },
              }))}
            />
          </div>
        </SettingsCard>

        <SettingsCard
          title="Voice input"
          action={
            <Badge tone={speechProvider ? 'ok' : 'warn'}>
              {speechProvider ? `Using ${speechProviderName}`
                : draft.speech_to_text.provider === 'auto' && isLocalProvider(draft.llm.provider) ? 'Off' : 'Key needed'}
            </Badge>
          }
        >
          <SettingRow label="Speech provider" description={MODEL_COPY.speechProvider}>
            <Dropdown<AgentSettings['speech_to_text']['provider']>
              ariaLabel="Speech provider"
              value={draft.speech_to_text.provider}
              options={[
                { value: 'auto', label: 'Automatic' },
                { value: 'openai', label: 'OpenAI' },
                { value: 'gemini', label: 'Google' },
              ]}
              onChange={(provider) => onUpdateDraft((current) => ({
                ...current,
                speech_to_text: { ...current.speech_to_text, provider },
              }))}
            />
          </SettingRow>
          <div className="st-row">
            <div className="ui-min-w-0">
              <p className="st-label ui-flex ui-center ui-gap-2">
                <Icon name="microphone" size={14} className="ui-accent-text" />
                {speechProvider ? `${speechProviderName} transcription` : 'Voice input is off'}
              </p>
              <p className="st-desc ui-mt-1">
                {speechProvider ? `Uses your saved ${speechProviderName} API key.` : speechKeyNeeded}
              </p>
            </div>
          </div>
        </SettingsCard>

        <SettingsCard title="Usage limit">
          <SettingRow label="Tokens per message" description={MODEL_COPY.tokenLimit}>
            <Dropdown<string>
              ariaLabel="Tokens per message"
              value={String(draft.llm.max_tokens_per_turn)}
              options={[
                ...(TOKEN_LIMIT_OPTIONS.includes(draft.llm.max_tokens_per_turn)
                  ? []
                  : [draft.llm.max_tokens_per_turn]),
                ...TOKEN_LIMIT_OPTIONS,
              ].map((limit) => ({ value: String(limit), label: formatTokenLimit(limit) }))}
              onChange={(limit) => onUpdateDraft((current) => ({
                ...current,
                llm: { ...current.llm, max_tokens_per_turn: Number(limit) },
              }))}
            />
          </SettingRow>
        </SettingsCard>
      </div>
    </>
  )
}

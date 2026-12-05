import { CheckCircle2, Loader2, RotateCcw } from 'lucide-react'
import { Note, PageHeader, SettingRow, SettingsCard, StackedRow, SwitchRow } from '../../../components/ui/Panel'
import type { AgentSettings } from '../../../lib/api/types'
import { DEFAULT_AGENT_NAME } from '../../../lib/identity'
import { MemoryRetrieval } from '../MemoryRetrieval'
import { IDENTITY_COPY, PAGE_COPY } from '../settingsCopy'

export function IdentitySettingsTab({
  draft,
  customInstructions,
  customInstructionsDirty,
  customInstructionsPath,
  savingCustomInstructions,
  resettingCustomInstructions,
  customInstructionsError,
  onCustomInstructionsChange,
  onSaveCustomInstructions,
  onResetCustomInstructions,
  onUpdateDraft,
}: {
  draft: AgentSettings
  customInstructions: string
  customInstructionsDirty: boolean
  customInstructionsPath: string
  savingCustomInstructions: boolean
  resettingCustomInstructions: boolean
  customInstructionsError: string
  onCustomInstructionsChange: (value: string) => void
  onSaveCustomInstructions: () => void
  onResetCustomInstructions: () => void
  onUpdateDraft: (updater: (current: AgentSettings) => AgentSettings) => void
}) {
  return (
    <>
      <PageHeader title={PAGE_COPY.identity.label} />
      <div className="space-y-3">
        <SettingsCard title="Names">
          <SettingRow label="Agent name">
            <input
              value={draft.identity.agent_name}
              aria-label="Agent name"
              maxLength={80}
              onChange={(e) => onUpdateDraft((current) => ({
                ...current,
                identity: { ...current.identity, agent_name: e.target.value },
              }))}
              placeholder={DEFAULT_AGENT_NAME}
              className="st-input"
            />
          </SettingRow>
          <SettingRow label="Your name">
            <input
              value={draft.identity.user_name}
              aria-label="Your name"
              maxLength={80}
              onChange={(e) => onUpdateDraft((current) => ({
                ...current,
                identity: { ...current.identity, user_name: e.target.value },
              }))}
              placeholder="Your preferred name"
              className="st-input"
            />
          </SettingRow>
        </SettingsCard>

        <SettingsCard title="Personalization">
          <StackedRow label="About you">
            <textarea
              value={draft.identity.user_identity}
              aria-label="About you"
              maxLength={1000}
              rows={4}
              onChange={(e) => onUpdateDraft((current) => ({
                ...current,
                identity: { ...current.identity, user_identity: e.target.value },
              }))}
              placeholder="Auditor at a mid-size firm. Windows only. Prefers Excel over CSV."
              className="st-input resize-none leading-relaxed"
            />
          </StackedRow>
          <StackedRow label="Reply style">
            <textarea
              value={draft.identity.communication_style}
              aria-label="Reply style"
              maxLength={1000}
              rows={4}
              onChange={(e) => onUpdateDraft((current) => ({
                ...current,
                identity: { ...current.identity, communication_style: e.target.value },
              }))}
              placeholder="Short answers. Lead with the conclusion. No filler."
              className="st-input resize-none leading-relaxed"
            />
          </StackedRow>
          <SwitchRow
            label="Memory"
            description={IDENTITY_COPY.memory}
            checked={draft.memory.enabled}
            onChange={(enabled) => onUpdateDraft((current) => ({
              ...current,
              memory: { ...current.memory, enabled },
            }))}
          />
          <MemoryRetrieval
            memory={draft.memory}
            onChange={(memory) => onUpdateDraft((current) => ({ ...current, memory }))}
            keys={{ openai: draft.api_keys.has_openai_key, gemini: draft.api_keys.has_google_key }}
            chatProvider={draft.llm.provider}
          />
        </SettingsCard>

        <SettingsCard
          title="Custom instructions"
          description={IDENTITY_COPY.customInstructions}
          action={
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={onResetCustomInstructions}
                disabled={resettingCustomInstructions || savingCustomInstructions}
                aria-label="Restore default custom instructions"
                className="st-btn st-btn-ghost"
              >
                {resettingCustomInstructions ? <Loader2 size={13} className="animate-spin" /> : <RotateCcw size={13} />}
                Restore default
              </button>
              <button
                type="button"
                onClick={onSaveCustomInstructions}
                disabled={!customInstructionsDirty || savingCustomInstructions || resettingCustomInstructions}
                aria-label="Apply custom instructions"
                className="st-btn st-btn-primary"
              >
                {savingCustomInstructions ? <Loader2 size={13} className="animate-spin" /> : <CheckCircle2 size={13} />}
                {customInstructionsDirty ? 'Apply' : 'Applied'}
              </button>
            </div>
          }
          footnote={
            <>
              <span className="block">{IDENTITY_COPY.customInstructionsLimit}</span>
              <span className="mt-1 block break-all">Stored at {customInstructionsPath || 'AGENTS.md'}</span>
            </>
          }
        >
          <div className="p-4">
            <textarea
              aria-label="Custom instructions"
              value={customInstructions}
              maxLength={20000}
              rows={10}
              onChange={(e) => onCustomInstructionsChange(e.target.value)}
              placeholder="# AGENTS.md"
              className="st-input resize-y font-mono text-xs leading-relaxed"
            />
            {customInstructionsError && (
              <div className="mt-3">
                <Note tone="danger">{customInstructionsError}</Note>
              </div>
            )}
          </div>
        </SettingsCard>
      </div>
    </>
  )
}

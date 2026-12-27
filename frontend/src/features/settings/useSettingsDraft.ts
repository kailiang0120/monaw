import { useMemo, useState } from 'react'

import { updateSettings } from '../../lib/api/settings'
import type { AgentSettings, LocalService, SettingsUpdatePayload } from '../../lib/api/types'
import type { StoredCredentialStatus } from '../../lib/apiKeySync'
import type { ConnectionSecretId, ConnectionSecretValues } from './connectionPortals/connectionPortalConfig'
import { normalizeDraft, type ModelOptionsCatalog } from './settingsConfig'
import { FOOTER_COPY } from './settingsCopy'
import { isLocalProvider, localProvider } from '../../lib/modelSelection'

export type SaveOutcome = 'saved' | 'keys_failed' | 'failed'

const NO_SERVICES: LocalService[] = []
const EMPTY_SECRETS: ConnectionSecretValues = { openai: '', google: '', tavily: '', keenable: '', telegramBot: '' }

/** Outside Electron, edited keys travel with the settings request instead of the OS store. */
const BROWSER_SECRET_FIELDS = {
  openai: 'openai_api_key',
  google: 'google_api_key',
  tavily: 'tavily_api_key',
  keenable: 'keenable_api_key',
  telegramBot: 'telegram_bot_token',
} as const

/** The slice of settings that Save actually sends, used to detect edits. */
export function draftSignature(settings: AgentSettings): string {
  return JSON.stringify({
    llm: settings.llm,
    speech_to_text: settings.speech_to_text,
    mcp: settings.mcp,
    browser: settings.browser,
    memory: settings.memory,
    tools: settings.tools,
    permissions: settings.permissions,
    sandbox: settings.sandbox,
    identity: settings.identity,
    execution_detail: settings.execution_detail,
    telegramUserIds: (settings.telegram_allowed_user_ids ?? '').trim(),
    telegramChatIds: (settings.telegram_allowed_chat_ids ?? '').trim(),
  })
}

function withCredentialStatus(
  settings: AgentSettings,
  status: StoredCredentialStatus,
  { merge }: { merge: boolean },
): AgentSettings {
  const keys = settings.api_keys
  return {
    ...settings,
    api_keys: {
      ...keys,
      has_openai_key: (merge && keys.has_openai_key) || status.openai,
      has_google_key: (merge && keys.has_google_key) || status.google,
      has_tavily_key: (merge && keys.has_tavily_key) || status.tavily,
      has_keenable_key: (merge && keys.has_keenable_key) || status.keenable,
      local_services: [...new Set([...(merge ? keys.local_services ?? [] : []), ...(status.localServices ?? [])])],
      has_telegram_bot_token: (merge && Boolean(keys.has_telegram_bot_token)) || status.telegramBot,
    },
  }
}

/** The settings fields that carry edited keys when there is no OS store. */
function secretPayload(edits: Map<ConnectionSecretId, string>): Partial<SettingsUpdatePayload> {
  const payload: Partial<SettingsUpdatePayload> = {}
  for (const [secret, value] of edits) {
    if (isLocalProvider(secret)) payload.local_api_keys = { ...payload.local_api_keys, [secret.slice('local:'.length)]: value }
    else payload[BROWSER_SECRET_FIELDS[secret]] = value
  }
  return payload
}

function errorText(error: unknown): string {
  return error instanceof Error && error.message ? error.message : 'Unknown error.'
}

/**
 * Own the editable settings draft and the last saved copy it is compared with.
 *
 * Connection keys are drafts too: they are written when settings are saved.
 * MCP credential operations are immediate, so they reconcile only their own
 * metadata into both copies and leave unrelated edits in the draft.
 */
export function useSettingsDraft() {
  const [draft, setDraft] = useState<AgentSettings | null>(null)
  const [saved, setSaved] = useState<AgentSettings | null>(null)
  const [secrets, setSecrets] = useState<ConnectionSecretValues>(EMPTY_SECRETS)
  const [dirtySecrets, setDirtySecrets] = useState<Set<ConnectionSecretId>>(() => new Set())
  const [clearedSecrets, setClearedSecrets] = useState<Set<ConnectionSecretId>>(() => new Set())
  const [saving, setSaving] = useState(false)
  const [saveError, setSaveError] = useState('')

  const savedSignature = useMemo(() => (saved ? draftSignature(saved) : ''), [saved])

  const isDirty = useMemo(() => {
    if (!draft || !savedSignature) return false
    // A key typed for a service that was then removed has nothing to save.
    const inUse = (secret: ConnectionSecretId) => !isLocalProvider(secret)
      || draft.llm.local_services.some((service) => localProvider(service.id) === secret)
    if ([...dirtySecrets, ...clearedSecrets].some(inUse)) return true
    return draftSignature(draft) !== savedSignature
  }, [draft, dirtySecrets, clearedSecrets, savedSignature])

  const load = (settings: AgentSettings) => {
    setDraft(settings)
    setSaved(settings)
  }

  const updateDraft = (updater: (current: AgentSettings) => AgentSettings) => {
    setDraft((current) => (current ? updater(current) : current))
  }

  /** Reconcile installed skills while preserving other unsaved edits and secrets. */
  const reconcileInstalledSkills = (fresh: AgentSettings, names: string[]) => {
    const merge = (current: AgentSettings | null) => current ? {
      ...current,
      available_skills: fresh.available_skills,
      settings_version: fresh.settings_version,
      tools: { ...current.tools, skills: { ...current.tools.skills,
        ...Object.fromEntries(names.map((name) => [name, fresh.tools.skills[name]])) } },
    } : current
    setDraft(merge)
    setSaved(merge)
  }

  const setSecret = (secret: ConnectionSecretId, value: string) => {
    setClearedSecrets((current) => {
      if (!current.has(secret)) return current
      const next = new Set(current)
      next.delete(secret)
      return next
    })
    setDirtySecrets((current) => {
      const next = new Set(current)
      if (value) next.add(secret)
      else next.delete(secret)
      return next
    })
    setSecrets((current) => ({ ...current, [secret]: value }))
  }

  const clearSecret = (secret: ConnectionSecretId) => {
    setDirtySecrets((current) => {
      if (!current.has(secret)) return current
      const next = new Set(current)
      next.delete(secret)
      return next
    })
    setClearedSecrets((current) => new Set(current).add(secret))
    setSecrets((current) => ({ ...current, [secret]: '' }))
  }

  const undoClearSecret = (secret: ConnectionSecretId) => {
    setClearedSecrets((current) => {
      if (!current.has(secret)) return current
      const next = new Set(current)
      next.delete(secret)
      return next
    })
  }

  /** Reflect keys already in the OS store, e.g. after syncing them to the backend on open. */
  const applyStoredCredentialStatus = (status: StoredCredentialStatus) => {
    // Startup hydration may finish after the user edits a key. It updates
    // stored-key indicators, but only a successful save clears those edits.
    setDraft((current) => (current ? withCredentialStatus(current, status, { merge: true }) : current))
  }

  /** Reconcile an immediate MCP credential change without discarding other edits. */
  const reconcileMcpCredentials = (fresh: AgentSettings) => {
    setDraft((current) => current ? {
      ...current,
      settings_version: fresh.settings_version,
      mcp: {
        ...current.mcp,
        servers: current.mcp.servers.map((server) => {
          const savedServer = fresh.mcp.servers.find((item) => item.server_id === server.server_id)
          if (!savedServer) return server
          const ordinary = (target: 'env' | 'headers') => Object.fromEntries(Object.entries(server[target])
            .filter(([key]) => !savedServer.credential_refs?.[target]?.[key]))
          return {
            ...server,
            credential_refs: savedServer.credential_refs,
            legacy_secret_fields: savedServer.legacy_secret_fields,
            env: ordinary('env'),
            headers: ordinary('headers'),
          }
        }),
      },
    } : current)
    setSaved((current) => current ? { ...current, settings_version: fresh.settings_version, mcp: fresh.mcp } : current)
  }

  /** Edited keys by ID, '' to remove one, leaving out services that are not being saved. */
  const secretEdits = (services: LocalService[]) => {
    const edits = new Map<ConnectionSecretId, string>()
    for (const secret of clearedSecrets) edits.set(secret, '')
    for (const secret of dirtySecrets) edits.set(secret, secrets[secret] ?? '')
    const kept = new Set<string>(services.map((service) => localProvider(service.id)))
    for (const secret of [...edits.keys()]) if (isLocalProvider(secret) && !kept.has(secret)) edits.delete(secret)
    return edits
  }

  const writeElectronSecrets = async (services: LocalService[]): Promise<StoredCredentialStatus | null> => {
    if (!window.electronAPI) return null
    for (const [secret, value] of secretEdits(services)) {
      if (value) await window.electronAPI.setCredential(secret, value)
      else await window.electronAPI.deleteCredential(secret)
    }
    const status = await window.electronAPI.applyStoredCredentials()
    // Also covers a service whose key could not be deleted when it was removed.
    const removed = (status.localServices ?? []).filter((id) => !services.some((service) => service.id === id))
    for (const id of removed) await window.electronAPI.deleteCredential(localProvider(id))
    return removed.length ? { ...status, localServices: status.localServices.filter((id) => !removed.includes(id)) } : status
  }

  /**
   * Save the draft, then any edited Electron keys. Saved settings become the
   * new baseline as soon as the backend accepts them, so a later key failure
   * leaves only the keys unsaved instead of a stale settings version.
   */
  const save = async (modelOptions: ModelOptionsCatalog): Promise<SaveOutcome> => {
    if (!draft) return 'failed'
    setSaving(true)
    setSaveError('')
    try {
      const browserSecretPayload = window.electronAPI ? {} : secretPayload(secretEdits(draft.llm.local_services))

      let savedSettings: AgentSettings
      try {
        savedSettings = normalizeDraft(await updateSettings({
          ...(draft.settings_version ? { expected_settings_version: draft.settings_version } : {}),
          llm: draft.llm,
          speech_to_text: draft.speech_to_text,
          mcp: draft.mcp,
          browser: draft.browser,
          memory: draft.memory,
          tools: draft.tools,
          permissions: draft.permissions,
          sandbox: draft.sandbox,
          identity: draft.identity,
          execution_detail: draft.execution_detail,
          telegram_allowed_user_ids: draft.telegram_allowed_user_ids.trim(),
          telegram_allowed_chat_ids: draft.telegram_allowed_chat_ids.trim(),
          ...browserSecretPayload,
        }), modelOptions)
      } catch (error) {
        setSaveError(`${FOOTER_COPY.saveFailed} ${errorText(error)}`)
        return 'failed'
      }
      setDraft(savedSettings)
      setSaved(savedSettings)
      if (!window.electronAPI) {
        setSecrets(EMPTY_SECRETS)
        setDirtySecrets(new Set())
        setClearedSecrets(new Set())
        return 'saved'
      }

      try {
        const credentialStatus = await writeElectronSecrets(savedSettings.llm.local_services)
        if (credentialStatus) {
          setDraft((current) => (current ? withCredentialStatus(current, credentialStatus, { merge: false }) : current))
        }
        setSecrets(EMPTY_SECRETS)
        setDirtySecrets(new Set())
        setClearedSecrets(new Set())
        return 'saved'
      } catch (error) {
        setSaveError(`${FOOTER_COPY.keysFailed} ${errorText(error)}`)
        return 'keys_failed'
      }
    } finally {
      setSaving(false)
    }
  }

  return {
    draft,
    savedLocalServices: saved?.llm.local_services ?? NO_SERVICES,
    isDirty,
    secrets,
    clearedSecrets,
    saving,
    saveError,
    load,
    updateDraft,
    setSecret,
    clearSecret,
    undoClearSecret,
    applyStoredCredentialStatus,
    reconcileMcpCredentials,
    reconcileInstalledSkills,
    save,
  }
}

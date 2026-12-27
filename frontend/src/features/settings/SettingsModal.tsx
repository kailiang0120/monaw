import { Suspense, lazy, useEffect, useMemo, useRef, useState } from 'react'
import { Icon, type IconName } from '../../components/ui/Icon'
import { Dropdown } from '../../components/Dropdown'
import { DialogShell, DiscardConfirmBar } from '../../components/ui/DialogShell'
import { PageHeader, SearchInput } from '../../components/ui/Panel'
import { useDiscardPrompt } from '../../hooks/useDiscardPrompt'
import { refreshModelCatalog, useModelCatalogState } from '../../hooks/useModelCatalog'
import {
  fetchBrowserDiagnostics,
  fetchMCPDiagnostics,
  installBrowserExtension,
  reconnectBrowser,
} from '../../lib/api/diagnostics'
import {
  fetchOpenAIAccountStatus,
  fetchSandboxStatus,
  fetchSettings,
  fetchWorkspaceInstructions,
  logoutOpenAIAccount,
  resetWorkspaceInstructions,
  startOpenAIAccountLogin,
  type OpenAIAccountStatus,
  updateWorkspaceInstructions,
} from '../../lib/api/settings'
import type {
  AgentSettings,
  BrowserExtensionInstallResult,
  BrowserUseDiagnostics,
  MCPServerDiagnostics,
  SandboxStatus,
} from '../../lib/api/types'
import { syncStoredApiKeysToBackend } from '../../lib/apiKeySync'
import { writeClipboardText } from '../../lib/clipboard'
import { AboutSettings } from './AboutSettings'
import {
  DEFAULT_CONNECTION_PORTAL,
  type ConnectionPortalId,
  type ConnectionSecretStatuses,
} from './connectionPortals/connectionPortalConfig'
import { ExecutionDetailSetting } from './ExecutionDetailSetting'
import { SandboxSettings } from './SandboxSettings'
import {
  PERMISSION_PROFILES,
  applyPermissionProfile,
  duplicateMcpServerNames,
  normalizeDraft,
  permissionProfileFromPermissions,
} from './settingsConfig'
import { FOOTER_COPY, PAGE_COPY, type SettingsPageId } from './settingsCopy'
import { StorageSettings } from './StorageSettings'
import { AppearanceSettingsTab } from './tabs/AppearanceSettingsTab'
import { BrowserSettingsTab } from './tabs/BrowserSettingsTab'
import { ConnectionsSettingsTab } from './tabs/ConnectionsSettingsTab'
import { IdentitySettingsTab } from './tabs/IdentitySettingsTab'
import { ModelSettingsTab } from './tabs/ModelSettingsTab'
import { PermissionsSettingsTab } from './tabs/PermissionsSettingsTab'
import { ToolsSkillsTab, type ToolsTab } from './tabs/ToolsSkillsTab'
import { useSettingsDraft } from './useSettingsDraft'
import { localServicesProblem } from './localServices'

interface Props {
  onClose: () => void
  /** Page to open on, e.g. from the first-run guide. */
  initialTab?: SettingsPageId
  diagnosticsRefreshKey?: number
  observabilityRefreshKey?: number
}

type SettingsTab = SettingsPageId

const TAB_ICONS: Record<SettingsTab, IconName> = {
  appearance: 'palette',
  about: 'info',
  identity: 'user',
  apiKeys: 'key',
  model: 'bot',
  tools: 'wrench',
  browser: 'globe',
  permissions: 'shield',
  sandbox: 'box',
  execution: 'pulse',
  observability: 'pulse',
  storage: 'database',
}

/**
 * Group pages by what the user is trying to configure.
 */
const NAV_GROUPS: Array<{ id: string; label: string; items: SettingsTab[] }> = [
  { id: 'general', label: 'General', items: ['appearance', 'identity', 'apiKeys', 'about'] },
  { id: 'intelligence', label: 'Intelligence', items: ['model'] },
  { id: 'capabilities', label: 'Capabilities', items: ['tools', 'browser'] },
  { id: 'safety', label: 'Safety', items: ['permissions', 'sandbox'] },
  { id: 'inspect', label: 'Inspect', items: ['execution', 'observability', 'storage'] },
]

const ALL_TABS: SettingsTab[] = NAV_GROUPS.flatMap((group) => group.items)

const ObservabilityPanel = lazy(() =>
  import('./ObservabilityPanel').then((module) => ({ default: module.ObservabilityPanel })),
)

export function SettingsModal({
  onClose,
  initialTab = 'model',
  diagnosticsRefreshKey = 0,
  observabilityRefreshKey = 0,
}: Props) {
  const {
    draft,
    isDirty,
    savedLocalServices,
    secrets: connectionSecretValues,
    clearedSecrets: connectionClearedSecrets,
    saving,
    saveError,
    load: loadDraft,
    updateDraft,
    setSecret: updateConnectionSecret,
    clearSecret: clearConnectionSecret,
    undoClearSecret: undoClearConnectionSecret,
    applyStoredCredentialStatus,
    reconcileMcpCredentials,
    reconcileInstalledSkills,
    save: saveDraft,
  } = useSettingsDraft()
  const { catalog: modelOptions, status: modelCatalogStatus } = useModelCatalogState()
  const [activeTab, setActiveTab] = useState<SettingsTab>(initialTab)
  const [toolsTab, setToolsTab] = useState<ToolsTab>('connectors')
  const [navQuery, setNavQuery] = useState('')
  const [openaiAccount, setOpenaiAccount] = useState<OpenAIAccountStatus | null>(null)
  const accountConnectedRef = useRef(false)
  const [openaiAccountBusy, setOpenaiAccountBusy] = useState(false)
  const [refreshingOpenAIUsage, setRefreshingOpenAIUsage] = useState(false)
  const [openaiAccountError, setOpenaiAccountError] = useState('')
  const [openaiAccountAuthUrl, setOpenaiAccountAuthUrl] = useState('')
  const [showKey, setShowKey] = useState(false)
  const [activeConnectionPortal, setActiveConnectionPortal] = useState<ConnectionPortalId>(DEFAULT_CONNECTION_PORTAL)
  const [browserDiagnostics, setBrowserDiagnostics] = useState<BrowserUseDiagnostics | null>(null)
  const [mcpDiagnostics, setMcpDiagnostics] = useState<Record<string, MCPServerDiagnostics>>({})
  const [sandboxStatus, setSandboxStatus] = useState<SandboxStatus | null>(null)
  const [customInstructions, setCustomInstructions] = useState('')
  const [customInstructionsPath, setCustomInstructionsPath] = useState('')
  const [customInstructionsSavedContent, setCustomInstructionsSavedContent] = useState('')
  const [savingCustomInstructions, setSavingCustomInstructions] = useState(false)
  const [resettingCustomInstructions, setResettingCustomInstructions] = useState(false)
  const [customInstructionsError, setCustomInstructionsError] = useState('')
  const [reconnectingBrowser, setReconnectingBrowser] = useState(false)
  const [installingExtension, setInstallingExtension] = useState(false)
  const [extensionInstall, setExtensionInstall] = useState<BrowserExtensionInstallResult | null>(null)
  const [extensionError, setExtensionError] = useState('')
  const [extensionFolderCopied, setExtensionFolderCopied] = useState(false)
  const [extensionCopyError, setExtensionCopyError] = useState('')
  const [saved, setSaved] = useState(false)
  const [loadError, setLoadError] = useState('')
  const [loadAttempt, setLoadAttempt] = useState(0)
  const [allowedDomainsText, setAllowedDomainsText] = useState('')
  const { confirming: confirmDiscard, ask: askDiscard, keepEditing, keepEditingRef } = useDiscardPrompt()

  const draftAllowedDomains = draft?.browser.allowed_domains
  useEffect(() => {
    if (!draftAllowedDomains) return
    setAllowedDomainsText((current) => {
      const parsed = current.split(',').map((item) => item.trim()).filter(Boolean)
      const same = parsed.length === draftAllowedDomains.length
        && parsed.every((item, index) => item === draftAllowedDomains[index])
      return same ? current : draftAllowedDomains.join(', ')
    })
  }, [draftAllowedDomains])

  const scrollRef = useRef<HTMLDivElement>(null)
  const saveDiagnosticsRef = useRef<AbortController | null>(null)
  const mountedRef = useRef(false)

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      saveDiagnosticsRef.current?.abort()
    }
  }, [])

  useEffect(() => {
    if (isDirty) setSaved(false)
  }, [isDirty])

  useEffect(() => {
    const controller = new AbortController()
    const refresh = async () => {
      try {
        const status = await fetchOpenAIAccountStatus(controller.signal)
        if (!controller.signal.aborted) {
          setOpenaiAccount(status)
          if (status.connected !== accountConnectedRef.current) {
            accountConnectedRef.current = status.connected
            void refreshModelCatalog(true)
          }
          if (status.connected && !status.login_pending) {
            setOpenaiAccountAuthUrl('')
          }
          if (openaiAccountAuthUrl && status.login_error && !status.login_pending) {
            setOpenaiAccountAuthUrl('')
            setOpenaiAccountError(status.login_error)
          }
        }
      } catch (error) {
        if (!controller.signal.aborted) setOpenaiAccountError(error instanceof Error ? error.message : 'Account status unavailable.')
      }
    }
    void refresh()
    if (openaiAccountAuthUrl) {
      const interval = window.setInterval(() => { void refresh() }, 2000)
      const timeout = window.setTimeout(() => {
        setOpenaiAccountAuthUrl('')
        setOpenaiAccountError('Sign-in timed out. Try again.')
      }, 10 * 60 * 1000)
      return () => { controller.abort(); window.clearInterval(interval); window.clearTimeout(timeout) }
    }
    return () => controller.abort()
  }, [openaiAccountAuthUrl])

  const signInOpenAIAccount = async () => {
    setOpenaiAccountBusy(true)
    setOpenaiAccountError('')
    try {
      const login = await startOpenAIAccountLogin()
      if (!/^https:\/\//i.test(login.auth_url)) throw new Error('Invalid sign-in URL returned.')
      setOpenaiAccountAuthUrl(login.auth_url)
      window.open(login.auth_url, '_blank', 'noopener,noreferrer')
    } catch (error) {
      setOpenaiAccountError(error instanceof Error ? error.message : 'Could not start sign-in.')
    } finally {
      setOpenaiAccountBusy(false)
    }
  }

  const signOutOpenAIAccount = async () => {
    setOpenaiAccountBusy(true)
    setOpenaiAccountError('')
    try {
      const status = await logoutOpenAIAccount()
      setOpenaiAccount(status)
      setOpenaiAccountAuthUrl('')
      if (status.login_error) setOpenaiAccountError(status.login_error)
    } catch (error) {
      setOpenaiAccountError(error instanceof Error ? error.message : 'Could not sign out.')
    } finally {
      setOpenaiAccountBusy(false)
    }
  }

  const refreshOpenAIUsage = async () => {
    setRefreshingOpenAIUsage(true)
    setOpenaiAccountError('')
    try {
      setOpenaiAccount(await fetchOpenAIAccountStatus())
    } catch (error) {
      setOpenaiAccountError(error instanceof Error ? error.message : 'Could not refresh usage limits.')
    } finally {
      setRefreshingOpenAIUsage(false)
    }
  }

  const storeMcpDiagnostics = (items: MCPServerDiagnostics[]) => {
    const next: Record<string, MCPServerDiagnostics> = {}
    items.forEach((item) => {
      next[item.name] = item
    })
    setMcpDiagnostics(next)
  }

  const loadMcpDiagnostics = async (signal?: AbortSignal) => {
    try {
      const diagnostics = await fetchMCPDiagnostics(signal)
      if (!signal?.aborted) storeMcpDiagnostics(diagnostics)
    } catch {
      if (signal?.aborted) return
      setMcpDiagnostics({})
    }
  }

  const loadBrowserDiagnostics = async (signal?: AbortSignal) => {
    try {
      const diagnostics = await fetchBrowserDiagnostics(signal)
      if (!signal?.aborted) setBrowserDiagnostics(diagnostics)
    } catch {
      if (signal?.aborted) return
      setBrowserDiagnostics(null)
    }
  }

  const loadSandboxStatus = async (signal?: AbortSignal) => {
    try {
      const status = await fetchSandboxStatus(signal)
      if (!signal?.aborted) setSandboxStatus(status)
    } catch {
      if (signal?.aborted) return
      setSandboxStatus(null)
    }
  }

  const loadWorkspaceInstructions = async (signal?: AbortSignal) => {
    try {
      const instructions = await fetchWorkspaceInstructions(signal)
      setCustomInstructions(instructions.content)
      setCustomInstructionsSavedContent(instructions.content)
      setCustomInstructionsPath(instructions.path)
      setCustomInstructionsError('')
    } catch (error) {
      if (signal?.aborted) return
      setCustomInstructions('')
      setCustomInstructionsSavedContent('')
      setCustomInstructionsPath('')
      setCustomInstructionsError(error instanceof Error ? error.message : 'Custom instructions could not be loaded.')
    }
  }

  useEffect(() => {
    let cancelled = false
    const controller = new AbortController()
    const signal = controller.signal

    const load = async () => {
      try {
        const settings = normalizeDraft(await fetchSettings(signal))
        if (!cancelled) {
          setLoadError('')
          loadDraft(settings)
        }
      } catch (error) {
        if (signal.aborted) return
        console.error('[settings] Failed to load settings', error)
        if (!cancelled) {
          setLoadError(error instanceof Error ? error.message : 'Settings could not be loaded.')
        }
        return
      }

      void Promise.all([
        loadMcpDiagnostics(signal),
        loadBrowserDiagnostics(signal),
        loadSandboxStatus(signal),
        loadWorkspaceInstructions(signal),
      ])

      if (window.electronAPI) {
        try {
          const credentialStatus = await syncStoredApiKeysToBackend()
          if (cancelled) return
          applyStoredCredentialStatus(credentialStatus)
        } catch {
          // Stored key sync should not prevent the settings UI from opening.
        }
      }
    }
    load()

    return () => {
      cancelled = true
      controller.abort()
    }
  }, [loadAttempt])

  useEffect(() => {
    if (!diagnosticsRefreshKey) return
    const controller = new AbortController()
    void Promise.all([
      loadMcpDiagnostics(controller.signal),
      loadBrowserDiagnostics(controller.signal),
      loadSandboxStatus(controller.signal),
    ])
    return () => controller.abort()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [diagnosticsRefreshKey])

  // Switching pages should start you at the top, not halfway down the last one.
  useEffect(() => {
    if (scrollRef.current) scrollRef.current.scrollTop = 0
  }, [activeTab])

  const handleReconnectBrowser = async () => {
    setReconnectingBrowser(true)
    try {
      setBrowserDiagnostics(await reconnectBrowser())
    } catch {
      await loadBrowserDiagnostics()
    } finally {
      setReconnectingBrowser(false)
    }
  }

  const handleInstallExtension = async () => {
    setInstallingExtension(true)
    setExtensionError('')
    setExtensionFolderCopied(false)
    setExtensionCopyError('')
    try {
      const result = await installBrowserExtension()
      setExtensionInstall(result)
      setBrowserDiagnostics(result.status)
    } catch (error) {
      setExtensionError(error instanceof Error ? error.message : 'Could not set up the Monaw extension')
    } finally {
      setInstallingExtension(false)
    }
  }

  const copyExtensionFolder = async () => {
    if (!extensionInstall) return
    setExtensionCopyError('')
    setExtensionFolderCopied(false)
    try {
      await writeClipboardText(extensionInstall.folder)
      setExtensionFolderCopied(true)
    } catch {
      setExtensionFolderCopied(false)
      setExtensionCopyError('Could not copy automatically. Select the folder and press Ctrl+C (⌘C on Mac).')
    }
  }

  const handleSaveCustomInstructions = async () => {
    setSavingCustomInstructions(true)
    setCustomInstructionsError('')
    try {
      const instructions = await updateWorkspaceInstructions(customInstructions)
      setCustomInstructions(instructions.content)
      setCustomInstructionsSavedContent(instructions.content)
      setCustomInstructionsPath(instructions.path)
    } catch (error) {
      setCustomInstructionsError(error instanceof Error ? error.message : 'Failed to save custom instructions.')
    } finally {
      setSavingCustomInstructions(false)
    }
  }

  const handleResetCustomInstructions = async () => {
    setResettingCustomInstructions(true)
    setCustomInstructionsError('')
    try {
      const instructions = await resetWorkspaceInstructions()
      setCustomInstructions(instructions.content)
      setCustomInstructionsSavedContent(instructions.content)
      setCustomInstructionsPath(instructions.path)
    } catch (error) {
      setCustomInstructionsError(error instanceof Error ? error.message : 'Failed to reset custom instructions.')
    } finally {
      setResettingCustomInstructions(false)
    }
  }

  const chooseScreenshotsFolder = async () => {
    if (!draft || !window.electronAPI?.selectDirectory) return
    const selected = await window.electronAPI.selectDirectory(draft.browser.screenshots_dir)
    if (!selected) return
    updateDraft((current) => ({
      ...current,
      browser: { ...current.browser, screenshots_dir: selected },
    }))
  }

  const handleSave = async () => {
    if (!draft || !isDirty || saving) return
    if (duplicateMcpServerNames(draft.mcp.servers).length > 0 || localServicesProblem(draft.llm.local_services)) return
    keepEditing()
    const outcome = await saveDraft(modelOptions)
    if (!mountedRef.current || outcome === 'failed') return
    setSaved(outcome === 'saved')
    void refreshModelCatalog(true)
    // Saving is complete. Diagnostics must not delay success or outlive the dialog.
    saveDiagnosticsRef.current?.abort()
    const controller = new AbortController()
    saveDiagnosticsRef.current = controller
    void Promise.all([
      loadMcpDiagnostics(controller.signal),
      loadBrowserDiagnostics(controller.signal),
      loadSandboxStatus(controller.signal),
    ])
  }

  const updatePermissionMode = (mode: AgentSettings['permissions']['mode']) => {
    updateDraft((current) => {
      const customProfile = current.permissions.mode === 'custom'
        ? permissionProfileFromPermissions(current.permissions)
        : current.permissions.custom_profile ?? permissionProfileFromPermissions(current.permissions)
      if (mode === 'custom') {
        return {
          ...current,
          permissions: {
            ...applyPermissionProfile(current.permissions, customProfile),
            mode: 'custom',
          },
        }
      }

      const profile = PERMISSION_PROFILES[mode]
      return {
        ...current,
        permissions: {
          ...current.permissions,
          mode,
          confirmations: { ...profile.confirmations },
          allow_delete: profile.allow_delete,
          dangerous_actions_require_confirm: profile.dangerous_actions_require_confirm,
          allow_screen_fallback: profile.allow_screen_fallback,
          custom_profile: customProfile,
        },
      }
    })
  }

  const refreshMcpCredentials = async () => {
    reconcileMcpCredentials(await fetchSettings())
    await loadMcpDiagnostics()
  }

  const customInstructionsDirty = customInstructions !== customInstructionsSavedContent

  const requestClose = () => {
    if (isDirty || customInstructionsDirty) {
      askDiscard()
      return
    }
    onClose()
  }

  // After setup, watch for the extension to connect once the user loads it in Chrome.
  const pollExtension = activeTab === 'browser'
    && Boolean(browserDiagnostics?.extension?.installed)
    && !browserDiagnostics?.extension?.connected
  useEffect(() => {
    if (!pollExtension) return
    const timer = window.setInterval(() => { void loadBrowserDiagnostics() }, 2000)
    return () => window.clearInterval(timer)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pollExtension])

  const visibleTabs = useMemo(() => {
    const query = navQuery.trim().toLowerCase()
    if (!query) return null
    return ALL_TABS.filter((tab) => {
      const copy = PAGE_COPY[tab]
      return `${copy.label} ${copy.blurb} ${copy.keywords}`.toLowerCase().includes(query)
    })
  }, [navQuery])

  if (!draft) {
    return (
      <DialogShell
        ariaLabel="Settings"
        onClose={onClose}
        remountKey={Boolean(draft)}
        className="settings-loading-surface"
      >
        <button
          type="button"
          onClick={onClose}
          className="st-btn st-btn-icon st-settings-close"
          aria-label="Close settings"
        >
          <Icon name="close" size={16} />
        </button>
        {loadError ? (
          <div role="alert" style={{ paddingRight: '2.5rem' }}>
            <p className="st-label ui-danger-text">Settings failed to load.</p>
            <p className="st-desc ui-mt-1">{loadError}</p>
            <div className="ui-mt-3 ui-flex ui-center ui-gap-2">
              <button
                type="button"
                onClick={() => {
                  setLoadError('')
                  setLoadAttempt((attempt) => attempt + 1)
                }}
                className="st-btn st-btn-secondary"
              >
                Retry
              </button>
              <button type="button" onClick={onClose} className="st-btn st-btn-ghost">
                Close
              </button>
            </div>
          </div>
        ) : (
          <p className="st-desc" style={{ paddingRight: '2.5rem' }} role="status">Loading settings…</p>
        )}
      </DialogShell>
    )
  }

  const browserSkill = draft.available_skills.find((skill) => skill.name === 'browser-use')
  const browserSkillEnabled = !!draft.tools.skills['browser-use'] && (browserSkill?.available ?? true)
  const duplicateMcpNames = duplicateMcpServerNames(draft.mcp.servers)
  const servicesProblem = localServicesProblem(draft.llm.local_services)
  const connectionSecretStatuses: ConnectionSecretStatuses = {
    openai: draft.api_keys.has_openai_key,
    google: draft.api_keys.has_google_key,
    tavily: draft.api_keys.has_tavily_key,
    keenable: Boolean(draft.api_keys.has_keenable_key),
    telegramBot: Boolean(draft.api_keys.has_telegram_bot_token),
  }

  const footerMessage: { icon: IconName; tone: 'danger' | 'ok' | 'warn' | 'neutral'; text: string } = duplicateMcpNames.length > 0
    ? { icon: 'error', tone: 'danger', text: FOOTER_COPY.duplicateMcp }
    : servicesProblem
    ? { icon: 'error', tone: 'danger', text: servicesProblem }
    : saveError
      ? { icon: 'error', tone: 'danger', text: saveError }
      : saved
        ? { icon: 'success', tone: 'ok', text: FOOTER_COPY.saved }
        : isDirty
          ? { icon: 'error', tone: 'warn', text: FOOTER_COPY.dirty }
          : customInstructionsDirty
            ? { icon: 'error', tone: 'warn', text: 'Unsaved custom instructions. Click Apply in Personalization to save.' }
            : { icon: 'success', tone: 'neutral', text: FOOTER_COPY.clean }

  return (
    <DialogShell
      ariaLabel="Settings"
      onClose={requestClose}
      onEscape={() => (confirmDiscard ? keepEditing() : requestClose())}
      remountKey={Boolean(draft)}
      className="settings-modal-surface"
    >
      <button
        type="button"
        onClick={requestClose}
        className="st-btn st-btn-icon st-settings-close"
        aria-label="Close settings"
      >
        <Icon name="close" size={16} />
      </button>

      {/* navigation */}
      <aside className="st-nav">
        <div className="ui-mb-3 ui-flex ui-center ui-gap-2 ui-px-1" style={{ height: 'var(--control)' }}>
          <h2 className="st-title">Settings</h2>
        </div>

        <SearchInput
          value={navQuery}
          onChange={setNavQuery}
          placeholder="Search settings"
          ariaLabel="Search settings"
          className="ui-mb-3"
        />

        <nav className="st-nav-scroll">
          {visibleTabs ? (
            visibleTabs.length === 0 ? (
              <p className="st-hint ui-px-1 ui-py-2">No settings match “{navQuery}”.</p>
            ) : (
              <div className="ui-stack-1">
                {visibleTabs.map((tab) => (
                  <NavItem
                    key={tab}
                    tab={tab}
                    active={activeTab === tab}
                    onSelect={() => setActiveTab(tab)}
                  />
                ))}
              </div>
            )
          ) : (
            NAV_GROUPS.map((group) => (
              <div key={group.id} className="ui-mb-3">
                <p className="st-group-label">{group.label}</p>
                <div className="ui-stack-1">
                  {group.items.map((tab) => (
                    <NavItem
                      key={tab}
                      tab={tab}
                      active={activeTab === tab}
                      onSelect={() => setActiveTab(tab)}
                    />
                  ))}
                </div>
              </div>
            ))
          )}
        </nav>
      </aside>

      <div className="st-settings-body">
        <header className="st-settings-mobile-head">
          <h2 className="st-title">Settings</h2>
        </header>

        <div className="st-settings-mobile-picker">
          <Dropdown<SettingsTab>
            ariaLabel="Settings section"
            value={activeTab}
            onChange={setActiveTab}
            options={ALL_TABS.map((tab) => ({ value: tab, label: PAGE_COPY[tab].label }))}
          />
        </div>

        <div ref={scrollRef} className="st-scroll st-page-container">
          <div className="st-settings-content">
            {activeTab === 'appearance' && <AppearanceSettingsTab />}
            {activeTab === 'about' && <AboutSettings />}
            {activeTab === 'model' && (
              <ModelSettingsTab
                draft={draft}
                modelOptions={modelOptions}
                modelCatalogLoading={modelCatalogStatus === 'loading'}
                onUpdateDraft={updateDraft}
              />
            )}
            {activeTab === 'apiKeys' && (
              <ConnectionsSettingsTab
                draft={draft}
                savedLocalServices={savedLocalServices}
                modelOptions={modelOptions}
                openaiAccount={openaiAccount}
                openaiAccountBusy={openaiAccountBusy}
                refreshingOpenAIUsage={refreshingOpenAIUsage}
                openaiAccountError={openaiAccountError}
                openaiAccountAuthUrl={openaiAccountAuthUrl}
                onSignInOpenAI={() => void signInOpenAIAccount()}
                onSignOutOpenAI={() => void signOutOpenAIAccount()}
                onRefreshOpenAIUsage={() => void refreshOpenAIUsage()}
                activeConnectionPortal={activeConnectionPortal}
                onPortalChange={setActiveConnectionPortal}
                connectionSecretValues={connectionSecretValues}
                connectionSecretStatuses={connectionSecretStatuses}
                connectionClearedSecrets={connectionClearedSecrets}
                showKey={showKey}
                onSecretChange={updateConnectionSecret}
                onClearSecret={clearConnectionSecret}
                onUndoClearSecret={undoClearConnectionSecret}
                onToggleSecrets={() => setShowKey((value) => !value)}
                onUpdateDraft={updateDraft}
              />
            )}
            {activeTab === 'identity' && (
              <IdentitySettingsTab
                draft={draft}
                customInstructions={customInstructions}
                customInstructionsDirty={customInstructionsDirty}
                customInstructionsPath={customInstructionsPath}
                savingCustomInstructions={savingCustomInstructions}
                resettingCustomInstructions={resettingCustomInstructions}
                customInstructionsError={customInstructionsError}
                onCustomInstructionsChange={setCustomInstructions}
                onSaveCustomInstructions={() => void handleSaveCustomInstructions()}
                onResetCustomInstructions={() => void handleResetCustomInstructions()}
                onUpdateDraft={updateDraft}
              />
            )}
            {activeTab === 'tools' && (
              <ToolsSkillsTab
                draft={draft}
                toolsTab={toolsTab}
                onToolsTabChange={setToolsTab}
                browserSkillEnabled={browserSkillEnabled}
                browserDiagnostics={browserDiagnostics}
                mcpDiagnostics={mcpDiagnostics}
                credentialsDisabled={isDirty || saving}
                onReconcileInstalledSkills={reconcileInstalledSkills}
                onMcpDiagnostic={(name, diagnostic) => setMcpDiagnostics((current) => ({ ...current, [name]: diagnostic }))}
                onRefreshMcpCredentials={refreshMcpCredentials}
                onUpdateDraft={updateDraft}
              />
            )}
            {activeTab === 'browser' && (
              <BrowserSettingsTab
                draft={draft}
                browserSkillEnabled={browserSkillEnabled}
                browserDiagnostics={browserDiagnostics}
                reconnectingBrowser={reconnectingBrowser}
                installingExtension={installingExtension}
                extensionInstall={extensionInstall}
                extensionError={extensionError}
                extensionFolderCopied={extensionFolderCopied}
                extensionCopyError={extensionCopyError}
                allowedDomainsText={allowedDomainsText}
                onReconnectBrowser={() => void handleReconnectBrowser()}
                onInstallExtension={() => void handleInstallExtension()}
                onCopyExtensionFolder={() => void copyExtensionFolder()}
                onAllowedDomainsChange={setAllowedDomainsText}
                onChooseScreenshotsFolder={window.electronAPI?.selectDirectory ? () => void chooseScreenshotsFolder() : undefined}
                onUpdateDraft={updateDraft}
              />
            )}
            {activeTab === 'storage' && (
              <>
                <PageHeader title={PAGE_COPY.storage.label} />
                <StorageSettings />
              </>
            )}
            {activeTab === 'observability' && (
              <>
                <PageHeader title={PAGE_COPY.observability.label} />
                <Suspense fallback={null}>
                  <ObservabilityPanel refreshKey={observabilityRefreshKey} />
                </Suspense>
              </>
            )}
            {activeTab === 'execution' && (
              <>
                <PageHeader title={PAGE_COPY.execution.label} />
                <ExecutionDetailSetting
                  value={draft.execution_detail}
                  onChange={(execution_detail) => updateDraft((current) => ({ ...current, execution_detail }))}
                />
              </>
            )}
            {activeTab === 'permissions' && (
              <PermissionsSettingsTab
                draft={draft}
                onSelectMode={updatePermissionMode}
              />
            )}
            {activeTab === 'sandbox' && (
              <SandboxSettings
                sandbox={draft.sandbox}
                status={sandboxStatus}
                onChange={(updater) => updateDraft((current) => ({ ...current, sandbox: updater(current.sandbox) }))}
                onStatus={setSandboxStatus}
              />
            )}
          </div>
        </div>

        <footer className="st-settings-footer">
          {confirmDiscard ? (
            <DiscardConfirmBar
              message="Close settings and lose your unsaved changes?"
              keepEditingRef={keepEditingRef}
              onKeepEditing={keepEditing}
              onDiscard={onClose}
            />
          ) : (
            <>
              <p className="st-desc ui-flex ui-center ui-gap-2" role={saveError ? 'alert' : undefined}>
                <Icon
                  name={footerMessage.icon}
                  size={15}
                  className={
                    footerMessage.tone === 'ok'
                      ? 'ui-shrink-0 ui-ok-text'
                      : footerMessage.tone === 'warn'
                        ? 'ui-shrink-0 ui-warn-text'
                        : footerMessage.tone === 'danger'
                          ? 'ui-shrink-0 ui-danger-text'
                          : 'ui-shrink-0 ui-ink-2'
                  }
                />
                <span>{footerMessage.text}</span>
              </p>
              <div className="ui-flex ui-center ui-gap-2">
                <button type="button" onClick={requestClose} className="st-btn st-btn-ghost">
                  Cancel
                </button>
                <button
                  type="button"
                  onClick={handleSave}
                  disabled={!isDirty || saving || duplicateMcpNames.length > 0 || Boolean(servicesProblem)}
                  className="st-btn st-btn-primary"
                >
                  <Icon name="save" size={14} />
                  {saving ? 'Saving…' : saved && !isDirty ? 'Saved' : 'Save changes'}
                </button>
              </div>
            </>
          )}
        </footer>
      </div>
    </DialogShell>
  )
}

function NavItem({
  tab,
  active,
  onSelect,
}: {
  tab: SettingsTab
  active: boolean
  onSelect: () => void
}) {
  return (
    <button
      type="button"
      onClick={onSelect}
      aria-current={active ? 'page' : undefined}
      className="st-nav-item"
    >
      <Icon name={TAB_ICONS[tab]} size={16} className="st-nav-icon" />
      <span className="ui-truncate">{PAGE_COPY[tab].label}</span>
    </button>
  )
}

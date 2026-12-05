import { Suspense, lazy, useEffect, useMemo, useRef, useState } from 'react'
import {
  Activity,
  AlertCircle,
  Bot,
  CheckCircle2,
  Container,
  Globe2,
  HardDrive,
  Info,
  KeyRound,
  Save,
  Shield,
  UserRound,
  Wrench,
  X,
  type LucideIcon,
} from 'lucide-react'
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
import { BrowserSettingsTab } from './tabs/BrowserSettingsTab'
import { ConnectionsSettingsTab } from './tabs/ConnectionsSettingsTab'
import { IdentitySettingsTab } from './tabs/IdentitySettingsTab'
import { ModelSettingsTab } from './tabs/ModelSettingsTab'
import { PermissionsSettingsTab } from './tabs/PermissionsSettingsTab'
import { ToolsSkillsTab, type ToolsTab } from './tabs/ToolsSkillsTab'
import { useSettingsDraft } from './useSettingsDraft'

interface Props {
  onClose: () => void
  /** Page to open on, e.g. from the first-run guide. */
  initialTab?: SettingsPageId
  diagnosticsRefreshKey?: number
  observabilityRefreshKey?: number
}

type SettingsTab = SettingsPageId

const TAB_ICONS: Record<SettingsTab, LucideIcon> = {
  about: Info,
  identity: UserRound,
  apiKeys: KeyRound,
  model: Bot,
  tools: Wrench,
  browser: Globe2,
  permissions: Shield,
  sandbox: Container,
  execution: Activity,
  observability: Activity,
  storage: HardDrive,
}

/**
 * Group pages by what the user is trying to configure.
 */
const NAV_GROUPS: Array<{ id: string; label: string; items: SettingsTab[] }> = [
  { id: 'general', label: 'General', items: ['identity', 'apiKeys', 'about'] },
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
    if (duplicateMcpServerNames(draft.mcp.servers).length > 0) return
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
        className="relative w-full max-w-md px-5 py-4"
      >
        <button
          type="button"
          onClick={onClose}
          className="st-btn st-btn-ghost st-btn-icon st-settings-close"
          aria-label="Close settings"
        >
          <X size={15} aria-hidden="true" />
        </button>
        {loadError ? (
          <div role="alert" className="pr-8">
            <p className="st-label" style={{ color: 'var(--st-danger)' }}>Settings failed to load.</p>
            <p className="st-desc mt-1">{loadError}</p>
            <div className="mt-3 flex items-center gap-2">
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
          <p className="st-desc pr-8" role="status">Loading settings…</p>
        )}
      </DialogShell>
    )
  }

  const browserSkill = draft.available_skills.find((skill) => skill.name === 'browser-use')
  const browserSkillEnabled = !!draft.tools.skills['browser-use'] && (browserSkill?.available ?? true)
  const duplicateMcpNames = duplicateMcpServerNames(draft.mcp.servers)
  const connectionSecretStatuses: ConnectionSecretStatuses = {
    openai: draft.api_keys.has_openai_key,
    google: draft.api_keys.has_google_key,
    tavily: draft.api_keys.has_tavily_key,
    keenable: Boolean(draft.api_keys.has_keenable_key),
    telegramBot: Boolean(draft.api_keys.has_telegram_bot_token),
  }

  const footerMessage = duplicateMcpNames.length > 0
    ? { icon: AlertCircle, tone: 'danger' as const, text: FOOTER_COPY.duplicateMcp }
    : saveError
      ? { icon: AlertCircle, tone: 'danger' as const, text: saveError }
      : saved
        ? { icon: CheckCircle2, tone: 'ok' as const, text: FOOTER_COPY.saved }
        : isDirty
          ? { icon: AlertCircle, tone: 'warn' as const, text: FOOTER_COPY.dirty }
          : customInstructionsDirty
            ? { icon: AlertCircle, tone: 'warn' as const, text: 'Unsaved custom instructions. Click Apply in Personalization to save.' }
            : { icon: CheckCircle2, tone: 'neutral' as const, text: FOOTER_COPY.clean }

  return (
    <DialogShell
      ariaLabel="Settings"
      onClose={requestClose}
      onEscape={() => (confirmDiscard ? keepEditing() : requestClose())}
      remountKey={Boolean(draft)}
      className="relative flex h-[min(86vh,820px)] w-full max-w-[960px] overflow-hidden"
    >
      <button
        type="button"
        onClick={requestClose}
        className="st-btn st-btn-ghost st-btn-icon st-settings-close"
        aria-label="Close settings"
      >
        <X size={15} />
      </button>

      {/* ------------------------------------------------------ navigation */}
      <aside className="st-nav hidden h-full w-52 shrink-0 flex-col p-3 md:flex">
        <div className="mb-3 flex h-7 items-center gap-2 px-1">
          <h2 className="st-title">Settings</h2>
        </div>

        <SearchInput
          value={navQuery}
          onChange={setNavQuery}
          placeholder="Search settings"
          ariaLabel="Search settings"
          className="mb-3"
        />

        <nav className="st-scroll-hidden min-h-0 flex-1 overflow-y-auto">
          {visibleTabs ? (
            visibleTabs.length === 0 ? (
              <p className="st-hint px-1 py-2">No settings match “{navQuery}”.</p>
            ) : (
              <div className="space-y-0.5">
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
              <div key={group.id} className="mb-3">
                <p className="st-group-label mb-1.5 px-1">{group.label}</p>
                <div className="space-y-0.5">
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

      <div className="flex min-w-0 flex-1 flex-col">
        {/* ------------------------------------------------ compact header */}
        <header className="st-divider-b flex items-center gap-3 py-3 pl-5 pr-14 md:hidden">
          <h2 className="st-title">Settings</h2>
        </header>

        <div className="st-divider-b px-4 py-3 md:hidden">
          <Dropdown<SettingsTab>
            ariaLabel="Settings section"
            value={activeTab}
            onChange={setActiveTab}
            options={ALL_TABS.map((tab) => ({ value: tab, label: PAGE_COPY[tab].label }))}
          />
        </div>

        {/* ---------------------------------------------------- page body */}
        <div ref={scrollRef} className="st-scroll st-page-container min-h-0 flex-1 overflow-y-auto px-5 py-4">
          <div className="mx-auto w-full max-w-[46rem]">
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

        {/* --------------------------------------------------------- footer */}
        <footer className="st-divider-t flex items-center justify-between gap-3 px-5 py-3.5">
          {confirmDiscard ? (
            <DiscardConfirmBar
              message="Close settings and lose your unsaved changes?"
              keepEditingRef={keepEditingRef}
              onKeepEditing={keepEditing}
              onDiscard={onClose}
            />
          ) : (
            <>
              <p className="st-desc flex items-center gap-1.5" role={saveError ? 'alert' : undefined}>
                <footerMessage.icon
                  size={14}
                  className="shrink-0"
                  style={{
                    color: footerMessage.tone === 'ok'
                      ? 'var(--st-ok)'
                      : footerMessage.tone === 'warn'
                        ? 'var(--st-warn)'
                        : footerMessage.tone === 'danger'
                          ? 'var(--st-danger)'
                          : 'var(--st-text-faint)',
                  }}
                />
                {footerMessage.text}
              </p>
              <div className="flex items-center gap-2">
                <button type="button" onClick={requestClose} className="st-btn st-btn-ghost">
                  Cancel
                </button>
                <button
                  type="button"
                  onClick={handleSave}
                  disabled={!isDirty || saving || duplicateMcpNames.length > 0}
                  className="st-btn st-btn-primary"
                >
                  <Save size={13} />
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

/* ------------------------------------------------------------ small parts --- */

function NavItem({
  tab,
  active,
  onSelect,
}: {
  tab: SettingsTab
  active: boolean
  onSelect: () => void
}) {
  const Icon = TAB_ICONS[tab]
  return (
    <button
      type="button"
      onClick={onSelect}
      aria-current={active ? 'page' : undefined}
      className="st-nav-item"
    >
      <Icon size={14} className="st-nav-icon" />
      <span className="truncate">{PAGE_COPY[tab].label}</span>
    </button>
  )
}

import { Suspense, lazy, useState, useEffect, useCallback, useRef } from 'react'
import { AppBar } from './components/AppBar'
import { StartupScreen } from './components/StartupScreen'
import { Sidebar } from './components/Sidebar'
import { ChatWindow } from './components/ChatWindow'
import { StarterPrompts } from './components/ChatWelcome'
import { InputBar } from './components/InputBar'
import { ApprovalToast } from './components/ApprovalToast'
import { AccessGrantCard } from './components/AccessGrantCard'
import { RecoveryPanel } from './components/RecoveryPanel'
import { ChangesReview } from './components/ChangesReview'
import { Icon } from './components/ui/Icon'
import {
  applyTheme,
  readThemePreference,
  resolveTheme,
  subscribeThemeSync,
  type ResolvedTheme,
  type ThemePreference,
} from './lib/theme'
import type { Version } from './lib/api/reports'
import { ReportsDialog } from './features/playbooks/ReportsDialog'
import { PlaybooksDialog } from './features/playbooks/PlaybooksDialog'
import { ExecutionDetails, type RunAction } from './components/ExecutionTimeline'
import { CompletedRunContext } from './components/CompilePlaybookAction'
import { BrowserControls } from './components/PhantomLiveView'
import { useChat } from './hooks/useChat'
import { useRunController } from './hooks/useRunController'
import { useItemActions } from './hooks/useItemActions'
import { deleteConversation, fetchConversations, renameConversation, validateConversationWorkspace } from './lib/api/conversations'
import {
  deleteScheduledTask,
  fetchScheduledTasks,
  runScheduledTaskNow,
  updateScheduledTask,
} from './lib/api/scheduledTasks'
import { fetchSettings, updateSettings } from './lib/api/settings'
import { CloseWindowDialog } from './components/CloseWindowDialog'
import { selectModel } from './lib/modelSelection'
import { useModelCatalogState, refreshModelCatalog } from './hooks/useModelCatalog'
import type { SettingsPageId } from './features/settings/settingsCopy'
import { FirstRunGuide } from './features/onboarding/FirstRunGuide'
import { useSetupReadiness } from './features/onboarding/useSetupReadiness'
import { shouldShowGuide } from './features/onboarding/readiness'
import { syncStoredApiKeysToBackendWithRetry } from './lib/apiKeySync'
import { fetchPendingAccessGrants } from './lib/api/accessGrants'
import { undoFileMutation } from './lib/api/fileMutations'
import type { FileMutationUndoResult, UndoCapability } from './lib/api/fileMutations'
import type { OperationResolution, RunOperation } from './lib/api/runs'
import { composerRunControl } from './lib/runControl'
import { subscribeServerEvents, type ServerEvent } from './lib/api/serverEvents'
import { DEFAULT_AGENT_NAME, resolveAgentName } from './lib/identity'
import type { AgentSettings, Conversation, ScheduledTask, UploadedAttachment } from './lib/api/types'

type ApprovalMode = AgentSettings['permissions']['mode']
type ModelSelection = Pick<AgentSettings['llm'], 'provider' | 'model_name' | 'reasoning_effort'>

const STARTUP_REFRESH_RETRIES = 80
const STARTUP_REFRESH_DELAY_MS = 250
const RECOVERY_POLL_MS = 60_000

const GUIDE_DISMISSED_KEY = 'monaw.firstRunGuideDismissed'

function readGuideDismissed(): boolean {
  try {
    return window.localStorage.getItem(GUIDE_DISMISSED_KEY) === '1'
  } catch {
    return false
  }
}

const SettingsModal = lazy(() =>
  import('./features/settings/SettingsModal').then((module) => ({ default: module.SettingsModal })),
)
const ScheduledTaskDialog = lazy(() =>
  import('./components/scheduling/ScheduledTaskDialog').then((module) => ({
    default: module.ScheduledTaskDialog,
  })),
)

function initialThemePreference(): ThemePreference {
  if (typeof window === 'undefined') return 'dark'
  return readThemePreference()
}

function sameConversations(a: Conversation[], b: Conversation[]): boolean {
  return a.length === b.length && a.every((item, index) => {
    const other = b[index]
    return other !== undefined
      && item.id === other.id
      && item.title === other.title
      && item.created_at === other.created_at
      && item.updated_at === other.updated_at
      && item.workspace_dir === other.workspace_dir
      && Boolean(item.workspace_is_default) === Boolean(other.workspace_is_default)
      && Boolean(item.running) === Boolean(other.running)
  })
}

function sameScheduledTasks(a: ScheduledTask[], b: ScheduledTask[]): boolean {
  if (a.length !== b.length) return false
  return a.every((item, index) => {
    const other = b[index]
    return other !== undefined
      && item.id === other.id
      && item.updatedAt === other.updatedAt
      && item.nextRunAt === other.nextRunAt
      && item.lastRunAt === other.lastRunAt
      && item.lastRunStatus === other.lastRunStatus
      && item.running === other.running
      && item.queued === other.queued
  })
}

export default function App() {
  const [conversations, setConversations] = useState<Conversation[]>([])
  const [activeConvId, setActiveConvId] = useState<string | null>(null)
  const [draftWorkspaceDir, setDraftWorkspaceDir] = useState('')
  const [savingWorkspace, setSavingWorkspace] = useState(false)
  const workspaceGenerationRef = useRef(0)
  const [showSettings, setShowSettings] = useState(false)
  const [showPlaybooks, setShowPlaybooks] = useState(false)
  const [showReports, setShowReports] = useState(false)
  const [scheduledReport, setScheduledReport] = useState<Version>()
  const [settingsPage, setSettingsPage] = useState<SettingsPageId | undefined>(undefined)
  const [conversationsLoaded, setConversationsLoaded] = useState(false)
  const [scheduledTasksLoaded, setScheduledTasksLoaded] = useState(false)
  const [settingsLoaded, setSettingsLoaded] = useState(false)
  const [startupDismissed, setStartupDismissed] = useState(false)
  const [startupAttempt, setStartupAttempt] = useState(0)
  const [guideDismissed, setGuideDismissed] = useState(readGuideDismissed)
  const [guideRefreshKey, setGuideRefreshKey] = useState(0)
  const [isSidebarCollapsed, setIsSidebarCollapsed] = useState(false)
  const [isBackendReady, setIsBackendReady] = useState(() => typeof window === 'undefined' || !window.electronAPI?.isElectron)
  const [themePreference, setThemePreference] = useState<ThemePreference>(() => initialThemePreference())
  const [resolvedTheme, setResolvedTheme] = useState<ResolvedTheme>(() => resolveTheme(initialThemePreference()))
  const theme = resolvedTheme
  const [approvalMode, setApprovalMode] = useState<ApprovalMode>('default')
  const [executionDetail, setExecutionDetail] = useState<AgentSettings['execution_detail']>('simple')
  const [draftFill, setDraftFill] = useState<{ text: string; key: number } | null>(null)
  const [modelSelection, setModelSelection] = useState<ModelSelection>({
    provider: 'openai', model_name: 'gpt-luna-latest', reasoning_effort: 'medium',
  })
  const { catalog: modelOptions, status: modelCatalogStatus } = useModelCatalogState()
  const [savingModelSelection, setSavingModelSelection] = useState(false)
  const [modelSelectionError, setModelSelectionError] = useState('')
  const [composerFocusRequestKey, setComposerFocusRequestKey] = useState(0)
  const [agentName, setAgentName] = useState(DEFAULT_AGENT_NAME)
  const [savingApprovalMode, setSavingApprovalMode] = useState(false)
  const [scheduledTasks, setScheduledTasks] = useState<ScheduledTask[]>([])
  const [showScheduledTaskDialog, setShowScheduledTaskDialog] = useState(false)
  const [editingScheduledTaskId, setEditingScheduledTaskId] = useState<string | null>(null)
  const [eventChannelConnected, setEventChannelConnected] = useState(false)
  const [approvalRefreshKey, setApprovalRefreshKey] = useState(0)
  const [usageRefreshKey, setUsageRefreshKey] = useState(0)
  const [observabilityRefreshKey, setObservabilityRefreshKey] = useState(0)
  const [diagnosticsRefreshKey, setDiagnosticsRefreshKey] = useState(0)
  const activeConvIdRef = useRef<string | null>(activeConvId)
  const mutationGeneration = useRef(0)
  const { feedback: actionFeedback, perform } = useItemActions(() => { mutationGeneration.current += 1 })

  const {
    messages,
    isStreaming,
    isLoadingHistory,
    isLoadingOlderHistory,
    hasMoreHistory,
    pendingAccessGrant,
    setPendingAccessGrant,
    loadOlderMessages,
    sendMessage,
    followRun,
    steerMessage,
    steeringConversationId,
    queued,
    queuePaused,
    queueMessage,
    removeQueued,
    refreshMessages,
    stopStreaming,
    clearMessages,
  } = useChat(activeConvId)
  const runConversationId = activeConvId ?? steeringConversationId
  const runController = useRunController(runConversationId)
  const resumedRunMessageRefresh = useRef<string | null>(null)
  const streamingRunId = isStreaming
    ? [...messages].reverse().find((message) => message.role === 'assistant' && message.streaming)?.runId ?? null
    : null

  const streamingStateRef = useRef(isStreaming)
  useEffect(() => {
    const wasStreaming = streamingStateRef.current
    streamingStateRef.current = isStreaming
    if (isStreaming && !wasStreaming && runConversationId) {
      // A new Run can start inside an existing conversation, so its arrival
      // must select the newest server snapshot without waiting for navigation.
      void runController.refreshLatest()
    }
  }, [runConversationId, isStreaming, runController.refreshLatest])

  useEffect(() => {
    const run = runController.snapshot
    if (
      isStreaming
      || !run
      || run.conversation_id !== activeConvId
      || resumedRunMessageRefresh.current !== run.run_id
      || !['completed', 'failed', 'cancelled'].includes(run.status)
    ) return
    resumedRunMessageRefresh.current = null
    refreshMessages()
  }, [
    activeConvId,
    isStreaming,
    refreshMessages,
    runController.snapshot?.conversation_id,
    runController.snapshot?.run_id,
    runController.snapshot?.status,
  ])

  const handleRunAction = async (action: RunAction) => {
    if (action === 'pause') await runController.pause()
    else if (action === 'resume') {
      const runId = runController.snapshot?.run_id
      resumedRunMessageRefresh.current = runId ?? null
      try {
        await runController.resume()
      } catch (error) {
        if (resumedRunMessageRefresh.current === runId) resumedRunMessageRefresh.current = null
        throw error
      }
      // Show the continued work live, as for any running turn; otherwise the
      // chat stays on "Paused" until the Run ends or asks for approval.
      if (runId) {
        const following = await followRun(runId).catch(() => false)
        if (!following) refreshMessages()
      }
    } else {
      await runController.stop()
    }
  }

  const handleOperationResolution = async (operationId: string, resolution: OperationResolution) => {
    if (resolution === 'verify') await runController.verifyOperation(operationId)
    else await runController.skipOperation(operationId)
  }

  const handleUndoOperation = async (
    operation: RunOperation,
    capability: UndoCapability,
    confirmationId: string,
  ): Promise<FileMutationUndoResult> => {
    const currentRun = runController.snapshot
    if (!currentRun || currentRun.run_id !== operation.run_id) {
      throw new Error('The execution changed before Undo. Refresh the latest status and try again.')
    }
    return undoFileMutation(operation.operation_id, {
      run_id: operation.run_id,
      conversation_id: currentRun.conversation_id,
      expected_revision: capability.revision,
      confirmation_id: confirmationId,
    })
  }

  useEffect(() => {
    activeConvIdRef.current = activeConvId
  }, [activeConvId])

  const loadConversations = useCallback(async () => {
    const generation = mutationGeneration.current
    try {
      const convs = await fetchConversations()
      if (generation !== mutationGeneration.current) return true
      const sorted = [...convs].sort((a, b) => (b.updated_at ?? b.created_at).localeCompare(a.updated_at ?? a.created_at))
      setIsBackendReady(true)
      setConversationsLoaded(true)
      setConversations((current) => {
        const active = current.find((chat) => chat.id === activeConvIdRef.current)
        const next = active && !sorted.some((chat) => chat.id === active.id) ? [...sorted, active] : sorted
        return sameConversations(current, next) ? current : next
      })
      return true
    } catch {
      // Backend may not be ready yet
      return false
    }
  }, [])

  const loadScheduledTasks = useCallback(async () => {
    const generation = mutationGeneration.current
    try {
      const tasks = await fetchScheduledTasks()
      if (generation !== mutationGeneration.current) return true
      setIsBackendReady(true)
      setScheduledTasksLoaded(true)
      setScheduledTasks((current) => (sameScheduledTasks(current, tasks) ? current : tasks))
      return true
    } catch {
      // Backend may not be ready yet.
      return false
    }
  }, [])

  const loadVisibleSettings = useCallback(async () => {
    try {
      const settings = await fetchSettings()
      // A catalog request may have failed before the backend finished starting.
      void refreshModelCatalog(true)
      setIsBackendReady(true)
      setApprovalMode(settings.permissions.mode)
      setExecutionDetail(settings.execution_detail ?? 'simple')
      setModelSelection({
        provider: settings.llm.provider,
        model_name: settings.llm.model_name,
        reasoning_effort: settings.llm.reasoning_effort,
      })
      setAgentName(resolveAgentName(settings.identity?.agent_name))
      setSettingsLoaded(true)
      return true
    } catch {
      return false
    }
  }, [])

  const refreshVisibleSettings = async () => {
    await loadVisibleSettings()
  }

  const loadPendingAccessGrant = useCallback(async () => {
    try {
      const pending = await fetchPendingAccessGrants(activeConvIdRef.current ?? undefined, 1)
      const ticket = pending[0]
      setPendingAccessGrant(ticket ? {
        ticket_id: ticket.id,
        target_type: ticket.target_type,
        target_identifier: ticket.target_identifier,
        display_name: ticket.display_name,
        action_context: ticket.action_context,
        requested_access: ticket.requested_access,
      } : null)
    } catch {
      // Event-driven refresh should never interrupt the chat UI.
    }
  }, [setPendingAccessGrant])

  useEffect(() => {
    let cancelled = false
    const retryTimers = new Set<number>()

    void syncStoredApiKeysToBackendWithRetry().then(() => {
      if (!cancelled) void loadVisibleSettings()
    })

    // Retry each resource independently so settings cannot hold up chat history.
    const refreshStartupData = async (load: () => Promise<boolean>, attempts = 0) => {
      const loaded = await load()
      if (cancelled || loaded || attempts >= STARTUP_REFRESH_RETRIES) return
      const timer = window.setTimeout(() => {
        retryTimers.delete(timer)
        void refreshStartupData(load, attempts + 1)
      }, STARTUP_REFRESH_DELAY_MS)
      retryTimers.add(timer)
    }

    void refreshStartupData(loadConversations)
    void refreshStartupData(loadScheduledTasks)
    void refreshStartupData(loadVisibleSettings)
    return () => {
      cancelled = true
      retryTimers.forEach((timer) => window.clearTimeout(timer))
    }
  }, [loadConversations, loadScheduledTasks, loadVisibleSettings, startupAttempt])

  useEffect(() => {
    const handleServerEvent = (event: ServerEvent) => {
      const eventConversationId = typeof event.data.conversation_id === 'string'
        ? event.data.conversation_id
        : ''
      const affectsActiveConversation = !eventConversationId || eventConversationId === activeConvIdRef.current

      if (event.event === 'backend.ready') {
        setIsBackendReady(true)
        void loadConversations()
        void loadScheduledTasks()
        void loadVisibleSettings()
        return
      }
      if (event.event === 'conversation.changed') {
        void loadConversations()
        if (affectsActiveConversation) {
          refreshMessages(typeof event.data.run_id === 'string' ? event.data.run_id : undefined)
          setUsageRefreshKey((value) => value + 1)
        }
        return
      }
      if (event.event === 'scheduled_tasks.changed') {
        void loadScheduledTasks()
        return
      }
      if (event.event === 'approval_ticket.created' || event.event === 'approval_ticket.changed') {
        setApprovalRefreshKey((value) => value + 1)
        return
      }
      if (event.event === 'access_grant.created' || event.event === 'access_grant.changed') {
        // Reload rather than clear so a second waiting grant takes the card's place.
        if (affectsActiveConversation) void loadPendingAccessGrant()
        return
      }
      // A turn learned what a local model can do now.
      if (event.event === 'model_catalog.changed') window.dispatchEvent(new Event('monaw:model-catalog-changed'))
      if (event.event === 'usage.changed') {
        if (affectsActiveConversation) setUsageRefreshKey((value) => value + 1)
        return
      }
      if (event.event === 'observability.changed') {
        setObservabilityRefreshKey((value) => value + 1)
        return
      }
      if (event.event === 'settings.changed') {
        void loadVisibleSettings()
        setDiagnosticsRefreshKey((value) => value + 1)
        return
      }
      if (event.event === 'mcp.changed') {
        setDiagnosticsRefreshKey((value) => value + 1)
      }
    }

    return subscribeServerEvents({
      onEvent: handleServerEvent,
      onStatus: setEventChannelConnected,
    })
  }, [
    loadConversations,
    loadPendingAccessGrant,
    loadScheduledTasks,
    loadVisibleSettings,
    refreshMessages,
  ])

  useEffect(() => {
    if (eventChannelConnected) return
    const refreshWhenVisible = () => {
      if (document.visibilityState !== 'visible') return
      void loadConversations()
      void loadScheduledTasks()
      void loadVisibleSettings()
      setApprovalRefreshKey((value) => value + 1)
      setUsageRefreshKey((value) => value + 1)
    }
    refreshWhenVisible()
    const interval = window.setInterval(refreshWhenVisible, RECOVERY_POLL_MS)
    document.addEventListener('visibilitychange', refreshWhenVisible)
    return () => {
      window.clearInterval(interval)
      document.removeEventListener('visibilitychange', refreshWhenVisible)
    }
  }, [eventChannelConnected, loadConversations, loadScheduledTasks, loadVisibleSettings])

  useEffect(() => {
    setResolvedTheme(applyTheme(themePreference, { persist: true }))
  }, [themePreference])

  useEffect(() => subscribeThemeSync({
    onTheme: (pref, resolved) => {
      setThemePreference(pref)
      setResolvedTheme(resolved)
    },
  }), [])

  const handleApprovalModeChange = async (mode: ApprovalMode) => {
    if (mode === approvalMode || savingApprovalMode) return
    const previous = approvalMode
    setApprovalMode(mode)
    setSavingApprovalMode(true)
    try {
      const settings = await updateSettings({ controller_permission_mode: mode })
      setApprovalMode(settings.permissions.mode)
    } catch {
      setApprovalMode(previous)
    } finally {
      setSavingApprovalMode(false)
    }
  }

  const handleModelSelectionChange = async (next: ModelSelection) => {
    if (savingModelSelection) return
    const previous = modelSelection
    const normalized = selectModel(next, next.provider, next.model_name, modelOptions)
    setModelSelection(normalized)
    setModelSelectionError('')
    setSavingModelSelection(true)
    try {
      const settings = await updateSettings({
        model_provider: normalized.provider,
        model_name: normalized.model_name,
        reasoning_effort: normalized.reasoning_effort,
      })
      setModelSelection({
        provider: settings.llm.provider,
        model_name: settings.llm.model_name,
        reasoning_effort: settings.llm.reasoning_effort,
      })
    } catch (error) {
      setModelSelection(previous)
      setModelSelectionError(error instanceof Error ? error.message : 'Could not change model')
    } finally {
      setSavingModelSelection(false)
    }
  }

  const openSettings = (page?: SettingsPageId) => {
    setSettingsPage(page)
    setShowSettings(true)
  }

  const inEmptyNewChat = !activeConvId && messages.length === 0
  const readiness = useSetupReadiness({
    enabled: isBackendReady && inEmptyNewChat,
    workspaceDir: draftWorkspaceDir,
    refreshKey: guideRefreshKey,
    catalog: modelOptions,
  })
  const showGuide = shouldShowGuide({
    inEmptyNewChat,
    loaded: readiness.loaded,
    modelReady: readiness.modelReady,
    dismissed: guideDismissed,
    conversationsLoaded,
    conversationCount: conversations.length,
  })
  const dismissGuide = () => {
    setGuideDismissed(true)
    try {
      window.localStorage.setItem(GUIDE_DISMISSED_KEY, '1')
    } catch {
      // Hiding the guide is a convenience; it simply returns next time.
    }
  }

  const selectedRun = runController.snapshot?.conversation_id === runConversationId ? runController.snapshot : null
  // The backend takes no new turn in a chat until its user has checked an unconfirmed action.
  const chatNeedsReview = Boolean(selectedRun && ['interrupted', 'needs_review'].includes(selectedRun.status))

  const handleSend = (text: string, attachments: UploadedAttachment[] = [], playbookId?: string, playbookParameters?: Record<string, unknown>) => {
    if (savingWorkspace) return
    const generation = workspaceGenerationRef.current
    sendMessage(text, attachments, (newConvId) => {
      if (generation !== workspaceGenerationRef.current) return
      workspaceGenerationRef.current += 1
      activeConvIdRef.current = newConvId
      setActiveConvId(newConvId)
      loadConversations()
    }, activeConvId ? undefined : draftWorkspaceDir || undefined, undefined, playbookId ? { id: playbookId, parameters: playbookParameters } : undefined)
  }

  // A new chat gets its id from the server while its first reply runs.
  const chatQueue = queued.filter((item) => item.conversationId === null || item.conversationId === activeConvId
    || item.conversationId === steeringConversationId)
  const sendQueuedNow = (id: string) => {
    const item = chatQueue.find((entry) => entry.id === id)
    if (!item || isStreaming || chatNeedsReview) return
    removeQueued(id)
    handleSend(item.text, item.attachments)
  }

  // Queued messages run one at a time, each once the turn before it ends.
  const nextQueuedId = chatQueue[0]?.id
  useEffect(() => {
    if (!nextQueuedId || isStreaming || queuePaused || savingWorkspace || !isBackendReady || chatNeedsReview) return
    sendQueuedNow(nextQueuedId)
    // sendQueuedNow is rebuilt each render; the guards above are what matter.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [nextQueuedId, isStreaming, queuePaused, savingWorkspace, isBackendReady, chatNeedsReview])

  // Only a new chat can change folders; ignore responses after navigation.
  const handleWorkspaceChange = async (path: string) => {
    const targetId = activeConvId
    const generation = workspaceGenerationRef.current
    if (targetId || activeConvIdRef.current !== targetId) return
    setSavingWorkspace(true)
    try {
      const validated = await validateConversationWorkspace(path)
      if (activeConvIdRef.current === targetId && workspaceGenerationRef.current === generation) setDraftWorkspaceDir(validated.workspace_dir)
    } finally {
      setSavingWorkspace(false)
    }
  }

  const handleSelectConversation = (id: string) => {
    workspaceGenerationRef.current += 1
    activeConvIdRef.current = id
    if (id === activeConvId) return
    setActiveConvId(id)
  }

  const handleRefreshChat = () => {
    refreshMessages()
    loadConversations()
  }

  // From a workspace group in the sidebar, the new chat starts in that folder.
  const handleNewChat = (workspaceDir = '') => {
    workspaceGenerationRef.current += 1
    activeConvIdRef.current = null
    setDraftWorkspaceDir(workspaceDir)
    setActiveConvId(null)
    clearMessages()
  }

  const handleDeleteConversation = async (id: string) => {
    await perform(`conversation:${id}`, 'Deleting conversation', () => deleteConversation(id), () => {
      setConversations((current) => current.filter((item) => item.id !== id))
      if (id === activeConvIdRef.current) {
        workspaceGenerationRef.current += 1
        activeConvIdRef.current = null
        setActiveConvId(null)
        clearMessages()
      }
    }, () => { void handleDeleteConversation(id) })
  }

  const handleRenameConversation = async (id: string, title: string) => {
    const updated = await perform(`conversation:${id}`, 'Renaming conversation', () => renameConversation(id, title), (updated) => {
      setConversations((prev) =>
        prev.map((c) => (c.id === id ? { ...c, title: updated.title } : c)),
      )
    })
    return Boolean(updated)
  }

  const openScheduledTaskCreate = () => {
    setEditingScheduledTaskId(null)
    setShowScheduledTaskDialog(true)
  }

  const openScheduledTaskEdit = (id: string) => {
    setEditingScheduledTaskId(id)
    setShowScheduledTaskDialog(true)
  }

  const openRunConversation = (conversationId: string) => {
    handleSelectConversation(conversationId)
    if (conversationId === activeConvId) {
      refreshMessages()
      void runController.refresh()
    }
    void loadConversations()
  }

  const companionHandoffRef = useRef(openRunConversation)
  companionHandoffRef.current = openRunConversation
  useEffect(() => {
    let live = true
    const receive = () => { void window.electronAPI?.takeCompanionHandoff?.().then(id => {
      if (live && id) { companionHandoffRef.current(id); void window.electronAPI?.ackCompanionHandoff?.(id).catch(() => {}) }
    }).catch(() => {}) }
    const unsubscribe = window.electronAPI?.onCompanionHandoff?.(receive)
    receive()
    return () => { live = false; unsubscribe?.() }
  }, [])

  const handleToggleScheduledTaskEnabled = async (id: string, enabled: boolean) => {
    await perform(`task:${id}`, 'Saving schedule', () => updateScheduledTask(id, { enabled }), (updated) => {
      setScheduledTasks((tasks) => tasks.map((task) => (task.id === id ? updated : task)))
    }, () => { void handleToggleScheduledTaskEnabled(id, enabled) })
  }

  const handleDeleteScheduledTask = async (id: string) => {
    await perform(`task:${id}`, 'Deleting schedule', () => deleteScheduledTask(id), () => {
      setScheduledTasks((tasks) => tasks.filter((task) => task.id !== id))
    }, () => { void handleDeleteScheduledTask(id) })
  }

  const handleRunScheduledTask = async (id: string) => {
    const conversation = activeConvIdRef.current
    const navigation = workspaceGenerationRef.current
    await perform(`task:${id}`, 'Starting or checking run', () => runScheduledTaskNow(id), (result) => {
      if (activeConvIdRef.current === conversation && workspaceGenerationRef.current === navigation) {
        workspaceGenerationRef.current += 1
        activeConvIdRef.current = result.conversationId
        setActiveConvId(result.conversationId)
      }
      void loadScheduledTasks()
      void loadConversations()
    }, () => { void handleRunScheduledTask(id) }, 'Run accepted', 'Check run')
  }

  const activeConversation = conversations.find((conversation) => conversation.id === activeConvId)
  // Keep the selector available while the newly selected run's full snapshot loads.
  const displayedRun = selectedRun ?? (runController.run?.conversation_id === runConversationId ? runController.run : null)
  const lastMessage = messages[messages.length - 1]
  const completedRun = selectedRun?.status === 'completed' && !isStreaming && !isLoadingHistory
    && lastMessage?.role === 'assistant' && !lastMessage.streaming
    && (lastMessage.runId ? lastMessage.runId === selectedRun.run_id
      : String(selectedRun.assistant_message_id ?? '') === lastMessage.id)
    ? selectedRun : null
  const sourcePrompt = completedRun
    ? [...messages].reverse().find((message) => message.role === 'user' && !message.steeringStatus)?.content.trim()
    : undefined
  const hasUndo = completedRun && runController.operations.some((operation) => operation.run_id === completedRun.run_id
    && operation.status === 'verified' && operation.effect_class === 'verifiable_write'
    && ['file_write', 'file_move', 'file_delete'].includes(operation.operation_kind))
  const editingScheduledTask = editingScheduledTaskId
    ? scheduledTasks.find((task) => task.id === editingScheduledTaskId) || null
    : null
  const navigationGeneration = workspaceGenerationRef.current

  if (!startupDismissed && (!conversationsLoaded || !settingsLoaded)) {
    const startupStatus = !isBackendReady ? 'Starting Monaw…'
      : !conversationsLoaded ? 'Loading chats…' : 'Loading preferences…'
    const startupProgress = Math.min(
      100,
      (isBackendReady ? 40 : 15)
        + (scheduledTasksLoaded ? 10 : 0)
        + (conversationsLoaded ? 25 : 0)
        + (settingsLoaded ? 25 : 0),
    )
    return (
      <div className={`app-surface theme-${theme} app-shell`}>
        <AppBar startup sidebarCollapsed={false} onToggleSidebar={() => {}}
          agentName={agentName} status="starting" approvalMode={approvalMode} />
        <StartupScreen key={startupAttempt} status={startupStatus} progress={startupProgress}
          onRetry={() => setStartupAttempt((attempt) => attempt + 1)}
          onContinue={() => setStartupDismissed(true)} />
        <CloseWindowDialog />
      </div>
    )
  }

  return (
    <div className={`app-surface ${theme === 'light' ? 'theme-light' : 'theme-dark'} app-shell`}>
      <AppBar
        sidebarCollapsed={isSidebarCollapsed}
        onToggleSidebar={() => setIsSidebarCollapsed((value) => !value)}
        agentName={agentName}
        conversationTitle={activeConversation?.title}
        conversationId={activeConvId}
        onRenameConversation={activeConvId ? (title) => handleRenameConversation(activeConvId, title) : undefined}
        renameFeedback={activeConvId ? actionFeedback[`conversation:${activeConvId}`] : undefined}
        status={!isBackendReady ? 'starting' : isStreaming ? 'working' : 'ready'}
        approvalMode={approvalMode}
        onOpenPermissions={() => openSettings('permissions')}
        actions={<>
          <button type="button" onClick={() => setShowPlaybooks(true)} className="no-drag st-btn st-btn-ghost" aria-label="Open playbook library" title="Playbook library"><Icon name="book" size={14} /><span className="app-bar-playbooks-label">Playbooks</span></button>
          {activeConvId && <ChangesReview key={activeConvId} conversationId={activeConvId} runs={runController.runs} snapshot={selectedRun}
            legacyUndo={completedRun && hasUndo && (
              <details className="ui-mb-4 ui-text-s ui-ink-2">
                <summary className="st-btn st-btn-ghost">Review individual file changes</summary>
                <p className="ui-mt-2 ui-text-s ui-ink-2">These controls undo individual supported file operations. They do not restore the entire Run.</p>
                <div className="ui-mt-2"><RecoveryPanel snapshot={completedRun} operations={runController.operations} onUndo={handleUndoOperation} onRefresh={runController.refreshRun} /></div>
              </details>
            )}
          />}
        </>}
      />
      <div className="chat-interface app-body">
        <Sidebar
          conversations={conversations}
          activeId={activeConvId}
          collapsed={isSidebarCollapsed}
          onToggleCollapsed={() => setIsSidebarCollapsed((value) => !value)}
          onNewChat={handleNewChat}
          onSelect={handleSelectConversation}
          onDiscoverConversation={(conversation) => setConversations((current) => (
            current.some((chat) => chat.id === conversation.id) ? current : [...current, conversation]
          ))}
          onDelete={handleDeleteConversation}
          onRename={(id, title) => handleRenameConversation(id, title)}
          onRefreshConversation={(id) => {
            if (id === activeConvId) handleRefreshChat()
          }}
          onOpenSettings={() => openSettings()}
          scheduledTasks={scheduledTasks}
          actionFeedback={actionFeedback}
          onOpenScheduledTaskCreate={openScheduledTaskCreate}
          onOpenScheduledTaskEdit={openScheduledTaskEdit}
          onSelectScheduledRun={openRunConversation}
          onToggleScheduledTaskEnabled={handleToggleScheduledTaskEnabled}
          onDeleteScheduledTask={handleDeleteScheduledTask}
          onRunScheduledTask={handleRunScheduledTask}
          theme={theme}
          onToggleTheme={() => setThemePreference((current) => (resolveTheme(current) === 'light' ? 'dark' : 'light'))}
        />

        <div className="app-main-col">
          <main className="chat-surface">
            <BrowserControls.Provider value={{ run: selectedRun, onAction: handleRunAction }}>
              <CompletedRunContext.Provider value={completedRun && sourcePrompt ? {
                run: completedRun, messageId: lastMessage.id, prompt: sourcePrompt, onSaved: () => setShowPlaybooks(true),
              } : null}>
                <ChatWindow
                  messages={messages}
                  isLoadingHistory={isLoadingHistory}
                  isLoadingOlderHistory={isLoadingOlderHistory}
                  hasMoreHistory={hasMoreHistory}
                  conversationId={activeConvId}
                  agentName={agentName}
                  onLoadOlderMessages={loadOlderMessages}
                  afterMessages={executionDetail !== 'simple' && displayedRun && (
                    <ExecutionDetails
                      key={runConversationId}
                      runs={runController.runs} snapshot={displayedRun} operations={runController.operations}
                      events={runController.events} detailMode={executionDetail}
                      loading={runController.loading} error={runController.error?.message} connected={runController.eventsConnected}
                      busy={runController.refreshing || !selectedRun} onSelectRun={runController.selectRun}
                      onAction={handleRunAction} onRefresh={runController.refreshRun}
                    />
                  )}
                  emptyState={showGuide ? (<>
                    <FirstRunGuide
                      required={readiness.required}
                      optional={readiness.optional}
                      modelReady={readiness.modelReady}
                      exampleDisabled={!isBackendReady || isStreaming || savingWorkspace}
                      onOpenSettings={openSettings}
                      onRunExample={(prompt) => handleSend(prompt)}
                      onDismiss={readiness.modelReady ? dismissGuide : undefined}
                    />
                    <ReportStarter disabled={!isBackendReady} onOpen={() => setShowReports(true)} />
                  </>) : undefined}
                  starterPrompts={!showGuide ? (<>
                    <StarterPrompts
                      disabled={!isBackendReady || isStreaming || savingWorkspace}
                      onPickPrompt={(text) => setDraftFill({ text, key: Date.now() })}
                    />
                    <ReportStarter disabled={!isBackendReady} onOpen={() => setShowReports(true)} />
                  </>) : undefined}
                />
              </CompletedRunContext.Provider>
            </BrowserControls.Provider>
            {selectedRun && chatNeedsReview && (
              <div className="recovery-notice">
                <RecoveryPanel snapshot={selectedRun} operations={runController.operations} recovery={runController.recovery}
                  onResolveOperation={handleOperationResolution} onRefresh={runController.refreshRun}
                  onAcknowledge={runController.acknowledge} />
              </div>
            )}
            {pendingAccessGrant && (
              <AccessGrantCard
                key={pendingAccessGrant.ticket_id}
                ticket={pendingAccessGrant}
                onResolved={() => {
                  setPendingAccessGrant(null)
                  void loadPendingAccessGrant()
                }}
              />
            )}
            <InputBar
              draftFill={draftFill}
              workspaceDir={activeConvId ? activeConversation?.workspace_dir || '' : draftWorkspaceDir}
              workspaceIsDefault={activeConvId ? activeConversation?.workspace_is_default : !draftWorkspaceDir}
              onWorkspaceChange={activeConvId ? undefined : handleWorkspaceChange}
              onSend={handleSend}
              onSteer={steerMessage}
              inputRequest={isStreaming ? messages.find((message) => message.streaming)?.inputRequest : undefined}
              steeringConversationId={steeringConversationId}
              queued={chatQueue}
              queuePaused={queuePaused}
              onQueue={queueMessage}
              onRemoveQueued={removeQueued}
              onSendQueuedNow={sendQueuedNow}
              onStop={stopStreaming}
              runControl={composerRunControl(selectedRun, isStreaming, streamingRunId)}
              onRunControl={() => handleRunAction(selectedRun?.available_actions?.includes('resume') ? 'resume' : 'pause')}
              isStreaming={isStreaming}
              conversationId={activeConvId}
              contextRefreshKey={messages.length}
              usageRefreshKey={usageRefreshKey}
              disabled={!isBackendReady || savingWorkspace}
              sendBlockedReason={chatNeedsReview ? 'Check the stopped action above first, then choose “I’ve checked it”.' : undefined}
              disabledReason={!isBackendReady ? 'Waiting for the local backend to finish starting…' : undefined}
              approvalMode={approvalMode}
              modelSelection={modelSelection}
              modelOptions={modelOptions}
              modelCatalogLoading={!isBackendReady || modelCatalogStatus === 'loading'}
              onRetryModelCatalog={() => { void refreshModelCatalog(true) }}
              modelSelectionDisabled={savingModelSelection}
              modelSelectionError={modelSelectionError}
              onModelSelectionChange={handleModelSelectionChange}
              focusRequestKey={composerFocusRequestKey}
              approvalModeDisabled={savingApprovalMode}
              onApprovalModeChange={handleApprovalModeChange}
            />
          </main>
        </div>
      </div>

      <ApprovalToast
        conversationId={activeConvId}
        isStreaming={isStreaming}
        refreshKey={approvalRefreshKey}
      />

      {showSettings && (
        <Suspense fallback={null}>
          <SettingsModal
            initialTab={settingsPage}
            diagnosticsRefreshKey={diagnosticsRefreshKey}
            observabilityRefreshKey={observabilityRefreshKey}
            onClose={() => {
              setShowSettings(false)
              setGuideRefreshKey((value) => value + 1)
              setComposerFocusRequestKey((value) => value + 1)
              void refreshVisibleSettings()
            }}
          />
        </Suspense>
      )}

      {showPlaybooks && <PlaybooksDialog onClose={() => setShowPlaybooks(false)}
        onReports={() => { setShowPlaybooks(false); setShowReports(true) }}
        onRunPlaybook={(playbook, parameters) => { setShowPlaybooks(false); void handleSend(playbook.trigger_intent, [], playbook.id, parameters) }} />}
      {showReports && <ReportsDialog workspace={activeConversation?.workspace_dir ?? draftWorkspaceDir}
        onClose={() => setShowReports(false)}
        onOpenExportChat={conversationId => { setShowReports(false); openRunConversation(conversationId) }}
        onSchedule={version => { setShowReports(false); setScheduledReport(version); openScheduledTaskCreate() }} />}

      {showScheduledTaskDialog && (
        <Suspense fallback={null}>
          <ScheduledTaskDialog
            task={editingScheduledTask}
            defaultWorkflow={scheduledReport}
            defaultWorkspace={activeConversation?.workspace_dir ?? draftWorkspaceDir}
            defaultModel={modelSelection}
            onClose={() => {
              setShowScheduledTaskDialog(false)
              setScheduledReport(undefined)
              setEditingScheduledTaskId(null)
            }}
            onSaved={() => {
              void loadScheduledTasks()
              void loadConversations()
            }}
            onRunConversation={(conversationId) => {
              if (navigationGeneration !== workspaceGenerationRef.current) return
              openRunConversation(conversationId)
            }}
          />
        </Suspense>
      )}
      <CloseWindowDialog />
    </div>
  )
}

function ReportStarter({ disabled, onOpen }: { disabled: boolean; onOpen: () => void }) {
  return (
    <button type="button" className="st-btn st-btn-secondary chat-report-starter" disabled={disabled} onClick={onOpen}>
      <Icon name="spreadsheet" size={14} />Compare reports
    </button>
  )
}

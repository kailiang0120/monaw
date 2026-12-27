import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import App from './App'
import { fetchConversations } from './lib/api/conversations'
import { fetchScheduledTasks } from './lib/api/scheduledTasks'
import { fetchSettings } from './lib/api/settings'

const mocks = vi.hoisted(() => ({
  chat: {
    messages: [
      { id: 'user-1', role: 'user', content: 'Hello' },
      { id: 'assistant-1', role: 'assistant', runId: 'run-1', content: 'All done.' },
    ] as any[],
    isStreaming: false,
    isLoadingHistory: false,
    isLoadingOlderHistory: false,
    hasMoreHistory: false,
    pendingAccessGrant: null,
    setPendingAccessGrant: vi.fn(),
    loadOlderMessages: vi.fn(),
    sendMessage: vi.fn(),
    followRun: vi.fn(),
    steerMessage: vi.fn(),
    steeringConversationId: null as string | null,
    queued: [],
    queuePaused: false,
    queueMessage: vi.fn(),
    removeQueued: vi.fn(),
    refreshMessages: vi.fn(),
    stopStreaming: vi.fn(),
    clearMessages: vi.fn(),
  },
  observeRun: vi.fn(),
  runController: {
    runs: [{ run_id: 'run-1', conversation_id: 'chat-1', status: 'running', attempt: 1, revision: 1, available_actions: ['stop'], last_seq: 1, created_at: '', updated_at: '', finished_at: null }],
    snapshot: { run_id: 'run-1', conversation_id: 'chat-1', status: 'running', attempt: 1, revision: 1, available_actions: ['stop'], last_seq: 1, created_at: '', updated_at: '', finished_at: null } as any,
    operations: [] as any[],
    events: [],
    recovery: null,
    loading: false,
    error: null,
    eventsConnected: true,
    refreshing: false,
    refreshLatest: vi.fn(),
    selectRun: vi.fn(),
    pause: vi.fn(),
    resume: vi.fn(),
    stop: vi.fn(),
    acknowledge: vi.fn(),
    verifyOperation: vi.fn(),
    skipOperation: vi.fn(),
    refreshRun: vi.fn(),
  },
}))

vi.mock('./components/AppBar', () => ({ AppBar: (props: any) => <div>{props.actions}</div> }))
vi.mock('./components/Sidebar', () => ({
  Sidebar: (props: any) => (
    <button onClick={() => props.onSelect('chat-1')}>Open chat</button>
  ),
}))
vi.mock('./components/ApprovalToast', () => ({ ApprovalToast: () => null }))
vi.mock('./components/AccessGrantCard', () => ({ AccessGrantCard: () => null }))
vi.mock('./components/ChangesReview', () => ({ ChangesReview: () => null }))
vi.mock('./hooks/useChat', () => ({ useChat: () => mocks.chat }))
vi.mock('./hooks/useRunController', () => ({ useRunController: (id: string | null) => {
  mocks.observeRun(id)
  return mocks.runController
} }))
vi.mock('./hooks/useItemActions', () => ({ useItemActions: () => ({ feedback: {}, perform: vi.fn() }) }))
vi.mock('./lib/api/conversations', () => ({
  fetchConversations: vi.fn(),
  deleteConversation: vi.fn(),
  renameConversation: vi.fn(),
  validateConversationWorkspace: vi.fn(),
  fetchContextUsage: vi.fn().mockRejectedValue(new Error('not needed')),
}))
vi.mock('./lib/api/scheduledTasks', () => ({
  fetchScheduledTasks: vi.fn(),
  deleteScheduledTask: vi.fn(),
  runScheduledTaskNow: vi.fn(),
  updateScheduledTask: vi.fn(),
}))
vi.mock('./lib/api/settings', () => ({
  fetchModelOptions: vi.fn().mockRejectedValue(new Error('fallback')),
  fetchSettings: vi.fn(),
  updateSettings: vi.fn(),
}))
vi.mock('./lib/apiKeySync', () => ({ syncStoredApiKeysToBackendWithRetry: vi.fn().mockResolvedValue(true) }))
vi.mock('./lib/api/serverEvents', () => ({ subscribeServerEvents: vi.fn(() => () => {}) }))
vi.mock('./lib/api/accessGrants', () => ({ fetchPendingAccessGrants: vi.fn().mockResolvedValue([]) }))
vi.mock('./features/onboarding/useSetupReadiness', () => ({
  useSetupReadiness: () => ({ loaded: true, modelReady: true, required: [], optional: [] }),
}))
vi.mock('./features/onboarding/readiness', () => ({ shouldShowGuide: () => false }))

function setDetailMode(mode: 'simple' | 'detailed' | 'developer') {
  vi.mocked(fetchSettings).mockResolvedValue({
    permissions: { mode: 'default' },
    execution_detail: mode,
    llm: { provider: 'openai', model_name: 'gpt-6-luna', reasoning_effort: 'medium' },
    api_keys: { has_google_key: false },
    identity: { agent_name: 'Monaw' },
  } as Awaited<ReturnType<typeof fetchSettings>>)
}

describe('App clean chat experience', () => {
  beforeEach(() => {
    vi.mocked(fetchConversations).mockResolvedValue([
      { id: 'chat-1', title: 'Chat', created_at: '2026-11-04T00:00:00Z', updated_at: '2026-11-04T00:00:00Z', workspace_dir: '' },
    ])
    vi.mocked(fetchScheduledTasks).mockResolvedValue([])
    setDetailMode('simple')
    mocks.chat.steeringConversationId = null
    mocks.chat.isStreaming = false
    mocks.runController.operations = []
    mocks.runController.snapshot = { ...mocks.runController.runs[0], status: 'completed', available_actions: [] }
  })

  afterEach(() => {
    cleanup()
    vi.clearAllMocks()
  })

  it.each(['simple', 'detailed', 'developer'] as const)(
    'keeps diagnostics on demand and save in the reply actions in %s mode',
    async (mode) => {
      setDetailMode(mode)
      render(<App />)
      fireEvent.click(await screen.findByRole('button', { name: 'Open chat' }))

      await waitFor(() => expect(screen.getByText('All done.')).toBeInTheDocument())
      expect(screen.queryByLabelText('Phantom live view')).not.toBeInTheDocument()
      expect(screen.getByRole('button', { name: 'More reply actions' })).toHaveAttribute('aria-expanded', 'false')
      expect(screen.queryByRole('button', { name: 'Compile as Playbook' })).not.toBeInTheDocument()
      expect(screen.queryByLabelText('Execution timeline')).not.toBeInTheDocument()
      if (mode === 'simple') {
        expect(screen.queryByText('Execution details')).not.toBeInTheDocument()
      } else {
        fireEvent.click(screen.getByText('Execution details'))
        expect(screen.getByText('Started')).toBeVisible()
        expect(Boolean(screen.queryByText('Technical diagnostics'))).toBe(mode === 'developer')
      }
    },
  )

  it.each([
    { status: 'running' },
    { run_id: 'previous-run' },
    { conversation_id: 'previous-chat' },
  ])('omits the save action for an unfinished or unrelated run %o', async (override) => {
    Object.assign(mocks.runController.snapshot, override)
    render(<App />)
    fireEvent.click(await screen.findByRole('button', { name: 'Open chat' }))
    expect(await screen.findByText('All done.')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'More reply actions' })).not.toBeInTheDocument()
  })

  it('uses the streaming conversation for the first run before chat selection', async () => {
    setDetailMode('developer')
    mocks.chat.steeringConversationId = 'chat-1'
    mocks.chat.isStreaming = true
    mocks.runController.snapshot = mocks.runController.runs[0]
    render(<App />)
    fireEvent.click(await screen.findByText('Execution details'))
    expect(mocks.observeRun).toHaveBeenLastCalledWith('chat-1')
    fireEvent.click(screen.getByRole('button', { name: 'Stop execution' }))
    await waitFor(() => expect(mocks.runController.stop).toHaveBeenCalledTimes(1))
  })

  it('keeps a single recovery panel in developer mode', async () => {
    setDetailMode('developer')
    mocks.runController.snapshot.status = 'interrupted'
    mocks.runController.operations = [{
      run_id: 'run-1', operation_id: 'op-1', operation_kind: 'file_write', status: 'uncertain',
      sequence: 1, input_summary: {}, evidence: {},
    }]
    render(<App />)
    fireEvent.click(await screen.findByRole('button', { name: 'Open chat' }))
    fireEvent.click(screen.getByText('Execution details'))
    expect(screen.getAllByLabelText('Recovery and file changes')).toHaveLength(1)
  })

  it('keeps the draft and offers a way on when a task stopped at an unconfirmed action', async () => {
    Object.assign(mocks.runController.snapshot, { status: 'needs_review', available_actions: ['inspect', 'acknowledge'] })
    render(<App />)
    fireEvent.click(await screen.findByRole('button', { name: 'Open chat' }))
    const composer = screen.getByRole('textbox', { name: 'Message' })
    fireEvent.change(composer, { target: { value: 'Go on' } })
    await waitFor(() => expect(screen.getByRole('button', { name: 'Send message' })).toBeEnabled())
    fireEvent.keyDown(composer, { key: 'Enter' })
    expect(await screen.findByRole('alert')).toHaveTextContent('Check the stopped action')
    expect(composer).toHaveValue('Go on')
    expect(mocks.chat.sendMessage).not.toHaveBeenCalled()

    fireEvent.click(screen.getByRole('button', { name: 'I’ve checked it' }))
    await waitFor(() => expect(mocks.runController.acknowledge).toHaveBeenCalledTimes(1))
  })

  it('shows starter prompts on empty chat and fills the composer without sending', async () => {
    const savedMessages = mocks.chat.messages
    mocks.chat.messages = []

    try {
      render(<App />)
      const starter = await screen.findByRole('button', { name: /Summarize workspace/i })
      fireEvent.click(starter)

      const composer = screen.getByRole('textbox', { name: 'Message' })
      expect(composer).toHaveValue('Summarize the key files and structure in this workspace.')
      expect(mocks.chat.sendMessage).not.toHaveBeenCalled()
    } finally {
      mocks.chat.messages = savedMessages
    }
  })
})

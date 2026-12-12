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
    steeringConversationId: null,
    queued: [],
    queuePaused: false,
    queueMessage: vi.fn(),
    removeQueued: vi.fn(),
    refreshMessages: vi.fn(),
    stopStreaming: vi.fn(),
    clearMessages: vi.fn(),
  },
  runController: {
    runs: [{ run_id: 'run-1', conversation_id: 'chat-1', status: 'running', attempt: 1, revision: 1, available_actions: ['stop'], last_seq: 1, created_at: '', updated_at: '', finished_at: null }],
    snapshot: { run_id: 'run-1', conversation_id: 'chat-1', status: 'running', attempt: 1, revision: 1, available_actions: ['stop'], last_seq: 1, created_at: '', updated_at: '', finished_at: null } as any,
    operations: [],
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
vi.mock('./hooks/useRunController', () => ({ useRunController: () => mocks.runController }))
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

describe('App clean chat experience', () => {
  beforeEach(() => {
    vi.mocked(fetchConversations).mockResolvedValue([
      { id: 'chat-1', title: 'Chat', created_at: '2026-11-04T00:00:00Z', updated_at: '2026-11-04T00:00:00Z', workspace_dir: '' },
    ])
    vi.mocked(fetchScheduledTasks).mockResolvedValue([])
  })

  afterEach(() => {
    cleanup()
    vi.clearAllMocks()
  })

  it.each(['simple', 'detailed', 'developer'] as const)(
    'hides execution details, phantom live view, and compile-as-playbook in %s mode',
    async (mode) => {
      vi.mocked(fetchSettings).mockResolvedValue({
        permissions: { mode: 'default' },
        execution_detail: mode,
        llm: { provider: 'openai', model_name: 'gpt-6-luna', reasoning_effort: 'medium' },
        api_keys: { has_google_key: false },
        identity: { agent_name: 'Monaw' },
      } as Awaited<ReturnType<typeof fetchSettings>>)

      mocks.runController.snapshot = {
        run_id: 'run-1',
        conversation_id: 'chat-1',
        status: 'completed',
        attempt: 1,
        revision: 1,
        available_actions: [],
        last_seq: 1,
        created_at: '',
        updated_at: '',
        finished_at: '',
      }

      render(<App />)
      fireEvent.click(await screen.findByRole('button', { name: 'Open chat' }))

      await waitFor(() => expect(screen.getByText('All done.')).toBeInTheDocument())
      expect(screen.queryByLabelText('Phantom live view')).not.toBeInTheDocument()
      expect(screen.queryByText('Execution details')).not.toBeInTheDocument()
      expect(screen.queryByRole('button', { name: 'Compile as Playbook' })).not.toBeInTheDocument()
    },
  )

  it('shows starter prompts on empty chat and fills the composer without sending', async () => {
    const savedMessages = mocks.chat.messages
    mocks.chat.messages = []
    vi.mocked(fetchSettings).mockResolvedValue({
      permissions: { mode: 'default' },
      execution_detail: 'simple',
      llm: { provider: 'openai', model_name: 'gpt-6-luna', reasoning_effort: 'medium' },
      api_keys: { has_google_key: false },
      identity: { agent_name: 'Monaw' },
    } as Awaited<ReturnType<typeof fetchSettings>>)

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

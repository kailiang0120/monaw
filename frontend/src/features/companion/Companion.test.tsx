import { act, fireEvent, render, screen, waitFor, cleanup } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import Companion from './Companion'
import { startChatStream } from '../../lib/api/chatStream'
import { createConversation } from '../../lib/api/conversations'
import { uploadAttachment } from '../../lib/api/uploads'
import { fetchChatRuns, stopChatRun } from '../../lib/api/steering'

vi.mock('../../lib/api/chatStream', () => ({ startChatStream: vi.fn(() => vi.fn()) }))
vi.mock('../../lib/api/conversations', () => ({ createConversation: vi.fn() }))
vi.mock('../../lib/api/uploads', () => ({ uploadAttachment: vi.fn() }))
vi.mock('../../lib/api/steering', () => ({ newRunId: () => 'run-one', stopChatRun: vi.fn(), fetchChatRuns: vi.fn() }))
const png = 'data:image/png;base64,aGVsbG8='

async function open() {
  render(<Companion />)
  fireEvent.click(screen.getByRole('button', { name: 'Talk to Monaw' }))
  await screen.findByRole('textbox', { name: 'Message Monaw' })
}
async function snapshot() {
  fireEvent.click(screen.getByRole('button', { name: 'Help with this screen' }))
  await screen.findByRole('button', { name: 'Take snapshot' })
  fireEvent.click(screen.getByRole('button', { name: 'Take snapshot' }))
  await screen.findByAltText('Screen snapshot to review before sending')
}
function handlers() { return vi.mocked(startChatStream).mock.calls[0][1] }

describe('companion', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    window.electronAPI = {
      isElectron: true, backendBaseUrl: '', getControlSession: vi.fn(),
      credentialStatus: vi.fn(), setCredential: vi.fn(), deleteCredential: vi.fn(), applyStoredCredentials: vi.fn(), changeMcpCredential: vi.fn(),
      expandCompanion: vi.fn().mockResolvedValue(true), closeCompanion: vi.fn().mockResolvedValue(true),
      openMainFromCompanion: vi.fn().mockResolvedValue(true),
      companionDisplays: vi.fn().mockResolvedValue([{ id: '1', label: 'Primary' }, { id: '2', label: 'Secondary' }]),
      captureCompanionScreen: vi.fn().mockResolvedValue({ dataUrl: png, displayId: '1', capturedAt: '2026-12-12T12:00:00Z' }),
    }
    vi.mocked(createConversation).mockResolvedValue({ id: 'chat-one' } as Awaited<ReturnType<typeof createConversation>>)
    vi.mocked(uploadAttachment).mockResolvedValue({ id: 'upload-one' } as Awaited<ReturnType<typeof uploadAttachment>>)
    vi.mocked(fetchChatRuns).mockResolvedValue([])
    vi.mocked(stopChatRun).mockResolvedValue(true)
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ blob: async () => new Blob(['image'], { type: 'image/png' }) }))
  })
  afterEach(() => { cleanup(); delete window.electronAPI; vi.unstubAllGlobals() })

  it('opens a compact chat without requesting any screen access', async () => {
    await open()
    expect(window.electronAPI?.captureCompanionScreen).not.toHaveBeenCalled()
    expect(window.electronAPI?.companionDisplays).not.toHaveBeenCalled()
    expect(screen.getByText('No background screen recording')).toBeInTheDocument()
    expect(document.body).toHaveClass('companion-body')
  })

  it('shows a limit on the reply once and keeps passing steps out of the chat', async () => {
    await open()
    fireEvent.change(screen.getByRole('textbox', { name: 'Message Monaw' }), { target: { value: 'Hi' } })
    fireEvent.click(screen.getByRole('button', { name: 'Send message' }))
    await waitFor(() => expect(startChatStream).toHaveBeenCalled())
    act(() => {
      handlers().onProgress?.('Checking the model')
      handlers().onProgress?.('Chat only: no tools.', true)
      handlers().onProgress?.('Chat only: no tools.', true)
      handlers().onDone({ summary: 'Hello', status: 'complete' } as never)
    })
    const log = screen.getByRole('log')
    expect(log).toHaveTextContent('HiChat only: no tools.Hello')
    expect(log).not.toHaveTextContent('Checking the model')

    // The next reply states its own limit, and a failure is explained once.
    fireEvent.change(screen.getByRole('textbox', { name: 'Message Monaw' }), { target: { value: 'More' } })
    fireEvent.click(screen.getByRole('button', { name: 'Send message' }))
    await waitFor(() => expect(startChatStream).toHaveBeenCalledTimes(2))
    act(() => {
      handlers().onProgress?.('Chat only: no tools.', true)
      handlers().onError("Can't reach the server.")
    })
    expect(await screen.findByText("Can't reach the server.")).toBeInTheDocument()
    act(() => { handlers().onDone({ summary: "Can't reach the server.", status: 'paused' } as never) })
    expect(log).toHaveTextContent("MoreChat only: no tools.Can't reach the server.")
    expect(screen.getAllByText("Can't reach the server.")).toHaveLength(1)
  })

  it('closes only the companion and keeps its chat for the next time', async () => {
    await open()
    fireEvent.change(screen.getByRole('textbox', { name: 'Message Monaw' }), { target: { value: 'Unsent draft' } })
    fireEvent.click(screen.getByRole('button', { name: 'Close companion and return to Monaw' }))
    expect(window.electronAPI?.closeCompanion).toHaveBeenCalledTimes(1)
    expect(window.electronAPI?.openMainFromCompanion).not.toHaveBeenCalled()
    expect(screen.getByRole('textbox', { name: 'Message Monaw' })).toHaveValue('Unsent draft')
  })

  it('captures the chosen display only on request and uploads only after Send', async () => {
    await open()
    fireEvent.click(screen.getByRole('button', { name: 'Help with this screen' }))
    const select = await screen.findByRole('combobox', { name: 'Screen to share' })
    fireEvent.change(select, { target: { value: '2' } })
    expect(window.electronAPI?.captureCompanionScreen).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Take snapshot' }))
    await screen.findByAltText('Screen snapshot to review before sending')
    expect(window.electronAPI?.captureCompanionScreen).toHaveBeenCalledWith('2')
    expect(uploadAttachment).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Send message' }))
    await waitFor(() => expect(startChatStream).toHaveBeenCalledTimes(1))
    expect(uploadAttachment).toHaveBeenCalledWith(expect.any(File), 'chat-one')
    expect(fetch).not.toHaveBeenCalled() // No data: fetch that would violate the production CSP.
    expect(vi.mocked(startChatStream).mock.calls[0][0].attachments).toEqual([{ id: 'upload-one' }])
    act(() => handlers().onToken('Here is what I see.'))
    act(() => handlers().onDone({ conversation_id: 'chat-one', status: 'complete', summary: 'Here is what I see.' }))
    expect(screen.getByText('Here is what I see.')).toBeVisible()
    expect(screen.queryByAltText('Screen snapshot to review before sending')).not.toBeInTheDocument()
  })

  it('removed snapshots are excluded from the task and duplicate sends are blocked', async () => {
    await open(); await snapshot()
    fireEvent.click(screen.getByRole('button', { name: 'Remove screen snapshot' }))
    const send = screen.getByRole('button', { name: 'Send message' })
    fireEvent.click(send); fireEvent.click(send)
    await waitFor(() => expect(startChatStream).toHaveBeenCalledTimes(1))
    expect(uploadAttachment).not.toHaveBeenCalled()
    expect(vi.mocked(startChatStream).mock.calls[0][0].attachments).toEqual([])
  })

  it('sends ordinary chat, hands approvals to the same conversation and confirms Stop', async () => {
    await open()
    fireEvent.change(screen.getByRole('textbox', { name: 'Message Monaw' }), { target: { value: 'Help organize these files' } })
    fireEvent.click(screen.getByRole('button', { name: 'Send message' }))
    await waitFor(() => expect(startChatStream).toHaveBeenCalledTimes(1))
    act(() => handlers().onApprovalRequired?.({} as never))
    fireEvent.click(screen.getByRole('button', { name: /Continue this task in Monaw/ }))
    expect(window.electronAPI?.openMainFromCompanion).toHaveBeenCalledWith('chat-one')
    fireEvent.click(screen.getByRole('button', { name: 'Stop task' }))
    await waitFor(() => expect(stopChatRun).toHaveBeenCalledWith('run-one'))
    await waitFor(() => expect(screen.getByRole('textbox', { name: 'Message Monaw' })).toBeEnabled())
  })

  it('does not mark a disconnected run stopped until the server confirms it', async () => {
    await open()
    fireEvent.change(screen.getByRole('textbox', { name: 'Message Monaw' }), { target: { value: 'Help' } })
    fireEvent.click(screen.getByRole('button', { name: 'Send message' }))
    await waitFor(() => expect(startChatStream).toHaveBeenCalledTimes(1))
    vi.mocked(fetchChatRuns).mockResolvedValue([{ run_id: 'run-one' } as never])
    await act(async () => handlers().onError('Disconnected'))
    expect(screen.getByRole('textbox', { name: 'Message Monaw' })).toBeDisabled()
    vi.mocked(stopChatRun).mockResolvedValue(false)
    fireEvent.click(screen.getByRole('button', { name: 'Stop task' }))
    await screen.findByText('Stop was not confirmed. Open Monaw to check the task.')
    expect(screen.getByRole('textbox', { name: 'Message Monaw' })).toBeDisabled()
  })

  it('preserves the draft after an upload failure and supports retry', async () => {
    await open(); await snapshot()
    vi.mocked(uploadAttachment).mockRejectedValueOnce(new Error('Upload failed'))
    fireEvent.click(screen.getByRole('button', { name: 'Send message' }))
    await screen.findByText('Upload failed')
    expect(screen.getByRole('textbox', { name: 'Message Monaw' })).toHaveValue('Help me understand what’s on this screen.')
    expect(screen.getByAltText('Screen snapshot to review before sending')).toBeVisible()
    expect(startChatStream).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Send message' }))
    await waitFor(() => expect(startChatStream).toHaveBeenCalledTimes(1))
    expect(createConversation).toHaveBeenCalledTimes(1)
  })

  it('reports capture denial and discards a preview when collapsing', async () => {
    await open()
    vi.mocked(window.electronAPI!.captureCompanionScreen!).mockRejectedValueOnce(new Error('Permission denied'))
    fireEvent.click(screen.getByRole('button', { name: 'Help with this screen' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Take snapshot' }))
    await screen.findByText('Permission denied')
    expect(uploadAttachment).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Take snapshot' }))
    await screen.findByAltText('Screen snapshot to review before sending')
    fireEvent.click(screen.getByRole('button', { name: 'Collapse companion' }))
    await waitFor(() => expect(screen.queryByAltText('Screen snapshot to review before sending')).not.toBeInTheDocument())
  })
})

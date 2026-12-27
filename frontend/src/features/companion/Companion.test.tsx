import { act, fireEvent, render, screen, waitFor, within, cleanup } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import Companion from './Companion'
import { startChatStream } from '../../lib/api/chatStream'
import { createConversation, deleteConversation } from '../../lib/api/conversations'
import { fetchScreenDestination } from '../../lib/api/screen'
import { renderPicture } from './snapshotPicture'
import { discardUpload, uploadAttachment } from '../../lib/api/uploads'
import { fetchChatRuns, stopChatRun } from '../../lib/api/steering'

vi.mock('../../lib/api/chatStream', () => ({ startChatStream: vi.fn(() => vi.fn()) }))
vi.mock('../../lib/api/conversations', () => ({ createConversation: vi.fn(), deleteConversation: vi.fn() }))
vi.mock('../../lib/api/screen', async original => ({ ...await original<object>(), fetchScreenDestination: vi.fn() }))
vi.mock('../../lib/api/uploads', () => ({ uploadAttachment: vi.fn(), discardUpload: vi.fn() }))
vi.mock('../../lib/api/steering', () => ({ newRunId: () => 'run-one', stopChatRun: vi.fn(), fetchChatRuns: vi.fn() }))
vi.mock('./snapshotPicture', () => ({ renderPicture: vi.fn(async (source: string, area: object | null, sharp: boolean) => (
  { dataUrl: source, width: sharp ? 1686 : area ? 768 : 1024, height: sharp ? 948 : area ? 360 : 576, readable: Boolean(area) })) }))
const local = { key: 'local:a http://127.0.0.1:11434/v1', connection: 'Ollama', model_label: 'qwen3-vl', local: true, host: '', tools: true, problem: '' }
const png = 'data:image/png;base64,aGVsbG8='

async function open() {
  render(<Companion />)
  fireEvent.click(screen.getByRole('button', { name: 'Talk to Monaw' }))
  await screen.findByRole('textbox', { name: 'Message Monaw' })
}
async function snapshot() {
  fireEvent.click(screen.getByRole('button', { name: 'Help with this screen' }))
  await waitFor(() => expect(screen.getByRole('button', { name: 'Take snapshot' })).toBeEnabled())
  fireEvent.click(screen.getByRole('button', { name: 'Take snapshot' }))
  await screen.findByAltText('Screen snapshot to review before sending')
  await waitFor(() => expect(screen.getByRole('button', { name: 'Send message' })).toBeEnabled())
}
function handlers() { return vi.mocked(startChatStream).mock.lastCall![1] }

describe('companion', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    window.electronAPI = {
      isElectron: true, backendBaseUrl: '', getControlSession: vi.fn(),
      credentialStatus: vi.fn(), setCredential: vi.fn(), deleteCredential: vi.fn(), applyStoredCredentials: vi.fn(), changeMcpCredential: vi.fn(),
      expandCompanion: vi.fn().mockResolvedValue(true), closeCompanion: vi.fn().mockResolvedValue(true),
      moveCompanion: vi.fn().mockResolvedValue(true),
      openMainFromCompanion: vi.fn().mockResolvedValue(true),
      companionDisplays: vi.fn().mockResolvedValue([{ id: '1', label: 'Primary' }, { id: '2', label: 'Secondary' }]),
      captureCompanionScreen: vi.fn().mockResolvedValue({ dataUrl: png, displayId: '1', capturedAt: '2026-12-12T12:00:00Z', hiddenWindows: 1 }),
    }
    vi.mocked(createConversation).mockResolvedValue({ id: 'chat-one' } as Awaited<ReturnType<typeof createConversation>>)
    vi.mocked(uploadAttachment).mockResolvedValue({ id: 'upload-one' } as Awaited<ReturnType<typeof uploadAttachment>>)
    vi.mocked(fetchScreenDestination).mockResolvedValue(local)
    vi.mocked(deleteConversation).mockResolvedValue(undefined)
    vi.mocked(discardUpload).mockResolvedValue(undefined)
    vi.mocked(fetchChatRuns).mockResolvedValue([])
    vi.mocked(stopChatRun).mockResolvedValue(true)
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ blob: async () => new Blob(['image'], { type: 'image/png' }) }))
  })
  afterEach(() => { cleanup(); delete window.electronAPI; vi.unstubAllGlobals() })

  it('drags by the mascot itself, and only a press that stays put opens the chat', () => {
    render(<Companion />)
    const mascot = screen.getByRole('button', { name: 'Talk to Monaw' })
    const { moveCompanion, expandCompanion } = window.electronAPI!
    // jsdom has no PointerEvent, so the coordinates travel on a MouseEvent of the same name.
    const pointer = (type: string, screenX: number, buttons = 1) =>
      fireEvent(mascot, new MouseEvent(type, { bubbles: true, screenX, screenY: 100, buttons }))
    pointer('pointerdown', 100); pointer('pointermove', 140); pointer('pointerup', 140, 0); fireEvent.click(mascot)
    expect(vi.mocked(moveCompanion!).mock.calls.flat()).toEqual(['start', 'move', 'end'])
    expect(expandCompanion).not.toHaveBeenCalled()
    pointer('pointermove', 180, 0) // hovering afterwards moves nothing
    pointer('pointerdown', 100); pointer('pointermove', 102); pointer('pointerup', 102, 0); fireEvent.click(mascot)
    expect(vi.mocked(moveCompanion!).mock.calls.flat()).toEqual(['start', 'move', 'end', 'start', 'end'])
    expect(expandCompanion).toHaveBeenCalledExactlyOnceWith(true, 300)
  })

  it('opens a compact chat without requesting any screen access', async () => {
    await open()
    expect(window.electronAPI?.captureCompanionScreen).not.toHaveBeenCalled()
    expect(window.electronAPI?.companionDisplays).not.toHaveBeenCalled()
    // Before a conversation there is only the message box: no introduction, status or history to read.
    expect(screen.getByRole('region', { name: 'Monaw companion chat' })).toHaveTextContent(/^Monaw$/)
    expect(screen.getByRole('status')).toBeEmptyDOMElement()
    expect(screen.queryByRole('button', { name: 'New companion chat' })).not.toBeInTheDocument()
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
    expect(await screen.findByText('qwen3-vl on this computer (Ollama)')).toBeVisible()
    fireEvent.click(screen.getByRole('button', { name: 'Take snapshot' }))
    await screen.findByAltText('Screen snapshot to review before sending')
    expect(screen.getByText(/1 private window is hidden/)).toBeVisible()
    await waitFor(() => expect(screen.getByRole('button', { name: 'Send message' })).toBeEnabled())
    expect(window.electronAPI?.captureCompanionScreen).toHaveBeenCalledWith('2')
    expect(uploadAttachment).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Send message' }))
    await waitFor(() => expect(startChatStream).toHaveBeenCalledTimes(1))
    expect(uploadAttachment).toHaveBeenCalledWith(expect.any(File), 'chat-one',
      { kind: 'screen_snapshot', shared_with: local.key, allow_tools: false })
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
    expect(deleteConversation).toHaveBeenCalledWith('chat-one') // No empty chat is left behind.
    fireEvent.click(screen.getByRole('button', { name: 'Send message' }))
    await waitFor(() => expect(startChatStream).toHaveBeenCalledTimes(1))
  })

  it('says how large the picture is, and lets the user choose an area or a sharper one', async () => {
    await open(); await snapshot()
    expect(await screen.findByText(/Whole screen, sent at 1024 × 576\. Small text may be unreadable/)).toBeVisible()
    fireEvent.click(screen.getByRole('checkbox', { name: /Sharper/ }))
    expect(await screen.findByText(/sent at 1686 × 948/)).toBeVisible()
    fireEvent.click(screen.getByRole('checkbox', { name: /Sharper/ }))

    const review = screen.getByRole('dialog', { hidden: true })
    fireEvent.click(within(review).getByText('Choose an area'))
    const area = within(review).getByRole('group', { name: 'Area to share', hidden: true })
    fireEvent.keyDown(area, { key: 'ArrowRight' })
    fireEvent.keyDown(area, { key: 'ArrowDown', shiftKey: true })
    fireEvent.click(within(review).getByText('Use this area'))
    expect(await screen.findByText('Part of the screen, sent at 768 × 360.')).toBeVisible()
    const [source, chosen, sharp] = vi.mocked(renderPicture).mock.lastCall!
    expect([source, sharp]).toEqual([png, false])
    expect(chosen!.x).toBeCloseTo(0.27); expect(chosen!.height).toBeCloseTo(0.52)
    expect(window.electronAPI?.captureCompanionScreen).toHaveBeenCalledTimes(1) // Nothing was taken again.
    fireEvent.click(within(review).getByText('Whole screen'))
    expect(await screen.findByText(/Whole screen, sent at/)).toBeVisible()
  })

  it('keeps the question and the snapshot when Monaw refuses to send them', async () => {
    await open()
    fireEvent.change(screen.getByRole('textbox', { name: 'Message Monaw' }), { target: { value: 'First' } })
    fireEvent.click(screen.getByRole('button', { name: 'Send message' }))
    await waitFor(() => expect(startChatStream).toHaveBeenCalledTimes(1))
    act(() => handlers().onDone({ conversation_id: 'chat-one', status: 'complete', summary: 'Hello' }))

    await snapshot()
    fireEvent.click(screen.getByRole('checkbox', { name: /Let Monaw use tools/ }))
    fireEvent.click(screen.getByRole('button', { name: 'Send message' }))
    await waitFor(() => expect(startChatStream).toHaveBeenCalledTimes(2))
    expect(vi.mocked(uploadAttachment).mock.calls[0][2]).toMatchObject({ allow_tools: true })
    vi.mocked(fetchScreenDestination).mockResolvedValue({ ...local, local: false, connection: 'OpenAI API', model_label: 'GPT-6 Luna' })
    await act(async () => vi.mocked(startChatStream).mock.calls[1][1].onError('You shared this screenshot with a different model.'))
    expect(screen.getByAltText('Screen snapshot to review before sending')).toBeVisible()
    expect(screen.getByRole('textbox', { name: 'Message Monaw' })).toHaveValue('Help me understand what’s on this screen.')
    expect(screen.getByRole('log')).not.toHaveTextContent('Snapshot shared')
    expect(await screen.findByText('GPT-6 Luna in the cloud (OpenAI API)')).toBeVisible()
    expect(discardUpload).toHaveBeenCalledWith('upload-one')
    expect(deleteConversation).not.toHaveBeenCalled() // The earlier chat stays.
  })

  it('takes no snapshot for a model that cannot read it, and checks again on request', async () => {
    vi.mocked(fetchScreenDestination).mockResolvedValue({ ...local, problem: 'qwen3 can’t read images.' })
    await open()
    fireEvent.click(screen.getByRole('button', { name: 'Help with this screen' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('qwen3 can’t read images.')
    expect(screen.getByRole('button', { name: 'Take snapshot' })).toBeDisabled()
    vi.mocked(fetchScreenDestination).mockResolvedValue({ ...local, host: '192.168.1.5' })
    fireEvent.click(screen.getByRole('button', { name: 'Check again' }))
    expect(await screen.findByText('qwen3-vl on another computer, 192.168.1.5 (Ollama)')).toBeVisible()
    expect(screen.getByRole('button', { name: 'Take snapshot' })).toBeEnabled()
  })

  it('sends a snapshot again only when asked, and forgets it with the chat', async () => {
    await open(); await snapshot()
    fireEvent.click(screen.getByRole('button', { name: 'Send message' }))
    await waitFor(() => expect(startChatStream).toHaveBeenCalledTimes(1))
    act(() => { handlers().onTurnStarted?.({} as never); handlers().onDone({ conversation_id: 'chat-one', status: 'complete', summary: 'Seen' }) })
    fireEvent.change(screen.getByRole('textbox', { name: 'Message Monaw' }), { target: { value: 'And now?' } })
    fireEvent.click(screen.getByRole('button', { name: 'Send message' }))
    await waitFor(() => expect(startChatStream).toHaveBeenCalledTimes(2))
    expect(vi.mocked(startChatStream).mock.calls[1][0].attachments).toEqual([])
    act(() => vi.mocked(startChatStream).mock.calls[1][1].onDone({ status: 'complete', summary: 'Yes' }))

    fireEvent.click(screen.getByRole('button', { name: 'Share the last snapshot again' }))
    expect(screen.getByAltText('Screen snapshot to review before sending')).toBeVisible()
    expect(await screen.findByRole('checkbox', { name: /Let Monaw use tools/ })).not.toBeChecked()
    fireEvent.click(screen.getByRole('button', { name: 'New companion chat' }))
    expect(screen.queryByRole('button', { name: 'Share the last snapshot again' })).not.toBeInTheDocument()
  })

  it('keeps no picture when the companion closes before Monaw has accepted the message', async () => {
    let hidden = () => {}
    window.electronAPI!.onCompanionHidden = listener => { hidden = listener; return () => {} }
    await open(); await snapshot()
    fireEvent.click(screen.getByRole('button', { name: 'Send message' }))
    await waitFor(() => expect(startChatStream).toHaveBeenCalledTimes(1))
    act(() => hidden())
    act(() => { handlers().onTurnStarted?.({} as never); handlers().onDone({ conversation_id: 'chat-one', status: 'complete', summary: 'Seen' }) })
    expect(screen.getByRole('log')).toHaveTextContent('Snapshot shared')
    expect(screen.queryByRole('button', { name: 'Share the last snapshot again' })).not.toBeInTheDocument()
  })

  it('reports capture denial and discards a preview when collapsing', async () => {
    await open()
    vi.mocked(window.electronAPI!.captureCompanionScreen!).mockRejectedValueOnce(new Error('Permission denied'))
    fireEvent.click(screen.getByRole('button', { name: 'Help with this screen' }))
    await waitFor(() => expect(screen.getByRole('button', { name: 'Take snapshot' })).toBeEnabled())
    fireEvent.click(screen.getByRole('button', { name: 'Take snapshot' }))
    await screen.findByText('Permission denied')
    expect(uploadAttachment).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Take snapshot' }))
    await screen.findByAltText('Screen snapshot to review before sending')
    fireEvent.click(screen.getByRole('button', { name: 'Collapse companion' }))
    await waitFor(() => expect(screen.queryByAltText('Screen snapshot to review before sending')).not.toBeInTheDocument())
  })
})

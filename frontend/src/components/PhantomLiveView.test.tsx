import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import type { Message, ToolCall } from '../hooks/useChat'
import type { RunSnapshot } from '../lib/api/runs'
import { apiFetch } from '../lib/api/client'
import { BrowserControls, PhantomLiveView } from './PhantomLiveView'

vi.mock('../lib/api/client', async importOriginal => ({
  ...await importOriginal<typeof import('../lib/api/client')>(), BASE: 'http://local', apiFetch: vi.fn(),
}))

const page = { page_id: '7', origin: 'https://studio.example' }
const opened: ToolCall = {
  id: '1', tool: 'mcp__chrome-devtools__new_page', input: '{"url":"https://studio.example/a?token=secret"}',
  status: 'ok', browserPreview: page,
}
const read = { id: '2', tool: 'mcp__chrome-devtools__take_snapshot', input: '{"pageId":7}', pending: true }
const message: Message = { id: 'reply', role: 'assistant', content: '', runId: 'live/1', streaming: true, toolCalls: [opened, read] }
const run = { run_id: message.runId, status: 'running', available_actions: ['pause'] } as RunSnapshot
const preview = () => screen.getByRole('button', { name: 'Browser preview' })
const details = () => screen.getByRole('button', { name: 'Browser details' })
const frame = (overrides = {}) => Response.json({
  available: true, image_base64: 'cG5n', mime_type: 'image/png', browser_preview: page,
  capture_mode: 'browser_live', captured_at: '2026-11-12T12:00:00Z', freshness: 'live', ...overrides,
})
const fetchFrame = vi.mocked(apiFetch)

describe('inline browser activity', () => {
  afterEach(() => { cleanup(); vi.restoreAllMocks(); fetchFrame.mockReset(); vi.useRealTimers() })

  it('closes a live preview for a handoff and requires a new opt-in after the reply', async () => {
    fetchFrame.mockImplementation(async () => frame())
    const { rerender } = render(<PhantomLiveView message={message} />)
    fireEvent.click(preview())
    expect(await screen.findByRole('img')).toBeVisible()
    rerender(<PhantomLiveView message={{ ...message,
      inputRequest: { request_id: 'q2', kind: 'handoff', question: 'Sign in to continue.' },
    }} />)
    expect(fetchFrame.mock.calls[0][1]?.signal?.aborted).toBe(true)
    expect(screen.queryByRole('img')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Browser preview' })).toBeNull()
    rerender(<PhantomLiveView message={message} />)
    expect(preview()).toHaveAttribute('aria-expanded', 'false')
    expect(fetchFrame).toHaveBeenCalledTimes(1)
  })

  it('keeps the frame opt-in, collapses with Escape and allows reopening', async () => {
    fetchFrame.mockImplementation(async () => frame())
    const { container } = render(<PhantomLiveView message={message} />)
    expect(screen.getByText('Reading the page')).toBeVisible()
    expect(screen.getByText('studio.example')).toBeVisible()
    expect(container.textContent).not.toContain('secret')
    expect(preview()).toHaveAttribute('aria-expanded', 'false')
    expect(fetchFrame).not.toHaveBeenCalled()
    fireEvent.click(preview())
    expect(await screen.findByRole('img')).toHaveAttribute('src', 'data:image/png;base64,cG5n')
    expect(fetchFrame).toHaveBeenCalledWith('http://local/api/runs/live%2F1/live-view',
      expect.objectContaining({ signal: expect.any(AbortSignal), cache: 'no-store' }))
    fireEvent.keyDown(preview(), { key: 'Escape' })
    expect(preview()).toHaveFocus()
    expect(screen.queryByRole('img')).toBeNull()
    fireEvent.click(preview())
    expect(await screen.findByRole('img')).toBeVisible()
    expect(fetchFrame).toHaveBeenCalledTimes(2)
  })

  it('does not treat a file, desktop, or fetch tool as a browser session', () => {
    for (const tool of ['fs_write', 'computer_functions_act', 'browser_fetch']) {
      const { container } = render(<PhantomLiveView message={{ ...message, toolCalls: [{ ...opened, tool }] }} />)
      expect(container).toBeEmptyDOMElement()
    }
    expect(fetchFrame).not.toHaveBeenCalled()
  })

  it('requires a bound page and invalidates it when changing targets', () => {
    for (const toolCalls of [
      [{ ...opened, browserPreview: undefined, output: JSON.stringify({ browser_preview: page }) }],
      [{ ...opened, browserPreview: { ...page, origin: 'https://user:secret@studio.example' } }],
      [opened, { ...read, input: '{"pageId":8}' }],
      [opened, { ...read, tool: 'mcp__chrome-devtools__close_page' }],
      [opened, { ...read, tool: 'mcp__chrome-devtools__navigate_page', input: '{"url":"https://other.example/"}' }],
      [opened, { ...read, tool: 'computer_functions_act' }],
    ]) {
      const { unmount } = render(<PhantomLiveView message={{ ...message, toolCalls }} />)
      expect(details()).toHaveAttribute('aria-expanded', 'false')
      expect(screen.queryByRole('button', { name: 'Browser preview' })).toBeNull()
      unmount()
    }
    expect(fetchFrame).not.toHaveBeenCalled()
  })

  it('stops polling when hidden or collapsed and never overlaps refreshes', async () => {
    vi.useFakeTimers()
    const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(false)
    fetchFrame.mockResolvedValueOnce(frame()).mockImplementation(() => new Promise(() => {}))
    render(<PhantomLiveView message={message} />)
    fireEvent.click(preview())
    await act(() => vi.advanceTimersByTimeAsync(3500))
    expect(screen.getByRole('img')).toBeVisible()
    expect(fetchFrame).toHaveBeenCalledTimes(2)
    hidden.mockReturnValue(true)
    fireEvent(document, new Event('visibilitychange'))
    expect(fetchFrame.mock.calls[1][1]?.signal?.aborted).toBe(true)
    expect(screen.queryByRole('img')).toBeNull()
    await act(() => vi.advanceTimersByTimeAsync(12000))
    expect(fetchFrame).toHaveBeenCalledTimes(2)
    hidden.mockReturnValue(false)
    fireEvent(document, new Event('visibilitychange'))
    expect(fetchFrame).toHaveBeenCalledTimes(3)
    fireEvent.click(preview())
    expect(fetchFrame.mock.calls[2][1]?.signal?.aborted).toBe(true)
    await act(() => vi.advanceTimersByTimeAsync(12000))
    expect(fetchFrame).toHaveBeenCalledTimes(3)
  })

  it('discards late frames on run switch, approval or completion', async () => {
    let release!: (response: Response) => void
    fetchFrame.mockImplementation(() => new Promise(resolve => { release = resolve }))
    const { rerender } = render(<PhantomLiveView message={message} />)
    fireEvent.click(preview())
    rerender(<PhantomLiveView message={{ ...message, runId: 'next' }} />)
    expect(fetchFrame.mock.calls[0][1]?.signal?.aborted).toBe(true)
    await act(async () => release(frame()))
    expect(screen.queryByRole('img')).toBeNull()
    expect(preview()).toHaveAttribute('aria-expanded', 'false')
    fireEvent.click(preview())
    rerender(<PhantomLiveView message={{ ...message, runId: 'next', approvals: [
      { type: 'required', ticket_id: 'a', action: 'Submit', reason: 'Review' },
    ] }} />)
    expect(fetchFrame.mock.calls[1][1]?.signal?.aborted).toBe(true)
    expect(details()).toBeVisible()
    rerender(<PhantomLiveView message={message} />)
    fireEvent.click(preview())
    rerender(<PhantomLiveView message={{ ...message, streaming: false }} />)
    expect(fetchFrame.mock.calls[2][1]?.signal?.aborted).toBe(true)
    fireEvent.click(details())
    expect(screen.getByRole('list', { name: 'Tool calls' })).toBeVisible()
    expect(fetchFrame).toHaveBeenCalledTimes(3)
  })

  it.each([{ available: false }, { capture_mode: 'desktop_live' }, { freshness: 'stale' },
    { browser_preview: { ...page, page_id: '9' } }, { browser_preview: { ...page, origin: 'https://elsewhere.example' } },
  ])('rejects unrelated or stale frames and retries on request %j', async invalid => {
    fetchFrame.mockResolvedValueOnce(frame(invalid)).mockResolvedValueOnce(frame())
    render(<PhantomLiveView message={message} />)
    fireEvent.click(preview())
    fireEvent.click(await screen.findByRole('button', { name: 'Retry' }))
    expect(await screen.findByRole('img')).toBeVisible()
    expect(fetchFrame).toHaveBeenCalledTimes(2)
  })

  it('pauses only the matching run and hides its frame before handoff', async () => {
    const onAction = vi.fn().mockResolvedValue(undefined)
    const ui = (snapshot: RunSnapshot) => <BrowserControls.Provider value={{ run: snapshot, onAction }}>
      <PhantomLiveView message={message} />
    </BrowserControls.Provider>
    fetchFrame.mockResolvedValueOnce(frame())
    const { rerender } = render(ui({ ...run, run_id: 'other' }))
    expect(screen.queryByRole('button', { name: /Pause to take over/ })).toBeNull()
    rerender(ui(run))
    fireEvent.click(preview())
    expect(await screen.findByRole('img')).toBeVisible()
    await act(async () => fireEvent.click(screen.getByRole('button', { name: /Pause to take over/ })))
    expect(onAction).toHaveBeenCalledWith('pause')
    expect(screen.queryByRole('img')).toBeNull()
    rerender(ui({ ...run, status: 'paused', available_actions: ['resume'] }))
    expect(screen.getByText(/Check the page in Chrome/)).toBeVisible()
    expect(screen.queryByRole('button', { name: 'Browser preview' })).toBeNull()
  })

  it('keeps uncertain effects visible even if a later check succeeded', () => {
    const calls = ['uncertain', 'verified'].map(status => ({
      ...read, pending: false, output: JSON.stringify({ action_outcome: { status } }),
    }))
    render(<PhantomLiveView message={{ ...message, streaming: false, toolCalls: calls }} />)
    expect(screen.getByText('Outcome uncertain')).toBeVisible()
    expect(screen.getByText(/before retrying/)).toBeVisible()
    expect(details()).toHaveAttribute('aria-expanded', 'false')
  })

  it('shows failed steps even without structured verification', () => {
    render(<PhantomLiveView message={{ ...message, streaming: false, toolCalls: [{ ...opened, status: 'error' }] }} />)
    expect(screen.getByText('1 failed')).toBeVisible()
    expect(details()).toHaveAttribute('aria-expanded', 'false')
  })
})

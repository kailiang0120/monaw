import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import type { Message } from '../../hooks/useChat'
import { fetchMessageToolCalls } from '../../lib/api/conversations'
import { ToolCallScroller } from './MessageToolActivity'
import { ReplyActivity } from './ReplyActivity'

vi.mock('../../lib/api/conversations', () => ({ fetchMessageToolCalls: vi.fn() }))

const message: Message = { id: '41', role: 'assistant', content: 'Done.' }
const browserClick = { id: '9', tool: 'mcp__chrome-devtools__click', input: '{}', status: 'ok' }

afterEach(() => {
  cleanup()
  vi.resetAllMocks()
})

describe('ReplyActivity', () => {
  it('names the running step while the reply works, then folds to a count', () => {
    const listed = { id: 'a', tool: 'fs_list', input: '{"path":"reports"}', output: '{}', pending: false, status: 'ok' }
    const running = { id: 'b', tool: 'exec', input: '{"command":"python make_slides.py"}', pending: true }
    const live: Message = { ...message, content: '', streaming: true, toolCalls: [browserClick, listed, running] }
    const { rerender } = render(<ReplyActivity message={live} />)
    const row = screen.getByRole('button', { name: /Running python make_slides\.py.*2 tool calls/ })
    fireEvent.click(row)
    const steps = within(screen.getByRole('list', { name: 'Tool calls' }))
    expect(steps.getByRole('button', { name: /Listed files reports/ })).toBeVisible()
    expect(steps.getByRole('button', { name: /Running python make_slides\.py/ })).toBeVisible()

    const plan = { id: 'c', tool: 'task_plan', input: '{"steps":[{"id":"create"}]}', pending: true }
    rerender(<ReplyActivity message={{ ...live, toolCalls: [listed, plan] }} />)
    expect(row).toHaveTextContent('Updating the plan')
    expect(row).not.toHaveTextContent('create')

    const failed = { ...running, pending: false, status: 'error', output: '{"status":"error"}' }
    rerender(<ReplyActivity message={{ ...live, toolCalls: [listed, failed] }} />)
    expect(screen.getByRole('button', { name: /Failed: python make_slides\.py.*2 tool calls/ })).toBeVisible()
    rerender(<ReplyActivity message={{ ...live, streaming: false, toolCalls: [listed, failed] }} />)
    expect(screen.getByRole('button', { name: '2 tool calls' })).toHaveAttribute('aria-expanded', 'true')
  })

  it('says the next step is being prepared when no tool has run for a while', () => {
    vi.useFakeTimers()
    try {
      const listed = { id: 'a', tool: 'fs_list', input: '{"path":"reports"}', output: '{}', pending: false, status: 'ok' }
      const live: Message = { ...message, content: '', streaming: true, toolCalls: [listed] }
      const { rerender } = render(<ReplyActivity message={live} />)
      const row = screen.getByRole('button', { name: /1 tool call/ })
      expect(row).toHaveTextContent('Listed files reports')
      act(() => { vi.advanceTimersByTime(4_000) })
      expect(row).toHaveTextContent('Preparing the next step…')
      expect(row).not.toHaveTextContent('4s')
      // A long wait is counted, without changing the name a screen reader announces.
      act(() => { vi.advanceTimersByTime(81_000) })
      expect(row).toHaveTextContent('1m 25s')
      expect(row).not.toHaveAccessibleName(/1m 25s/)

      const writing = { id: 'b', tool: 'fs_write', input: '{"path":"index.html"}', pending: true }
      rerender(<ReplyActivity message={{ ...live, toolCalls: [listed, writing] }} />)
      expect(row).toHaveTextContent('index.html')
      act(() => { vi.advanceTimersByTime(10_000) })
      expect(row).not.toHaveTextContent('Preparing')

      const wrote = { ...writing, pending: false, status: 'ok', output: '{}' }
      rerender(<ReplyActivity message={{ ...live, content: 'All set', toolCalls: [listed, wrote] }} />)
      act(() => { vi.advanceTimersByTime(10_000) })
      expect(row).not.toHaveTextContent('Preparing')
    } finally {
      vi.useRealTimers()
    }
  })

  it('summarizes file changes once a reply completes and leaves browser automation to the browser row', () => {
    const toolCalls = [
      browserClick,
      { tool: 'browser_click', input: '{}', status: 'complete' },
      { tool: 'browser_fetch', input: '{"url":"https://example.com/private"}', status: 'ok' },
      { tool: 'fs_write', input: '{"path":"src/notes.md"}', status: 'ok' },
      { tool: 'fs_delete', input: '{"path":"src/keep.md"}', status: 'denied' },
    ]
    const { container, rerender } = render(<ReplyActivity message={{ ...message, streaming: true, toolCalls }} />)
    expect(screen.queryByRole('region', { name: 'Changes in this reply' })).not.toBeInTheDocument()
    rerender(<ReplyActivity message={{ ...message, toolCalls: [browserClick] }} />)
    expect(container).toBeEmptyDOMElement()
    rerender(<ReplyActivity message={{ ...message, toolCalls }} />)
    const changes = screen.getByRole('region', { name: 'Changes in this reply' })
    expect(changes).toHaveTextContent('1 file changed')
    expect(changes).toHaveTextContent('notes.md')
    expect(changes).not.toHaveTextContent('keep.md')
    expect(screen.queryByRole('list', { name: 'Tool calls' })).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '3 tool calls' }))
    const tools = within(screen.getByRole('list', { name: 'Tool calls' }))
    expect(tools.getAllByRole('listitem')).toHaveLength(3)
    expect(tools.getByRole('button', { name: 'Read web page' })).toBeVisible()
    expect(tools.getByRole('button', { name: /Refused: delete src\/keep\.md/ })).toBeVisible()
    expect(tools.queryByText(/private/)).not.toBeInTheDocument()
  })

  it('shows host execution before expanding a command and explains the file tracking limit on demand', () => {
    const toolCall = { tool: 'exec', input: '{"command":"echo hi"}', output: 'hi', onHost: true }
    render(<ReplyActivity message={{ ...message, activityItems: [{ id: 'a', type: 'tool', toolCall }] }} />)
    expect(screen.getByText('On your PC')).toBeVisible()
    expect(screen.queryByText(/Check Changes/)).not.toBeInTheDocument()
    expect(screen.queryByLabelText('Changes in this reply')).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: /1 tool call/ }))
    expect(screen.getByText(/Check Changes/)).toBeVisible()
    expect(screen.getByRole('button', { name: /Ran echo hi/ })).toBeVisible()
  })

  it('keeps replay status visible through a review request, with human-readable step numbers', () => {
    const run = { playbookId: 'p1', name: 'Report', healedSteps: [{ step: 0, version: 2 }] }
    const { rerender } = render(<ReplyActivity message={{
      ...message, streaming: true, playbookRun: { ...run, status: 'running', match: 'semantic' },
    }} />)
    const status = screen.getByRole('status', { name: 'Playbook replay status' })
    expect(status).toHaveTextContent('Running playbook')
    expect(status).toHaveTextContent('Matched by meaning')
    rerender(<ReplyActivity message={{ ...message, playbookRun: { ...run, status: 'needs_review', failedStep: 2 } }} />)
    expect(status).toHaveTextContent('Playbook needs review at step 3')
    expect(status).toHaveTextContent('Repaired step 1 (version 2)')
    rerender(<ReplyActivity message={{ ...message, playbookRun: { ...run, status: 'error', failedStep: 0 } }} />)
    expect(status).toHaveTextContent('Playbook failed at step 1')
  })

  it('stops showing pending work as running when a stream is interrupted', () => {
    render(<ReplyActivity message={{
      ...message, streaming: false, runStatus: 'paused',
      playbookRun: { playbookId: 'p1', status: 'running', healedSteps: [] },
      toolCalls: [{ tool: 'fs_write', input: '{"path":"pending.md"}', pending: true }],
    }} />)
    expect(screen.getByText('Playbook stopped')).toBeVisible()
    expect(screen.queryByLabelText('Changes in this reply')).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '1 tool call' }))
    expect(screen.getByRole('button', { name: 'No result: write file pending.md' })).toBeVisible()
  })

  it('loads a saved preview on demand without mixing the browser and general tool groups', async () => {
    vi.mocked(fetchMessageToolCalls).mockResolvedValue([
      { id: 8, tool_name: 'fs_read', input: '{}', output: 'Complete document', status: 'ok' },
      { id: 9, tool_name: browserClick.tool, input: '{}', output: 'Browser result', status: 'ok' },
    ])
    const preview = { id: '8', tool: 'fs_read', input: '{}', output: 'Preview', previewOnly: true }
    render(<ReplyActivity message={{ ...message, toolCalls: [preview, browserClick] }} />)
    fireEvent.click(screen.getByRole('button', { name: '1 tool call' }))
    expect(fetchMessageToolCalls).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: /Read file/ }))
    expect(await screen.findByText('Complete document')).not.toBeVisible()
    fireEvent.click(screen.getByText('Technical details'))
    expect(screen.getByText('Complete document')).toBeVisible()
    expect(fetchMessageToolCalls).toHaveBeenCalledWith(41, expect.any(AbortSignal))
    expect(screen.getAllByRole('listitem')).toHaveLength(1)
    expect(screen.queryByText(/browser · click/)).not.toBeInTheDocument()
  })
})

describe('ToolCallScroller', () => {
  it('only shows a URL query when the individual browser step is opened', () => {
    const input = '{"pageId":7,"url":"https://example.com/?token=hidden","uid":"?token=hidden"}'
    render(<ToolCallScroller toolCalls={[{ ...browserClick, tool: 'mcp__chrome-devtools__navigate_page', input }]} />)
    const step = screen.getByRole('button', { name: 'Used browser · open page · Tab 7' })
    expect(step.title).not.toContain('hidden')
    expect(screen.queryByText(/token=hidden/)).not.toBeInTheDocument()
    fireEvent.click(step)
    expect(screen.getByText(/token=hidden/)).not.toBeVisible()
    fireEvent.click(screen.getByText('Technical details'))
    expect(screen.getByText(/token=hidden/)).toBeVisible()
    fireEvent.click(step)
    expect(screen.queryByText(/token=hidden/)).not.toBeInTheDocument()
  })

  it('preserves verification status and leaves truncated browser input out of the row title', () => {
    const call = { ...browserClick, input: '{"text":"sensitive', output: '{"action_outcome":{"status":"uncertain"}}' }
    render(<ToolCallScroller toolCalls={[call]} />)
    const row = screen.getByRole('button', { name: /Outcome uncertain/ })
    expect(row).not.toHaveTextContent('sensitive')
    expect(row.title).not.toContain('sensitive')
    fireEvent.click(row)
    expect(screen.getByText(/Inspect the current page/)).toBeVisible()
  })

  it('retries failed loads and keeps previews if full details are unavailable', async () => {
    vi.mocked(fetchMessageToolCalls).mockRejectedValueOnce(new Error('Offline')).mockResolvedValueOnce([])
    render(<ToolCallScroller messageId="41" toolCalls={[{ ...browserClick, output: 'Preview', previewOnly: true }]} />)
    const row = screen.getByRole('button', { name: /browser · click/ })
    fireEvent.click(row)
    expect(await screen.findByText('Offline')).toBeVisible()
    fireEvent.click(row)
    fireEvent.click(row)
    expect(await screen.findByText('Only a preview is available for this call.')).toBeVisible()
    fireEvent.click(screen.getByText('Technical details'))
    expect(screen.getByText('Preview')).toBeVisible()
    expect(fetchMessageToolCalls).toHaveBeenCalledTimes(2)
  })
})

it('says why a call did not finish, also from a shortened history preview', () => {
  const call = (id: string, output: string, status = 'error') => ({ id, tool: `tool_${id}`, input: '{}', output, status })
  render(<ToolCallScroller toolCalls={[
    call('a', '{"status": "denied", "reason_code": "user_denied", "reason": "' + 'x'.repeat(1300)),
    call('b', '{"status": "denied", "reason_code": "action_not_allowed"}'),
    call('c', '{"status": "error", "reason_code": "approval_timed_out"}'),
    call('d', '{"status": "error", "reason_code": "tool_timeout"}'),
    call('e', '{"status": "cancelled"}', 'cancelled'),
    call('f', '{"status": "denied", "reason_code": "approval_unavailable"}'),
    call('g', '{"is_error": true}'),
  ]} />)
  for (const label of ['You rejected: tool a', 'Refused: tool b', 'No approval in time: tool c', 'Timed out: tool d',
    'Stopped: tool e', 'Could not ask for approval: tool f', 'Failed: tool g']) {
    expect(screen.getByRole('button', { name: label })).toBeVisible()
  }
})

it('keeps an unverified browser action marked after a reload', () => {
  render(<ToolCallScroller toolCalls={[{ ...browserClick, output: '{"content": [cut', previewOnly: true,
    browserOutcome: { status: 'uncertain' } }]} />)
  expect(screen.getByText('Outcome uncertain')).toBeVisible()
})

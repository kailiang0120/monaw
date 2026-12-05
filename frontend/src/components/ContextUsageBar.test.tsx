import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ContextUsage } from '../lib/api/types'
import { ContextUsageBar } from './ContextUsageBar'

const sampleUsage: ContextUsage = {
  used: 20_000,
  limit: 256_000,
  compaction_at: 237_000,
  percentage: 8,
  free_tokens: 236_000,
  compaction_buffer_tokens: 19_000,
  tool_call_count: 3,
  loaded_tool_count: 5,
  estimator: 'tiktoken',
  notes: '',
  breakdown: [
    { key: 'messages', label: 'Messages', tokens: 1_800, percentage: 1, kind: 'used', detail: '', count: 2 },
    { key: 'runtime_prompt', label: 'Runtime prompt', tokens: 5_200, percentage: 2, kind: 'used', detail: '', count: 1 },
    { key: 'builtin_tools', label: 'Built-in tools', tokens: 13_000, percentage: 5, kind: 'used', detail: '', count: 3 },
  ],
}

describe('ContextUsageBar', () => {
  afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
  })

  it('opens the redesigned breakdown popover, triggers Auto compact, and closes on activation', () => {
    const onCompact = vi.fn()
    render(<ContextUsageBar usage={sampleUsage} onCompact={onCompact} />)

    const trigger = screen.getByRole('button', { name: /Context usage 8%/ })
    fireEvent.click(trigger)

    expect(screen.getByText('Context window')).toBeInTheDocument()
    expect(screen.getByText('Plenty of room')).toBeInTheDocument()
    expect(screen.getByText('20k / 256k')).toBeInTheDocument()
    expect(screen.getByText('Auto at 237k')).toBeInTheDocument()
    expect(screen.getByText('Messages')).toBeInTheDocument()
    expect(screen.getByText('System')).toBeInTheDocument()
    expect(screen.getByText('Tools')).toBeInTheDocument()
    expect(screen.getByText('3 calls')).toBeInTheDocument()
    expect(screen.getByText('Free')).toBeInTheDocument()

    const compactButton = screen.getByRole('button', { name: 'Auto compact' })
    fireEvent.click(compactButton)

    expect(onCompact).toHaveBeenCalledTimes(1)
    expect(screen.queryByText('Context window')).not.toBeInTheDocument()
  })

  it('respects compactDisabled and closes on Escape returning focus to the ring button', () => {
    render(<ContextUsageBar usage={sampleUsage} onCompact={vi.fn()} compactDisabled />)

    const trigger = screen.getByRole('button', { name: /Context usage 8%/ })
    fireEvent.click(trigger)

    expect(screen.getByRole('button', { name: 'Auto compact' })).toBeDisabled()

    fireEvent.keyDown(window, { key: 'Escape' })
    expect(screen.queryByText('Context window')).not.toBeInTheDocument()
    expect(trigger).toHaveFocus()
  })
})

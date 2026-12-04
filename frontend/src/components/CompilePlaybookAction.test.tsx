import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { compilePlaybookFromRun } from '../lib/api/playbooks'
import type { RunSnapshot } from '../lib/api/runs'
import { CompilePlaybookAction } from './CompilePlaybookAction'

vi.mock('../lib/api/playbooks', () => ({ compilePlaybookFromRun: vi.fn() }))

const run = { run_id: 'run-compile' } as RunSnapshot
const saved = {
  id: 'book-1', name: 'Find invoices', trigger_intent: 'Find invoices', trigger_examples: [], version: 1,
  success_count: 0, last_healed_at: null, parameters_schema: { type: 'object', properties: {} }, steps: [],
}

describe('CompilePlaybookAction', () => {
  afterEach(() => { cleanup(); vi.clearAllMocks() })

  it('compiles the exact completed run and reports the saved record', async () => {
    vi.mocked(compilePlaybookFromRun).mockResolvedValue(saved)
    const onSaved = vi.fn()
    render(<CompilePlaybookAction run={run} prompt="Find invoices" onSaved={onSaved} />)
    fireEvent.click(screen.getByRole('button', { name: 'Compile as Playbook' }))
    fireEvent.click(screen.getByRole('button', { name: 'Compile' }))
    await waitFor(() => expect(compilePlaybookFromRun).toHaveBeenCalledWith('run-compile', 'Find invoices', 'Find invoices'))
    expect(onSaved).toHaveBeenCalledWith(saved)
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })

  it.each([
    ['No recent successful tool trace is available for this run', 'No recent successful tool trace'],
    ['This run cannot be compiled: Unsupported tool was used: computer_functions_act', 'This run cannot be compiled'],
  ])('shows backend compile error: %s', async (message, visibleText) => {
    vi.mocked(compilePlaybookFromRun).mockRejectedValue(new Error(message))
    render(<CompilePlaybookAction run={run} prompt="Find invoices" onSaved={vi.fn()} />)
    fireEvent.click(screen.getByRole('button', { name: 'Compile as Playbook' }))
    fireEvent.click(screen.getByRole('button', { name: 'Compile' }))
    expect(await screen.findByRole('alert')).toHaveTextContent(visibleText)
    expect(screen.getByRole('dialog')).toBeInTheDocument()
  })

  it('closes on Escape when not busy', () => {
    render(<CompilePlaybookAction run={run} prompt="Find invoices" onSaved={vi.fn()} />)
    fireEvent.click(screen.getByRole('button', { name: 'Compile as Playbook' }))
    expect(screen.getByRole('dialog')).toBeInTheDocument()
    fireEvent.keyDown(document.activeElement ?? window, { key: 'Escape' })
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })
})

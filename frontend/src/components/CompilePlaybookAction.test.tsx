import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { compilePlaybookFromRun, fetchPlaybookCompileEligibility } from '../lib/api/playbooks'
import type { RunSnapshot } from '../lib/api/runs'
import { CompilePlaybookAction } from './CompilePlaybookAction'

vi.mock('../lib/api/playbooks', () => ({ compilePlaybookFromRun: vi.fn(), fetchPlaybookCompileEligibility: vi.fn() }))

const run = { run_id: 'run-compile', status: 'completed' } as RunSnapshot
const saved = {
  id: 'book-1', name: 'Find invoices', trigger_intent: 'Find invoices', trigger_examples: [], version: 1,
  success_count: 0, last_healed_at: null, parameters_schema: { type: 'object', properties: {} }, steps: [],
}

const more = () => screen.getByRole('button', { name: 'More reply actions' })
const eligible = { eligible: true, reason: '' }

async function openForm() {
  vi.mocked(fetchPlaybookCompileEligibility).mockResolvedValue(eligible)
  fireEvent.click(more())
  fireEvent.click(await screen.findByRole('button', { name: 'Save as playbook' }))
}

describe('CompilePlaybookAction', () => {
  afterEach(() => { cleanup(); vi.clearAllMocks() })

  it('only checks when asked, and explains why a run cannot be saved', async () => {
    vi.mocked(fetchPlaybookCompileEligibility).mockResolvedValue({ eligible: false, reason: 'No successful trace' })
    render(<CompilePlaybookAction run={run} prompt="Find invoices" onSaved={vi.fn()} />)
    expect(fetchPlaybookCompileEligibility).not.toHaveBeenCalled()
    fireEvent.click(more())
    expect(await screen.findByText('No successful trace')).toBeVisible()
    expect(fetchPlaybookCompileEligibility).toHaveBeenCalledWith(run.run_id, expect.any(AbortSignal))
    expect(screen.queryByRole('button', { name: 'Save as playbook' })).not.toBeInTheDocument()
    expect(compilePlaybookFromRun).not.toHaveBeenCalled()
  })

  it('retries failed checks without submitting and closes the menu with Escape', async () => {
    vi.mocked(fetchPlaybookCompileEligibility).mockRejectedValueOnce(new Error('Offline')).mockResolvedValue(eligible)
    render(<CompilePlaybookAction run={run} prompt="Find invoices" onSaved={vi.fn()} />)
    fireEvent.click(more())
    expect(await screen.findByRole('alert')).toHaveTextContent('Offline')
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
    expect(more()).toHaveFocus()
    fireEvent.keyDown(await screen.findByRole('button', { name: 'Save as playbook' }), { key: 'Escape' })
    expect(more()).toHaveAttribute('aria-expanded', 'false')
    expect(more()).toHaveFocus()
    expect(compilePlaybookFromRun).not.toHaveBeenCalled()
  })

  it('cancels a pending check when the menu closes', () => {
    vi.mocked(fetchPlaybookCompileEligibility).mockReturnValueOnce(new Promise(() => {}))
    render(<CompilePlaybookAction run={run} prompt="Find invoices" onSaved={vi.fn()} />)
    fireEvent.click(more())
    const [, signal] = vi.mocked(fetchPlaybookCompileEligibility).mock.calls[0]
    expect(screen.getByRole('status')).toHaveTextContent('Checking')
    fireEvent.click(more())
    expect(signal?.aborted).toBe(true)
  })

  it('compiles the exact completed run and reports the saved record', async () => {
    vi.mocked(compilePlaybookFromRun).mockResolvedValue(saved)
    const onSaved = vi.fn()
    render(<CompilePlaybookAction run={run} prompt="Find invoices" onSaved={onSaved} />)
    await openForm()
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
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
    await openForm()
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    expect(await screen.findByRole('alert')).toHaveTextContent(visibleText)
    expect(screen.getByRole('dialog')).toBeInTheDocument()
  })

  it('closes on Escape when not busy', async () => {
    render(<CompilePlaybookAction run={run} prompt="Find invoices" onSaved={vi.fn()} />)
    await openForm()
    expect(screen.getByRole('dialog')).toBeInTheDocument()
    expect(screen.getByRole('textbox', { name: 'Name' })).toHaveFocus()
    fireEvent.keyDown(document.activeElement ?? window, { key: 'Escape' })
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(more()).toHaveFocus()
  })
})

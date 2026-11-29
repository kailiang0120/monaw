import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { deletePlaybook, exportPlaybook, fetchPlaybook, fetchPlaybooks, importPlaybook, type Playbook, type PlaybookSummary } from '../../lib/api/playbooks'
import { PlaybooksDialog } from './PlaybooksDialog'

vi.mock('../../lib/api/playbooks', () => ({
  deletePlaybook: vi.fn(), exportPlaybook: vi.fn(), fetchPlaybook: vi.fn(), fetchPlaybooks: vi.fn(), importPlaybook: vi.fn(),
}))

const one: Playbook = {
  id: 'book-one', name: 'One', trigger_intent: 'Generate the report', version: 1, success_count: 2,
  last_healed_at: null, parameters_schema: { type: 'object', properties: {} },
  steps: [{ step_id: 'step_1', tool: 'browser_fetch', description: 'Load report' }],
}
const two: Playbook = { ...one, id: 'book-two', name: 'Two', version: 2 }
const summaries: PlaybookSummary[] = [one, two]

describe('PlaybooksDialog', () => {
  afterEach(() => { cleanup(); vi.clearAllMocks() })

  it('runs the selected playbook by ID even when trigger intents duplicate', async () => {
    vi.mocked(fetchPlaybooks).mockResolvedValue(summaries)
    vi.mocked(fetchPlaybook).mockResolvedValue(two)
    const onRunPlaybook = vi.fn()
    const onClose = vi.fn()
    render(<PlaybooksDialog onClose={onClose} onRunPlaybook={onRunPlaybook} />)
    fireEvent.click((await screen.findByText('Two')).closest('button')!)
    expect(await screen.findByText('Load report')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Run playbook' }))
    expect(onRunPlaybook).toHaveBeenCalledWith(two, {})
    expect(onClose).toHaveBeenCalled()
  })

  it('collects and types string, number, integer and boolean parameters for replay', async () => {
    vi.mocked(fetchPlaybooks).mockResolvedValue([summaries[0]])
    vi.mocked(fetchPlaybook).mockResolvedValue({ ...one, parameters_schema: { type: 'object', properties: {
      date: { type: 'string' }, amount: { type: 'number' }, count: { type: 'integer' }, includeArchived: { type: 'boolean' },
    }, required: ['date', 'amount', 'count', 'includeArchived'] } })
    const onRunPlaybook = vi.fn()
    render(<PlaybooksDialog onClose={vi.fn()} onRunPlaybook={onRunPlaybook} />)
    fireEvent.click((await screen.findByText('One')).closest('button')!)
    fireEvent.change(await screen.findByLabelText('date *'), { target: { value: '2026-11-12' } })
    fireEvent.change(screen.getByLabelText('amount *'), { target: { value: '3.5' } })
    fireEvent.change(screen.getByLabelText('count *'), { target: { value: '4' } })
    fireEvent.click(screen.getByLabelText('includeArchived *'))
    fireEvent.click(screen.getByRole('button', { name: 'Run playbook' }))
    expect(onRunPlaybook).toHaveBeenCalledWith(expect.objectContaining({ id: 'book-one' }), {
      date: '2026-11-12', amount: 3.5, count: 4, includeArchived: true,
    })
  })

  it('keeps the selected playbook open and reports invalid required parameters', async () => {
    vi.mocked(fetchPlaybooks).mockResolvedValue([summaries[0]])
    vi.mocked(fetchPlaybook).mockResolvedValue({ ...one, parameters_schema: { type: 'object', properties: { count: { type: 'integer' } }, required: ['count'] } })
    const onRunPlaybook = vi.fn()
    render(<PlaybooksDialog onClose={vi.fn()} onRunPlaybook={onRunPlaybook} />)
    fireEvent.click((await screen.findByText('One')).closest('button')!)
    fireEvent.change(await screen.findByLabelText('count *'), { target: { value: '2.4' } })
    fireEvent.click(screen.getByRole('button', { name: 'Run playbook' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('must be an integer')
    expect(onRunPlaybook).not.toHaveBeenCalled()
  })

  it('surfaces library API errors', async () => {
    vi.mocked(fetchPlaybooks).mockRejectedValue(new Error('Playbook service offline'))
    render(<PlaybooksDialog onClose={vi.fn()} onRunPlaybook={vi.fn()} />)
    expect(await screen.findByRole('alert')).toHaveTextContent('Playbook service offline')
  })

  it('imports the supplied JSON and refreshes to the created record', async () => {
    vi.mocked(fetchPlaybooks).mockResolvedValueOnce([]).mockResolvedValueOnce([one])
    vi.mocked(importPlaybook).mockResolvedValue(one)
    vi.mocked(fetchPlaybook).mockResolvedValue(one)
    render(<PlaybooksDialog onClose={vi.fn()} onRunPlaybook={vi.fn()} />)
    await screen.findByText('No playbooks saved yet.')
    const json = JSON.stringify({ name: one.name, trigger_intent: one.trigger_intent, parameters_schema: one.parameters_schema, steps: one.steps })
    fireEvent.change(screen.getByLabelText('Import playbook JSON'), { target: { value: json } })
    fireEvent.click(screen.getByRole('button', { name: 'Import' }))
    await waitFor(() => expect(importPlaybook).toHaveBeenCalledWith(JSON.parse(json)))
    expect(await screen.findByText('Playbook imported.')).toBeInTheDocument()
    expect(screen.getByText('Load report')).toBeInTheDocument()
  })
})

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { deletePlaybook, exportPlaybook, fetchPlaybook, fetchPlaybooks, importPlaybook, updatePlaybookDateDefaults, updatePlaybookSemanticRouting, updatePlaybookTriggers, type Playbook, type PlaybookSummary } from '../../lib/api/playbooks'
import { mockNativeDialog } from '../../test/nativeDialog'
import { PlaybooksDialog } from './PlaybooksDialog'

vi.mock('../../lib/api/playbooks', () => ({
  deletePlaybook: vi.fn(), exportPlaybook: vi.fn(), fetchPlaybook: vi.fn(), fetchPlaybooks: vi.fn(), importPlaybook: vi.fn(), updatePlaybookDateDefaults: vi.fn(), updatePlaybookSemanticRouting: vi.fn(), updatePlaybookTriggers: vi.fn(),
}))

const one: Playbook = {
  id: 'book-one', name: 'One', trigger_intent: 'Generate the report', trigger_examples: [], version: 1, success_count: 2,
  last_healed_at: null, parameters_schema: { type: 'object', properties: {} },
  steps: [{ step_id: 'step_1', tool: 'browser_fetch', description: 'Load report' }],
}
const two: Playbook = { ...one, id: 'book-two', name: 'Two', version: 2 }
const summaries: PlaybookSummary[] = [one, two]

describe('PlaybooksDialog', () => {
  let restoreDialog: (() => void) | undefined
  beforeEach(() => { restoreDialog = mockNativeDialog() })
  afterEach(() => { restoreDialog?.(); cleanup(); vi.clearAllMocks() })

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

  it('allows automatic dates to be omitted or explicitly overridden', async () => {
    const daily: Playbook = { ...one, parameters_schema: { type: 'object', properties: {
      report_date: { type: 'string', format: 'date', 'x-monaw-source': 'utc_date' },
    }, required: ['report_date'] } }
    vi.mocked(fetchPlaybooks).mockResolvedValue([one])
    vi.mocked(fetchPlaybook).mockResolvedValue(daily)
    const onRunPlaybook = vi.fn()
    render(<PlaybooksDialog onClose={vi.fn()} onRunPlaybook={onRunPlaybook} />)
    fireEvent.click((await screen.findByText('One')).closest('button')!)
    const field = await screen.findByLabelText(/^report_date/)
    expect(screen.getByText(/Defaults to today \(UTC\)/)).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Run playbook' }))
    expect(onRunPlaybook).toHaveBeenLastCalledWith(daily, {})
    fireEvent.change(field, { target: { value: '2026-01-02' } })
    fireEvent.click(screen.getByRole('button', { name: 'Run playbook' }))
    expect(onRunPlaybook).toHaveBeenLastCalledWith(daily, { report_date: '2026-01-02' })
  })

  it('configures a date default using the saved playbook version', async () => {
    const manual: Playbook = { ...one, parameters_schema: { type: 'object', properties: {
      report_date: { type: 'string', format: 'date' },
    }, required: ['report_date'] } }
    const updated: Playbook = { ...manual, version: 2, parameters_schema: { type: 'object', properties: {
      report_date: { type: 'string', format: 'date', 'x-monaw-source': 'utc_date' },
    }, required: ['report_date'] } }
    vi.mocked(fetchPlaybooks).mockResolvedValue([one])
    vi.mocked(fetchPlaybook).mockResolvedValue(manual)
    vi.mocked(updatePlaybookDateDefaults).mockResolvedValueOnce(updated)
      .mockRejectedValueOnce(new Error('Version conflict; reload before saving'))
    render(<PlaybooksDialog onClose={vi.fn()} onRunPlaybook={vi.fn()} />)
    fireEvent.click((await screen.findByText('One')).closest('button')!)
    const trigger = await screen.findByRole('button', { name: 'Date default for report_date' })
    fireEvent.click(trigger)
    fireEvent.click(screen.getByRole('option', { name: 'Today, UTC' }))
    fireEvent.click(screen.getByRole('button', { name: 'Save date defaults' }))
    expect(await screen.findByRole('status')).toHaveTextContent('Date defaults saved')
    expect(updatePlaybookDateDefaults).toHaveBeenCalledWith('book-one', 1, { report_date: 'utc_date' })
    expect(screen.getByText(/Defaults to today \(UTC\)/)).toBeInTheDocument()
    fireEvent.click(trigger)
    fireEvent.click(screen.getByRole('option', { name: 'Today, device local time' }))
    fireEvent.click(screen.getByRole('button', { name: 'Save date defaults' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Version conflict')
    expect(trigger).toHaveFocus()
    expect(updatePlaybookDateDefaults).toHaveBeenLastCalledWith('book-one', 2, { report_date: 'local_date' })
  })

  it('surfaces library API errors', async () => {
    vi.mocked(fetchPlaybooks).mockRejectedValue(new Error('Playbook service offline'))
    render(<PlaybooksDialog onClose={vi.fn()} onRunPlaybook={vi.fn()} />)
    expect(await screen.findByRole('alert')).toHaveTextContent('Playbook service offline')
  })

  it('saves meaning-based matching only after explicit submission and reports conflicts', async () => {
    vi.mocked(fetchPlaybooks).mockResolvedValue([one])
    vi.mocked(fetchPlaybook).mockResolvedValue(one)
    vi.mocked(updatePlaybookSemanticRouting).mockResolvedValueOnce({ ...one, version: 2, parameters_schema: { ...one.parameters_schema, 'x-monaw-semantic-routing': true } })
      .mockRejectedValueOnce(new Error('Version conflict; reload before saving'))
    render(<PlaybooksDialog onClose={vi.fn()} onRunPlaybook={vi.fn()} />)
    fireEvent.click((await screen.findByText('One')).closest('button')!)
    const field = await screen.findByLabelText('Enable meaning-based matching for this playbook')
    expect(field).not.toBeChecked()
    fireEvent.click(field)
    expect(updatePlaybookSemanticRouting).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Save matching preference' }))
    expect(await screen.findByRole('status')).toHaveTextContent('Meaning-based matching saved')
    expect(updatePlaybookSemanticRouting).toHaveBeenCalledWith('book-one', 1, true)
    fireEvent.click(field)
    fireEvent.click(screen.getByRole('button', { name: 'Save matching preference' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Version conflict')
    expect(field).toHaveFocus()
    expect(updatePlaybookSemanticRouting).toHaveBeenLastCalledWith('book-one', 2, false)
    vi.mocked(fetchPlaybook).mockResolvedValueOnce({ ...one, version: 3, parameters_schema: { ...one.parameters_schema, 'x-monaw-semantic-routing': true } })
    fireEvent.click(screen.getByRole('button', { name: 'Refresh playbooks' }))
    await waitFor(() => expect(field).toBeChecked())
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it('saves additional phrases using the selected version and reports conflicts', async () => {
    vi.mocked(fetchPlaybooks).mockResolvedValue([one])
    vi.mocked(fetchPlaybook).mockResolvedValue(one)
    vi.mocked(updatePlaybookTriggers).mockResolvedValueOnce({ ...one, version: 2, trigger_examples: ['Make the report', 'Create a report'] })
      .mockRejectedValueOnce(new Error('Version conflict; reload before saving'))
    render(<PlaybooksDialog onClose={vi.fn()} onRunPlaybook={vi.fn()} />)
    fireEvent.click((await screen.findByText('One')).closest('button')!)
    const field = await screen.findByRole('textbox', { name: 'Additional trigger phrases' })
    fireEvent.change(field, { target: { value: 'Make the report\nCreate a report' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save trigger phrases' }))
    expect(await screen.findByRole('status')).toHaveTextContent('Trigger examples saved')
    expect(updatePlaybookTriggers).toHaveBeenCalledWith('book-one', 1, ['Make the report', 'Create a report'])
    fireEvent.change(field, { target: { value: 'Another request' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save trigger phrases' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Version conflict')
    expect(field).toHaveAttribute('aria-invalid', 'true')
    expect(field).toHaveFocus()
    expect(updatePlaybookTriggers).toHaveBeenLastCalledWith('book-one', 2, ['Another request'])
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

  it('closes on Escape and confirms playbook deletion via MessageDialog instead of window.confirm', async () => {
    vi.mocked(fetchPlaybooks).mockResolvedValue([one])
    vi.mocked(fetchPlaybook).mockResolvedValue(one)
    vi.mocked(deletePlaybook).mockResolvedValue(undefined as never)
    const confirmSpy = vi.spyOn(window, 'confirm')
    const onClose = vi.fn()
    render(<PlaybooksDialog onClose={onClose} onRunPlaybook={vi.fn()} />)
    fireEvent.click((await screen.findByText('One')).closest('button')!)
    await screen.findByText('Load report')

    fireEvent.click(screen.getByRole('button', { name: 'Delete playbook' }))
    expect(confirmSpy).not.toHaveBeenCalled()
    expect(screen.getByText('Delete playbook?')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(deletePlaybook).not.toHaveBeenCalled()

    fireEvent.click(screen.getByRole('button', { name: 'Delete playbook' }))
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }))
    await waitFor(() => expect(deletePlaybook).toHaveBeenCalledWith('book-one'))

    fireEvent.keyDown(document.activeElement ?? window, { key: 'Escape' })
    expect(onClose).toHaveBeenCalledTimes(1)
  })
})

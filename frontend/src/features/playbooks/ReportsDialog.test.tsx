import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import * as reports from '../../lib/api/reports'
import { fetchRun, fetchRunOperations, type RunOperation, type RunSnapshot } from '../../lib/api/runs'
import { fetchUndoCapability, previewUndoFileMutation, undoFileMutation } from '../../lib/api/fileMutations'
import { initialConfig, resolveName } from './ReportSources'
import { ReportsDialog } from './ReportsDialog'

vi.mock('../../lib/api/reports', async importOriginal => ({
  ...await importOriginal<typeof import('../../lib/api/reports')>(),
  library: vi.fn(),
  runTrial: vi.fn(),
  saveVersion: vi.fn(),
  history: vi.fn(),
  loadResult: vi.fn(),
  download: vi.fn(),
}))
vi.mock('../../lib/api/runs', () => ({ fetchRun: vi.fn(), fetchRunOperations: vi.fn() }))
vi.mock('../../lib/api/fileMutations', () => ({
  fetchUndoCapability: vi.fn(), previewUndoFileMutation: vi.fn(), undoFileMutation: vi.fn(),
}))

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

const row = { row: 3, sku: 'TEA-06', location: 'WH1', quantity: '12', unit: 'each', date: '2026-12-10', supplier: '' }
function result(): reports.ReportResult {
  return {
    id: 'first', input_id: 'checked-input', workflow_id: 'draft', base_version: 0, business_date: row.date,
    summary: 'One to review', config: initialConfig(true), counts: { review: 1 }, baseline: '', output: '',
    evidence: { rows: 1, sha256: 'test' }, one_off: false, duplicate: false,
    sources: { shop: 'shop.csv', warehouse: 'warehouse.csv' },
    findings: [{
      sku: row.sku, location: row.location, status: 'review', reason: 'How many each per case?', change: '',
      shop: [row], warehouse: [{ ...row, quantity: '2', unit: 'case' }],
      rules: [{ id: 'pack-id', label: 'How many each per case?', value: null, remember: false, kind: 'pack' }],
    }],
  }
}

describe('Report comparison', () => {
  it('previews a conversion and clears temporary decisions on the next business date', async () => {
    vi.mocked(reports.library).mockResolvedValue({ versions: [], workspace_dir: 'C:\\Reports' })
    const once = result()
    once.id = 'second'
    once.one_off = true
    once.findings[0].rules[0].value = 6
    once.findings[0].status = 'match'
    vi.mocked(reports.runTrial).mockResolvedValueOnce(result()).mockResolvedValueOnce(once).mockResolvedValueOnce(result())
    render(<ReportsDialog onClose={vi.fn()} />)
    const compare = screen.getByRole('button', { name: 'Compare reports' })
    await waitFor(() => expect(compare).toBeEnabled())
    fireEvent.click(compare)
    const details = (await screen.findByText('TEA-06')).closest('summary')!
    fireEvent.click(details)
    fireEvent.change(screen.getByRole('spinbutton'), { target: { value: '6' } })
    expect(screen.getByText('2 × 6 = 12 each')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Apply once' }))
    await screen.findByText(/One-time rules expire/)
    expect(reports.runTrial).toHaveBeenLastCalledWith(expect.objectContaining({
      decisions: { 'pack-id': { value: 6, remember: false } }, input_id: 'checked-input', previous_run: 'first',
    }))
    expect(screen.queryByRole('button', { name: 'Save as workflow' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Run day 2' }))
    await waitFor(() => expect(reports.runTrial).toHaveBeenLastCalledWith(expect.objectContaining({
      business_date: '2026-12-11', decisions: {}, previous_run: 'second',
    })))
  })

  it('discards the previous success display when new input is missing', async () => {
    vi.mocked(reports.library).mockResolvedValue({ versions: [], workspace_dir: 'C:\\Reports' })
    vi.mocked(reports.runTrial).mockResolvedValueOnce(result()).mockRejectedValueOnce(new Error('Missing warehouse report'))
    render(<ReportsDialog onClose={vi.fn()} />)
    const compare = screen.getByRole('button', { name: 'Compare reports' })
    await waitFor(() => expect(compare).toBeEnabled())
    fireEvent.click(compare)
    fireEvent.click(await screen.findByRole('button', { name: 'Run day 2' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Missing warehouse report')
    expect(screen.queryByText('Verified CSV')).toBeNull()
  })

  it('previews date templates with the task zone across month and daylight-saving boundaries', () => {
    const instant = new Date('2026-03-01T00:01:00Z')
    expect(reports.businessDate('America/New_York', 0, instant)).toBe('2026-02-28')
    expect(reports.businessDate('Asia/Kuala_Lumpur', 0, instant)).toBe('2026-03-01')
    const date = reports.businessDate('America/New_York', -1, new Date('2026-03-09T04:01:00Z'))
    expect(resolveName('{date}/report-{date}.csv', date)).toBe('2026-03-08/report-2026-03-08.csv')
  })
})

describe('CSV export recovery', () => {
  const config = initialConfig(false, 'C:\\Reports')
  const version = { workflow_id: 'inventory', version: 1, verified_run: 'first', name: 'Daily inventory', config, schedule_ready: true }
  const link: reports.ExportRun = { run_id: 'run-1', operation_id: 'write-1', conversation_id: 'export-chat', source: 'desktop' }
  const exported = { ...result(), config, output: 'inventory.csv', export_run: link }
  const snapshot: RunSnapshot = {
    run_id: link.run_id, conversation_id: link.conversation_id, revision: 6, attempt: 1,
    status: 'completed', reason_code: null, available_actions: ['inspect'], last_seq: 7,
    created_at: row.date, updated_at: row.date, finished_at: row.date,
  }
  const operation: RunOperation = {
    run_id: link.run_id, operation_id: link.operation_id, operation_kind: 'file_write',
    sequence: 2, attempt: 1, related_operation_id: null, effect_class: 'verifiable_write',
    status: 'verified', reason_code: null, input_summary: { path: exported.output },
    evidence: {}, snapshot_available: true, created_at: row.date, updated_at: row.date,
  }
  function mockExport() {
    vi.mocked(fetchRun).mockResolvedValue(snapshot)
    vi.mocked(fetchRunOperations).mockResolvedValue({
      run_id: link.run_id, conversation_id: link.conversation_id, next_sequence: 2, has_more: false,
      operations: [{ ...operation, operation_id: 'other', input_summary: { path: 'other.csv' } }, operation],
    })
    vi.mocked(fetchUndoCapability).mockResolvedValue({
      run_id: link.run_id, operation_id: link.operation_id, revision: snapshot.revision, status: 'available', reason_code: null,
    })
  }
  async function openHistory(report: reports.ReportResult) {
    vi.mocked(reports.library).mockResolvedValue({ workspace_dir: config.workspace_dir, versions: [version] })
    vi.mocked(reports.history).mockResolvedValue([report])
    vi.mocked(reports.loadResult).mockResolvedValue(report)
    const onOpenExportChat = vi.fn()
    render(<ReportsDialog initialBinding={reports.bindingOf(version)} onClose={vi.fn()} onOpenExportChat={onOpenExportChat} />)
    fireEvent.click(await screen.findByRole('button', { name: 'History' }))
    fireEvent.click(await screen.findByRole('button', { name: report.summary }))
    await screen.findByRole('heading', { name: 'Past comparison' })
    return onOpenExportChat
  }

  it('confirms only the exact CSV write and retains the verified download after removal', async () => {
    mockExport()
    vi.mocked(reports.library).mockResolvedValue({ workspace_dir: config.workspace_dir, versions: [] })
    vi.mocked(reports.runTrial).mockResolvedValueOnce(exported)
    vi.mocked(previewUndoFileMutation).mockResolvedValueOnce({
      ...link, revision: snapshot.revision, confirmation_id: 'signed-confirmation', operation: 'file_write',
      expires_in_seconds: 300, files: [{ path: exported.output, role: 'target', action: 'remove',
        before: { exists: true }, after: { exists: false }, preview: {} }],
    })
    vi.mocked(undoFileMutation).mockResolvedValueOnce({
      ...link, undo_operation_id: 'undo-1', status: 'undone', reason_code: null, evidence: {},
    })
    vi.mocked(reports.download).mockResolvedValueOnce(undefined)
    render(<ReportsDialog onClose={vi.fn()} />)
    const local = screen.getByRole('button', { name: 'Local files' })
    await waitFor(() => expect(local).toBeEnabled())
    fireEvent.click(local)
    fireEvent.click(screen.getByRole('button', { name: 'Compare and save CSV' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Undo' }))
    expect(screen.queryByText('other.csv')).toBeNull()
    expect(fetchUndoCapability).toHaveBeenCalledTimes(1)
    expect(fetchUndoCapability).toHaveBeenCalledWith(link.operation_id, link.run_id, link.conversation_id, expect.any(AbortSignal))
    await screen.findByRole('group', { name: 'Undo confirmation preview' })
    expect(undoFileMutation).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Undo' }))
    await screen.findByText('CSV removed. You can still download the verified result.')
    expect(undoFileMutation).toHaveBeenCalledWith(link.operation_id, {
      run_id: link.run_id, conversation_id: link.conversation_id,
      expected_revision: snapshot.revision, confirmation_id: 'signed-confirmation',
    })
    expect(screen.queryByText(/Saved to/)).toBeNull()
    expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Download CSV' }))
    await waitFor(() => expect(reports.download).toHaveBeenCalledWith({ ...exported, output_undone: true }))
  })

  it('loads the original desktop run from history and opens its conversation', async () => {
    mockExport()
    const openChat = await openHistory(exported)
    await screen.findByRole('button', { name: 'Undo' })
    expect(fetchRun).toHaveBeenCalledWith(link.run_id, expect.any(AbortSignal))
    fireEvent.click(screen.getByRole('button', { name: 'Open export chat' }))
    expect(openChat).toHaveBeenCalledWith(link.conversation_id)
  })

  it('keeps the result readable when the run belongs to a different conversation', async () => {
    mockExport()
    vi.mocked(fetchRun).mockResolvedValueOnce({ ...snapshot, conversation_id: 'different-chat' })
    await openHistory(exported)
    await screen.findByText(/Could not verify the CSV export/)
    expect(fetchUndoCapability).not.toHaveBeenCalled()
    expect(screen.getByRole('button', { name: 'Download CSV' })).toBeEnabled()
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
    expect(await screen.findByRole('button', { name: 'Undo' })).toBeEnabled()
  })

  it.each([
    ['sample', result()],
    ['legacy', { ...exported, export_run: undefined }],
    ['scheduled', { ...exported, export_run: { ...link, source: 'scheduled' as const } }],
    ['removed', { ...exported, output_undone: true }],
    ['deleted chat', { ...exported, export_run: undefined, output_undone: true }],
  ] as const)('does not request Undo for a %s result', async (kind, report) => {
    await openHistory(report)
    expect(fetchRun).not.toHaveBeenCalled()
    expect(fetchUndoCapability).not.toHaveBeenCalled()
    expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull()
    if (kind === 'removed' || kind === 'deleted chat') expect(screen.getByText(/CSV removed/)).toBeInTheDocument()
    if (kind === 'deleted chat') expect(screen.queryByRole('button', { name: 'Open export chat' })).toBeNull()
  })
})

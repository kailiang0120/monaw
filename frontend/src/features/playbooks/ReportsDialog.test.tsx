import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import * as reports from '../../lib/api/reports'
import { initialConfig, resolveName } from './ReportSources'
import { ReportsDialog } from './ReportsDialog'

vi.mock('../../lib/api/reports', async importOriginal => ({
  ...await importOriginal<typeof import('../../lib/api/reports')>(),
  library: vi.fn(),
  runTrial: vi.fn(),
  saveVersion: vi.fn(),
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

import { apiFetch, BASE, JSON_HEADERS, throwApiError } from './client'
import type { WorkflowBinding } from './types'

export const sides = ['shop', 'warehouse'] as const
export type Side = typeof sides[number]
export const columns = { sku: 'SKU', location: 'Location', quantity: 'Quantity', unit: 'Unit', date: 'Date', supplier: '' }
export interface Source {
  path: string
  sheet: string
  columns: typeof columns
  supplier: string
}
export interface ReportConfig {
  template: 'inventory.v1'
  steps: ['read_reports', 'map_fields', 'compare_inventory', 'verify_csv']
  sample: boolean
  workspace_dir: string
  shop: Source
  warehouse: Source
  output_dir: string
  rules: Record<string, number>
}
export interface Version {
  workflow_id: string
  version: number
  verified_run: string
  schedule_ready: boolean
  name: string
  config: ReportConfig
}
export interface Decision { value: number; remember: boolean }
export interface Rule {
  id: string
  label: string
  value: number | null
  remember: boolean
  kind: 'alias' | 'pack' | 'lots'
}
interface Original extends Record<keyof typeof columns, string> { row: number }
export interface Finding extends Record<Side, Original[]> {
  sku: string
  location: string
  reason: string
  rules: Rule[]
  status: 'risk' | 'review' | 'match' | 'difference'
  change: 'new' | 'ongoing' | 'recovered' | ''
}
export interface RunSummary { id: string; business_date: string; summary: string; base_version: number }
export interface ExportRun {
  run_id: string
  conversation_id: string
  operation_id: string
  source: 'desktop' | 'scheduled'
}
export interface ReportResult extends RunSummary {
  config: ReportConfig
  workflow_id: string
  input_id: string
  findings: Finding[]
  sources: Record<Side, string>
  counts: Record<string, number>
  baseline: string
  output: string
  export_run?: ExportRun
  output_undone?: boolean
  evidence: { rows: number; sha256: string }
  one_off: boolean
  duplicate: boolean
}
export interface Trial {
  config: ReportConfig
  business_date: string
  previous_run?: string
  input_id?: string
  binding?: WorkflowBinding
  decisions?: Record<string, Decision>
  confirm_write: boolean
}

const base = BASE + '/api/playbooks/reports/'
async function request<T>(route: string, body?: unknown): Promise<T> {
  const response = await apiFetch(base + route, body ? { method: 'POST', headers: JSON_HEADERS, body: JSON.stringify(body) } : {})
  if (!response.ok) return throwApiError(response)
  return response.json()
}
export const library = () => request<{ versions: Version[]; workspace_dir: string }>('library')
export const runTrial = (trial: Trial) => request<ReportResult>('trial', trial)
export const saveVersion = (run_id: string, name: string, expected_version: number) =>
  request<Version>('versions', { run_id, name, expected_version })
export const history = (id: string) => request<RunSummary[]>('history/' + encodeURIComponent(id))
export const loadResult = (id: string) => request<ReportResult>('results/' + encodeURIComponent(id))
export async function deleteWorkflow(id: string) {
  const response = await apiFetch(base + 'versions/' + encodeURIComponent(id), { method: 'DELETE' })
  if (!response.ok) return throwApiError(response)
}
export async function download(result: ReportResult) {
  const response = await apiFetch(base + 'results/' + encodeURIComponent(result.id) + '/csv')
  if (!response.ok) return throwApiError(response)
  const link = document.createElement('a')
  link.href = URL.createObjectURL(await response.blob())
  link.download = 'inventory-' + result.business_date + '.csv'
  link.click()
  window.setTimeout(() => URL.revokeObjectURL(link.href), 1000)
}

export function bindingOf(version: Version, offset = 0): WorkflowBinding {
  return { workflow_id: version.workflow_id, version: version.version, date_offset: offset }
}
export function businessDate(timezone?: string, offset = 0, instant = new Date()) {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit' })
    .formatToParts(instant)
  const value = (name: string) => Number(parts.find(p => p.type === name)?.value)
  return new Date(Date.UTC(value('year'), value('month') - 1, value('day') + offset)).toISOString().slice(0, 10)
}

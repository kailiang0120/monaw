import type { ObservabilitySummary } from '../../../lib/api/types'

export const EMPTY_SUMMARY: ObservabilitySummary = {
  total_runs: 0,
  successful_runs: 0,
  success_rate: 0,
  failed_runs: 0,
  total_tokens: 0,
  estimated_cost_usd: 0,
  average_duration_ms: 0,
  tool_error_count: 0,
  storage_path: '',
  token_usage_over_time: [],
  duration_trend: [],
  top_error_reasons: [],
  top_failing_tools: [],
  model_usage: [],
  storage_metrics: {},
  runtime_metrics: {},
  field_classification: {},
}

export function formatNumber(value: number): string {
  return new Intl.NumberFormat().format(Math.round(value || 0))
}

export function formatCost(value: number): string {
  if (!value) return '$0.00'
  return `$${value.toFixed(value < 0.01 ? 5 : 2)}`
}

export function metricNumber(metrics: Record<string, unknown>, key: string): number {
  const value = metrics[key]
  return typeof value === 'number' ? value : 0
}

export function formatDuration(value: number): string {
  if (!value) return '-'
  if (value < 1000) return `${Math.round(value)}ms`
  const seconds = value / 1000
  if (seconds < 60) return `${seconds.toFixed(1)}s`
  return `${Math.floor(seconds / 60)}m ${Math.round(seconds % 60)}s`
}

export function formatTime(value: string): string {
  if (!value) return '-'
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return value
  return date.toLocaleString()
}

export function shortId(value: string): string {
  return value ? value.replace(/^run_/, '').slice(0, 8) : '-'
}

export function statusTone(status: string): 'ok' | 'accent' | 'warn' | 'danger' {
  const normalized = status.toLowerCase()
  if (normalized === 'complete') return 'ok'
  if (normalized === 'running') return 'accent'
  if (normalized === 'paused') return 'warn'
  return 'danger'
}

export function statusDotClass(status: string): string {
  const tone = statusTone(status)
  if (tone === 'ok') return 'st-dot st-dot-ok'
  if (tone === 'warn') return 'st-dot st-dot-warn'
  if (tone === 'danger') return 'st-dot st-dot-danger'
  return 'st-dot'
}

export function jsonText(value: unknown): string {
  if (value == null || value === '') return '-'
  if (typeof value === 'string') return value
  try {
    return JSON.stringify(value, null, 2)
  } catch {
    return String(value)
  }
}

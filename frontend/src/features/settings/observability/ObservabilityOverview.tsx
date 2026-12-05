import { useMemo } from 'react'
import { RefreshCw, Trash2 } from 'lucide-react'
import { Disclosure, SettingsCard } from '../../../components/ui/Panel'
import type { ObservabilitySummary } from '../../../lib/api/types'
import { formatBytes } from '../../../lib/formatBytes'
import { formatCost, formatDuration, formatNumber, metricNumber } from './format'

export function ObservabilityOverview({
  summary,
  loading,
  deletingData,
  onRefresh,
  onRequestDelete,
}: {
  summary: ObservabilitySummary
  loading: boolean
  deletingData: boolean
  onRefresh: () => void
  onRequestDelete: () => void
}) {
  const trendMax = useMemo(
    () => Math.max(1, ...summary.token_usage_over_time.map((item) => Number(item.tokens || 0))),
    [summary.token_usage_over_time],
  )

  const durationTrendMax = useMemo(
    () => Math.max(1, ...summary.duration_trend.map((item) => Number(item.average_duration_ms || 0))),
    [summary.duration_trend],
  )

  const storageBytes = metricNumber(summary.storage_metrics, 'total_bytes')
  const droppedEvents = metricNumber(summary.runtime_metrics, 'dropped_events')
  const successRatePercent = Math.round((summary.success_rate || 0) * 100)

  return (
    <SettingsCard
      title="Overview"
      action={
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={onRefresh}
            disabled={loading || deletingData}
            className="st-btn st-btn-ghost st-btn-sm"
          >
            <RefreshCw size={13} className={loading ? 'animate-spin' : ''} />
            Refresh
          </button>
          <button
            type="button"
            onClick={onRequestDelete}
            disabled={loading || deletingData}
            className="st-btn st-btn-danger st-btn-sm"
          >
            <Trash2 size={13} />
            Delete Data
          </button>
        </div>
      }
    >
      <div className="st-obs-stat-grid">
        <div className="st-obs-stat">
          <p className="st-hint">Total runs</p>
          <p className="mt-1 text-lg font-semibold" style={{ color: 'var(--st-text)' }}>
            {formatNumber(summary.total_runs)}
          </p>
          <p className="mt-0.5 text-[11px]" style={{ color: 'var(--st-text-muted)' }}>
            {successRatePercent}% success
            {summary.failed_runs > 0 && (
              <span style={{ color: 'var(--st-warn)' }}> · {formatNumber(summary.failed_runs)} failed</span>
            )}
          </p>
        </div>

        <div className="st-obs-stat">
          <p className="st-hint">Total tokens</p>
          <p className="mt-1 text-lg font-semibold" style={{ color: 'var(--st-text)' }}>
            {formatNumber(summary.total_tokens)}
          </p>
          <p className="mt-0.5 text-[11px]" style={{ color: 'var(--st-text-muted)' }}>
            {formatCost(summary.estimated_cost_usd)} est.
          </p>
        </div>

        <div className="st-obs-stat">
          <p className="st-hint">Avg duration</p>
          <p className="mt-1 text-lg font-semibold" style={{ color: 'var(--st-text)' }}>
            {formatDuration(summary.average_duration_ms)}
          </p>
          <p className="mt-0.5 text-[11px]" style={{ color: 'var(--st-text-muted)' }}>
            per run
          </p>
        </div>

        <div className="st-obs-stat">
          <p className="st-hint">Tool errors</p>
          <p
            className="mt-1 text-lg font-semibold"
            style={{ color: summary.tool_error_count > 0 ? 'var(--st-warn)' : 'var(--st-text)' }}
          >
            {formatNumber(summary.tool_error_count)}
          </p>
          <p
            className="mt-0.5 text-[11px]"
            style={{ color: droppedEvents > 0 ? 'var(--st-warn)' : 'var(--st-text-muted)' }}
          >
            {droppedEvents > 0 ? `${formatNumber(droppedEvents)} dropped` : 'across runs'}
          </p>
        </div>
      </div>

      <Disclosure
        className="st-divider-t"
        summary={<span style={{ color: 'var(--st-text)' }}>Trends &amp; breakdown</span>}
        trailing={<span className="st-hint tabular-nums">{formatBytes(storageBytes)} stored</span>}
        summaryClassName="flex items-center justify-between gap-3 px-4 py-2.5 text-xs font-medium transition-colors hover:bg-st-hover"
        contentClassName="st-divider-t space-y-4 p-4"
        iconSize={14}
      >
        <div className="st-grid-2 gap-4">
          <MiniChart
            title="Token usage"
            items={summary.token_usage_over_time.map((item) => ({
              label: item.day.slice(5),
              value: Number(item.tokens || 0),
              caption: `${formatNumber(item.runs)} runs`,
            }))}
            max={trendMax}
          />
          <MiniChart
            title="Duration"
            items={summary.duration_trend.map((item) => ({
              label: item.day.slice(5),
              value: Number(item.average_duration_ms || 0),
              caption: formatDuration(Number(item.average_duration_ms || 0)),
            }))}
            max={durationTrendMax}
          />
        </div>

        <div className="st-grid-2 gap-4">
          <div className="st-grid-2-span">
            <RankList
              title="Model usage"
              items={summary.model_usage.map((item) => ({
                label: `${item.provider}/${item.model}`,
                value: item.runs,
                caption: `${formatNumber(item.tokens)} tokens`,
              }))}
            />
          </div>
          <RankList
            title="Top error reasons"
            items={summary.top_error_reasons.map((item) => ({ label: item.reason, value: item.count }))}
          />
          <RankList
            title="Failing tools"
            items={summary.top_failing_tools.map((item) => ({ label: item.tool_name || 'unknown', value: item.count }))}
          />
        </div>

        <div className="st-divider-t flex flex-wrap items-center justify-between gap-2 pt-3 text-[11px]" style={{ color: 'var(--st-text-faint)' }}>
          <span className="min-w-0 truncate" title={summary.storage_path || undefined}>
            {summary.storage_path || 'Storage path unavailable'}
          </span>
          <span className="shrink-0 tabular-nums">
            {formatNumber(summary.top_error_reasons.length)} error pattern{summary.top_error_reasons.length === 1 ? '' : 's'}
            {' · '}
            {formatNumber(droppedEvents)} dropped event{droppedEvents === 1 ? '' : 's'}
          </span>
        </div>
      </Disclosure>
    </SettingsCard>
  )
}

function MiniChart({
  title,
  items,
  max,
}: {
  title: string
  items: Array<{ label: string; value: number; caption?: string }>
  max: number
}) {
  return (
    <div
      className="rounded-lg border p-3"
      style={{ borderColor: 'var(--st-border)', background: 'var(--st-surface-sunken)' }}
    >
      <p className="st-hint mb-2.5 font-medium">{title}</p>
      {items.length === 0 ? (
        <p className="py-5 text-center text-xs" style={{ color: 'var(--st-text-faint)' }}>No data yet.</p>
      ) : (
        <div className="flex h-24 items-end gap-1.5">
          {items.map((item) => (
            <div key={item.label} className="flex min-w-0 flex-1 flex-col items-center gap-1">
              <div
                className="flex h-16 w-full items-end overflow-hidden rounded"
                style={{ background: 'var(--st-surface-muted)' }}
              >
                <div
                  className="w-full rounded"
                  style={{
                    height: `${Math.max(6, (item.value / max) * 100)}%`,
                    background: 'var(--st-accent)',
                  }}
                  title={`${item.label}: ${formatNumber(item.value)} ${item.caption || ''}`}
                />
              </div>
              <span className="truncate text-[10px] tabular-nums" style={{ color: 'var(--st-text-faint)' }}>{item.label}</span>
            </div>
          ))}
        </div>
      )}
    </div>
  )
}

function RankList({
  title,
  items,
}: {
  title: string
  items: Array<{ label: string; value: number; caption?: string }>
}) {
  const max = Math.max(1, ...items.map((item) => item.value))
  return (
    <div
      className="rounded-lg border p-3"
      style={{ borderColor: 'var(--st-border)', background: 'var(--st-surface-sunken)' }}
    >
      <p className="st-hint mb-2.5 font-medium">{title}</p>
      {items.length === 0 ? (
        <p className="py-4 text-center text-xs" style={{ color: 'var(--st-text-faint)' }}>No data yet.</p>
      ) : (
        <div className="space-y-2">
          {items.map((item) => (
            <div key={item.label} className="space-y-1">
              <div className="flex items-center justify-between gap-2 text-xs">
                <span className="min-w-0 truncate" style={{ color: 'var(--st-text)' }}>{item.label}</span>
                <span className="shrink-0 tabular-nums" style={{ color: 'var(--st-text-muted)' }}>
                  {item.caption || formatNumber(item.value)}
                </span>
              </div>
              <div
                className="h-1.5 overflow-hidden rounded-full"
                style={{ background: 'var(--st-surface-muted)' }}
              >
                <div
                  className="h-full rounded-full"
                  style={{
                    width: `${Math.max(4, (item.value / max) * 100)}%`,
                    background: 'var(--st-accent)',
                  }}
                />
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  )
}

import { useMemo } from 'react'
import { Icon, Spinner } from '../../../components/ui/Icon'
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
        <div className="ui-flex ui-center ui-gap-2">
          <button
            type="button"
            onClick={onRefresh}
            disabled={loading || deletingData}
            className="st-btn st-btn-ghost"
          >
            {loading ? <Spinner size={12} /> : <Icon name="refresh" size={14} />}
            Refresh
          </button>
          <button
            type="button"
            onClick={onRequestDelete}
            disabled={loading || deletingData}
            className="st-btn st-btn-danger"
          >
            <Icon name="delete" size={14} />
            Delete Data
          </button>
        </div>
      }
    >
      <div className="st-obs-stat-grid">
        <div className="st-obs-stat">
          <p className="st-hint">Total runs</p>
          <p className="ui-mt-1 ui-text-l ui-font-strong ui-ink">{formatNumber(summary.total_runs)}</p>
          <p className="ui-mt-1 ui-text-s ui-ink-2">
            {successRatePercent}% success
            {summary.failed_runs > 0 && (
              <span className="ui-warn-text"> · {formatNumber(summary.failed_runs)} failed</span>
            )}
          </p>
        </div>

        <div className="st-obs-stat">
          <p className="st-hint">Total tokens</p>
          <p className="ui-mt-1 ui-text-l ui-font-strong ui-ink">{formatNumber(summary.total_tokens)}</p>
          <p className="ui-mt-1 ui-text-s ui-ink-2">{formatCost(summary.estimated_cost_usd)} est.</p>
        </div>

        <div className="st-obs-stat">
          <p className="st-hint">Avg duration</p>
          <p className="ui-mt-1 ui-text-l ui-font-strong ui-ink">{formatDuration(summary.average_duration_ms)}</p>
          <p className="ui-mt-1 ui-text-s ui-ink-2">per run</p>
        </div>

        <div className="st-obs-stat">
          <p className="st-hint">Tool errors</p>
          <p className={`ui-mt-1 ui-text-l ui-font-strong ${summary.tool_error_count > 0 ? 'ui-warn-text' : 'ui-ink'}`}>
            {formatNumber(summary.tool_error_count)}
          </p>
          <p className={`ui-mt-1 ui-text-s ${droppedEvents > 0 ? 'ui-warn-text' : 'ui-ink-2'}`}>
            {droppedEvents > 0 ? `${formatNumber(droppedEvents)} dropped` : 'across runs'}
          </p>
        </div>
      </div>

      <Disclosure
        className="st-divider-t"
        summary={<span className="ui-ink">Trends &amp; breakdown</span>}
        trailing={<span className="st-hint ui-tabular">{formatBytes(storageBytes)} stored</span>}
        summaryClassName="st-disclosure-summary"
        contentClassName="st-divider-t ui-stack-4 ui-p-4"
        iconSize={14}
      >
        <div className="st-grid-2">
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

        <div className="st-grid-2">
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

        <div className="st-divider-t ui-flex ui-wrap ui-center ui-justify-between ui-gap-2 ui-text-s ui-ink-2" style={{ paddingTop: 'var(--space-3)' }}>
          <span className="ui-min-w-0 ui-truncate" title={summary.storage_path || undefined}>
            {summary.storage_path || 'Storage path unavailable'}
          </span>
          <span className="ui-shrink-0 ui-tabular">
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
    <div className="ui-border ui-radius ui-bg-sunken ui-p-3">
      <p className="st-hint ui-mb-2 ui-font-medium">{title}</p>
      {items.length === 0 ? (
        <p className="ui-py-4 ui-text-center ui-text-s ui-ink-2">No data yet.</p>
      ) : (
        <div className="ui-flex ui-end ui-gap-2" style={{ height: '6rem' }}>
          {items.map((item) => (
            <div key={item.label} className="ui-col ui-min-w-0 ui-flex-1 ui-center ui-gap-1">
              <div className="ui-flex ui-w-full ui-end ui-overflow-hidden" style={{ height: '4rem', borderRadius: 4, background: 'var(--line)' }}>
                <div
                  style={{
                    width: '100%',
                    height: `${Math.max(6, (item.value / max) * 100)}%`,
                    background: 'var(--accent)',
                    borderRadius: 4,
                  }}
                  title={`${item.label}: ${formatNumber(item.value)} ${item.caption || ''}`}
                />
              </div>
              <span className="ui-truncate ui-tabular ui-ink-2" style={{ fontSize: 11 }}>{item.label}</span>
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
    <div className="ui-border ui-radius ui-bg-sunken ui-p-3">
      <p className="st-hint ui-mb-2 ui-font-medium">{title}</p>
      {items.length === 0 ? (
        <p className="ui-py-4 ui-text-center ui-text-s ui-ink-2">No data yet.</p>
      ) : (
        <div className="ui-stack-2">
          {items.map((item) => (
            <div key={item.label} className="ui-stack-1">
              <div className="ui-flex ui-center ui-justify-between ui-gap-2 ui-text-s">
                <span className="ui-min-w-0 ui-truncate ui-ink">{item.label}</span>
                <span className="ui-shrink-0 ui-tabular ui-ink-2">{item.caption || formatNumber(item.value)}</span>
              </div>
              <div className="ui-overflow-hidden ui-radius" style={{ height: 5, background: 'var(--line)' }}>
                <div
                  style={{
                    height: '100%',
                    width: `${Math.max(4, (item.value / max) * 100)}%`,
                    background: 'var(--accent)',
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

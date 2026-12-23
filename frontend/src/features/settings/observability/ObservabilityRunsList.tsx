import { useState } from 'react'
import { Icon } from '../../../components/ui/Icon'
import type { ObservabilityRun } from '../../../lib/api/types'
import { formatDuration, formatNumber, shortId, statusDotClass } from './format'

const VIRTUALIZE_OBSERVABILITY_THRESHOLD = 60
const RUN_ROW_HEIGHT_PX = 62
const VIRTUAL_OVERSCAN = 8

export function ObservabilityRunsList({
  runs,
  selectedRunId,
  loading,
  onSelect,
}: {
  runs: ObservabilityRun[]
  selectedRunId: string
  loading: boolean
  onSelect: (runId: string) => void
}) {
  const [scrollTop, setScrollTop] = useState(0)
  const viewportHeight = 420
  const virtualized = runs.length >= VIRTUALIZE_OBSERVABILITY_THRESHOLD
  const startIndex = virtualized
    ? Math.max(0, Math.floor(scrollTop / RUN_ROW_HEIGHT_PX) - VIRTUAL_OVERSCAN)
    : 0
  const visibleCount = virtualized
    ? Math.ceil(viewportHeight / RUN_ROW_HEIGHT_PX) + VIRTUAL_OVERSCAN * 2
    : runs.length
  const visibleRuns = runs.slice(startIndex, startIndex + visibleCount)
  const topPadding = virtualized ? startIndex * RUN_ROW_HEIGHT_PX : 0
  const bottomPadding = virtualized
    ? Math.max(0, (runs.length - startIndex - visibleRuns.length) * RUN_ROW_HEIGHT_PX)
    : 0

  if (runs.length === 0 && !loading) {
    return (
      <div className="st-card ui-p-5 ui-text-center">
        <p className="st-desc ui-mx-auto">No traces recorded yet.</p>
      </div>
    )
  }

  return (
    <div className="st-card">
      <div className="st-card-head">
        <h4 className="st-label">Recent runs</h4>
        {!selectedRunId && runs.length > 0 && (
          <span className="st-hint">Select a run to inspect</span>
        )}
      </div>
      <div
        style={{ maxHeight: 420, overflow: 'auto' }}
        onScroll={virtualized ? (event) => setScrollTop(event.currentTarget.scrollTop) : undefined}
      >
        {topPadding > 0 && <div aria-hidden style={{ height: topPadding }} />}
        {visibleRuns.map((run) => (
          <button
            key={run.run_id}
            type="button"
            aria-selected={selectedRunId === run.run_id}
            onClick={() => onSelect(run.run_id)}
            className="st-obs-row"
          >
            <div className="ui-min-w-0 ui-flex-1">
              <div className="ui-flex ui-center ui-gap-2">
                <span className={statusDotClass(run.status)} aria-hidden="true" />
                <span className="st-label ui-truncate">{run.user_message || '(empty message)'}</span>
              </div>
              <div className="ui-mt-1 ui-flex ui-wrap ui-center ui-gap-2 ui-text-s ui-ink-2" style={{ paddingLeft: '0.9rem' }}>
                <span>{run.status || '-'}</span>
                <span>·</span>
                <span>{run.source || '-'}</span>
                <span>·</span>
                <span className="ui-truncate">{run.provider || '-'} / {run.model || '-'}</span>
                <span>·</span>
                <span className="ui-mono">{shortId(run.run_id)}</span>
                {run.failure_reason && (
                  <>
                    <span>·</span>
                    <span className="ui-truncate ui-warn-text">{run.failure_reason}</span>
                  </>
                )}
              </div>
            </div>

            <div className="st-hint ui-flex ui-shrink-0 ui-center ui-gap-3 ui-tabular">
              <span>{formatDuration(run.duration_ms)}</span>
              <span>{formatNumber(run.total_tokens)} tok</span>
              <span className={run.tool_error_count ? 'ui-warn-text' : undefined}>
                {run.tool_count}{run.tool_error_count ? `/${run.tool_error_count}` : ''} tools
              </span>
              <Icon name="chevron-right" size={14} />
            </div>
          </button>
        ))}
        {bottomPadding > 0 && <div aria-hidden style={{ height: bottomPadding }} />}
      </div>
    </div>
  )
}

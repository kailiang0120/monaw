import { useState } from 'react'
import { ChevronRight } from 'lucide-react'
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
      <div className="st-card px-4 py-10 text-center">
        <p className="st-desc mx-auto">No traces recorded yet.</p>
      </div>
    )
  }

  return (
    <div className="st-card">
      <div className="st-card-head flex items-center justify-between gap-3">
        <h4 className="st-label">Recent runs</h4>
        {!selectedRunId && runs.length > 0 && (
          <span className="st-hint">Select a run to inspect</span>
        )}
      </div>
      <div
        className="max-h-[420px] overflow-auto"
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
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-2">
                <span className={statusDotClass(run.status)} aria-hidden="true" />
                <span className="st-label truncate">{run.user_message || '(empty message)'}</span>
              </div>
              <div
                className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 pl-3.5 text-[11px]"
                style={{ color: 'var(--st-text-muted)' }}
              >
                <span>{run.status || '-'}</span>
                <span>·</span>
                <span>{run.source || '-'}</span>
                <span>·</span>
                <span className="truncate">{run.provider || '-'} / {run.model || '-'}</span>
                <span>·</span>
                <span className="font-mono" style={{ color: 'var(--st-text-faint)' }}>{shortId(run.run_id)}</span>
                {run.failure_reason && (
                  <>
                    <span>·</span>
                    <span className="truncate" style={{ color: 'var(--st-warn)' }}>{run.failure_reason}</span>
                  </>
                )}
              </div>
            </div>

            <div className="st-hint flex shrink-0 items-center gap-3 text-[11px] tabular-nums">
              <span>{formatDuration(run.duration_ms)}</span>
              <span>{formatNumber(run.total_tokens)} tok</span>
              <span style={run.tool_error_count ? { color: 'var(--st-warn)' } : undefined}>
                {run.tool_count}{run.tool_error_count ? `/${run.tool_error_count}` : ''} tools
              </span>
              <ChevronRight size={14} aria-hidden="true" />
            </div>
          </button>
        ))}
        {bottomPadding > 0 && <div aria-hidden style={{ height: bottomPadding }} />}
      </div>
    </div>
  )
}

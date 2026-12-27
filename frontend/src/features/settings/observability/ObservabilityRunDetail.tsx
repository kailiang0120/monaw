import { Icon, Spinner } from '../../../components/ui/Icon'
import { Badge, Disclosure } from '../../../components/ui/Panel'
import type { ObservabilityRunDetail as ObservabilityRunDetailType } from '../../../lib/api/types'
import { formatCost, formatDuration, formatNumber, formatTime, jsonText, shortId, statusTone } from './format'
import { ObservabilityErrorsList } from './ObservabilityErrorsList'

export function ObservabilityRunDetail({
  run,
  loading,
  actionRunId,
  onReplay,
  onExport,
  onClose,
}: {
  run: ObservabilityRunDetailType | null
  loading: boolean
  actionRunId: string
  onReplay: (runId: string) => void
  onExport: (runId: string) => void
  onClose: () => void
}) {
  if (loading && !run) {
    return (
      <div className="st-card ui-p-5 ui-text-center">
        <p className="st-desc ui-mx-auto">Loading run detail…</p>
      </div>
    )
  }
  if (!run) return null

  const toolEvents = run.events.filter((event) => event.event_type === 'tool_call_finished')

  return (
    <section aria-label="Run detail" className="st-card">
      <header className="st-card-head ui-wrap ui-gap-3">
        <div className="ui-min-w-0">
          <div className="ui-flex ui-wrap ui-center ui-gap-2">
            <Badge tone={statusTone(run.status)}>{run.status || '-'}</Badge>
            <span className="ui-mono ui-text-s ui-ink-2">{shortId(run.run_id)}</span>
            <span className="ui-text-s ui-tabular ui-ink-2">{formatTime(run.started_at)}</span>
          </div>
          <p className="st-desc ui-mt-1 ui-truncate">{run.provider || '-'} / {run.model || '-'}</p>
        </div>
        <div className="ui-flex ui-shrink-0 ui-center ui-gap-2">
          <button
            type="button"
            onClick={() => onReplay(run.run_id)}
            disabled={!!actionRunId}
            className="st-btn st-btn-ghost"
          >
            {actionRunId === run.run_id ? <Spinner size={12} /> : <Icon name="play" size={14} />}
            Replay
          </button>
          <button
            type="button"
            onClick={() => onExport(run.run_id)}
            disabled={!!actionRunId}
            className="st-btn st-btn-ghost"
          >
            <Icon name="archive" size={14} />
            Bundle
          </button>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close run detail"
            title="Close run detail"
            className="st-btn st-btn-icon"
          >
            <Icon name="close" size={14} />
          </button>
        </div>
      </header>

      <div className="ui-grid-3">
        <CompactStat label="Duration" value={formatDuration(run.duration_ms)} />
        <CompactStat label="Tokens" value={`${formatNumber(run.total_tokens)} · ${run.usage_source || 'unknown'}`} bordered />
        <CompactStat label="Cost" value={`${formatCost(run.estimated_cost_usd)} · ${run.cost_source || 'unknown'}`} bordered />
      </div>

      <div className="st-divider-t ui-stack-4 ui-p-4">
        <div className="ui-grid-2 ui-gap-3">
          <TextBlock title="User" value={run.user_message} />
          <TextBlock title="Assistant" value={run.final_output} />
        </div>

        <div>
          <p className="st-hint ui-mb-2 ui-font-medium">Timeline</p>
          <div className="st-obs-timeline">
            {run.events.map((event) => (
              <div
                key={event.event_id}
                className="st-obs-timeline-item"
                data-tone={event.error_code || event.error_message ? 'error' : undefined}
              >
                <div className="ui-flex ui-wrap ui-center ui-gap-2 ui-text-s">
                  <span className="ui-font-medium ui-ink">{event.event_type}</span>
                  {event.tool_name && <Badge>{event.tool_name}</Badge>}
                  {event.duration_ms ? <span className="st-hint ui-tabular">{formatDuration(event.duration_ms)}</span> : null}
                  {event.error_code && <span className="ui-warn-text">{event.error_code}</span>}
                  <span className="ui-ml-auto ui-tabular ui-ink-2">{formatTime(event.created_at)}</span>
                </div>
                {event.error_message && (
                  <p className="ui-mt-1 ui-break-words ui-text-s ui-warn-text">{event.error_message}</p>
                )}
              </div>
            ))}
          </div>
        </div>

        {toolEvents.length > 0 && (
          <div>
            <p className="st-hint ui-mb-2 ui-font-medium">Tool payloads</p>
            <div className="ui-border ui-radius ui-overflow-hidden">
              {toolEvents.map((event, index) => (
                <Disclosure
                  key={event.event_id}
                  className={index > 0 ? 'st-divider-t' : ''}
                  summaryClassName="st-disclosure-summary"
                  summary={
                    <span className="ui-ink">
                      {event.tool_name || 'tool'} · {event.status || '-'} · {formatDuration(event.duration_ms)}
                    </span>
                  }
                >
                  <pre className="st-code ui-pre-wrap ui-break-words" style={{ maxHeight: '14rem', overflow: 'auto' }}>
                    {jsonText({ input: event.input, output: event.output })}
                  </pre>
                </Disclosure>
              ))}
            </div>
          </div>
        )}

        {run.errors.length > 0 && (
          <div>
            <p className="st-hint ui-mb-2 ui-font-medium">Errors</p>
            <ObservabilityErrorsList errors={run.errors} />
          </div>
        )}
      </div>
    </section>
  )
}

function CompactStat({ label, value, bordered = false }: { label: string; value: string; bordered?: boolean }) {
  return (
    <div className={`ui-px-4 ui-py-2 ${bordered ? 'st-status-cell' : ''}`.trim()}>
      <p className="st-hint">{label}</p>
      <p className="ui-mt-1 ui-truncate ui-text-s ui-font-medium ui-tabular ui-ink">{value}</p>
    </div>
  )
}

function TextBlock({ title, value }: { title: string; value: string }) {
  return (
    <div className="ui-border ui-radius ui-bg-sunken ui-p-3">
      <p className="st-hint ui-mb-1 ui-font-medium">{title}</p>
      <p className="ui-pre-wrap ui-break-words ui-text-s ui-ink" style={{ maxHeight: '8rem', overflow: 'auto' }}>
        {value || '-'}
      </p>
    </div>
  )
}

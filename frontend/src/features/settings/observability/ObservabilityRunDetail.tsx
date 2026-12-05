import { Archive, Play, X } from 'lucide-react'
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
      <div className="st-card px-4 py-8 text-center">
        <p className="st-desc mx-auto">Loading run detail…</p>
      </div>
    )
  }
  if (!run) return null

  const toolEvents = run.events.filter((event) => event.event_type === 'tool_call_finished')

  return (
    <section aria-label="Run detail" className="st-card">
      <header className="st-card-head flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <Badge tone={statusTone(run.status)}>{run.status || '-'}</Badge>
            <span className="font-mono text-[11px]" style={{ color: 'var(--st-text-muted)' }}>{shortId(run.run_id)}</span>
            <span className="text-[11px] tabular-nums" style={{ color: 'var(--st-text-faint)' }}>{formatTime(run.started_at)}</span>
          </div>
          <p className="st-desc mt-1 truncate">{run.provider || '-'} / {run.model || '-'}</p>
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          <button
            type="button"
            onClick={() => onReplay(run.run_id)}
            disabled={!!actionRunId}
            className="st-btn st-btn-ghost st-btn-sm"
          >
            <Play size={13} className={actionRunId === run.run_id ? 'animate-pulse' : ''} />
            Replay
          </button>
          <button
            type="button"
            onClick={() => onExport(run.run_id)}
            disabled={!!actionRunId}
            className="st-btn st-btn-ghost st-btn-sm"
          >
            <Archive size={13} />
            Bundle
          </button>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close run detail"
            title="Close run detail"
            className="st-btn st-btn-ghost st-btn-icon st-btn-sm"
          >
            <X size={14} />
          </button>
        </div>
      </header>

      <div className="grid grid-cols-1 divide-y sm:grid-cols-3 sm:divide-x sm:divide-y-0" style={{ borderColor: 'var(--st-border)' }}>
        <CompactStat label="Duration" value={formatDuration(run.duration_ms)} />
        <CompactStat label="Tokens" value={`${formatNumber(run.total_tokens)} · ${run.usage_source || 'unknown'}`} />
        <CompactStat label="Cost" value={`${formatCost(run.estimated_cost_usd)} · ${run.cost_source || 'unknown'}`} />
      </div>

      <div className="st-divider-t space-y-4 p-4">
        <div className="grid gap-3 sm:grid-cols-2">
          <TextBlock title="User" value={run.user_message} />
          <TextBlock title="Assistant" value={run.final_output} />
        </div>

        <div>
          <p className="st-hint mb-2 font-medium">Timeline</p>
          <div className="st-obs-timeline">
            {run.events.map((event) => (
              <div
                key={event.event_id}
                className="st-obs-timeline-item"
                data-tone={event.error_code || event.error_message ? 'error' : undefined}
              >
                <div className="flex flex-wrap items-center gap-2 text-xs">
                  <span className="font-medium" style={{ color: 'var(--st-text)' }}>{event.event_type}</span>
                  {event.tool_name && <Badge>{event.tool_name}</Badge>}
                  {event.duration_ms ? <span className="st-hint tabular-nums">{formatDuration(event.duration_ms)}</span> : null}
                  {event.error_code && (
                    <span className="text-[11px]" style={{ color: 'var(--st-warn)' }}>{event.error_code}</span>
                  )}
                  <span className="ml-auto text-[11px] tabular-nums" style={{ color: 'var(--st-text-faint)' }}>
                    {formatTime(event.created_at)}
                  </span>
                </div>
                {event.error_message && (
                  <p className="mt-1 break-words text-[11px]" style={{ color: 'var(--st-warn)' }}>{event.error_message}</p>
                )}
              </div>
            ))}
          </div>
        </div>

        {toolEvents.length > 0 && (
          <div>
            <p className="st-hint mb-2 font-medium">Tool payloads</p>
            <div className="overflow-hidden rounded-lg border" style={{ borderColor: 'var(--st-border)' }}>
              {toolEvents.map((event, index) => (
                <Disclosure
                  key={event.event_id}
                  className={index > 0 ? 'st-divider-t' : ''}
                  summaryClassName="flex items-center justify-between gap-2 px-3 py-2 text-xs hover:bg-st-hover"
                  summary={
                    <span className="text-st-text">
                      {event.tool_name || 'tool'} · {event.status || '-'} · {formatDuration(event.duration_ms)}
                    </span>
                  }
                >
                  <pre className="st-code max-h-56 overflow-auto whitespace-pre-wrap break-words">
                    {jsonText({ input: event.input, output: event.output })}
                  </pre>
                </Disclosure>
              ))}
            </div>
          </div>
        )}

        {run.errors.length > 0 && (
          <div>
            <p className="st-hint mb-2 font-medium">Errors</p>
            <ObservabilityErrorsList errors={run.errors} />
          </div>
        )}
      </div>
    </section>
  )
}

function CompactStat({ label, value }: { label: string; value: string }) {
  return (
    <div className="px-4 py-2.5" style={{ borderColor: 'var(--st-border)' }}>
      <p className="st-hint">{label}</p>
      <p className="mt-0.5 truncate text-xs font-medium tabular-nums" style={{ color: 'var(--st-text)' }}>{value}</p>
    </div>
  )
}

function TextBlock({ title, value }: { title: string; value: string }) {
  return (
    <div
      className="rounded-lg border p-3"
      style={{ borderColor: 'var(--st-border)', background: 'var(--st-surface-sunken)' }}
    >
      <p className="st-hint mb-1 font-medium">{title}</p>
      <p className="max-h-32 overflow-auto whitespace-pre-wrap break-words text-xs leading-relaxed" style={{ color: 'var(--st-text)' }}>
        {value || '-'}
      </p>
    </div>
  )
}

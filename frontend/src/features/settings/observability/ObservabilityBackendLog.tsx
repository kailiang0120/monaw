import { Clock3 } from 'lucide-react'
import { Badge } from '../../../components/ui/Panel'
import type { ObservabilityBackendLog } from '../../../lib/api/types'
import { formatNumber } from './format'

export function ObservabilityBackendLog({
  log,
  loading,
  supportModeRequired,
  enabling,
  onEnableSupportMode,
}: {
  log: ObservabilityBackendLog | null
  loading: boolean
  supportModeRequired: boolean
  enabling: boolean
  onEnableSupportMode: () => void
}) {
  if (supportModeRequired) {
    return (
      <div className="st-card">
        <div className="p-6 text-center">
          <p className="st-label">Support mode is off</p>
          <p className="st-desc mx-auto mt-2">
            The raw backend log can contain file paths and request details, so it stays locked until you
            unlock it. Turning support mode on grants access for 10 minutes, then it locks itself again.
          </p>
          <button
            type="button"
            onClick={onEnableSupportMode}
            disabled={enabling}
            className="st-btn st-btn-primary mx-auto mt-4"
          >
            {enabling ? 'Unlocking…' : 'Unlock for 10 minutes'}
          </button>
        </div>
      </div>
    )
  }
  if (loading && !log) {
    return <div className="st-card"><p className="st-desc p-10 text-center">Loading backend log…</p></div>
  }
  if (!log || !log.exists) {
    return <div className="st-card"><p className="st-desc p-10 text-center">backend.log has not been written yet.</p></div>
  }
  return (
    <div className="st-card">
      <div className="st-card-head flex flex-wrap items-center justify-between gap-2 text-xs">
        <div className="flex min-w-0 items-center gap-2" style={{ color: 'var(--st-text-muted)' }}>
          <Clock3 size={13} className="shrink-0" aria-hidden="true" />
          <span className="truncate font-mono text-[11px]">{log.path}</span>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          <span className="st-hint tabular-nums">{formatNumber(log.lines.length)} line{log.lines.length === 1 ? '' : 's'}</span>
          {log.truncated && <Badge tone="warn">Tail truncated</Badge>}
        </div>
      </div>
      <div className="p-3">
        <pre className="st-code max-h-[460px] overflow-auto whitespace-pre-wrap break-words">
          {log.lines.join('\n') || '(empty)'}
        </pre>
      </div>
    </div>
  )
}

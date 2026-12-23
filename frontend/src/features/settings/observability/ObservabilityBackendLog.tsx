import { Icon } from '../../../components/ui/Icon'
import { Badge } from '../../../components/ui/Panel'
import type { ObservabilityBackendLog as ObservabilityBackendLogType } from '../../../lib/api/types'
import { formatNumber } from './format'

export function ObservabilityBackendLog({
  log,
  loading,
  supportModeRequired,
  enabling,
  onEnableSupportMode,
}: {
  log: ObservabilityBackendLogType | null
  loading: boolean
  supportModeRequired: boolean
  enabling: boolean
  onEnableSupportMode: () => void
}) {
  if (supportModeRequired) {
    return (
      <div className="st-card">
        <div className="ui-p-5 ui-text-center">
          <p className="st-label">Support mode is off</p>
          <p className="st-desc ui-mx-auto ui-mt-2">
            The raw backend log can contain file paths and request details, so it stays locked until you
            unlock it. Turning support mode on grants access for 10 minutes, then it locks itself again.
          </p>
          <button
            type="button"
            onClick={onEnableSupportMode}
            disabled={enabling}
            className="st-btn st-btn-primary ui-mx-auto ui-mt-4"
          >
            {enabling ? 'Unlocking…' : 'Unlock for 10 minutes'}
          </button>
        </div>
      </div>
    )
  }
  if (loading && !log) {
    return <div className="st-card"><p className="st-desc ui-p-5 ui-text-center">Loading backend log…</p></div>
  }
  if (!log || !log.exists) {
    return <div className="st-card"><p className="st-desc ui-p-5 ui-text-center">backend.log has not been written yet.</p></div>
  }
  return (
    <div className="st-card">
      <div className="st-card-head ui-wrap ui-gap-2 ui-text-s">
        <div className="ui-flex ui-min-w-0 ui-center ui-gap-2 ui-ink-2">
          <Icon name="clock" size={14} className="ui-shrink-0" />
          <span className="ui-truncate ui-mono">{log.path}</span>
        </div>
        <div className="ui-flex ui-shrink-0 ui-center ui-gap-2">
          <span className="st-hint ui-tabular">{formatNumber(log.lines.length)} line{log.lines.length === 1 ? '' : 's'}</span>
          {log.truncated && <Badge tone="warn">Tail truncated</Badge>}
        </div>
      </div>
      <div className="ui-p-3">
        <pre className="st-code ui-pre-wrap ui-break-words" style={{ maxHeight: 460, overflow: 'auto' }}>
          {log.lines.join('\n') || '(empty)'}
        </pre>
      </div>
    </div>
  )
}

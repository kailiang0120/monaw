import { Badge, Disclosure } from '../../../components/ui/Panel'
import type { ObservabilityError } from '../../../lib/api/types'
import { formatTime, jsonText } from './format'

export function ObservabilityErrorsList({
  errors,
  loading = false,
}: {
  errors: ObservabilityError[]
  loading?: boolean
}) {
  if (errors.length === 0 && !loading) {
    return (
      <div className="st-card ui-p-5 ui-text-center">
        <p className="st-desc ui-mx-auto">No structured errors recorded.</p>
      </div>
    )
  }

  return (
    <div className="st-card" style={{ maxHeight: 420, overflow: 'auto' }}>
      {errors.map((item, index) => (
        <Disclosure
          key={item.error_id}
          className={index > 0 ? 'st-divider-t' : ''}
          showChevron={false}
          summaryClassName="st-disclosure-summary"
          summary={
            <div className="ui-flex ui-w-full ui-min-w-0 ui-center ui-gap-2">
              <Badge tone="danger">{item.level || 'error'}</Badge>
              <span className="ui-shrink-0 ui-font-medium ui-ink">
                {item.error_type || item.logger_name || 'error'}
              </span>
              <span className="ui-min-w-0 ui-flex-1 ui-truncate ui-ink-2">
                {item.message}
              </span>
              <span className="ui-shrink-0 ui-text-s ui-tabular ui-ink-2">
                {formatTime(item.created_at)}
              </span>
            </div>
          }
        >
          <pre className="st-code ui-pre-wrap ui-break-words" style={{ maxHeight: '18rem', overflow: 'auto' }}>
            {item.traceback || jsonText(item.metadata)}
          </pre>
        </Disclosure>
      ))}
    </div>
  )
}

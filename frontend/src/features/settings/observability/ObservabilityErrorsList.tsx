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
      <div className="st-card px-4 py-10 text-center">
        <p className="st-desc mx-auto">No structured errors recorded.</p>
      </div>
    )
  }

  return (
    <div className="st-card max-h-[420px] overflow-auto">
      {errors.map((item, index) => (
        <Disclosure
          key={item.error_id}
          className={index > 0 ? 'st-divider-t' : ''}
          showChevron={false}
          summaryClassName="flex items-center gap-2 px-3.5 py-2.5 text-xs hover:bg-st-hover"
          summary={
            <div className="flex w-full min-w-0 items-center gap-2">
              <Badge tone="danger">{item.level || 'error'}</Badge>
              <span className="shrink-0 font-medium text-st-text">
                {item.error_type || item.logger_name || 'error'}
              </span>
              <span className="min-w-0 flex-1 truncate text-st-text-muted">
                {item.message}
              </span>
              <span className="shrink-0 text-[11px] tabular-nums text-st-text-faint">
                {formatTime(item.created_at)}
              </span>
            </div>
          }
        >
          <pre className="st-code max-h-72 overflow-auto whitespace-pre-wrap break-words">
            {item.traceback || jsonText(item.metadata)}
          </pre>
        </Disclosure>
      ))}
    </div>
  )
}

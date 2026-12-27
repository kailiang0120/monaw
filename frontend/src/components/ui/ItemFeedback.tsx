import type { ItemActionFeedback } from '../../hooks/useItemActions'

/** Render inline pending/error(+retry)/success status for sidebar and task items. */
export function ItemFeedback({
  feedback,
  className = '',
}: {
  feedback?: ItemActionFeedback
  className?: string
}) {
  if (!feedback?.pending && !feedback?.error && !feedback?.success) return null
  const cls = className ? `${className} ` : ''

  return (
    <>
      {feedback.pending && (
        <div role="status" className={`${cls}ui-text-s ui-ink-2`}>
          {feedback.pending}…
        </div>
      )}
      {feedback.error && (
        <div role="alert" className={`${cls}ui-py-1 ui-text-s ui-danger-text`}>
          {feedback.error}
          {feedback.retry && (
            <button
              type="button"
              onClick={() => feedback.retry?.()}
              className="model-picker-retry"
            >
              {feedback.retryLabel || 'Retry'}
            </button>
          )}
        </div>
      )}
      {feedback.success && (
        <div role="status" className={`${cls}ui-text-s ui-ink-2`}>
          {feedback.success}
        </div>
      )}
    </>
  )
}

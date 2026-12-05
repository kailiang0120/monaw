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
  const spacing = className ? `${className} ` : ''

  return (
    <>
      {feedback.pending && (
        <div role="status" className={`${spacing}text-[10px] text-st-text-muted`}>
          {feedback.pending}…
        </div>
      )}
      {feedback.error && (
        <div role="alert" className={`${spacing}py-1 text-[10px] text-st-danger`}>
          {feedback.error}
          {feedback.retry && (
            <button type="button" onClick={() => feedback.retry?.()} className="ml-1 underline">
              {feedback.retryLabel || 'Retry'}
            </button>
          )}
        </div>
      )}
      {feedback.success && (
        <div role="status" className={`${spacing}text-[10px] text-st-text-faint`}>
          {feedback.success}
        </div>
      )}
    </>
  )
}

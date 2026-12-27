import { useEffect, useRef } from 'react'

interface Props {
  /** The question, read by assistive technology, e.g. `Delete "Weekly report"?` */
  label: string
  confirmLabel?: string
  onConfirm: () => void
  onCancel: () => void
  className?: string
}

/**
 * A compact inline confirmation for an irreversible action. Focus starts on
 * Cancel so the destructive choice is never the default, and Escape cancels.
 */
export function InlineConfirm({ label, confirmLabel = 'Delete', onConfirm, onCancel, className = '' }: Props) {
  const cancelRef = useRef<HTMLButtonElement>(null)

  useEffect(() => {
    cancelRef.current?.focus()
  }, [])

  return (
    <div
      role="group"
      aria-label={label}
      className={`ui-flex ui-shrink-0 ui-center ui-gap-1 ${className}`.trim()}
      onClick={(event) => event.stopPropagation()}
      onKeyDown={(event) => {
        if (event.key !== 'Escape') return
        event.preventDefault()
        event.stopPropagation()
        onCancel()
      }}
    >
      <button
        type="button"
        onClick={onConfirm}
        className="st-btn st-btn-danger"
      >
        {confirmLabel}
      </button>
      <button
        ref={cancelRef}
        type="button"
        onClick={onCancel}
        className="st-btn st-btn-ghost"
      >
        Cancel
      </button>
    </div>
  )
}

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
      className={`flex shrink-0 items-center gap-0.5 ${className}`}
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
        className="rounded-md px-1.5 py-0.5 text-[10px] font-medium text-st-danger transition-colors hover:bg-st-danger-soft focus:outline-none focus-visible:ring-2 focus-visible:ring-st-danger-border"
      >
        {confirmLabel}
      </button>
      <button
        ref={cancelRef}
        type="button"
        onClick={onCancel}
        className="rounded-md px-1.5 py-0.5 text-[10px] text-st-text-muted transition-colors hover:bg-st-hover hover:text-st-text focus:outline-none focus-visible:ring-2 focus-visible:ring-st-focus"
      >
        Cancel
      </button>
    </div>
  )
}

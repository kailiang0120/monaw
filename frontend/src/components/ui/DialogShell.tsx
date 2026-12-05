import { useRef, type FormEventHandler, type ReactNode, type RefObject } from 'react'
import { createPortal } from 'react-dom'
import { useModalFocus } from '../../hooks/useModalFocus'
import { getThemePortalContainer } from '../../lib/portal'

interface DialogShellProps {
  ariaLabel?: string
  ariaLabelledBy?: string
  onClose: () => void
  onEscape?: () => void
  /** Called on backdrop click outside the dialog surface; pass `null` to disable backdrop dismiss. */
  onBackdropClose?: (() => void) | null
  initialFocusRef?: RefObject<HTMLElement | null>
  remountKey?: unknown
  as?: 'div' | 'section' | 'form'
  onSubmit?: FormEventHandler<HTMLFormElement>
  className?: string
  overlayClassName?: string
  portal?: boolean
  children: ReactNode
}

/**
 * Shared modal container with theme-scoped portaling, app-bar inset, focus
 * trapping, Escape handling, and backdrop click dismissal.
 */
export function DialogShell({
  ariaLabel,
  ariaLabelledBy,
  onClose,
  onEscape,
  onBackdropClose,
  initialFocusRef,
  remountKey,
  as = 'div',
  onSubmit,
  className = '',
  overlayClassName = 'p-4',
  portal = true,
  children,
}: DialogShellProps) {
  const dialogRef = useRef<HTMLDivElement>(null)
  useModalFocus(dialogRef, {
    onEscape: onEscape ?? onClose,
    initialFocusRef,
    remountKey,
  })

  const surfaceClassName = `settings-shell rounded-2xl ${className}`.trim()
  const surfaceProps = {
    role: 'dialog' as const,
    'aria-modal': true as const,
    'aria-label': ariaLabel,
    'aria-labelledby': ariaLabelledBy,
    tabIndex: -1,
    className: surfaceClassName,
  }

  const content = (
    <div
      className={`st-overlay fixed inset-0 below-app-bar z-50 flex items-center justify-center ${overlayClassName}`.trim()}
      onMouseDown={(event) => {
        if (event.target === event.currentTarget && onBackdropClose !== null) {
          ;(onBackdropClose ?? onClose)()
        }
      }}
    >
      {as === 'form' ? (
        <form
          ref={dialogRef as unknown as RefObject<HTMLFormElement>}
          onSubmit={onSubmit}
          {...surfaceProps}
        >
          {children}
        </form>
      ) : as === 'section' ? (
        <section ref={dialogRef as unknown as RefObject<HTMLElement>} {...surfaceProps}>
          {children}
        </section>
      ) : (
        <div ref={dialogRef} {...surfaceProps}>
          {children}
        </div>
      )}
    </div>
  )

  return portal ? createPortal(content, getThemePortalContainer()) : content
}

/** Inline footer confirmation bar shown when closing a dialog with unsaved edits. */
export function DiscardConfirmBar({
  message,
  keepEditingRef,
  onKeepEditing,
  onDiscard,
  keepLabel = 'Keep editing',
  discardLabel = 'Discard changes',
}: {
  message: string
  keepEditingRef: RefObject<HTMLButtonElement>
  onKeepEditing: () => void
  onDiscard: () => void
  keepLabel?: string
  discardLabel?: string
}) {
  return (
    <>
      <p role="alert" className="st-desc">{message}</p>
      <div className="flex items-center gap-2">
        <button ref={keepEditingRef} type="button" onClick={onKeepEditing} className="st-btn st-btn-ghost">
          {keepLabel}
        </button>
        <button type="button" onClick={onDiscard} className="st-btn st-btn-danger">
          {discardLabel}
        </button>
      </div>
    </>
  )
}

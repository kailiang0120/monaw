import { useCallback, useEffect, useRef, useState } from 'react'
import { Check, Loader2, X } from 'lucide-react'
import { approveTicket, rejectTicket } from '../lib/api/approvals'

export type ApprovalDecisionStatus = 'idle' | 'approving' | 'rejecting'

/** Manage pending approval/rejection requests for a single approval ticket. */
export function useApprovalDecision(
  ticketId: string | null | undefined,
  callbacks?: {
    onApproved?: () => void
    onRejected?: () => void
  },
) {
  const [status, setStatus] = useState<ApprovalDecisionStatus>('idle')
  const [error, setError] = useState('')
  const mountedRef = useRef(true)
  const callbacksRef = useRef(callbacks)
  callbacksRef.current = callbacks

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  useEffect(() => {
    setStatus('idle')
    setError('')
  }, [ticketId])

  const approve = useCallback(async () => {
    if (!ticketId) return
    setStatus('approving')
    setError('')
    try {
      await approveTicket(ticketId)
      if (!mountedRef.current) return
      setStatus('idle')
      callbacksRef.current?.onApproved?.()
    } catch {
      if (!mountedRef.current) return
      setStatus('idle')
      setError('Could not approve. The request is still pending; try again.')
    }
  }, [ticketId])

  const reject = useCallback(async () => {
    if (!ticketId) return
    setStatus('rejecting')
    setError('')
    try {
      await rejectTicket(ticketId)
      if (!mountedRef.current) return
      setStatus('idle')
      callbacksRef.current?.onRejected?.()
    } catch {
      if (!mountedRef.current) return
      setStatus('idle')
      setError('Could not reject. The request is still pending; try again.')
    }
  }, [ticketId])

  return { status, error, approve, reject }
}

/** Unified Reject (left) / Approve (right) action buttons and inline error feedback. */
export function ApprovalActions({
  status,
  approveLabel,
  approveDisabled = false,
  onApprove,
  onReject,
  error,
  fullWidth = false,
  className = '',
}: {
  status: ApprovalDecisionStatus
  approveLabel: string
  approveDisabled?: boolean
  onApprove: () => void
  onReject: () => void
  error?: string
  fullWidth?: boolean
  className?: string
}) {
  const busy = status !== 'idle'
  const buttonFlex = fullWidth ? 'flex-1' : ''

  return (
    <div className={className || undefined}>
      {error && (
        <p role="alert" className="mb-3 text-xs text-st-danger">
          {error}
        </p>
      )}
      <div className="flex items-center gap-2">
        <button
          type="button"
          onClick={onReject}
          disabled={busy}
          className={`st-btn st-btn-ghost ${buttonFlex}`.trim()}
        >
          {status === 'rejecting' ? (
            <Loader2 size={12} className="animate-spin motion-reduce:animate-none" aria-hidden="true" />
          ) : (
            <X size={12} aria-hidden="true" />
          )}
          {status === 'rejecting' ? 'Rejecting' : 'Reject'}
        </button>
        <button
          type="button"
          onClick={onApprove}
          disabled={busy || approveDisabled}
          className={`st-btn st-btn-primary ${buttonFlex}`.trim()}
        >
          {status === 'approving' ? (
            <Loader2 size={12} className="animate-spin motion-reduce:animate-none" aria-hidden="true" />
          ) : (
            <Check size={12} aria-hidden="true" />
          )}
          {status === 'approving' ? 'Approving' : approveLabel}
        </button>
      </div>
    </div>
  )
}

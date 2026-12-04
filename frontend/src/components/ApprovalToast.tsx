import { useCallback, useEffect, useState } from 'react'
import { ShieldAlert } from 'lucide-react'
import { fetchPendingApprovals } from '../lib/api/approvals'
import type { ApprovalTicket } from '../lib/api/types'
import { ExecutionEnvironment } from './ExecutionEnvironment'
import { ActionApprovalCard } from './ActionApprovalCard'
import { ApprovalActions, useApprovalDecision } from './ApprovalActions'

interface Props {
  conversationId: string | null
  isStreaming: boolean
  refreshKey?: number
}

export function ApprovalToast({ conversationId, isStreaming, refreshKey = 0 }: Props) {
  const [toast, setToast] = useState<ApprovalTicket | null>(null)
  const [seenIds, setSeenIds] = useState<Set<string>>(new Set())
  const [previewReadyId, setPreviewReadyId] = useState('')
  const { status, error, approve, reject } = useApprovalDecision(toast?.id, {
    onApproved: () => setToast(null),
    onRejected: () => setToast(null),
  })
  const onPreviewReady = useCallback(
    (ready: boolean) => {
      setPreviewReadyId(ready ? toast?.id || '' : '')
    },
    [toast?.id],
  )

  const poll = useCallback(async () => {
    if (isStreaming) return
    try {
      const pending = await fetchPendingApprovals(conversationId ?? undefined)
      const unseen = pending.find((t) => !seenIds.has(t.id))
      if (unseen && !toast) {
        setToast(unseen)
        setSeenIds((prev) => new Set(prev).add(unseen.id))
        if ('Notification' in window && Notification.permission === 'granted') {
          new Notification('Approval Required', {
            body: unseen.action_description,
            tag: `approval-${unseen.id}`,
          })
        }
      }
    } catch {
      // Approval polling should not interrupt the chat UI.
    }
  }, [conversationId, isStreaming, seenIds, toast])

  useEffect(() => {
    if ('Notification' in window && Notification.permission === 'default') {
      Notification.requestPermission()
    }
  }, [])

  useEffect(() => {
    if (isStreaming) {
      setToast(null)
      return
    }
    void poll()
  }, [isStreaming, poll, refreshKey])

  if (!toast) return null

  return (
    <div
      role="alertdialog"
      aria-label="Approval required"
      className="fixed right-4 top-[calc(var(--app-bar-height)+0.75rem)] z-[60] max-h-[calc(100dvh-var(--app-bar-height)-1.5rem)] w-80 animate-fade-in overflow-y-auto"
    >
      <div className="panel rounded-2xl p-4" style={{ borderColor: 'var(--st-warn-border)' }}>
        <div className="mb-2 flex items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <ShieldAlert size={16} className="shrink-0" style={{ color: 'var(--st-warn)' }} aria-hidden="true" />
            <span className="text-xs font-semibold" style={{ color: 'var(--st-warn)' }}>Approval required</span>
          </div>
          <span className="st-badge st-badge-warn">
            {toast.risk_level || 'review'}
          </span>
        </div>
        <p className="mb-1 text-[11px] leading-relaxed" style={{ color: 'var(--st-text)' }}>
          {toast.action_description}
        </p>
        <p className="mb-3 text-[10px] leading-relaxed" style={{ color: 'var(--st-text-faint)' }}>{toast.reason}</p>
        <ExecutionEnvironment environment={toast.payload.args?.sandbox?.execution_environment} />
        <ActionApprovalCard
          action={toast.action_descriptor}
          ticketId={toast.id}
          onPreviewReady={onPreviewReady}
        />
        <ApprovalActions
          status={status}
          approveLabel={toast.action_descriptor ? 'Approve once' : 'Approve'}
          approveDisabled={Boolean(toast.action_descriptor?.preview_required && previewReadyId !== toast.id)}
          onApprove={() => void approve()}
          onReject={() => void reject()}
          error={error}
          fullWidth
        />
      </div>
    </div>
  )
}

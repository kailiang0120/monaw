import { useCallback, useEffect, useState } from 'react'
import { Icon } from './ui/Icon'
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
      className="approval-toast ui-overflow-y-auto"
      style={{
        maxHeight: 'calc(100dvh - 2 * var(--space-4))',
        borderColor: 'color-mix(in srgb, var(--warn) 45%, transparent)',
      }}
    >
      <div className="ui-mb-2 ui-flex ui-center ui-justify-between ui-gap-3">
        <div className="ui-flex ui-center ui-gap-2">
          <Icon name="warning" size={16} className="ui-shrink-0 ui-warn-text" />
          <span className="ui-text-s ui-font-strong ui-warn-text">Approval required</span>
        </div>
        <span className="st-badge st-badge-warn">
          {toast.risk_level || 'review'}
        </span>
      </div>
      <p className="ui-mb-1 ui-text-s ui-ink">
        {toast.action_description}
      </p>
      <p className="ui-mb-3 ui-text-s ui-ink-2">{toast.reason}</p>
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
  )
}

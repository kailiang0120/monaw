import { useCallback, useEffect, useMemo, useState } from 'react'
import { Icon, type IconName } from '../ui/Icon'
import { ActionApprovalCard } from '../ActionApprovalCard'
import { ApprovalActions, useApprovalDecision } from '../ApprovalActions'
import { ExecutionEnvironment } from '../ExecutionEnvironment'
import { FileChangePreview } from '../FileChangePreview'
import type { ApprovalNotice } from '../../hooks/useChat'
import { normalizeFileChangePreview } from './MessageToolActivity'

const CLOSED: Partial<Record<NonNullable<ApprovalNotice['decision']>, string>> = {
  timed_out: 'Timed out waiting for approval · Not run',
  withdrawn: 'No longer waiting for approval',
  unavailable: 'Not run · Nobody could approve it here',
}

/** `waiting` is false once the reply has ended: nothing is left that an answer could resume. */
export function ApprovalCard({ notice, waiting = true }: { notice: ApprovalNotice; waiting?: boolean }) {
  const [resolvedDecision, setResolvedDecision] = useState<'approved' | 'rejected' | null>(null)
  const [previewReadyId, setPreviewReadyId] = useState('')
  useEffect(() => {
    setResolvedDecision(null)
  }, [notice.ticket_id])
  const { status, error, approve, reject } = useApprovalDecision(notice.ticket_id, {
    onApproved: () => setResolvedDecision('approved'),
    onRejected: () => setResolvedDecision('rejected'),
  })
  const onPreviewReady = useCallback((ready: boolean) => {
    setPreviewReadyId(ready ? notice.ticket_id : '')
  }, [notice.ticket_id])
  const filePreview = useMemo(() => normalizeFileChangePreview(notice.file_preview), [notice.file_preview])

  const closed = notice.type === 'required'
    ? (waiting || resolvedDecision ? undefined : CLOSED.withdrawn)
    : notice.decision && CLOSED[notice.decision]
  if (closed) {
    return (
      <div className="action-card ui-flex ui-start ui-gap-2 ui-text-s">
        <Icon name="clock" size={14} className="ui-shrink-0 ui-ink-2" style={{ marginTop: 2 }} />
        <div className="ui-min-w-0">
          <span className="ui-font-medium ui-ink">{closed}</span>
          <p className="ui-mt-1 ui-ink-2">{notice.action}</p>
        </div>
      </div>
    )
  }

  if (notice.type !== 'required' || resolvedDecision !== null) {
    const denied = notice.decision === 'deny' || resolvedDecision === 'rejected'
    const resolved = !denied && (resolvedDecision === 'approved' || notice.type === 'resolved')
    const resumed = notice.type === 'resumed'
    const automatic = notice.resolved_by?.startsWith('auto_review')
    const iconName: IconName = denied ? 'error' : resolved ? 'success' : resumed ? 'play' : 'error'
    const label = denied ? (automatic ? 'Denied by Auto Review' : 'Rejected')
      : resolved ? (automatic ? 'Approved by Auto Review' : 'Approved') : resumed ? 'Executing' : 'Rejected'
    const okTone = !denied && (resolved || resumed)
    const cardTone = okTone ? 'action-card action-card--ok' : 'action-card action-card--danger'
    const textTone = okTone ? 'ui-ok-text' : 'ui-danger-text'

    return (
      <div className={`${cardTone} ui-flex ui-start ui-gap-2 ui-text-s`}>
        <Icon name={iconName} size={14} className={`ui-shrink-0 ${textTone}`} style={{ marginTop: 2 }} />
        <div className="ui-min-w-0">
          <span className={`ui-font-medium ${textTone}`}>{label}</span>
          <p className="ui-mt-1 ui-ink-2">{notice.action}</p>
          <ExecutionEnvironment environment={notice.execution_environment} compact />
          <ActionApprovalCard action={notice.action_descriptor} />
          {(denied || automatic) && notice.reason && <p className="ui-mt-1 ui-ink-2">{notice.reason}</p>}
        </div>
      </div>
    )
  }

  return (
    <div className="action-card action-card--warn">
      <div className="ui-mb-3 ui-flex ui-start ui-gap-3">
        <Icon name="warning" size={16} className="ui-shrink-0 ui-warn-text" style={{ marginTop: 2 }} />
        <div className="ui-min-w-0 ui-flex-1">
          <p className="ui-text-s ui-font-strong ui-warn-text">Approval required</p>
          <p className="ui-mt-1 ui-text-s ui-ink">{notice.action}</p>
          <ExecutionEnvironment environment={notice.execution_environment} />
          <ActionApprovalCard action={notice.action_descriptor} ticketId={notice.ticket_id} onPreviewReady={onPreviewReady} />
          {notice.reason && (
            <p className="ui-mt-1 ui-text-s ui-ink-2">{notice.reason}</p>
          )}
        </div>
      </div>
      {filePreview && (
        <div className="ui-mb-3" style={{ paddingLeft: '1.75rem' }}>
          <FileChangePreview preview={filePreview} />
        </div>
      )}
      <div style={{ paddingLeft: '1.75rem' }}>
        <ApprovalActions
          status={status}
          approveLabel={notice.action_descriptor ? 'Approve once' : 'Approve'}
          approveDisabled={Boolean(notice.action_descriptor?.preview_required && previewReadyId !== notice.ticket_id)}
          onApprove={() => void approve()}
          onReject={() => void reject()}
          error={error}
        />
      </div>
    </div>
  )
}

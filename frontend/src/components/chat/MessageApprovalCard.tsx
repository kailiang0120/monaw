import { useCallback, useEffect, useMemo, useState } from 'react'
import { AlertTriangle, CheckCircle2, Play, XCircle } from 'lucide-react'
import { ActionApprovalCard } from '../ActionApprovalCard'
import { ApprovalActions, useApprovalDecision } from '../ApprovalActions'
import { ExecutionEnvironment } from '../ExecutionEnvironment'
import { FileChangePreview } from '../FileChangePreview'
import type { ApprovalNotice } from '../../hooks/useChat'
import { normalizeFileChangePreview } from './MessageToolActivity'

export function ApprovalCard({ notice }: { notice: ApprovalNotice }) {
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

  if (notice.type !== 'required' || resolvedDecision !== null) {
    const denied = notice.decision === 'deny' || resolvedDecision === 'rejected'
    const resolved = !denied && (resolvedDecision === 'approved' || notice.type === 'resolved')
    const resumed = notice.type === 'resumed'
    const automatic = notice.resolved_by?.startsWith('auto_review')
    const Icon = denied ? XCircle : resolved ? CheckCircle2 : resumed ? Play : XCircle
    const label = denied ? (automatic ? 'Denied by Auto Review' : 'Rejected')
      : resolved ? (automatic ? 'Approved by Auto Review' : 'Approved') : resumed ? 'Executing' : 'Rejected'
    const tone = !denied && (resolved || resumed)
      ? 'border-st-ok-border bg-st-ok-soft text-st-ok'
      : 'border-st-danger-border bg-st-danger-soft text-st-danger'

    return (
      <div className={`flex items-start gap-2.5 rounded-xl border px-3.5 py-2.5 text-xs ${tone}`}>
        <Icon size={14} className="shrink-0" />
        <div className="min-w-0">
          <span className="font-medium">{label}</span>
          <p className="mt-1 text-st-text-muted">{notice.action}</p>
          <ExecutionEnvironment environment={notice.execution_environment} />
          <ActionApprovalCard action={notice.action_descriptor} />
          {(denied || automatic) && notice.reason && <p className="mt-1 text-st-text-muted">{notice.reason}</p>}
        </div>
      </div>
    )
  }

  return (
    <div className="rounded-xl border border-st-warn-border bg-st-warn-soft p-3.5">
      <div className="mb-3 flex items-start gap-3">
        <AlertTriangle size={16} className="mt-0.5 shrink-0 text-st-warn" />
        <div className="min-w-0 flex-1">
          <p className="text-xs font-semibold text-st-warn">Approval required</p>
          <p className="mt-1 text-[11px] leading-relaxed text-st-text">{notice.action}</p>
          <ExecutionEnvironment environment={notice.execution_environment} />
          <ActionApprovalCard action={notice.action_descriptor} ticketId={notice.ticket_id} onPreviewReady={onPreviewReady} />
          {notice.reason && (
            <p className="mt-1 text-[10px] text-st-text-faint">{notice.reason}</p>
          )}
        </div>
      </div>
      {filePreview && (
        <div className="mb-3 pl-7">
          <FileChangePreview preview={filePreview} />
        </div>
      )}
      <ApprovalActions
        className="pl-7"
        status={status}
        approveLabel={notice.action_descriptor ? 'Approve once' : 'Approve'}
        approveDisabled={Boolean(notice.action_descriptor?.preview_required && previewReadyId !== notice.ticket_id)}
        onApprove={() => void approve()}
        onReject={() => void reject()}
        error={error}
      />
    </div>
  )
}

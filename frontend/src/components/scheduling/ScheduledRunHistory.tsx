import { useEffect, useState } from 'react'
import { DialogShell } from '../ui/DialogShell'
import { Icon } from '../ui/Icon'
import { fetchScheduledTaskRuns, retryScheduledNotification } from '../../lib/api/scheduledTasks'
import type { ScheduledTask, ScheduledTaskRun } from '../../lib/api/types'
import { relativeTime } from '../../lib/scheduling/humanize'
import { ReportsDialog } from '../../features/playbooks/ReportsDialog'

interface Props {
  task: ScheduledTask
  onClose: () => void
  onSelectRun: (conversationId: string) => void
}

const NOTIFICATION_LABELS: Record<string, string> = {
  pending: 'Pending',
  sending: 'Sending',
  sent: 'Sent',
  failed: 'Failed',
  blocked: 'Blocked',
}

export function ScheduledRunHistory({ task, onClose, onSelectRun }: Props) {
  const [runs, setRuns] = useState<ScheduledTaskRun[]>([])
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState('')
  const [retrying, setRetrying] = useState<number | null>(null)
  const [deliveryError, setDeliveryError] = useState('')
  const [refreshKey, setRefreshKey] = useState(0)
  const [review, setReview] = useState<ScheduledTaskRun>()

  useEffect(() => {
    let cancelled = false
    let timer: number | undefined
    setLoading(true)
    setLoadError('')
    /** Refresh delivery state while a result is waiting to be sent. */
    const load = () => fetchScheduledTaskRuns(task.id).then((items) => {
      if (cancelled) return
      setRuns(items)
      setLoading(false)
      setLoadError('')
      if (items.some((run) => ['pending', 'sending'].includes(run.notificationStatus ?? ''))) {
        timer = window.setTimeout(() => void load(), 3000)
      }
    }).catch((caught) => {
      if (!cancelled) {
        setRuns([])
        setLoading(false)
        setLoadError(caught instanceof Error && caught.message ? caught.message : 'Could not load run history.')
      }
    })
    void load()
    return () => {
      cancelled = true
      window.clearTimeout(timer)
    }
  }, [task.id, refreshKey])

  /** Queue another delivery attempt while retaining the original run result. */
  const retryDelivery = async (runId: number) => {
    setRetrying(runId)
    setDeliveryError('')
    try {
      await retryScheduledNotification(task.id, runId)
      setRefreshKey((value) => value + 1)
    } catch (caught) {
      setDeliveryError(caught instanceof Error ? caught.message : 'Could not retry delivery.')
    } finally {
      setRetrying(null)
    }
  }

  if (review?.workflowBinding) return <ReportsDialog initialBinding={review.workflowBinding}
    initialDate={review.businessDate} onOpenExportChat={onSelectRun} onClose={() => setReview(undefined)} />

  return (
    <DialogShell
      ariaLabel={`Run history for ${task.title}`}
      onClose={onClose}
      className="dialog-surface"
    >
      <header className="dialog-header">
        <div className="ui-min-w-0">
          <h2 className="dialog-title ui-truncate">{task.title}</h2>
          <p className="st-desc ui-mt-1">Every time this task has run. Select one to open its conversation.</p>
        </div>
        <button type="button" onClick={onClose} className="st-btn st-btn-icon ui-shrink-0" aria-label="Close">
          <Icon name="close" size={15} />
        </button>
      </header>
      <div className="st-scroll ui-overflow-y-auto ui-p-3" style={{ maxHeight: 'min(60vh, 420px)' }}>
        {deliveryError && (
          <p role="alert" className="st-desc ui-px-2 ui-py-2 ui-danger-text">
            {deliveryError}
          </p>
        )}
        {loading ? (
          <p role="status" className="st-desc ui-px-2 ui-text-center" style={{ paddingBlock: '2.5rem' }}>
            Loading run history…
          </p>
        ) : loadError ? (
          <div role="alert" className="ui-px-2 ui-text-center" style={{ paddingBlock: '2.5rem' }}>
            <p className="st-desc ui-danger-text">{loadError}</p>
            <button
              type="button"
              onClick={() => setRefreshKey((value) => value + 1)}
              className="st-btn st-btn-secondary ui-mt-3"
            >
              Retry
            </button>
          </div>
        ) : runs.length === 0 ? (
          <p className="st-desc ui-px-2 ui-text-center" style={{ paddingBlock: '2.5rem' }}>
            This task has not run yet.
          </p>
        ) : (
          <div className="ui-stack-1">
            {runs.map((run) => {
              const hasConversation = Boolean(run.conversationId)
              return (
                <div key={run.id} className="ui-stack-1">
                  <button
                    type="button"
                    disabled={!hasConversation}
                    onClick={() => { if (hasConversation) onSelectRun(run.conversationId) }}
                    className="dialog-list-item ui-w-full ui-text-left"
                    style={{ cursor: hasConversation ? 'pointer' : 'default' }}
                  >
                    <span className={statusDot(run.status)} style={{ marginTop: 6 }} aria-hidden="true" />
                    <span className="ui-min-w-0 ui-flex-1">
                      <span className="st-label ui-block ui-tabular" title={new Date(run.startedAt).toLocaleString()}>
                        {describeStatus(run.status)} · {relativeTime(run.startedAt)}
                        {run.workflowBinding && ' · v' + run.workflowBinding.version + ' · ' + run.businessDate}
                      </span>
                      <span className={run.workflowBinding ? 'st-hint ui-block ui-break-words ui-pre-wrap' : 'st-hint ui-block ui-truncate'}>
                        {run.error || run.finalText || run.conversationId || 'No conversation recorded'}
                      </span>
                      {run.notificationStatus && run.notificationStatus !== 'not_requested' && (
                        <span className="st-hint ui-block">
                          Telegram: {NOTIFICATION_LABELS[run.notificationStatus] ?? run.notificationStatus}
                        </span>
                      )}
                    </span>
                    {hasConversation && <Icon name="external" size={13} className="ui-shrink-0 ui-ink-2" style={{ marginTop: 2 }} />}
                  </button>
                  {(run.workflowBinding || ['failed', 'blocked'].includes(run.notificationStatus ?? '')) && (
                    <div className="ui-flex ui-wrap ui-gap-2" style={{ paddingLeft: 'var(--space-4)' }}>
                      {run.workflowBinding && (
                        <button type="button" className="st-btn st-btn-ghost" onClick={() => setReview(run)}>
                          Review inputs and rerun
                        </button>
                      )}
                      {['failed', 'blocked'].includes(run.notificationStatus ?? '') && (
                        <button type="button" className="st-btn st-btn-ghost" disabled={retrying !== null} onClick={() => void retryDelivery(run.id)}>
                          {retrying === run.id ? 'Queuing…' : 'Retry notification'}
                        </button>
                      )}
                    </div>
                  )}
                </div>
              )
            })}
          </div>
        )}
      </div>
    </DialogShell>
  )
}

function statusDot(status: string): string {
  if (status === 'ok' || status === 'succeeded') return 'st-dot st-dot-ok'
  if (status === 'error' || status === 'failed') return 'st-dot st-dot-danger'
  if (status === 'running') return 'st-dot st-dot-warn'
  return 'st-dot'
}

function describeStatus(status: string): string {
  if (status === 'ok' || status === 'succeeded') return 'Completed'
  if (status === 'error' || status === 'failed') return 'Failed'
  if (status === 'running') return 'Running'
  if (status === 'skipped') return 'Skipped'
  return status
}

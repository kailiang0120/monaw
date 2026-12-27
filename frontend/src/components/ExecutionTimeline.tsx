import { useEffect, useRef, useState } from 'react'
import { Icon, Spinner } from './ui/Icon'
import type { OperationResolution, RecoveryReport, RunAction as ApiRunAction, RunEvent, RunOperation, RunSnapshot } from '../lib/api/runs'
import type { FileMutationUndoResult, UndoCapability } from '../lib/api/fileMutations'
import type { AgentSettings } from '../lib/api/types'
import { ApiError } from '../lib/api/client'
import { Dropdown } from './Dropdown'
import { RecoveryPanel } from './RecoveryPanel'
import { BrowserVerificationStatus } from './BrowserVerificationStatus'
import { browserOperationOutcome } from '../lib/browserAction'
import { humanize } from '../lib/format'

export type RunAction = Extract<ApiRunAction, 'pause' | 'resume' | 'stop'>

export interface ExecutionTimelineProps {
  runs?: RunSnapshot[]
  snapshot?: RunSnapshot | null
  operations?: RunOperation[]
  events?: RunEvent[]
  recovery?: RecoveryReport | null
  detailMode?: AgentSettings['execution_detail']
  loading?: boolean
  error?: string | null
  connected?: boolean
  busy?: boolean
  onSelectRun?: (runId: string) => void
  onAction?: (action: RunAction) => void | Promise<void>
  onResolveOperation?: (operationId: string, resolution: OperationResolution) => void | Promise<void>
  onUndo?: (operation: RunOperation, capability: UndoCapability, confirmationId: string) => Promise<FileMutationUndoResult>
  onRefresh?: () => void | Promise<void>
}

const RUN_STATUS_LABELS: Record<RunSnapshot['status'], string> = {
  running: 'Running',
  waiting_approval: 'Waiting for approval',
  pausing: 'Pausing safely',
  paused: 'Paused',
  interrupted: 'Interrupted',
  needs_review: 'Needs review',
  completed: 'Completed',
  failed: 'Failed',
  cancelled: 'Stopped',
}

const OPERATION_STATUS_LABELS: Record<RunOperation['status'], string> = {
  prepared: 'Prepared',
  authorized: 'Authorized',
  executing: 'In progress',
  verified: 'Verified',
  failed: 'Failed',
  cancelled: 'Cancelled',
  uncertain: 'Uncertain',
  needs_review: 'Needs review',
  returned: 'Returned; effect not verified',
}

const REASON_LABELS: Record<string, string> = {
  external_effect_unknown: 'An action may have taken effect, but its result could not be confirmed.',
  worker_lost: 'The worker stopped before it recorded a final result.',
  user_pause: 'Paused at a safe boundary.',
  user_stop: 'Stopped at the user’s request.',
  undo_conflict: 'The file changed after the action, so Undo was not applied.',
  verified: 'The file change was verified.',
  verification_failed: 'The action could not be verified.',
}

function reasonText(reasonCode?: string | null): string | undefined {
  if (!reasonCode) return undefined
  return REASON_LABELS[reasonCode] ?? humanize(reasonCode)
}

function actionLabel(action: RunAction): string {
  if (action === 'pause') return 'Pause'
  if (action === 'resume') return 'Continue'
  return 'Stop'
}

function actionProgressLabel(action: RunAction): string {
  if (action === 'pause') return 'Pausing…'
  if (action === 'resume') return 'Continuing…'
  return 'Stopping…'
}

function ActionIcon({ action }: { action: RunAction }) {
  if (action === 'pause') return <Icon name="pause" size={13} />
  if (action === 'resume') return <Icon name="play" size={13} />
  return <Icon name="stop" size={12} />
}

function OperationIcon({ status }: { status: RunOperation['status'] }) {
  if (status === 'verified') return <Icon name="success" size={14} className="ui-ok-text" />
  if (status === 'executing' || status === 'prepared' || status === 'authorized') {
    return <Spinner size={14} className="ui-accent-text" />
  }
  if (status === 'uncertain' || status === 'needs_review') {
    return <Icon name="warning" size={14} className="ui-warn-text" />
  }
  if (status === 'failed' || status === 'cancelled') {
    return <Icon name="error" size={14} className="ui-danger-text" />
  }
  return <Icon name="clock" size={14} className="ui-ink-2" />
}

function runChoices(runs: RunSnapshot[]) {
  const labels = runs.map((run) => `Attempt ${run.attempt} · ${RUN_STATUS_LABELS[run.status]}`)
  const repeated = new Set<string>()
  const seen = new Set<string>()
  for (const label of labels) {
    if (seen.has(label)) repeated.add(label)
    seen.add(label)
  }
  return runs.map((run, index) => ({
    value: run.run_id,
    label: repeated.has(labels[index]) ? `#${runs.length - index} · ${labels[index]}` : labels[index],
  }))
}

function formatRunTime(value: string | null): string {
  if (!value) return '—'
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString()
}

/** Keep diagnostics in the transcript, available on demand without crowding the composer. */
export function ExecutionDetails(props: ExecutionTimelineProps) {
  const [expanded, setExpanded] = useState(false)
  const { snapshot, operations = [] } = props
  if (!snapshot) return null
  const operationCount = operations.filter((operation) => operation.run_id === snapshot.run_id).length
  return (
    <details open={expanded} className="st-disclosure ui-mt-2">
      <summary
        onClick={(event) => {
          event.preventDefault()
          setExpanded((shown) => !shown)
        }}
        className="st-disclosure-summary ui-radius ui-ink-2"
        style={{ display: 'inline-flex', justifyContent: 'flex-start', paddingInline: 'var(--space-2)' }}
      >
        <span className="ui-font-medium">Execution details</span>
        <span className="ui-ink-2">{RUN_STATUS_LABELS[snapshot.status]} · {operationCount} operation{operationCount === 1 ? '' : 's'}</span>
        <Icon name="chevron-down" size={13} className="st-disclosure-chevron" />
      </summary>
      {expanded && <ExecutionTimeline key={snapshot.run_id} {...props} />}
    </details>
  )
}

export function ExecutionTimeline({
  runs = [],
  snapshot,
  operations = [],
  events = [],
  recovery,
  detailMode = 'simple',
  loading = false,
  error,
  connected,
  busy = false,
  onSelectRun,
  onAction,
  onResolveOperation,
  onUndo,
  onRefresh,
}: ExecutionTimelineProps) {
  const [pendingAction, setPendingAction] = useState<RunAction | null>(null)
  const [actionError, setActionError] = useState('')
  const [operationsExpanded, setOperationsExpanded] = useState(detailMode !== 'simple')
  const detailContextRef = useRef({ mode: detailMode, runId: snapshot?.run_id ?? null })

  useEffect(() => {
    const previous = detailContextRef.current
    const runChanged = previous.runId !== (snapshot?.run_id ?? null)
    const modeChanged = previous.mode !== detailMode
    if (runChanged) {
      // Each Run starts at the chosen mode's default: compact by default,
      // expanded for the two detail modes.
      setOperationsExpanded(detailMode !== 'simple')
    } else if (modeChanged && detailMode !== 'simple') {
      // Entering a detail mode exposes the steps automatically. Returning to
      // concise preserves the user's temporary disclosure state.
      setOperationsExpanded(true)
    }
    detailContextRef.current = { mode: detailMode, runId: snapshot?.run_id ?? null }
  }, [detailMode, snapshot?.run_id])

  if (!snapshot) {
    if (!loading) return null
    return (
      <section aria-label="Execution status" className="ui-mx-auto ui-w-full ui-px-4" style={{ maxWidth: '48rem', paddingTop: 'var(--space-3)' }}>
        <p className="ui-flex ui-center ui-gap-2 ui-border ui-radius ui-bg-sunken ui-px-3 ui-py-2 ui-text-s ui-ink-2" role="status" aria-live="polite">
          <Spinner size={14} />
          Loading execution status…
        </p>
      </section>
    )
  }

  // Only pair diagnostics with the selected Run. A stale detail bundle must
  // never appear beside a snapshot after the user switches execution.
  const runOperations = operations.filter((operation) => operation.run_id === snapshot.run_id)
  const runEvents = events.filter((event) => event.run_id === snapshot.run_id)
  const runRecovery = recovery?.run_id === snapshot.run_id && recovery.run.run_id === snapshot.run_id
    ? {
        ...recovery,
        unresolved_operations: recovery.unresolved_operations.filter((operation) => operation.run_id === snapshot.run_id),
      }
    : null
  const verifiedCount = runOperations.filter((operation) => operation.status === 'verified').length
  const availableActions = new Set(snapshot.available_actions)
  const actions = (['pause', 'resume', 'stop'] as const).filter((action) => availableActions.has(action))
  const hasRecovery = snapshot.status === 'interrupted'
    || snapshot.status === 'needs_review'
    || runOperations.some((operation) => operation.status === 'verified'
      && ['file_write', 'file_move', 'file_delete'].includes(operation.operation_kind))
  const runSelector = runs.length > 1 && onSelectRun ? (
    <div className="ui-flex ui-center ui-gap-2 ui-text-s ui-ink-2">
      <span>Execution</span>
      <div style={{ maxWidth: '11rem' }}>
        <Dropdown
          ariaLabel="Choose execution"
          value={snapshot.run_id}
          options={runChoices(runs)}
          onChange={onSelectRun}
          size="sm"
        />
      </div>
    </div>
  ) : null

  // A busy Run reports news all the time. Pause and Stop mean the same whatever it is; only Continue depends on it.
  const waitsForStatus = (action: RunAction) => busy && action === 'resume'

  const performAction = async (action: RunAction) => {
    if (!onAction || pendingAction || waitsForStatus(action)) return
    setPendingAction(action)
    setActionError('')
    try {
      await onAction(action)
    } catch (caught) {
      const message = caught instanceof ApiError && caught.code === 'revision_conflict'
        ? 'The execution changed. The latest status is being loaded.'
        : caught instanceof Error ? caught.message : 'The execution action failed.'
      setActionError(message)
      void onRefresh?.()
    } finally {
      setPendingAction(null)
    }
  }

  return (
    <section
      aria-label="Execution timeline"
      aria-busy={loading || busy || pendingAction !== null}
      className="ui-mx-auto ui-w-full"
      style={{ maxWidth: '48rem', paddingTop: 'var(--space-2)' }}
    >
      <div className="ui-overflow-hidden ui-border ui-radius ui-bg-sunken">
        <div className="ui-flex ui-wrap ui-center ui-gap-3 ui-px-3 ui-py-2">
          <div className="ui-flex ui-min-w-0 ui-flex-1 ui-center ui-gap-2">
            <OperationIcon status={snapshot.status === 'completed' ? 'verified' : snapshot.status === 'failed' || snapshot.status === 'cancelled' ? 'failed' : snapshot.status === 'needs_review' || snapshot.status === 'interrupted' ? 'needs_review' : snapshot.status === 'running' || snapshot.status === 'pausing' ? 'executing' : 'prepared'} />
            <div className="ui-min-w-0">
              <p className="ui-text-s ui-font-medium ui-ink" role="status" aria-live="polite" style={{ margin: 0 }}>
                {RUN_STATUS_LABELS[snapshot.status]}
              </p>
              <p className="ui-text-s ui-tabular ui-ink-2" style={{ margin: '2px 0 0' }}>
                {verifiedCount} verified{runOperations.length > 0 ? ` · ${runOperations.length} operation${runOperations.length === 1 ? '' : 's'}` : ''}
              </p>
            </div>
          </div>

          {runSelector}

          <div className="ui-flex ui-center ui-gap-2">
            {actions.map((action) => (
              <button
                key={action}
                type="button"
                aria-label={`${pendingAction === action ? actionProgressLabel(action) : actionLabel(action)} execution`}
                disabled={Boolean(pendingAction) || waitsForStatus(action) || !onAction}
                onClick={() => void performAction(action)}
                className={action === 'stop' ? 'st-btn st-btn-danger st-btn-sm' : 'st-btn st-btn-secondary st-btn-sm'}
              >
                {pendingAction === action ? <Spinner size={13} /> : <ActionIcon action={action} />}
                {pendingAction === action ? actionProgressLabel(action) : actionLabel(action)}
              </button>
            ))}
          </div>
        </div>

        {snapshot.reason_code && snapshot.reason_code !== snapshot.status && (
          <p className="ui-border-t ui-px-3 ui-py-2 ui-text-s ui-warn-text" role="status" style={{ margin: 0 }}>
            {reasonText(snapshot.reason_code)}
          </p>
        )}
        {detailMode !== 'simple' && (
          <dl
            aria-label="Execution details"
            className="ui-grid-4 ui-gap-3 ui-border-t ui-px-3 ui-py-2 ui-text-s"
            style={{ margin: 0 }}
          >
            <div>
              <dt className="ui-ink-2">Attempt</dt>
              <dd className="ui-tabular ui-ink" style={{ margin: '2px 0 0' }}>{snapshot.attempt}</dd>
            </div>
            <div>
              <dt className="ui-ink-2">Started</dt>
              <dd className="ui-tabular ui-ink" style={{ margin: '2px 0 0' }}>{formatRunTime(snapshot.created_at)}</dd>
            </div>
            <div>
              <dt className="ui-ink-2">Last update</dt>
              <dd className="ui-tabular ui-ink" style={{ margin: '2px 0 0' }}>{formatRunTime(snapshot.updated_at)}</dd>
            </div>
            {snapshot.finished_at && (
              <div>
                <dt className="ui-ink-2">Finished</dt>
                <dd className="ui-tabular ui-ink" style={{ margin: '2px 0 0' }}>{formatRunTime(snapshot.finished_at)}</dd>
              </div>
            )}
          </dl>
        )}
        {detailMode === 'developer' && (
          <details className="st-disclosure ui-border-t">
            <summary className="st-disclosure-summary ui-ink-2">Technical diagnostics</summary>
            <dl
              aria-label="Run diagnostics"
              className="ui-grid-3 ui-gap-3 ui-border-t ui-px-3 ui-py-2 ui-text-s"
              style={{ margin: 0 }}
            >
              <div className="ui-min-w-0">
                <dt className="ui-ink-2">Run ID</dt>
                <dd className="ui-break-all ui-mono ui-ink" style={{ margin: '2px 0 0' }}>{snapshot.run_id}</dd>
              </div>
              <div>
                <dt className="ui-ink-2">Revision</dt>
                <dd className="ui-mono ui-tabular ui-ink" style={{ margin: '2px 0 0' }}>{snapshot.revision}</dd>
              </div>
              <div>
                <dt className="ui-ink-2">Event cursor</dt>
                <dd className="ui-mono ui-tabular ui-ink" style={{ margin: '2px 0 0' }}>{snapshot.last_seq}</dd>
              </div>
              {runEvents.length > 0 && (
                <div className="ui-col-span-full ui-min-w-0">
                  <dt className="ui-ink-2">Recent Run events</dt>
                  <dd style={{ margin: 'var(--space-1) 0 0' }}>
                    <ol className="ui-stack-1 ui-mono ui-ink-2" style={{ listStyle: 'none', padding: 0, margin: 0 }}>
                      {runEvents.slice(-8).map((event) => (
                        <li key={`${event.run_id}:${event.seq}`} className="ui-break-words">
                          #{event.seq} {event.type} · {formatRunTime(event.at)}
                        </li>
                      ))}
                    </ol>
                  </dd>
                </div>
              )}
            </dl>
          </details>
        )}
        {connected === false && snapshot.status === 'running' && (
          <p className="ui-border-t ui-px-3 ui-py-2 ui-text-s ui-warn-text" role="status" aria-live="polite" style={{ margin: 0 }}>
            Reconnecting to execution updates. The last saved status is shown.
          </p>
        )}
        {(error || actionError) && (
          <div className="ui-flex ui-center ui-justify-between ui-gap-3 ui-border-t ui-px-3 ui-py-2 ui-text-s ui-danger-text" role="alert">
            <span>{actionError || error}</span>
            {onRefresh && (
              <button type="button" onClick={() => void onRefresh()} className="st-btn st-btn-secondary ui-shrink-0">
                Refresh status
              </button>
            )}
          </div>
        )}

        {hasRecovery && (onResolveOperation || onUndo) && (
          <div className="ui-border-t ui-px-3 ui-py-2">
            <RecoveryPanel
              snapshot={snapshot}
              operations={runOperations}
              recovery={runRecovery}
              onResolveOperation={onResolveOperation}
              onUndo={onUndo}
              onRefresh={onRefresh}
            />
          </div>
        )}

        {runOperations.length > 0 && (
          <details open={operationsExpanded} className="st-disclosure ui-border-t">
            <summary
              onClick={(event) => {
                event.preventDefault()
                setOperationsExpanded((expanded) => !expanded)
              }}
              className="st-disclosure-summary ui-ink-2"
              style={{ justifyContent: 'flex-start' }}
            >
              Operation details <span className="ui-ink-2">({runOperations.length})</span>
            </summary>
            <ol className="ui-stack-1 ui-px-3" aria-label="Execution operations" style={{ listStyle: 'none', margin: 0, paddingBottom: 'var(--space-3)' }}>
              {runOperations.map((operation) => (
                <li key={operation.operation_id} className="ui-flex ui-min-w-0 ui-start ui-gap-2 ui-radius ui-bg-raised ui-border ui-px-3 ui-py-2">
                  <span className="ui-shrink-0" style={{ marginTop: '2px' }}><OperationIcon status={operation.status} /></span>
                  <div className="ui-min-w-0 ui-flex-1">
                    <p className="ui-break-words ui-text-s ui-ink" style={{ margin: 0 }}>
                      {operation.sequence}. {humanize(operation.operation_kind)}
                      {!browserOperationOutcome(operation.evidence) && (
                        <span className="ui-ink-2" style={{ marginLeft: 'var(--space-2)' }}>{OPERATION_STATUS_LABELS[operation.status]}</span>
                      )}
                    </p>
                    {detailMode === 'developer' && (
                      <dl
                        className="ui-mt-1 ui-grid ui-gap-1 ui-text-s ui-ink-2"
                        style={{ gridTemplateColumns: 'auto minmax(0, 1fr)', columnGap: 'var(--space-2)', margin: 'var(--space-1) 0 0' }}
                      >
                        <dt>Operation ID</dt><dd className="ui-break-all ui-mono ui-ink" style={{ margin: 0 }}>{operation.operation_id}</dd>
                        <dt>Effect class</dt><dd className="ui-ink" style={{ margin: 0 }}>{operation.effect_class}</dd>
                        <dt>Snapshot</dt><dd className="ui-ink" style={{ margin: 0 }}>{operation.snapshot_available ? 'Available' : 'Unavailable'}</dd>
                        {operation.reason_code && <><dt>Reason code</dt><dd className="ui-break-all ui-mono ui-ink" style={{ margin: 0 }}>{operation.reason_code}</dd></>}
                      </dl>
                    )}
                    {operation.reason_code && <p className="ui-mt-1 ui-text-s ui-ink-2" style={{ margin: 'var(--space-1) 0 0' }}>{reasonText(operation.reason_code)}</p>}
                    <BrowserVerificationStatus outcome={browserOperationOutcome(operation.evidence)} detail />
                    {Object.keys(operation.evidence).length > 0 && (
                      <details className="st-disclosure ui-mt-1">
                        <summary className="st-disclosure-summary ui-text-s ui-ink-2" style={{ padding: 0, justifyContent: 'flex-start' }}>Verification evidence</summary>
                        <dl
                          className="ui-mt-1 ui-grid ui-gap-1 ui-text-s ui-ink-2"
                          style={{ gridTemplateColumns: 'auto minmax(0, 1fr)', columnGap: 'var(--space-2)', margin: 'var(--space-1) 0 0' }}
                        >
                          {Object.entries(operation.evidence).map(([key, value]) => (
                            <div key={key} style={{ display: 'contents' }}>
                              <dt>{humanize(key)}</dt>
                              <dd className="ui-break-all ui-ink" style={{ margin: 0 }}>{String(value)}</dd>
                            </div>
                          ))}
                        </dl>
                      </details>
                    )}
                  </div>
                </li>
              ))}
            </ol>
          </details>
        )}
      </div>
    </section>
  )
}

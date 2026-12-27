import { useEffect, useMemo, useRef, useState } from 'react'
import { Icon, Spinner } from './ui/Icon'
import { ApiError } from '../lib/api/client'
import { fetchUndoCapability, previewUndoFileMutation } from '../lib/api/fileMutations'
import type { FileMutationUndoResult, UndoCapability, UndoPreview } from '../lib/api/fileMutations'
import type { OperationResolution, RecoveryReport, RunOperation, RunSnapshot } from '../lib/api/runs'
import { UnifiedDiff } from './UnifiedDiff'
import { humanize } from '../lib/format'

type CapabilityStatus = UndoCapability['status']

const UNRESOLVED_STATUSES = new Set<RunOperation['status']>([
  'prepared', 'authorized', 'executing', 'uncertain', 'needs_review',
])

const CAPABILITY_COPY: Record<CapabilityStatus, string> = {
  available: 'Undo is available',
  unavailable: 'Undo is unavailable for this operation',
  expired: 'Undo evidence has expired',
  undone: 'This change has already been undone',
  needs_review: 'This operation needs review before Undo',
  conflict: 'The file changed after this operation. Undo is unavailable.',
}

function undoFileState(state: Record<string, unknown>): string {
  if (state.exists === false) return 'Will not exist'
  const kind = typeof state.kind === 'string' ? humanize(state.kind) : 'File'
  const size = typeof state.size === 'number' && Number.isFinite(state.size)
    ? ` · ${state.size.toLocaleString()} bytes`
    : ''
  return `${kind}${size}`
}

function resolutionErrorText(error: unknown, resolution: OperationResolution): string {
  if (error instanceof ApiError && error.code === 'revision_conflict') {
    return 'The execution changed. The latest status is being loaded.'
  }
  return error instanceof Error ? error.message : `Could not ${resolution} this operation.`
}

function undoErrorText(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.code === 'undo_conflict') return 'File changed after this operation. Undo was not applied.'
    if (error.code === 'permission_denied') return 'Current file permissions do not allow Undo.'
    if (error.code === 'undo_confirmation_expired') return 'The Undo preview expired. Prepare a new preview before confirming.'
    if (error.code === 'revision_conflict' || error.code === 'stale_preview') {
      return 'The execution changed before Undo. The latest status is being loaded.'
    }
    if (error.code === 'undo_unavailable') return 'Undo is no longer available for this operation.'
  }
  return error instanceof Error ? error.message : 'Undo could not be completed.'
}

async function checkedCapability(operationId: string, snapshot: RunSnapshot, signal?: AbortSignal) {
  const capability = await fetchUndoCapability(operationId, snapshot.run_id, snapshot.conversation_id, signal)
  if (capability.run_id !== snapshot.run_id || capability.operation_id !== operationId) {
    throw new Error('Undo status belongs to another change.')
  }
  return capability
}

export interface RecoveryPanelProps {
  snapshot: RunSnapshot
  operations?: RunOperation[]
  recovery?: RecoveryReport | null
  onResolveOperation?: (operationId: string, resolution: OperationResolution) => void | Promise<void>
  onUndo?: (operation: RunOperation, capability: UndoCapability, confirmationId: string) => Promise<FileMutationUndoResult>
  onRefresh?: () => void | Promise<void>
  onAcknowledge?: () => Promise<unknown>
}

export function RecoveryPanel({
  snapshot,
  operations = [],
  recovery,
  onResolveOperation,
  onUndo,
  onRefresh,
  onAcknowledge,
}: RecoveryPanelProps) {
  const [acknowledging, setAcknowledging] = useState(false)
  const [acknowledgeError, setAcknowledgeError] = useState('')
  const [undoCapabilities, setUndoCapabilities] = useState<Record<string, UndoCapability>>({})
  const [undoCheckErrors, setUndoCheckErrors] = useState<Record<string, string>>({})
  const [undoOutcomes, setUndoOutcomes] = useState<Record<string, string>>({})
  const [pendingResolution, setPendingResolution] = useState<{ id: string; action: OperationResolution } | null>(null)
  const [pendingUndoId, setPendingUndoId] = useState<string | null>(null)
  const [undoPreviews, setUndoPreviews] = useState<Record<string, UndoPreview>>({})
  const [pendingUndoPreviewId, setPendingUndoPreviewId] = useState<string | null>(null)
  const [actionErrors, setActionErrors] = useState<Record<string, string>>({})
  const undoPreviewRequestRef = useRef<{ operationId: string; contextKey: string; controller: AbortController } | null>(null)
  const undoContextKey = `${snapshot.run_id}\0${snapshot.conversation_id}\0${snapshot.revision}`
  const undoContextKeyRef = useRef(undoContextKey)
  undoContextKeyRef.current = undoContextKey

  const visibleOperations = useMemo(() => {
    const byId = new Map(operations.map((operation) => [operation.operation_id, operation]))
    for (const operation of recovery?.unresolved_operations ?? []) {
      if (!byId.has(operation.operation_id)) byId.set(operation.operation_id, operation)
    }
    return [...byId.values()].sort((left, right) => left.sequence - right.sequence)
  }, [operations, recovery?.unresolved_operations])

  const undoCandidates = visibleOperations.filter((operation) => (
    operation.status === 'verified'
    && operation.effect_class === 'verifiable_write'
    && ['file_write', 'file_move', 'file_delete'].includes(operation.operation_kind)
  ))
  const candidateKey = JSON.stringify(undoCandidates.map((operation) => operation.operation_id))
  const unresolved = visibleOperations.filter((operation) => UNRESOLVED_STATUSES.has(operation.status))

  useEffect(() => {
    undoPreviewRequestRef.current?.controller.abort()
    undoPreviewRequestRef.current = null
    const operationIds = JSON.parse(candidateKey) as string[]
    const controller = new AbortController()
    let cancelled = false
    setUndoCapabilities({})
    setUndoCheckErrors({})
    setUndoPreviews({})
    setPendingUndoPreviewId(null)
    if (operationIds.length === 0) return () => controller.abort()

    void Promise.all(operationIds.map(async (operationId) => {
      try {
        const capability = await checkedCapability(operationId, snapshot, controller.signal)
        if (cancelled) return
        setUndoCapabilities((current) => ({ ...current, [operationId]: capability }))
      } catch (error) {
        if (cancelled || (error instanceof DOMException && error.name === 'AbortError')) return
        setUndoCheckErrors((current) => ({
          ...current,
          [operationId]: 'Undo status could not be checked. Refresh to try again.',
        }))
      }
    }))

    return () => {
      cancelled = true
      controller.abort()
      if (undoPreviewRequestRef.current?.contextKey === undoContextKey) {
        undoPreviewRequestRef.current.controller.abort()
        undoPreviewRequestRef.current = null
      }
    }
  }, [candidateKey, undoContextKey])

  const runResolution = async (operationId: string, resolution: OperationResolution) => {
    if (!onResolveOperation || pendingResolution || pendingUndoId || pendingUndoPreviewId) return
    setPendingResolution({ id: operationId, action: resolution })
    setActionErrors((current) => ({ ...current, [operationId]: '' }))
    try {
      await onResolveOperation(operationId, resolution)
      void onRefresh?.()
    } catch (error) {
      setActionErrors((current) => ({ ...current, [operationId]: resolutionErrorText(error, resolution) }))
      void onRefresh?.()
    } finally {
      setPendingResolution(null)
    }
  }

  const runUndo = async (operation: RunOperation) => {
    const capability = undoCapabilities[operation.operation_id]
    const preview = undoPreviews[operation.operation_id]
    if (!onUndo || !capability || capability.status !== 'available' || !preview || pendingUndoId || pendingUndoPreviewId) return
    setPendingUndoId(operation.operation_id)
    setActionErrors((current) => ({ ...current, [operation.operation_id]: '' }))
    try {
      const result = await onUndo(operation, capability, preview.confirmation_id)
      setUndoPreviews((current) => {
        const next = { ...current }
        delete next[operation.operation_id]
        return next
      })
      if (result.status === 'undone') {
        setUndoCapabilities((current) => ({
          ...current,
          [operation.operation_id]: { ...capability, status: 'undone' },
        }))
        setUndoOutcomes((current) => ({ ...current, [operation.operation_id]: '' }))
      } else {
        setUndoOutcomes((current) => ({ ...current, [operation.operation_id]: result.status || 'unknown' }))
        if (result.status === 'needs_review') {
          setUndoCapabilities((current) => ({
            ...current,
            [operation.operation_id]: { ...capability, status: 'needs_review', reason_code: result.reason_code },
          }))
        }
      }
      void onRefresh?.()
    } catch (error) {
      setActionErrors((current) => ({ ...current, [operation.operation_id]: undoErrorText(error) }))
      if (error instanceof ApiError) {
        const status: CapabilityStatus | undefined = error.code === 'undo_conflict' ? 'conflict'
          : error.code === 'undo_unavailable' ? 'unavailable'
            : error.code === 'external_effect_unknown' ? 'needs_review' : undefined
        if (status) {
          setUndoCapabilities((current) => ({
            ...current,
            [operation.operation_id]: { ...capability, status },
          }))
        }
      }
      void onRefresh?.()
    } finally {
      setPendingUndoId(null)
    }
  }

  const prepareUndoPreview = async (operation: RunOperation) => {
    const capability = undoCapabilities[operation.operation_id]
    if (
      !capability
      || capability.status !== 'available'
      || pendingUndoPreviewId
      || pendingUndoId
      || Object.keys(undoPreviews).length > 0
    ) return
    setPendingUndoPreviewId(operation.operation_id)
    setActionErrors((current) => ({ ...current, [operation.operation_id]: '' }))
    const requestContextKey = undoContextKey
    const controller = new AbortController()
    undoPreviewRequestRef.current?.controller.abort()
    undoPreviewRequestRef.current = {
      operationId: operation.operation_id,
      contextKey: requestContextKey,
      controller,
    }
    try {
      const preview = await previewUndoFileMutation(operation.operation_id, {
        run_id: snapshot.run_id,
        conversation_id: snapshot.conversation_id,
        expected_revision: capability.revision,
      }, controller.signal)
      if (
        controller.signal.aborted
        || undoContextKeyRef.current !== requestContextKey
        || undoPreviewRequestRef.current?.controller !== controller
      ) return
      if (preview.run_id !== snapshot.run_id || preview.conversation_id !== snapshot.conversation_id
        || preview.operation_id !== operation.operation_id || preview.revision !== capability.revision) {
        throw new Error('The Undo preview does not match this change.')
      }
      setUndoPreviews((current) => ({ ...current, [operation.operation_id]: preview }))
    } catch (error) {
      if (
        controller.signal.aborted
        || undoContextKeyRef.current !== requestContextKey
        || (error instanceof DOMException && error.name === 'AbortError')
      ) return
      setActionErrors((current) => ({ ...current, [operation.operation_id]: undoErrorText(error) }))
      if (error instanceof ApiError && error.code === 'undo_conflict') {
        setUndoCapabilities((current) => ({
          ...current,
          [operation.operation_id]: { ...capability, status: 'conflict', reason_code: 'undo_conflict' },
        }))
      }
      void onRefresh?.()
    } finally {
      if (undoPreviewRequestRef.current?.controller === controller) {
        undoPreviewRequestRef.current = null
        setPendingUndoPreviewId(null)
      }
    }
  }

  const cancelUndoPreview = (operationId: string) => {
    setUndoPreviews((current) => {
      const next = { ...current }
      delete next[operationId]
      return next
    })
  }

  const refreshUndoStatus = async (operation: RunOperation) => {
    setUndoCheckErrors((current) => ({ ...current, [operation.operation_id]: '' }))
    try {
      const capability = await checkedCapability(operation.operation_id, snapshot)
      setUndoCapabilities((current) => ({ ...current, [operation.operation_id]: capability }))
      setUndoOutcomes((current) => ({ ...current, [operation.operation_id]: '' }))
      setActionErrors((current) => ({ ...current, [operation.operation_id]: '' }))
      void onRefresh?.()
    } catch {
      setUndoCheckErrors((current) => ({
        ...current,
        [operation.operation_id]: 'Undo status could not be checked. Refresh to try again.',
      }))
    }
  }

  const needsReview = snapshot.status === 'interrupted' || snapshot.status === 'needs_review'
  if (!needsReview && unresolved.length === 0 && undoCandidates.length === 0) return null

  const acknowledge = async () => {
    if (!onAcknowledge) return
    setAcknowledging(true)
    setAcknowledgeError('')
    try {
      await onAcknowledge()
    } catch {
      setAcknowledgeError('Your answer could not be saved. The latest status is loading; try again.')
    } finally {
      setAcknowledging(false)
    }
  }
  return (
    <section aria-label="Recovery and file changes" className="ui-stack-2">
      <header className="ui-flex ui-center ui-gap-2">
        {needsReview
          ? <Icon name="shield" size={14} className="ui-shrink-0 ui-warn-text" />
          : <Icon name="undo" size={14} className="ui-shrink-0 ui-ink-2" />}
        <h2 className="ui-text-s ui-font-medium ui-ink" style={{ margin: 0 }}>{needsReview ? 'Review before continuing' : 'File changes'}</h2>
      </header>

      {needsReview && (
        <p className="ui-text-s ui-ink" role="status" style={{ margin: 0 }}>
          {unresolved.length > 0
            ? 'Monaw could not tell whether an action worked, so it stopped instead of repeating it. Check the result yourself, then go on.'
            : 'This task was interrupted before it finished. Check what it changed, then go on.'}
        </p>
      )}
      {needsReview && onAcknowledge && snapshot.available_actions.includes('acknowledge') && (
        <div>
          <button type="button" className="st-btn st-btn-primary st-btn-sm"
            disabled={acknowledging || pendingResolution !== null} onClick={() => void acknowledge()}>
            {acknowledging && <Spinner size={11} />}I’ve checked it
          </button>
          {acknowledgeError && <p role="alert" className="ui-mt-1 ui-text-s ui-danger-text">{acknowledgeError}</p>}
        </div>
      )}

      <ul className="ui-stack-2" style={{ listStyle: 'none', padding: 0, margin: 0 }}>
        {visibleOperations.map((operation) => {
          const actions = new Set(snapshot.available_actions)
          const canVerify = actions.has('verify')
            && operation.effect_class === 'verifiable_write'
            && operation.snapshot_available
            && operation.attempt === snapshot.attempt
            && ['executing', 'uncertain', 'needs_review'].includes(operation.status)
          const canSkip = actions.has('skip') && UNRESOLVED_STATUSES.has(operation.status)
          const capability = undoCapabilities[operation.operation_id]
          const undoPreview = undoPreviews[operation.operation_id]
          const hasOtherUndoPreview = Object.keys(undoPreviews).some((operationId) => operationId !== operation.operation_id)
          const isUnresolved = UNRESOLVED_STATUSES.has(operation.status)
          const isCandidate = operation.status === 'verified'
            && operation.effect_class === 'verifiable_write'
            && ['file_write', 'file_move', 'file_delete'].includes(operation.operation_kind)

          if (!isUnresolved && !isCandidate) return null

          return (
            <li key={operation.operation_id} className="ui-border ui-radius ui-bg-raised ui-px-3 ui-py-2">
              <div className="ui-flex ui-wrap ui-center ui-justify-between ui-gap-2">
                <div className="ui-flex ui-min-w-0 ui-center ui-gap-2">
                  {isUnresolved
                    ? <Icon name="warning" size={13} className="ui-shrink-0 ui-warn-text" />
                    : <Icon name="success" size={13} className="ui-shrink-0 ui-ok-text" />}
                  <div className="ui-min-w-0">
                    <p className="ui-break-words ui-text-s ui-ink" style={{ margin: 0 }}>
                      {humanize(operation.operation_kind)} <span className="ui-ink-2">· {humanize(operation.status)}</span>
                    </p>
                    {typeof operation.input_summary.path === 'string' && (
                      <p className="ui-mt-1 ui-break-all ui-mono ui-text-s ui-ink-2" style={{ margin: 'var(--space-1) 0 0' }}>
                        {operation.input_summary.path}
                      </p>
                    )}
                    {operation.reason_code && operation.reason_code !== operation.status && (
                      <p className="ui-mt-1 ui-break-words ui-text-s ui-ink-2" style={{ margin: 'var(--space-1) 0 0' }}>
                        {humanize(operation.reason_code)}
                      </p>
                    )}
                    {operation.effect_class === 'opaque_effect' && isUnresolved && (
                      <p className="ui-mt-1 ui-text-s ui-warn-text" style={{ margin: 'var(--space-1) 0 0' }}>
                        Monaw can’t check this action by itself.
                      </p>
                    )}
                  </div>
                </div>

                <div className="ui-flex ui-shrink-0 ui-center ui-gap-2">
                  {canVerify && onResolveOperation && (
                    <button
                      type="button"
                      disabled={pendingResolution !== null || pendingUndoId !== null}
                      onClick={() => void runResolution(operation.operation_id, 'verify')}
                      className="st-btn st-btn-secondary st-btn-sm"
                    >
                      {pendingResolution?.id === operation.operation_id && pendingResolution.action === 'verify'
                        ? <Spinner size={11} /> : <Icon name="success" size={11} />}
                      Verify
                    </button>
                  )}
                  {canSkip && onResolveOperation && (
                    <button
                      type="button"
                      disabled={pendingResolution !== null || pendingUndoId !== null}
                      onClick={() => void runResolution(operation.operation_id, 'skip')}
                      className="st-btn st-btn-secondary st-btn-sm"
                    >
                      Skip
                    </button>
                  )}
                  {isCandidate && (
                    undoOutcomes[operation.operation_id]
                      ? (
                        <div className="ui-flex ui-center ui-gap-2">
                          <span className="ui-text-s ui-warn-text" role="status">
                            Undo returned {humanize(undoOutcomes[operation.operation_id])}. Check the latest status before retrying.
                          </span>
                          <button
                            type="button"
                            onClick={() => void refreshUndoStatus(operation)}
                            className="st-btn st-btn-secondary st-btn-sm ui-shrink-0"
                          >
                            Refresh
                          </button>
                        </div>
                      )
                      : capability?.status === 'available' && onUndo
                        ? pendingUndoId === operation.operation_id
                          ? <span className="ui-inline-flex ui-center ui-gap-1 ui-text-s ui-warn-text" role="status"><Spinner size={11} />Undoing…</span>
                          : pendingUndoPreviewId === operation.operation_id
                            ? <span className="ui-inline-flex ui-center ui-gap-1 ui-text-s ui-warn-text" role="status"><Spinner size={11} />Preparing Undo preview…</span>
                            : undoPreview
                              ? <span className="ui-text-s ui-warn-text" role="status">Review the changes below</span>
                              : (
                                <button
                                  type="button"
                                  disabled={pendingUndoId !== null || pendingUndoPreviewId !== null || pendingResolution !== null || hasOtherUndoPreview}
                                  onClick={() => void prepareUndoPreview(operation)}
                                  className="st-btn st-btn-danger st-btn-sm"
                                >
                                  <Icon name="undo" size={11} /> Undo
                                </button>
                              )
                        : capability
                          ? (
                            <span
                              className={`ui-text-s ${capability.status === 'conflict' ? 'ui-warn-text' : 'ui-ink-2'}`}
                              role={capability.status === 'conflict' ? 'status' : undefined}
                            >
                              {CAPABILITY_COPY[capability.status]}
                            </span>
                          )
                          : undoCheckErrors[operation.operation_id]
                            ? (
                              <>
                                <span className="ui-text-s ui-warn-text" role="status">{undoCheckErrors[operation.operation_id]}</span>
                                <button
                                  type="button"
                                  className="st-btn st-btn-sm st-btn-ghost"
                                  onClick={() => void refreshUndoStatus(operation)}
                                >
                                  Refresh
                                </button>
                              </>
                            )
                            : <span className="ui-inline-flex ui-center ui-gap-1 ui-text-s ui-ink-2" role="status"><Icon name="clock" size={11} />Checking Undo…</span>
                  )}
                </div>
              </div>
              {undoPreview && capability?.status === 'available' && onUndo && (
                <section
                  aria-label="Undo confirmation preview"
                  className="action-card action-card--danger ui-mt-2 ui-stack-2"
                  role="group"
                >
                  <div>
                    <h3 className="ui-text-s ui-font-medium ui-ink" style={{ margin: 0 }}>Review what Undo will change</h3>
                    <p className="ui-mt-1 ui-text-s ui-ink-2" style={{ margin: 'var(--space-1) 0 0' }}>
                      This preview is bound to the current file state and expires in {Math.max(0, Math.ceil(undoPreview.expires_in_seconds / 60))} minutes.
                    </p>
                  </div>
                  <ul className="ui-stack-2" aria-label="Files affected by Undo" style={{ listStyle: 'none', padding: 0, margin: 0 }}>
                    {undoPreview.files.map((file) => {
                      const diff = file.preview
                      const diffText = typeof diff.text === 'string' ? diff.text : ''
                      return (
                        <li key={`${file.path}-${file.role}`} className="ui-border ui-radius ui-bg-sunken ui-p-2">
                          <p className="ui-break-all ui-mono ui-text-s ui-ink" style={{ margin: 0 }}>{file.path}</p>
                          <p className="ui-text-s ui-ink-2" style={{ margin: '2px 0 0' }}>Undo will {humanize(file.action).toLowerCase()} this file.</p>
                          <dl
                            className="ui-mt-1 ui-grid ui-gap-1 ui-text-s"
                            style={{ gridTemplateColumns: 'auto minmax(0, 1fr)', columnGap: 'var(--space-2)', margin: 'var(--space-1) 0 0' }}
                          >
                            <dt className="ui-ink-2">Current</dt>
                            <dd className="ui-ink" style={{ margin: 0 }}>{undoFileState(file.before)}</dd>
                            <dt className="ui-ink-2">After Undo</dt>
                            <dd className="ui-ink" style={{ margin: 0 }}>{undoFileState(file.after)}</dd>
                          </dl>
                          {diff.kind === 'unified_diff' && diffText
                            ? <UnifiedDiff label={`Undo text diff for ${file.path}`} text={diffText} className="ui-mt-2" style={{ maxHeight: '12rem' }} />
                            : <p className="ui-mt-2 ui-text-s ui-ink-2" style={{ margin: 'var(--space-2) 0 0' }}>A text diff is unavailable for this file; the byte sizes above show the change.</p>}
                        </li>
                      )
                    })}
                  </ul>
                  <div className="ui-flex ui-wrap ui-center ui-gap-2">
                    <button
                      type="button"
                      autoFocus
                      onFocus={event => event.currentTarget.closest('[role="group"]')?.scrollIntoView?.({ block: 'end' })}
                      disabled={pendingUndoId !== null}
                      onClick={() => cancelUndoPreview(operation.operation_id)}
                      className="st-btn st-btn-ghost st-btn-sm"
                    >
                      Cancel
                    </button>
                    <button
                      type="button"
                      disabled={pendingUndoId !== null || pendingResolution !== null}
                      onClick={() => void runUndo(operation)}
                      className="st-btn st-btn-danger st-btn-sm"
                    >
                      Undo
                    </button>
                  </div>
                </section>
              )}
              {actionErrors[operation.operation_id] && (
                <p className="ui-mt-2 ui-text-s ui-warn-text" role="alert" style={{ margin: 'var(--space-2) 0 0' }}>
                  {actionErrors[operation.operation_id]}
                </p>
              )}
            </li>
          )
        })}
      </ul>
    </section>
  )
}

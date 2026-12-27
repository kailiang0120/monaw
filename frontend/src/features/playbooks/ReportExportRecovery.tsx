import { useEffect, useState } from 'react'
import { RecoveryPanel } from '../../components/RecoveryPanel'
import { undoFileMutation } from '../../lib/api/fileMutations'
import type { ExportRun } from '../../lib/api/reports'
import { fetchRun, fetchRunOperations, type RunOperation, type RunSnapshot } from '../../lib/api/runs'

interface Props {
  run: ExportRun
  undone?: boolean
  setBusy: (busy: boolean) => void
  onUndone: () => void
}

export function ReportExportRecovery({ run, undone, setBusy, onUndone }: Props) {
  const [details, setDetails] = useState<{ snapshot: RunSnapshot; operation: RunOperation } | null>()
  const [retry, setRetry] = useState(0)
  const { run_id, conversation_id, operation_id } = run

  // Each batch has its own export. A newer run in the same chat must never replace it.
  useEffect(() => {
    if (undone) return
    const controller = new AbortController()
    const { signal } = controller
    setDetails(undefined)
    void Promise.all([fetchRun(run_id, signal), fetchRunOperations(run_id, 0, 100, signal)])
      .then(([snapshot, page]) => {
        if (signal.aborted) return
        const operation = page.operations.find(item => item.operation_id === operation_id)
        if (snapshot.run_id !== run_id || snapshot.conversation_id !== conversation_id || snapshot.status !== 'completed'
          || page.run_id !== run_id || page.conversation_id !== conversation_id || operation?.run_id !== run_id
          || operation.operation_kind !== 'file_write' || operation.effect_class !== 'verifiable_write'
          || operation.status !== 'verified') {
          setDetails(null)
          return
        }
        setDetails({ snapshot, operation })
      })
      .catch(() => { if (!signal.aborted) setDetails(null) })
    return () => controller.abort()
  }, [run_id, conversation_id, operation_id, undone, retry])

  const failed = !undone && details === null
  return <>
    <div className={undone || failed ? 'ui-flex ui-wrap ui-center ui-gap-2' : 'sr-only'}>
      <p role="status" className="st-desc">
        {undone && 'CSV removed. You can still download the verified result.'}
        {failed && 'Could not verify the CSV export for Undo.'}
      </p>
      {failed && <button type="button" className="st-btn st-btn-sm st-btn-secondary" onClick={() => setRetry(value => value + 1)}>
        Retry
      </button>}
    </div>
    {details && !undone && <RecoveryPanel snapshot={details.snapshot} operations={[details.operation]}
      onUndo={async (operation, capability, confirmation_id) => {
        if (operation.run_id !== run_id || operation.operation_id !== operation_id
          || capability.run_id !== run_id || capability.operation_id !== operation_id) {
          throw new Error('The Undo request does not match this export.')
        }
        setBusy(true)
        try {
          const result = await undoFileMutation(operation_id, {
            run_id, conversation_id, expected_revision: capability.revision, confirmation_id,
          })
          if (result.run_id !== run_id || result.operation_id !== operation_id) {
            throw new Error('Could not verify the Undo result for this export.')
          }
          if (result.status === 'undone') onUndone()
          return result
        } finally {
          setBusy(false)
        }
      }} />}
  </>
}

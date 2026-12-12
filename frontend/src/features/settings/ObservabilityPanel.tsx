import { useEffect, useRef, useState } from 'react'
import { MessageDialog } from '../../components/ui/MessageDialog'
import { Note, SearchInput, SegmentedControl } from '../../components/ui/Panel'
import { Dropdown } from '../../components/Dropdown'
import { SupportReport } from './SupportReport'
import {
  deleteRuntimeData,
  enableSupportMode,
  exportObservabilityDebugBundle,
  fetchBackendLogTail,
  fetchObservabilityErrors,
  fetchObservabilityRun,
  fetchObservabilityRuns,
  fetchObservabilitySummary,
  replayObservabilityRun,
} from '../../lib/api/diagnostics'
import { ApiError } from '../../lib/api/client'
import type {
  ObservabilityBackendLog as ObservabilityBackendLogType,
  ObservabilityError,
  ObservabilityRun,
  ObservabilityRunDetail as ObservabilityRunDetailType,
  ObservabilitySummary,
} from '../../lib/api/types'
import { EMPTY_SUMMARY, formatNumber, shortId } from './observability/format'
import { ObservabilityOverview } from './observability/ObservabilityOverview'
import { ObservabilityRunsList } from './observability/ObservabilityRunsList'
import { ObservabilityRunDetail } from './observability/ObservabilityRunDetail'
import { ObservabilityErrorsList } from './observability/ObservabilityErrorsList'
import { ObservabilityBackendLog } from './observability/ObservabilityBackendLog'

type ViewMode = 'runs' | 'errors' | 'backend' | 'report'

const SEARCH_DEBOUNCE_MS = 180

export function ObservabilityPanel({ refreshKey = 0 }: { refreshKey?: number }) {
  const [summary, setSummary] = useState<ObservabilitySummary>(EMPTY_SUMMARY)
  const [runs, setRuns] = useState<ObservabilityRun[]>([])
  const [errors, setErrors] = useState<ObservabilityError[]>([])
  const [backendLog, setBackendLog] = useState<ObservabilityBackendLogType | null>(null)
  const [supportModeRequired, setSupportModeRequired] = useState(false)
  const [enablingSupportMode, setEnablingSupportMode] = useState(false)
  const [selectedRunId, setSelectedRunId] = useState('')
  const [selectedRun, setSelectedRun] = useState<ObservabilityRunDetailType | null>(null)
  const [view, setView] = useState<ViewMode>('runs')
  const [statusFilter, setStatusFilter] = useState('')
  const [sourceFilter, setSourceFilter] = useState('')
  const [query, setQuery] = useState('')
  const [debouncedQuery, setDebouncedQuery] = useState('')
  const [loading, setLoading] = useState(false)
  const [detailLoading, setDetailLoading] = useState(false)
  const [actionRunId, setActionRunId] = useState('')
  const [deletingData, setDeletingData] = useState(false)
  const [confirmDelete, setConfirmDelete] = useState(false)
  const [notice, setNotice] = useState('')
  const [error, setError] = useState('')
  const refreshAbortRef = useRef<AbortController | null>(null)
  const detailAbortRef = useRef<AbortController | null>(null)
  const didFilterMountRef = useRef(false)

  useEffect(() => {
    if (!query) {
      setDebouncedQuery('')
      return
    }
    const timer = window.setTimeout(() => setDebouncedQuery(query), SEARCH_DEBOUNCE_MS)
    return () => window.clearTimeout(timer)
  }, [query])

  const loadSummary = async (signal?: AbortSignal) => {
    setSummary(await fetchObservabilitySummary(signal))
  }

  const loadRuns = async (signal?: AbortSignal, search = debouncedQuery) => {
    setRuns(await fetchObservabilityRuns({
      status: statusFilter,
      source: sourceFilter,
      q: search,
      limit: 100,
      signal,
    }))
  }

  const loadErrors = async (signal?: AbortSignal, search = debouncedQuery) => {
    setErrors(await fetchObservabilityErrors({ q: search, limit: 100, signal }))
  }

  /**
   * Reading backend.log needs support mode, so a 403 is a normal state, not a
   * failure — it means "ask the user to turn support mode on", and must not
   * surface as a red banner over the rest of the panel.
   */
  const loadBackendLog = async (signal?: AbortSignal) => {
    try {
      setBackendLog(await fetchBackendLogTail(500, signal))
      setSupportModeRequired(false)
    } catch (exc) {
      if (exc instanceof ApiError && exc.status === 403) {
        setBackendLog(null)
        setSupportModeRequired(true)
        return
      }
      throw exc
    }
  }

  const refreshAll = async () => {
    refreshAbortRef.current?.abort()
    const controller = new AbortController()
    refreshAbortRef.current = controller
    setLoading(true)
    setError('')
    try {
      await Promise.all([
        loadSummary(controller.signal),
        loadRuns(controller.signal),
        loadErrors(controller.signal),
      ])
      if (selectedRunId) {
        setSelectedRun(await fetchObservabilityRun(selectedRunId, controller.signal))
      }
    } catch (exc) {
      if (controller.signal.aborted) return
      setError(exc instanceof Error ? exc.message : 'Failed to load observability data')
    } finally {
      if (refreshAbortRef.current === controller) {
        refreshAbortRef.current = null
        setLoading(false)
      }
    }
  }

  useEffect(() => {
    void refreshAll()
    return () => {
      refreshAbortRef.current?.abort()
      detailAbortRef.current?.abort()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  useEffect(() => {
    if (!refreshKey) return
    void refreshAll()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [refreshKey])

  useEffect(() => {
    if (!didFilterMountRef.current) {
      didFilterMountRef.current = true
      return
    }
    const controller = new AbortController()
    void (async () => {
      try {
        if (view === 'runs') {
          await loadRuns(controller.signal, debouncedQuery)
          return
        }
        if (view === 'errors') {
          await loadErrors(controller.signal, debouncedQuery)
        }
      } catch (exc) {
        if (controller.signal.aborted) return
        setError(exc instanceof Error ? exc.message : 'Failed to apply filters')
      }
    })()
    return () => controller.abort()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [statusFilter, sourceFilter, debouncedQuery, view])

  useEffect(() => {
    if (view !== 'backend') return
    const controller = new AbortController()
    void (async () => {
      try {
        await loadBackendLog(controller.signal)
      } catch (exc) {
        if (controller.signal.aborted) return
        setError(exc instanceof Error ? exc.message : 'Failed to load backend log')
      }
    })()
    return () => controller.abort()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [view])

  const turnOnSupportMode = async () => {
    setEnablingSupportMode(true)
    setError('')
    try {
      await enableSupportMode(600)
      await loadBackendLog()
    } catch (exc) {
      setError(exc instanceof Error ? exc.message : 'Failed to enable support mode')
    } finally {
      setEnablingSupportMode(false)
    }
  }

  const selectRun = async (runId: string) => {
    setSelectedRunId(runId)
    setDetailLoading(true)
    setError('')
    detailAbortRef.current?.abort()
    const controller = new AbortController()
    detailAbortRef.current = controller
    try {
      setSelectedRun(await fetchObservabilityRun(runId, controller.signal))
    } catch (exc) {
      if (controller.signal.aborted) return
      setError(exc instanceof Error ? exc.message : 'Failed to load run detail')
    } finally {
      if (detailAbortRef.current === controller) {
        detailAbortRef.current = null
        setDetailLoading(false)
      }
    }
  }

  const closeRunDetail = () => {
    detailAbortRef.current?.abort()
    detailAbortRef.current = null
    setDetailLoading(false)
    setSelectedRunId('')
    setSelectedRun(null)
  }

  const replayRun = async (runId: string) => {
    setActionRunId(runId)
    setNotice('')
    setError('')
    try {
      const result = await replayObservabilityRun(runId)
      setNotice(`Replay ${shortId(result.replay_run_id)} finished as ${result.status}.`)
      await refreshAll()
    } catch (exc) {
      setError(exc instanceof Error ? exc.message : 'Replay failed')
    } finally {
      setActionRunId('')
    }
  }

  const exportBundle = async (runId: string) => {
    setActionRunId(runId)
    setNotice('')
    setError('')
    try {
      const result = await exportObservabilityDebugBundle(runId)
      setNotice(`Debug bundle exported: ${result.filename}${result.encrypted ? ' (encrypted)' : ''}.`)
    } catch (exc) {
      setError(exc instanceof Error ? exc.message : 'Export failed')
    } finally {
      setActionRunId('')
    }
  }

  const deleteData = async () => {
    setDeletingData(true)
    setNotice('')
    setError('')
    try {
      const result = await deleteRuntimeData()
      const deletedCount = Object.values(result.deleted).reduce((total, value) => total + Number(value || 0), 0)
      setSelectedRunId('')
      setSelectedRun(null)
      setNotice(`Runtime data deleted across ${formatNumber(deletedCount)} stored item${deletedCount === 1 ? '' : 's'}.`)
      await refreshAll()
    } catch (exc) {
      setError(exc instanceof Error ? exc.message : 'Deletion failed')
    } finally {
      setDeletingData(false)
    }
  }

  const viewCountLabel = view === 'runs'
    ? `${formatNumber(runs.length)} run${runs.length === 1 ? '' : 's'}`
    : view === 'errors'
      ? `${formatNumber(errors.length)} error${errors.length === 1 ? '' : 's'}`
      : null

  return (
    <div className="space-y-4">
      {confirmDelete && (
        <MessageDialog
          title="Delete runtime data?"
          message="Delete runtime diagnostics, observability data, support artifacts, memory files, approvals, scheduled-task output and report history? Saved workflows and exported CSV files will remain."
          confirmLabel="Delete data"
          cancelLabel="Cancel"
          destructive
          onClose={(confirmed) => {
            setConfirmDelete(false)
            if (confirmed) void deleteData()
          }}
        />
      )}

      <ObservabilityOverview
        summary={summary}
        loading={loading}
        deletingData={deletingData}
        onRefresh={() => void refreshAll()}
        onRequestDelete={() => setConfirmDelete(true)}
      />

      {error && (
        <div role="alert">
          <Note tone="danger">{error}</Note>
        </div>
      )}
      {notice && <Note tone="info">{notice}</Note>}

      <div className="space-y-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <SegmentedControl<ViewMode>
            ariaLabel="Activity views"
            value={view}
            onChange={setView}
            options={[
              { value: 'runs', label: 'Runs' },
              { value: 'errors', label: 'Errors' },
              { value: 'backend', label: 'Backend log' },
              { value: 'report', label: 'Support report' },
            ]}
          />
          {viewCountLabel && (
            <span className="st-hint tabular-nums">{viewCountLabel}</span>
          )}
        </div>

        {(view === 'runs' || view === 'errors') && (
          <div className="flex flex-wrap items-center gap-2">
            <SearchInput
              className="min-w-[180px] flex-1"
              value={query}
              onChange={setQuery}
              placeholder="Search traces"
              ariaLabel="Search traces"
            />
            {view === 'runs' && (
              <>
                <Dropdown
                  ariaLabel="Filter by status"
                  className="w-32"
                  size="sm"
                  value={statusFilter}
                  onChange={setStatusFilter}
                  options={[
                    { value: '', label: 'All status' },
                    { value: 'complete', label: 'Complete' },
                    { value: 'paused', label: 'Paused' },
                    { value: 'error', label: 'Error' },
                    { value: 'running', label: 'Running' },
                  ]}
                />
                <Dropdown
                  ariaLabel="Filter by source"
                  className="w-32"
                  size="sm"
                  value={sourceFilter}
                  onChange={setSourceFilter}
                  options={[
                    { value: '', label: 'All sources' },
                    { value: 'desktop', label: 'Desktop' },
                    { value: 'telegram', label: 'Telegram' },
                    { value: 'scheduled', label: 'Scheduled' },
                    { value: 'replay', label: 'Replay' },
                  ]}
                />
              </>
            )}
          </div>
        )}
      </div>

      {view === 'runs' && (
        <div className="space-y-3">
          <ObservabilityRunsList
            runs={runs}
            selectedRunId={selectedRunId}
            loading={loading}
            onSelect={(runId) => void selectRun(runId)}
          />
          {(selectedRunId || detailLoading) && (
            <ObservabilityRunDetail
              run={selectedRun}
              loading={detailLoading}
              actionRunId={actionRunId}
              onReplay={(runId) => void replayRun(runId)}
              onExport={(runId) => void exportBundle(runId)}
              onClose={closeRunDetail}
            />
          )}
        </div>
      )}

      {view === 'errors' && <ObservabilityErrorsList errors={errors} loading={loading} />}
      {view === 'report' && <SupportReport />}
      {view === 'backend' && (
        <ObservabilityBackendLog
          log={backendLog}
          loading={loading}
          supportModeRequired={supportModeRequired}
          enabling={enablingSupportMode}
          onEnableSupportMode={turnOnSupportMode}
        />
      )}
    </div>
  )
}

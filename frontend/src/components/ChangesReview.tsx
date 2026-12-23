import { useEffect, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { Icon } from './ui/Icon'
import type { RunSnapshot } from '../lib/api/runs'
import { applyGitUndo, fetchGitChanges, previewGitUndo, type GitChange, type GitChanges } from '../lib/api/gitChanges'
import { useModalFocus } from '../hooks/useModalFocus'
import { getThemePortalContainer } from '../lib/portal'
import { UnifiedDiff } from './UnifiedDiff'
import { Dropdown } from './Dropdown'

const undoReason: Record<string, string> = {
  undone: 'Undone', conflict: 'Changed since this run · Undo unavailable',
  overlapping_runs: 'Overlapping runs · review changes manually',
  needs_review: 'Undo interrupted · review the file', unsupported: 'Undo unavailable on this platform',
  unavailable: 'Undo unavailable for this file',
}

function Counts({ added, removed }: { added: number | null; removed: number | null }) {
  return added === null
    ? <span>Binary file</span>
    : (
      <span className="ui-shrink-0 ui-tabular">
        <span className="ui-ok-text">+{added.toLocaleString()}</span>{' '}
        <span className="ui-danger-text">−{(removed || 0).toLocaleString()}</span>
      </span>
    )
}

export function ChangesReview({ conversationId, runs, snapshot, legacyUndo }: {
  conversationId: string; runs: RunSnapshot[]; snapshot: RunSnapshot | null; legacyUndo?: ReactNode
}) {
  const [open, setOpen] = useState(false)
  const [selected, setSelected] = useState('')
  const runId = selected || snapshot?.run_id || ''
  const scopeKey = `${conversationId}/${runId}`
  const currentScope = useRef(scopeKey)
  currentScope.current = scopeKey
  const run = runs.find(item => item.run_id === runId) || (snapshot?.run_id === runId ? snapshot : null)
  const [data, setData] = useState<GitChanges | null>(null)
  const [filePath, setFilePath] = useState('')
  const [detail, setDetail] = useState<GitChange | null>(null)
  const [preview, setPreview] = useState<{ confirmation_id: string; file: GitChange } | null>(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [refresh, setRefresh] = useState(0)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const dialogRef = useRef<HTMLElement>(null)
  const cancelRef = useRef<HTMLButtonElement>(null)
  useModalFocus(dialogRef, { remountKey: open, onEscape: () => {
    if (!busy) { if (preview) setPreview(null); else setOpen(false) }
  } })
  useEffect(() => { if (preview) cancelRef.current?.focus() }, [preview])
  useEffect(() => {
    setDetail(null); setPreview(null); setData(null)
    if (!runId) return
    const controller = new AbortController()
    void fetchGitChanges(runId, conversationId, undefined, controller.signal).then(result => {
      if (!controller.signal.aborted) {
        setData(result)
        setFilePath(current => result.files.some(file => file.path === current) ? current : result.files[0]?.path || '')
      }
    }).catch(err => { if (!controller.signal.aborted) setError(String(err.message || err)) })
    return () => controller.abort()
  }, [runId, run?.revision, conversationId, refresh])
  useEffect(() => {
    setDetail(null); setPreview(null)
    if (!open || !filePath || !data?.files.some(file => file.path === filePath)) return
    const controller = new AbortController()
    void fetchGitChanges(runId, conversationId, filePath, controller.signal).then(result => {
      if (!controller.signal.aborted) setDetail(result.files[0] || null)
    }).catch(err => { if (!controller.signal.aborted) setError(String(err.message || err)) })
    return () => controller.abort()
  }, [open, runId, conversationId, filePath, data])
  const totals = data?.files.reduce((sum, file) => ({ added: sum.added + (file.added || 0), removed: sum.removed + (file.removed || 0) }), { added: 0, removed: 0 })
  const refreshChanges = () => { setError(''); setRefresh(value => value + 1) }

  return <>
    <button
      ref={triggerRef}
      type="button"
      aria-label="Changes"
      title="Changes"
      aria-haspopup="dialog"
      aria-expanded={open}
      onClick={() => setOpen(true)}
      className="no-drag st-btn st-btn-secondary st-btn-sm"
      style={{ marginRight: 'var(--space-2)' }}
    >
      <Icon name="file" size={14} />
      <span>Changes</span>
      {totals && !data?.unavailable && <Counts {...totals} />}
    </button>
    {open && createPortal(
      <section
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-label="Workspace changes"
        tabIndex={-1}
        className="below-app-bar no-drag chat-surface ui-fixed ui-inset-0 ui-col ui-bg-sunken ui-ink-2 ui-text-control ui-font-regular"
        style={{ zIndex: 40, userSelect: 'text' }}
      >
        <header className="ui-flex ui-shrink-0 ui-wrap ui-center ui-justify-between ui-gap-3 ui-border-b ui-px-5 ui-py-3">
          <button
            type="button"
            disabled={busy}
            onClick={() => { setOpen(false); setPreview(null) }}
            className="ghost-button"
          >
            <Icon name="arrow-left" size={16} /> Back to chat
          </button>
          <div className="ui-flex ui-min-w-0 ui-center ui-gap-3">
            <div style={{ minWidth: 0, maxWidth: '16rem' }}>
              <Dropdown
                ariaLabel="Changes for run"
                value={runId}
                disabled={busy}
                onChange={value => { setSelected(value); setError('') }}
                options={[...runs].sort((a, b) => b.created_at.localeCompare(a.created_at)).map((item, index) => ({
                  value: item.run_id,
                  label: `${index === 0 ? 'Latest run' : new Date(item.created_at).toLocaleString()} · ${item.status}`,
                }))}
                placeholder="Select a run"
                size="sm"
                align="right"
              />
            </div>
            {totals && !data?.unavailable && <Counts {...totals} />}
            <button
              type="button"
              aria-label="Refresh changes"
              disabled={busy}
              onClick={refreshChanges}
              className="icon-btn"
            >
              <Icon name="refresh" size={15} />
            </button>
          </div>
        </header>
        <div className="ui-flex ui-min-h-0 ui-flex-1 ui-overflow-hidden">
          <nav
            aria-label="Changed files"
            className="ui-shrink-0 ui-overflow-y-auto ui-border-r ui-p-4"
            style={{ width: '18rem' }}
          >
            <h2 className="ui-mb-1 ui-text-m ui-font-medium ui-ink" style={{ margin: '0 0 var(--space-1)' }}>
              Changes {data && !data.unavailable && (
                <span className="ui-ink-2">· {data.files.length} {data.files.length === 1 ? 'file' : 'files'}</span>
              )}
            </h2>
            <p className="ui-mb-4 ui-text-s ui-ink-2" style={{ margin: '0 0 var(--space-4)' }}>
              Workspace changes during this run, tracked with Git.
            </p>
            {data?.files.map(file => (
              <button
                key={file.path}
                type="button"
                disabled={busy}
                aria-current={filePath === file.path ? 'true' : undefined}
                onClick={() => { setFilePath(file.path); setError('') }}
                className="ui-mb-1 ui-col ui-w-full ui-gap-1 ui-radius ui-px-3 ui-py-2 ui-text-left ui-text-s"
                style={{
                  border: 0,
                  background: filePath === file.path ? 'var(--accent-soft)' : 'transparent',
                  color: filePath === file.path ? 'var(--ink)' : 'var(--ink-2)',
                }}
              >
                <span className="ui-break-all ui-mono">{file.path}</span>
                <Counts added={file.added} removed={file.removed} />
              </button>
            ))}
            {Boolean(data?.excluded_count) && (
              <p className="ui-mt-3 ui-text-s ui-warn-text">{data?.excluded_count} files could not be tracked. Ignored files are excluded.</p>
            )}
          </nav>
          <main className="ui-min-w-0 ui-flex-1 ui-overflow-y-auto ui-p-5 ui-bg-ground">
            {error && <p role="alert" className="ui-mb-4 ui-danger-text">{error}</p>}
            {!runId ? <p>No run selected.</p> : !data && !error ? <p>Loading changes…</p> : null}
            {data?.unavailable && (
              <>
                <p className="ui-mb-4 ui-ink-2">{data.unavailable}</p>
                {runId === snapshot?.run_id && legacyUndo}
              </>
            )}
            {data && !data.unavailable && data.files.length === 0 && <p>No tracked files changed during this run.</p>}
            {detail && !preview && (
              <>
                <div className="ui-mb-4 ui-flex ui-wrap ui-center ui-justify-between ui-gap-3">
                  <h3 className="ui-min-w-0 ui-break-all ui-mono ui-text-s ui-ink" style={{ margin: 0 }}>{detail.path}</h3>
                  {detail.undo === 'available' ? (
                    <button
                      type="button"
                      disabled={busy || !['completed', 'failed', 'cancelled'].includes(run?.status || '')}
                      className="st-btn st-btn-danger st-btn-sm"
                      onClick={async () => {
                        setBusy(true); setError('')
                        try { const result = await previewGitUndo(runId, conversationId, detail.path); if (currentScope.current === scopeKey) setPreview(result) }
                        catch (err) { if (currentScope.current === scopeKey) setError(err instanceof Error ? err.message : 'Could not preview Undo') }
                        finally { setBusy(false) }
                      }}
                    >
                      <Icon name="undo" size={14} /> Undo
                    </button>
                  ) : <span className="ui-text-s ui-ink-2">{undoReason[detail.undo] || 'Undo unavailable'}</span>}
                </div>
                <UnifiedDiff compact={false} label="File changes" text={detail.diff || 'No text diff available.'} />
                {detail.truncated && <p className="ui-mt-2 ui-text-s ui-ink-2">Diff truncated.</p>}
              </>
            )}
            {preview && (
              <section aria-label="Confirm Git Undo" className="action-card action-card--danger">
                <h3 className="ui-mb-2 ui-text-m ui-font-medium ui-ink" style={{ margin: '0 0 var(--space-2)' }}>Review what Undo will change</h3>
                <p className="ui-mb-2 ui-break-all ui-mono ui-text-s ui-ink">{preview.file.path}</p>
                <p className="ui-mb-4 ui-text-s ui-ink-2">Restore this file to its state before this run. Your earlier uncommitted edits are preserved.</p>
                <UnifiedDiff compact={false} label="Undo diff" text={preview.file.diff || 'No text diff available.'} />
                <div className="ui-mt-4 ui-flex ui-gap-2">
                  <button ref={cancelRef} type="button" disabled={busy} onClick={() => setPreview(null)} className="st-btn st-btn-ghost">Cancel</button>
                  <button
                    type="button"
                    disabled={busy}
                    className="st-btn st-btn-danger"
                    onClick={async () => {
                      setBusy(true); setError('')
                      try { await applyGitUndo(runId, conversationId, preview.file.path, preview.confirmation_id); if (currentScope.current === scopeKey) { setPreview(null); setRefresh(value => value + 1) } }
                      catch (err) { if (currentScope.current === scopeKey) { setError(err instanceof Error ? err.message : 'Could not undo change'); setPreview(null); setRefresh(value => value + 1) } }
                      finally { setBusy(false) }
                    }}
                  >
                    Undo
                  </button>
                </div>
              </section>
            )}
          </main>
        </div>
      </section>,
      getThemePortalContainer(triggerRef.current),
    )}
  </>
}

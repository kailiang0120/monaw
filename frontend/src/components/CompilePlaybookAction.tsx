import { createContext, useContext, useEffect, useId, useRef, useState } from 'react'
import { Icon, Spinner } from './ui/Icon'
import { DialogShell } from './ui/DialogShell'
import { compilePlaybookFromRun, fetchPlaybookCompileEligibility, type Playbook } from '../lib/api/playbooks'
import type { RunSnapshot } from '../lib/api/runs'
import type { Message } from '../hooks/useChat'

interface CompileProps {
  run: RunSnapshot
  prompt: string
  onSaved: (playbook: Playbook) => void
}

export const CompletedRunContext = createContext<(CompileProps & { messageId: string }) | null>(null)

export function CompletedRunActions({ message }: { message: Message }) {
  const action = useContext(CompletedRunContext)
  if (!action || action.messageId !== message.id) return null
  return <CompilePlaybookAction key={action.run.run_id} {...action} />
}

function SavePlaybookOption({ runId, onRetry, onSave }: { runId: string; onRetry: () => void; onSave: (steps: string[]) => void }) {
  const [result, setResult] = useState<{ eligible: boolean; reason: string; steps?: string[] } | null>(null)
  const [error, setError] = useState('')

  useEffect(() => {
    const controller = new AbortController()
    void fetchPlaybookCompileEligibility(runId, controller.signal).then((eligibility) => {
      if (!controller.signal.aborted) setResult(eligibility)
    }).catch((cause) => {
      if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : 'Could not check this run.')
    })
    return () => controller.abort()
  }, [runId])

  if (error) return (
    <div className="ui-p-2">
      <p role="alert" className="ui-danger-text" style={{ margin: 0 }}>{error}</p>
      <button type="button" className="st-btn st-btn-secondary ui-mt-2" onClick={onRetry}>Retry</button>
    </div>
  )
  if (!result) return <p role="status" className="ui-p-2" style={{ margin: 0 }}>Checking playbook eligibility…</p>
  if (!result.eligible) return (
    <div role="status" className="ui-p-2">
      <p className="ui-font-medium ui-ink" style={{ margin: 0 }}>Can&apos;t save as playbook</p>
      <p className="ui-mt-1" style={{ margin: 'var(--space-1) 0 0' }}>{result.reason || 'No supported actions were recorded.'}</p>
    </div>
  )
  return (
    <button
      type="button"
      onClick={() => onSave(result.steps ?? [])}
      className="ghost-button ui-w-full ui-justify-start ui-ink"
    >
      <Icon name="book" size={14} />
      Save as playbook
    </button>
  )
}

export function CompilePlaybookAction({ run, prompt, onSaved }: CompileProps) {
  const titleId = useId()
  const trigger = useRef<HTMLButtonElement>(null)
  const nameInput = useRef<HTMLInputElement>(null)
  const [checkAttempt, setCheckAttempt] = useState(0)
  const [showActions, setShowActions] = useState(false)
  const [open, setOpen] = useState(false)
  const [name, setName] = useState('')
  const [intent, setIntent] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  const [steps, setSteps] = useState<string[]>([])
  const openDialog = (tools: string[]) => {
    setSteps(tools)
    setShowActions(false)
    trigger.current?.focus()
    setName(prompt.trim().slice(0, 72) || 'Saved workflow')
    setIntent(prompt.trim().slice(0, 2000))
    setError('')
    setOpen(true)
  }

  const compile = async (event: React.FormEvent) => {
    event.preventDefault()
    setBusy(true)
    setError('')
    try {
      const playbook = await compilePlaybookFromRun(run.run_id, name.trim(), intent.trim())
      onSaved(playbook)
      setOpen(false)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not compile this run')
    } finally {
      setBusy(false)
    }
  }

  return (
    <>
      <div
        className="ui-relative"
        onBlur={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget)) setShowActions(false)
        }}
        onKeyDown={(event) => {
          if (event.key !== 'Escape' || !showActions) return
          event.stopPropagation()
          setShowActions(false)
          trigger.current?.focus()
        }}
      >
        <button
          ref={trigger}
          type="button"
          aria-label="More reply actions"
          title="More reply actions"
          aria-expanded={showActions}
          onClick={() => {
            trigger.current?.focus()
            setShowActions((shown) => !shown)
          }}
          className="icon-btn"
        >
          <Icon name="more" size={14} />
        </button>
        {showActions && (
          <div
            className="panel-floating ui-absolute ui-p-1 ui-text-s ui-ink-2 ui-break-words"
            style={{ bottom: 'calc(100% + var(--space-1))', left: 0, zIndex: 30, width: '13rem', maxWidth: '65vw' }}
          >
            <SavePlaybookOption key={checkAttempt} runId={run.run_id} onSave={openDialog} onRetry={() => {
              trigger.current?.focus()
              setCheckAttempt((current) => current + 1)
            }} />
          </div>
        )}
      </div>
      {open && (
        <DialogShell
          as="form"
          initialFocusRef={nameInput}
          ariaLabelledBy={titleId}
          onClose={() => {
            if (!busy) setOpen(false)
          }}
          onSubmit={(event) => void compile(event)}
          className="dialog-surface--narrow ui-p-5"
        >
          <div className="ui-mb-4 ui-flex ui-start ui-justify-between ui-gap-3">
            <div>
              <h2 id={titleId} className="st-title" style={{ margin: 0 }}>Save as playbook</h2>
              <p className="st-desc ui-mt-1" style={{ margin: 'var(--space-1) 0 0' }}>Reuse the successful steps from this run.</p>
            </div>
            <button
              type="button"
              onClick={() => setOpen(false)}
              disabled={busy}
              aria-label="Close playbook form"
              className="st-btn st-btn-ghost st-btn-icon st-btn-sm ui-shrink-0"
            >
              <Icon name="close" size={15} />
            </button>
          </div>
          {steps.length > 0 && (
            <ol
              aria-label="Recorded steps"
              className="st-desc ui-mb-3 ui-overflow-y-auto"
              style={{ maxHeight: '7rem', paddingLeft: '1.25rem', margin: '0 0 var(--space-3)' }}
            >
              {steps.map((tool, i) => <li key={i}>{tool.split('__').pop()?.replace(/_/g, ' ')}</li>)}
            </ol>
          )}
          <label className="st-label ui-mb-3 ui-block">
            Name
            <input
              ref={nameInput}
              required
              maxLength={160}
              value={name}
              onChange={(event) => setName(event.target.value)}
              className="st-input ui-mt-1"
            />
          </label>
          <label className="st-label ui-mb-4 ui-block">
            Trigger intent
            <input
              required
              maxLength={2000}
              value={intent}
              onChange={(event) => setIntent(event.target.value)}
              className="st-input ui-mt-1"
            />
          </label>
          <p className="st-hint ui-mb-4" style={{ margin: '0 0 var(--space-4)' }}>
            Only recorded, successful actions are eligible. Monaw validates the trace before saving.
          </p>
          {error && (
            <p role="alert" className="st-desc ui-mb-3 ui-danger-text" style={{ margin: '0 0 var(--space-3)' }}>
              {error}
            </p>
          )}
          <div className="ui-flex ui-justify-end ui-gap-2">
            <button type="button" disabled={busy} onClick={() => setOpen(false)} className="st-btn st-btn-ghost">
              Cancel
            </button>
            <button
              type="submit"
              disabled={busy || !name.trim() || !intent.trim()}
              className="st-btn st-btn-primary"
            >
              {busy && <Spinner size={13} />}
              Save
            </button>
          </div>
        </DialogShell>
      )}
    </>
  )
}

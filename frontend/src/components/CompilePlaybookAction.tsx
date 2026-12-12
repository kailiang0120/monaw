import { createContext, useContext, useEffect, useId, useRef, useState } from 'react'
import { BookPlus, Ellipsis, Loader2, X } from 'lucide-react'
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
    <div className="p-2">
      <p role="alert" className="text-st-danger">{error}</p>
      <button type="button" className="mt-2 underline underline-offset-2" onClick={onRetry}>Retry</button>
    </div>
  )
  if (!result) return <p role="status" className="p-2">Checking playbook eligibility…</p>
  if (!result.eligible) return (
    <div role="status" className="p-2">
      <p className="font-medium text-st-text">Can't save as playbook</p>
      <p className="mt-1">{result.reason || 'No supported actions were recorded.'}</p>
    </div>
  )
  return (
    <button type="button" onClick={() => onSave(result.steps ?? [])} className="flex w-full items-center gap-2 rounded-md p-2 text-st-text hover:bg-st-hover focus-visible:ring-2 focus-visible:ring-st-focus">
      <BookPlus size={14} aria-hidden="true" />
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
        className="relative"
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
          className="flex h-6 items-center rounded-md px-1.5 text-st-text-faint hover:bg-st-hover hover:text-st-text focus:outline-none focus-visible:ring-2 focus-visible:ring-st-focus aria-expanded:bg-st-hover"
        >
          <Ellipsis size={14} aria-hidden="true" />
        </button>
        {showActions && (
          <div className="absolute bottom-full left-0 z-30 mb-1 w-52 max-w-[65vw] break-words rounded-xl border border-st-border bg-st-surface p-1 text-xs text-st-text-muted shadow-lg">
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
          className="w-full max-w-md p-5"
        >
          <div className="mb-4 flex items-start justify-between gap-3">
            <div>
              <h2 id={titleId} className="st-title">Save as playbook</h2>
              <p className="st-desc mt-1">Reuse the successful steps from this run.</p>
            </div>
            <button
              type="button"
              onClick={() => setOpen(false)}
              disabled={busy}
              aria-label="Close playbook form"
              className="st-btn st-btn-ghost st-btn-icon st-btn-sm shrink-0"
            >
              <X size={15} aria-hidden="true" />
            </button>
          </div>
          {steps.length > 0 && <ol aria-label="Recorded steps" className="st-desc mb-3 max-h-28 list-decimal overflow-auto pl-5">
            {steps.map((tool, i) => <li key={i}>{tool.split('__').pop()?.replace(/_/g, ' ')}</li>)}
          </ol>}
          <label className="st-label mb-3 block">
            Name
            <input
              ref={nameInput}
              required
              maxLength={160}
              value={name}
              onChange={(event) => setName(event.target.value)}
              className="st-input mt-1"
            />
          </label>
          <label className="st-label mb-4 block">
            Trigger intent
            <input
              required
              maxLength={2000}
              value={intent}
              onChange={(event) => setIntent(event.target.value)}
              className="st-input mt-1"
            />
          </label>
          <p className="st-hint mb-4">Only recorded, successful actions are eligible. Monaw validates the trace before saving.</p>
          {error && (
            <p role="alert" className="st-desc mb-3" style={{ color: 'var(--st-danger)' }}>
              {error}
            </p>
          )}
          <div className="flex justify-end gap-2">
            <button type="button" disabled={busy} onClick={() => setOpen(false)} className="st-btn st-btn-ghost">
              Cancel
            </button>
            <button
              type="submit"
              disabled={busy || !name.trim() || !intent.trim()}
              className="st-btn st-btn-primary"
            >
              {busy && <Loader2 size={13} className="animate-spin motion-reduce:animate-none" aria-hidden="true" />}
              Save
            </button>
          </div>
        </DialogShell>
      )}
    </>
  )
}

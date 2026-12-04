import { useId, useState } from 'react'
import { Loader2, X, Zap } from 'lucide-react'
import { DialogShell } from './ui/DialogShell'
import { compilePlaybookFromRun, type Playbook } from '../lib/api/playbooks'
import type { RunSnapshot } from '../lib/api/runs'

export function CompilePlaybookAction({ run, prompt, onSaved }: { run: RunSnapshot; prompt: string; onSaved: (playbook: Playbook) => void }) {
  const titleId = useId()
  const [open, setOpen] = useState(false)
  const [name, setName] = useState(() => prompt.trim().slice(0, 72) || 'Saved workflow')
  const [intent, setIntent] = useState(() => prompt.trim())
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  const openDialog = () => {
    setName(prompt.trim().slice(0, 72) || 'Saved workflow')
    setIntent(prompt.trim())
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
      <button
        type="button"
        onClick={openDialog}
        className="st-btn st-btn-secondary st-btn-sm mt-2"
        style={{ borderColor: 'var(--st-accent-border)', background: 'var(--st-accent-soft)', color: 'var(--st-accent-text)' }}
      >
        <Zap size={13} aria-hidden="true" />
        Compile as Playbook
      </button>
      {open && (
        <DialogShell
          as="form"
          ariaLabelledBy={titleId}
          onClose={() => {
            if (!busy) setOpen(false)
          }}
          onSubmit={(event) => void compile(event)}
          className="w-full max-w-md p-5"
        >
          <div className="mb-4 flex items-start justify-between gap-3">
            <div>
              <h2 id={titleId} className="st-title">Compile completed run</h2>
              <p className="st-desc mt-1">Monaw will save the successful tool trace as a reusable playbook.</p>
            </div>
            <button
              type="button"
              onClick={() => setOpen(false)}
              disabled={busy}
              aria-label="Close compile form"
              className="st-btn st-btn-ghost st-btn-icon st-btn-sm shrink-0"
            >
              <X size={15} aria-hidden="true" />
            </button>
          </div>
          <label className="st-label mb-3 block">
            Name
            <input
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
              Compile
            </button>
          </div>
        </DialogShell>
      )}
    </>
  )
}

import { useState } from 'react'
import { Loader2, X, Zap } from 'lucide-react'
import { compilePlaybookFromRun, type Playbook } from '../lib/api/playbooks'
import type { RunSnapshot } from '../lib/api/runs'

export function CompilePlaybookAction({ run, prompt, onSaved }: { run: RunSnapshot; prompt: string; onSaved: (playbook: Playbook) => void }) {
  const [open, setOpen] = useState(false)
  const [name, setName] = useState(prompt.trim().slice(0, 72) || 'Saved workflow')
  const [intent, setIntent] = useState(prompt.trim())
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  const compile = async (event: React.FormEvent) => {
    event.preventDefault()
    setBusy(true); setError('')
    try {
      const playbook = await compilePlaybookFromRun(run.run_id, name.trim(), intent.trim())
      onSaved(playbook)
      setOpen(false)
    } catch (cause) { setError(cause instanceof Error ? cause.message : 'Could not compile this run') }
    finally { setBusy(false) }
  }

  return <>
    <button type="button" onClick={() => setOpen(true)} className="mt-2 inline-flex items-center gap-1.5 rounded-md border border-emerald-400/20 bg-emerald-400/[0.07] px-2.5 py-1.5 text-xs text-emerald-200 hover:bg-emerald-400/[0.12]"><Zap size={13} />Compile as Playbook</button>
    {open && <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4" onMouseDown={(event) => { if (event.target === event.currentTarget && !busy) setOpen(false) }}>
      <form role="dialog" aria-modal="true" aria-labelledby="compile-playbook-title" onSubmit={(event) => void compile(event)} className="w-full max-w-md rounded-xl border border-white/10 bg-neutral-950 p-5 text-neutral-100 shadow-2xl">
        <div className="mb-4 flex items-start justify-between"><div><h2 id="compile-playbook-title" className="text-sm font-semibold">Compile completed run</h2><p className="mt-1 text-xs text-neutral-400">Monaw will save the successful tool trace as a reusable playbook.</p></div><button type="button" onClick={() => setOpen(false)} disabled={busy} aria-label="Close compile form" className="rounded p-1 text-neutral-400 hover:bg-white/10"><X size={15}/></button></div>
        <label className="mb-3 block text-xs text-neutral-300">Name<input required maxLength={160} value={name} onChange={(event) => setName(event.target.value)} className="mt-1 block w-full rounded-md border border-white/10 bg-black/30 px-3 py-2 text-sm outline-none focus:border-emerald-400/50" /></label>
        <label className="mb-4 block text-xs text-neutral-300">Trigger intent<input required maxLength={2000} value={intent} onChange={(event) => setIntent(event.target.value)} className="mt-1 block w-full rounded-md border border-white/10 bg-black/30 px-3 py-2 text-sm outline-none focus:border-emerald-400/50" /></label>
        <p className="mb-4 text-[11px] text-neutral-500">Only recorded, successful actions are eligible. Monaw validates the trace before saving.</p>
        {error && <p role="alert" className="mb-3 text-xs text-red-300">{error}</p>}
        <div className="flex justify-end gap-2"><button type="button" disabled={busy} onClick={() => setOpen(false)} className="rounded-md px-3 py-2 text-xs text-neutral-300 hover:bg-white/10">Cancel</button><button type="submit" disabled={busy || !name.trim() || !intent.trim()} className="inline-flex items-center gap-2 rounded-md bg-emerald-500/20 px-3 py-2 text-xs text-emerald-100 disabled:opacity-50">{busy && <Loader2 size={13} className="animate-spin"/>}Compile</button></div>
      </form>
    </div>}
  </>
}

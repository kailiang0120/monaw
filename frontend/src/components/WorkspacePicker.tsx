import { useState } from 'react'
import { FolderOpen, Loader2, X } from 'lucide-react'

interface Props {
  value: string
  isDefault?: boolean
  disabled?: boolean
  centered?: boolean
  onChange: (path: string) => Promise<void>
}

/** Label default folders consistently while the picker uses their actual path. */
export function WorkspacePicker({ value, isDefault = !value, disabled, centered = false, onChange }: Props) {
  const [busy, setBusy] = useState(false)
  const [editing, setEditing] = useState(false)
  const [path, setPath] = useState('')
  const [error, setError] = useState('')
  const blocked = disabled || busy
  const folderName = value.split(/[\\/]/).filter(Boolean).pop() || value

  const save = async (next: string) => {
    setBusy(true)
    setError('')
    try {
      await onChange(next)
      setEditing(false)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not change the working folder')
    } finally {
      setBusy(false)
    }
  }

  const choose = async () => {
    setError('')
    if (!window.electronAPI?.selectDirectory) {
      setPath(value)
      setEditing(true)
      return
    }
    setBusy(true)
    try {
      const selected = await window.electronAPI.selectDirectory(value || undefined)
      if (selected) await save(selected)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not open the folder picker')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className={`mb-2.5 text-xs text-st-text-muted ${centered ? 'flex flex-col items-center' : ''}`}>
      <div className="flex min-w-0 items-center gap-1.5">
        <button type="button" onClick={() => void choose()} disabled={blocked}
          aria-label="Choose working folder" title={value || 'Use the default workspace, or choose a folder for this chat'}
          className="flex min-h-7 min-w-0 items-center gap-1.5 rounded-lg border border-st-border bg-st-surface/80 px-3 py-1 text-st-text transition-colors hover:border-st-border-strong hover:bg-st-hover focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent disabled:opacity-50">
          {busy ? <Loader2 size={13} className="shrink-0 animate-spin" /> : <FolderOpen size={13} className="shrink-0 text-st-text-muted" />}
          <span className="truncate">{isDefault ? 'Default workspace' : folderName}</span>
        </button>
        {value && !isDefault && <button type="button" onClick={() => void save('')} disabled={blocked}
          aria-label="Use default workspace" title="Use default workspace"
          className="rounded-md p-1 text-st-text-muted hover:bg-st-hover hover:text-st-text disabled:opacity-50"><X size={13} /></button>}
      </div>
      {editing && (
        <form className="mt-2 flex w-full max-w-md gap-2" onSubmit={(event) => { event.preventDefault(); void save(path.trim()) }}>
          <input autoFocus value={path} onChange={(event) => setPath(event.target.value)} disabled={blocked}
            aria-label="Working folder path" placeholder="Absolute folder path"
            className="min-w-0 flex-1 rounded-lg border border-st-border-strong bg-st-sunken px-2 py-1 text-st-text" />
          <button type="button" disabled={busy} onClick={() => { setEditing(false); setError('') }} className="st-btn st-btn-ghost st-btn-sm">Cancel</button>
          <button type="submit" disabled={blocked || !path.trim()} className="st-btn st-btn-secondary st-btn-sm">Use folder</button>
        </form>
      )}
      {error && <p role="alert" className="mt-1 text-st-danger">{error}</p>}
    </div>
  )
}

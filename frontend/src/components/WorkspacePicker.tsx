import { useState } from 'react'
import { Icon, Spinner } from './ui/Icon'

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
    <div className={`ui-mb-2 ui-text-s ui-ink-2 ${centered ? 'ui-col ui-center' : ''}`.trim()}>
      <div className="ui-flex ui-min-w-0 ui-center ui-gap-2">
        <button
          type="button"
          onClick={() => void choose()}
          disabled={blocked}
          aria-label="Choose working folder"
          title={value || 'Use the default workspace, or choose a folder for this chat'}
          className="st-btn st-btn-secondary ui-min-w-0"
        >
          {busy ? <Spinner size={12} /> : <Icon name="folder-open" size={14} />}
          <span className="ui-truncate">{isDefault ? 'Default workspace' : folderName}</span>
        </button>
        {value && !isDefault && (
          <button
            type="button"
            onClick={() => void save('')}
            disabled={blocked}
            aria-label="Use default workspace"
            title="Use default workspace"
            className="st-btn st-btn-icon"
          >
            <Icon name="close" size={14} />
          </button>
        )}
      </div>
      {editing && (
        <form className="ui-mt-2 ui-flex ui-w-full ui-gap-2" style={{ maxWidth: '28rem' }} onSubmit={(event) => { event.preventDefault(); void save(path.trim()) }}>
          <input
            autoFocus
            value={path}
            onChange={(event) => setPath(event.target.value)}
            disabled={blocked}
            aria-label="Working folder path"
            placeholder="Absolute folder path"
            className="st-input ui-min-w-0 ui-flex-1"
          />
          <button type="button" disabled={busy} onClick={() => { setEditing(false); setError('') }} className="st-btn st-btn-ghost">Cancel</button>
          <button type="submit" disabled={blocked || !path.trim()} className="st-btn st-btn-secondary">Use folder</button>
        </form>
      )}
      {error && <p role="alert" className="ui-mt-1 ui-danger-text">{error}</p>}
    </div>
  )
}

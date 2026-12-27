import { useId, useRef, useState } from 'react'
import { Icon, Spinner } from '../../components/ui/Icon'
import { inspectSkills, installSkills, type SkillImportPreview } from '../../lib/api/skills'
import type { AgentSettings } from '../../lib/api/types'
import { FolderInput, SettingsCard } from '../../components/ui/Panel'

/** Preview and install portable skills without submitting unrelated settings edits. */
export function SkillImport({ onInstalled }: { onInstalled: (settings: AgentSettings, names: string[]) => void }) {
  const [open, setOpen] = useState(false)
  const [source, setSource] = useState('')
  const [file, setFile] = useState<File | null>(null)
  const [preview, setPreview] = useState<SkillImportPreview | null>(null)
  const [selected, setSelected] = useState<string[]>([])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [message, setMessage] = useState('')
  const fieldId = useId()
  const errorRef = useRef<HTMLParagraphElement>(null)
  const previewRef = useRef<HTMLFieldSetElement>(null)
  const fileRef = useRef<HTMLInputElement>(null)

  const resetPreview = () => {
    setPreview(null)
    setSelected([])
    setError('')
    setMessage('')
  }

  const showError = (cause: unknown) => {
    setError(cause instanceof Error ? cause.message : 'Could not import skills.')
    requestAnimationFrame(() => errorRef.current?.focus())
  }

  const browse = async () => {
    setBusy(true)
    try {
      const path = await window.electronAPI?.selectDirectory?.(source || undefined)
      if (path) {
        resetPreview()
        setSource(path)
        setFile(null)
        if (fileRef.current) fileRef.current.value = ''
      }
    } catch (cause) {
      showError(cause)
    } finally {
      setBusy(false)
    }
  }

  const inspect = async () => {
    setBusy(true)
    setError('')
    setMessage('')
    try {
      let payload: { source?: string; filename?: string; data_base64?: string } = { source: source.trim() }
      if (file) {
        if (file.size > 6 * 1024 * 1024) throw new Error('Choose a ZIP or SKILL.md file up to 6 MB. Use a local folder for larger skills.')
        const bytes = new Uint8Array(await file.arrayBuffer())
        let binary = ''
        for (let offset = 0; offset < bytes.length; offset += 8192) {
          binary += String.fromCharCode(...bytes.subarray(offset, offset + 8192))
        }
        payload = { filename: file.name, data_base64: btoa(binary) }
      }
      if (!file && !source.trim()) throw new Error('Enter a GitHub source, choose a folder, or select a file.')
      const result = await inspectSkills(payload)
      setPreview(result)
      setSelected(result.skills.filter((skill) => !skill.installed).map((skill) => skill.id))
      requestAnimationFrame(() => previewRef.current?.focus())
    } catch (cause) {
      showError(cause)
    } finally {
      setBusy(false)
    }
  }

  const install = async () => {
    if (!preview) return
    setBusy(true)
    setError('')
    try {
      const result = await installSkills(preview.token, selected)
      onInstalled(result.settings, result.installed)
      setPreview(null)
      setSelected([])
      setSource('')
      setFile(null)
      if (fileRef.current) fileRef.current.value = ''
      setMessage(`Installed ${result.installed.join(', ')}. Ready for your next message.`)
    } catch (cause) {
      showError(cause)
    } finally {
      setBusy(false)
    }
  }

  return (
    <SettingsCard
      title="Import skills"
      action={
        <button
          type="button"
          className={`st-btn ${open ? 'st-btn-ghost' : 'st-btn-secondary'}`}
          aria-expanded={open}
          aria-controls={`${fieldId}-panel`}
          disabled={busy}
          onClick={() => setOpen((value) => !value)}
        >
          <Icon name={open ? 'close' : 'download'} size={14} />
          {open ? 'Close' : 'Import'}
        </button>
      }
    >
      {open && (
        <div id={`${fieldId}-panel`} aria-busy={busy}>
          <form aria-label="Skill source" method="post" onSubmit={(event) => { event.preventDefault(); void inspect() }}>
            <div className="st-row-stacked">
              <label htmlFor={`${fieldId}-source`} className="st-label ui-mb-2 ui-block">GitHub URL or local folder</label>
              <FolderInput
                id={`${fieldId}-source`}
                name="source"
                value={source}
                disabled={busy}
                mono={false}
                placeholder="owner/repo or GitHub skill folder URL"
                autoCapitalize="none"
                spellCheck={false}
                onBrowse={window.electronAPI?.selectDirectory ? browse : undefined}
                onChange={(next) => {
                  resetPreview()
                  setSource(next)
                  setFile(null)
                  if (fileRef.current) fileRef.current.value = ''
                }}
              />
            </div>
            <div className="st-row-stacked">
              <label htmlFor={`${fieldId}-file`} className="st-label ui-mb-2 ui-block">Or import a ZIP or SKILL.md file</label>
              <input
                id={`${fieldId}-file`}
                ref={fileRef}
                type="file"
                name="skill_file"
                accept=".zip,.md"
                disabled={busy}
                className="st-skill-file"
                onChange={(event) => {
                  resetPreview()
                  setFile(event.target.files?.[0] ?? null)
                  setSource('')
                }}
              />
            </div>
            <div className="st-card-foot ui-flex ui-justify-end">
              <button type="submit" className="st-btn st-btn-primary" disabled={busy}>
                {busy && <Spinner size={12} />}
                Check source
              </button>
            </div>
          </form>
          {preview && (
            <fieldset ref={previewRef} tabIndex={-1} className="ui-border ui-radius ui-p-3 ui-stack-2" style={{ margin: 'var(--space-3)' }}>
              <legend className="st-label ui-px-1">Choose skills</legend>
              <div className="ui-stack-3 ui-overflow-y-auto" style={{ maxHeight: '16rem' }}>
                {preview.skills.map((skill) => (
                  <label key={skill.id} className="ui-flex ui-start ui-gap-2">
                    <input
                      type="checkbox"
                      className="check-box ui-shrink-0"
                      disabled={busy || skill.installed}
                      checked={selected.includes(skill.id)}
                      onChange={(event) => setSelected((current) => event.target.checked ? [...current, skill.id] : current.filter((id) => id !== skill.id))}
                    />
                    <span className="ui-min-w-0">
                      <span className="st-label ui-block">{skill.name}{skill.installed ? ' · Already installed' : ''}</span>
                      <span className="st-desc ui-block ui-break-words">{skill.description}</span>
                    </span>
                  </label>
                ))}
              </div>
              <p className="st-hint">Installs skills and their files. Plugin hooks, MCP connections, and dependencies need separate setup.</p>
              <div>
                <button type="button" disabled={busy || !selected.length} className="st-btn st-btn-primary" onClick={() => void install()}>
                  Install {selected.length || ''}{selected.length === 1 ? ' skill' : ' skills'}
                </button>
              </div>
            </fieldset>
          )}
          {error && <p ref={errorRef} tabIndex={-1} role="alert" className="ui-p-3 ui-text-control ui-danger-text">{error}</p>}
          {message && <p role="status" className="st-desc ui-p-3">{message}</p>}
        </div>
      )}
    </SettingsCard>
  )
}

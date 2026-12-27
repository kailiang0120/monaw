import { useEffect, useId, useRef, useState } from 'react'
import { Dropdown } from '../../components/Dropdown'
import { DialogShell } from '../../components/ui/DialogShell'
import { Icon, Spinner } from '../../components/ui/Icon'
import { MessageDialog } from '../../components/ui/MessageDialog'
import { Disclosure, Note } from '../../components/ui/Panel'
import { downloadJson as triggerJsonDownload } from '../../lib/format'
import {
  deletePlaybook,
  exportPlaybook,
  fetchPlaybook,
  fetchPlaybooks,
  importPlaybook,
  updatePlaybookDateDefaults,
  updatePlaybookSemanticRouting,
  updatePlaybookTriggers,
  type Playbook,
  type PlaybookSummary,
} from '../../lib/api/playbooks'

type ParameterProperty = {
  type?: string
  title?: string
  description?: string
  minimum?: number
  maximum?: number
  minLength?: number
  maxLength?: number
  pattern?: string
  enum?: unknown[]
  'x-monaw-source'?: string
}

const DATE_SOURCE_OPTIONS = [
  { value: '', label: 'Provide each run' },
  { value: 'local_date', label: 'Today, device local time' },
  { value: 'utc_date', label: 'Today, UTC' },
]

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value))
}

function parameterProperties(playbook: Playbook): Array<[string, ParameterProperty]> {
  const properties = playbook.parameters_schema.properties
  if (!isRecord(properties)) return []
  return Object.entries(properties).map(([key, value]) => [key, isRecord(value) ? value as ParameterProperty : {}])
}

function collectParameters(playbook: Playbook, values: Record<string, string | boolean>): { parameters: Record<string, unknown>; errors: string[] } {
  const schema = playbook.parameters_schema
  const properties = parameterProperties(playbook)
  const declared = new Set(properties.map(([key]) => key))
  const required = Array.isArray(schema.required) ? schema.required.filter((key): key is string => typeof key === 'string') : []
  const errors: string[] = []
  for (const key of required) if (!declared.has(key)) errors.push(`Required parameter “${key}” is not declared.`)
  const parameters: Record<string, unknown> = {}
  for (const [key, property] of properties) {
    const automaticDate = ['local_date', 'utc_date'].includes(String(property['x-monaw-source']))
    const requiredValue = required.includes(key) && !automaticDate
    const raw = values[key]
    const type = property.type
    if (!['string', 'number', 'integer', 'boolean'].includes(String(type))) {
      errors.push(`Parameter “${key}” uses an unsupported type.`)
      continue
    }
    if (type === 'boolean') {
      if (typeof raw === 'boolean') parameters[key] = raw
      else if (requiredValue) parameters[key] = false
      continue
    }
    const value = typeof raw === 'string' ? raw : ''
    if (!value.trim()) {
      if (requiredValue) errors.push(`Parameter “${key}” is required.`)
      continue
    }
    if (type === 'string') {
      const minLength = Number(property.minLength ?? 0)
      const maxLength = Number(property.maxLength ?? Number.POSITIVE_INFINITY)
      if (value.length < minLength || value.length > maxLength) errors.push(`Parameter “${key}” has an invalid length.`)
      if (property.pattern) {
        try { if (!new RegExp(property.pattern).test(value)) errors.push(`Parameter “${key}” does not match its required format.`) }
        catch { errors.push(`Parameter “${key}” has an invalid validation pattern.`) }
      }
      parameters[key] = value
    } else {
      const number = Number(value)
      if (!Number.isFinite(number)) { errors.push(`Parameter “${key}” must be a finite number.`); continue }
      if (type === 'integer' && !Number.isInteger(number)) { errors.push(`Parameter “${key}” must be an integer.`); continue }
      if (property.minimum !== undefined && number < property.minimum) errors.push(`Parameter “${key}” must be at least ${property.minimum}.`)
      if (property.maximum !== undefined && number > property.maximum) errors.push(`Parameter “${key}” must be at most ${property.maximum}.`)
      parameters[key] = number
    }
    if (Array.isArray(property.enum) && !property.enum.some((entry) => entry === parameters[key])) errors.push(`Parameter “${key}” must match one of the allowed values.`)
  }
  return { parameters, errors }
}

function downloadJson(name: string, value: unknown) {
  triggerJsonDownload(value, `${name.replace(/[^a-z0-9-_]+/gi, '-').toLowerCase() || 'playbook'}.playbook.json`)
}

export function PlaybooksDialog({ onClose, onRunPlaybook, onReports }: { onClose: () => void; onRunPlaybook: (playbook: Playbook, parameters: Record<string, unknown>) => void; onReports?: () => void }) {
  const titleId = useId()
  const importId = useId()
  const triggerInputId = useId()
  const triggerHelpId = useId()
  const triggerErrorId = useId()
  const semanticTitleId = useId()
  const semanticHelpId = useId()
  const semanticCheckboxId = useId()
  const semanticErrorId = useId()
  const dateTitleId = useId()
  const dateErrorId = useId()

  const [items, setItems] = useState<PlaybookSummary[]>([])
  const [selected, setSelected] = useState<Playbook | null>(null)
  const [documentText, setDocumentText] = useState('')
  const [busy, setBusy] = useState(false)
  const [confirmDelete, setConfirmDelete] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [parameterValues, setParameterValues] = useState<Record<string, string | boolean>>({})
  const [parameterError, setParameterError] = useState('')
  const [triggerText, setTriggerText] = useState('')
  const [triggerError, setTriggerError] = useState('')
  const [dateDefaults, setDateDefaults] = useState<Record<string, string>>({})
  const [dateError, setDateError] = useState('')
  const [semanticEnabled, setSemanticEnabled] = useState(false)
  const [semanticError, setSemanticError] = useState('')
  const triggerRef = useRef<HTMLTextAreaElement>(null)
  const dateRef = useRef<HTMLButtonElement>(null)
  const semanticRef = useRef<HTMLInputElement>(null)
  const selectRequestRef = useRef(0)

  useEffect(() => { setParameterValues({}); setParameterError('') }, [selected?.id])
  useEffect(() => {
    setTriggerText((selected?.trigger_examples || []).join('\n'))
    setTriggerError('')
    setDateError('')
    setSemanticError('')
    setSemanticEnabled(selected?.parameters_schema['x-monaw-semantic-routing'] === true)
    setDateDefaults(selected ? Object.fromEntries(parameterProperties(selected).filter(([, property]) => property.type === 'string').map(([key, property]) => [key, property['x-monaw-source'] || ''])) : {})
  }, [selected?.id])
  useEffect(() => { if (triggerError && !busy) triggerRef.current?.focus() }, [triggerError, busy])
  useEffect(() => { if (dateError && !busy) dateRef.current?.focus() }, [dateError, busy])
  useEffect(() => { if (semanticError && !busy) semanticRef.current?.focus() }, [semanticError, busy])

  const refresh = async (selectId?: string) => {
    const requestId = ++selectRequestRef.current
    setBusy(true)
    setError('')
    try {
      const next = await fetchPlaybooks()
      if (requestId !== selectRequestRef.current) return
      setItems(next)
      const id = selectId || selected?.id
      if (id && next.some((item) => item.id === id)) {
        const refreshed = await fetchPlaybook(id)
        if (requestId !== selectRequestRef.current) return
        setSelected(refreshed)
        setTriggerText((refreshed.trigger_examples || []).join('\n'))
        setDateDefaults(Object.fromEntries(parameterProperties(refreshed).filter(([, property]) => property.type === 'string').map(([key, property]) => [key, property['x-monaw-source'] || ''])))
        setSemanticEnabled(refreshed.parameters_schema['x-monaw-semantic-routing'] === true)
        setTriggerError('')
        setDateError('')
        setSemanticError('')
      } else {
        setSelected(null)
      }
    } catch (cause) {
      if (requestId === selectRequestRef.current) {
        setError(cause instanceof Error ? cause.message : 'Could not load playbooks')
      }
    } finally {
      if (requestId === selectRequestRef.current) setBusy(false)
    }
  }
  useEffect(() => { void refresh() }, [])

  const selectItem = async (id: string) => {
    const requestId = ++selectRequestRef.current
    setError('')
    setNotice('')
    try {
      const detail = await fetchPlaybook(id)
      if (requestId === selectRequestRef.current) setSelected(detail)
    } catch (cause) {
      if (requestId === selectRequestRef.current) {
        setError(cause instanceof Error ? cause.message : 'Could not load playbook')
      }
    }
  }

  const handleImport = async () => {
    setError('')
    setNotice('')
    try {
      const parsed: unknown = JSON.parse(documentText)
      setBusy(true)
      const result = await importPlaybook(parsed)
      setNotice('Playbook imported.')
      setDocumentText('')
      await refresh(result.id)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Import failed')
    } finally {
      setBusy(false)
    }
  }

  const handleExport = async () => {
    if (!selected) return
    try {
      downloadJson(selected.name, await exportPlaybook(selected.id))
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Export failed')
    }
  }

  const performDelete = async () => {
    if (!selected) return
    setBusy(true)
    setError('')
    try {
      await deletePlaybook(selected.id)
      setSelected(null)
      await refresh()
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Delete failed')
    } finally {
      setBusy(false)
    }
  }

  const handleRun = () => {
    if (!selected) return
    const result = collectParameters(selected, parameterValues)
    if (result.errors.length) { setParameterError(result.errors[0]); return }
    setParameterError('')
    onClose()
    onRunPlaybook(selected, result.parameters)
  }

  const handleSaveTriggers = async () => {
    if (!selected) return
    setBusy(true)
    setTriggerError('')
    setNotice('')
    try {
      const examples = triggerText.split(/\r?\n/).map((line) => line.trim()).filter(Boolean)
      const updated = await updatePlaybookTriggers(selected.id, selected.version, examples)
      setSelected((current) => current?.id === updated.id ? updated : current)
      setItems((current) => current.map((item) => item.id === updated.id ? updated : item))
      setTriggerText(updated.trigger_examples.join('\n'))
      setNotice('Trigger examples saved.')
    } catch (cause) {
      setTriggerError(cause instanceof Error ? cause.message : 'Could not save trigger examples')
    } finally {
      setBusy(false)
    }
  }

  const handleSaveDates = async () => {
    if (!selected) return
    setBusy(true)
    setDateError('')
    setNotice('')
    try {
      const sources = Object.fromEntries(Object.entries(dateDefaults).map(([key, value]) => [key, value || null]))
      const updated = await updatePlaybookDateDefaults(selected.id, selected.version, sources)
      setSelected((current) => current?.id === updated.id ? updated : current)
      setItems((current) => current.map((item) => item.id === updated.id ? updated : item))
      setNotice('Date defaults saved.')
    } catch (cause) {
      setDateError(cause instanceof Error ? cause.message : 'Could not save date defaults')
    } finally {
      setBusy(false)
    }
  }

  const handleSaveSemantic = async () => {
    if (!selected) return
    setBusy(true)
    setSemanticError('')
    setNotice('')
    try {
      const updated = await updatePlaybookSemanticRouting(selected.id, selected.version, semanticEnabled)
      setSelected((current) => current?.id === updated.id ? updated : current)
      setItems((current) => current.map((item) => item.id === updated.id ? updated : item))
      setSemanticEnabled(updated.parameters_schema['x-monaw-semantic-routing'] === true)
      setNotice('Meaning-based matching saved.')
    } catch (cause) {
      setSemanticError(cause instanceof Error ? cause.message : 'Could not save meaning-based matching')
    } finally {
      setBusy(false)
    }
  }

  return (
    <>
      <DialogShell
        as="section"
        ariaLabelledBy={titleId}
        onClose={onClose}
        onEscape={() => {
          if (!confirmDelete) onClose()
        }}
        onBackdropClose={() => {
          if (!confirmDelete) onClose()
        }}
        className="dialog-surface dialog-surface--wide"
      >
        <header className="dialog-header">
          <div className="ui-min-w-0">
            <h2 id={titleId} className="dialog-title">Playbook library</h2>
            <p className="st-desc ui-mt-1">Saved workflows stored by Monaw on this device.</p>
          </div>
          <div className="ui-flex ui-shrink-0 ui-center ui-gap-2">
            {onReports && (
              <button type="button" className="st-btn st-btn-secondary" onClick={onReports}>
                Report workflows
              </button>
            )}
            <button
              type="button"
              onClick={onClose}
              aria-label="Close playbooks"
              className="st-btn st-btn-icon ui-shrink-0"
            >
              <Icon name="close" size={15} />
            </button>
          </div>
        </header>

        <div className="ui-flex ui-min-h-0 ui-flex-1 ui-wrap" style={{ flexWrap: 'nowrap' }}>
          <div
            className="ui-col ui-min-h-0 ui-border-r ui-bg-sunken"
            style={{ width: 'min(17rem, 36%)', minWidth: '12rem', flexShrink: 0 }}
          >
            <div className="st-divider-b ui-flex ui-center ui-justify-between ui-px-4 ui-py-2">
              <span className="st-hint ui-tabular">{items.length} saved</span>
              <button
                type="button"
                onClick={() => void refresh()}
                disabled={busy}
                aria-label="Refresh playbooks"
                className="st-btn st-btn-icon st-btn-sm"
              >
                {busy ? <Spinner size={14} /> : <Icon name="refresh" size={14} />}
              </button>
            </div>
            <div className="st-scroll ui-min-h-0 ui-flex-1 ui-overflow-y-auto ui-p-2">
              {items.map((item) => {
                const isSelected = selected?.id === item.id
                return (
                  <button
                    type="button"
                    key={item.id}
                    disabled={busy}
                    aria-current={isSelected ? 'true' : undefined}
                    onClick={() => void selectItem(item.id)}
                    className={`dialog-list-item ui-col ui-w-full ui-gap-1 ui-mb-1 ui-text-left ${isSelected ? 'dialog-list-item--active' : ''}`.trim()}
                    style={{ cursor: 'pointer', alignItems: 'flex-start' }}
                  >
                    <span className="ui-block ui-w-full ui-truncate ui-text-control ui-font-medium ui-ink">{item.name}</span>
                    <span className="st-hint ui-block ui-w-full ui-truncate ui-tabular">
                      v{item.version} · {item.success_count} successful runs
                    </span>
                  </button>
                )
              })}
              {!items.length && !busy && <p className="st-hint ui-p-4">No playbooks saved yet.</p>}
            </div>
            <div className="st-divider-t ui-p-3">
              <label htmlFor={importId} className="st-label ui-mb-2 ui-flex ui-center ui-gap-1">
                <Icon name="add" size={14} />
                Import playbook JSON
              </label>
              <textarea
                id={importId}
                value={documentText}
                onChange={(event) => setDocumentText(event.target.value)}
                placeholder="Paste a .playbook.json document"
                className="st-input"
                style={{ height: '5rem', resize: 'vertical' }}
              />
              <button
                type="button"
                disabled={busy || !documentText.trim()}
                onClick={() => void handleImport()}
                className="st-btn st-btn-primary ui-mt-2 ui-w-full"
              >
                Import
              </button>
            </div>
          </div>

          <div className="st-scroll ui-min-h-0 ui-flex-1 ui-overflow-y-auto ui-p-5">
            {notice && (
              <div role="status" className="ui-mb-4">
                <Note tone="info">{notice}</Note>
              </div>
            )}
            {error && (
              <div role="alert" className="ui-mb-4">
                <Note tone="danger">{error}</Note>
              </div>
            )}

            {selected ? (
              <div className="ui-stack-4">
                <div className="ui-flex ui-start ui-justify-between ui-gap-3">
                  <div className="ui-min-w-0">
                    <h3 className="st-page-title">{selected.name}</h3>
                    <p className="st-desc ui-mt-1">{selected.trigger_intent}</p>
                  </div>
                  <div className="ui-flex ui-shrink-0 ui-gap-1">
                    <button
                      type="button"
                      onClick={() => void handleExport()}
                      className="st-btn st-btn-icon"
                      aria-label="Export playbook"
                      title="Export playbook"
                    >
                      <Icon name="download" size={14} />
                    </button>
                    <button
                      type="button"
                      onClick={() => setConfirmDelete(true)}
                      disabled={busy}
                      className="st-btn st-btn-icon st-btn-danger"
                      aria-label="Delete playbook"
                      title="Delete playbook"
                    >
                      <Icon name="delete" size={14} />
                    </button>
                  </div>
                </div>

                <form
                  aria-labelledby={triggerInputId}
                  className="st-card ui-p-4"
                  onSubmit={(event) => { event.preventDefault(); void handleSaveTriggers() }}
                >
                  <label htmlFor={triggerInputId} className="st-label ui-block">Additional trigger phrases</label>
                  <p id={triggerHelpId} className="st-hint ui-mt-1">
                    One exact phrase per line. Include each manual string parameter as {'{{name}}'}; automatic dates can be omitted. Ambiguous matches use the normal agent instead.
                  </p>
                  <textarea
                    ref={triggerRef}
                    id={triggerInputId}
                    name="trigger_examples"
                    value={triggerText}
                    disabled={busy}
                    onChange={(event) => { setTriggerText(event.target.value); setTriggerError('') }}
                    aria-describedby={triggerError ? `${triggerHelpId} ${triggerErrorId}` : triggerHelpId}
                    aria-invalid={Boolean(triggerError)}
                    className="st-input ui-mt-2"
                    style={{ minHeight: '5rem', resize: 'vertical' }}
                  />
                  {triggerError && (
                    <p id={triggerErrorId} role="alert" className="st-desc ui-mt-2 ui-danger-text">
                      {triggerError}
                    </p>
                  )}
                  <button type="submit" disabled={busy} className="st-btn st-btn-secondary ui-mt-2">
                    Save trigger phrases
                  </button>
                </form>

                <form
                  aria-labelledby={semanticTitleId}
                  className="st-card ui-p-4"
                  onSubmit={(event) => { event.preventDefault(); void handleSaveSemantic() }}
                >
                  <h4 id={semanticTitleId} className="st-label">Meaning-based matching</h4>
                  <p id={semanticHelpId} className="st-hint ui-mt-1">
                    Use the model to match requests by meaning. This uses model tokens and can select a different workflow; normal permissions still apply. Only string parameters without automatic date defaults are supported. Exact phrases do not use the model.
                  </p>
                  <div className="ui-mt-2 ui-flex ui-center ui-gap-2">
                    <input
                      ref={semanticRef}
                      id={semanticCheckboxId}
                      name="semantic_enabled"
                      type="checkbox"
                      className="check-box"
                      checked={semanticEnabled}
                      disabled={busy}
                      onChange={(event) => { setSemanticEnabled(event.target.checked); setSemanticError('') }}
                      aria-describedby={semanticError ? `${semanticHelpId} ${semanticErrorId}` : semanticHelpId}
                      aria-invalid={Boolean(semanticError)}
                    />
                    <label htmlFor={semanticCheckboxId} className="st-desc ui-ink">
                      Enable meaning-based matching for this playbook
                    </label>
                  </div>
                  {semanticError && (
                    <p id={semanticErrorId} role="alert" className="st-desc ui-mt-2 ui-danger-text">
                      {semanticError}
                    </p>
                  )}
                  <button type="submit" disabled={busy} className="st-btn st-btn-secondary ui-mt-2">
                    Save matching preference
                  </button>
                </form>

                <form
                  className="st-card ui-p-4"
                  style={{ borderColor: 'var(--accent)', background: 'var(--accent-soft)' }}
                  onSubmit={(event) => { event.preventDefault(); handleRun() }}
                >
                  <h4 className="st-label ui-accent-text">Run with parameters</h4>
                  {parameterProperties(selected).map(([key, property], index) => {
                    const automaticDate = ['local_date', 'utc_date'].includes(String(property['x-monaw-source']))
                    const required = Array.isArray(selected.parameters_schema.required) && selected.parameters_schema.required.includes(key) && !automaticDate
                    const id = `playbook-param-${selected.id}-${index}`
                    if (property.type === 'boolean') {
                      return (
                        <label key={key} htmlFor={id} className="st-desc ui-mt-3 ui-flex ui-center ui-gap-2 ui-ink">
                          <input
                            id={id}
                            type="checkbox"
                            className="check-box"
                            checked={parameterValues[key] === true}
                            onChange={(event) => setParameterValues((values) => ({ ...values, [key]: event.target.checked }))}
                          />
                          {property.title || key}{required ? ' *' : ''}
                        </label>
                      )
                    }
                    const supported = ['string', 'number', 'integer'].includes(String(property.type))
                    return (
                      <label key={key} htmlFor={id} className="st-label ui-mt-3 ui-block">
                        {property.title || key}{required ? ' *' : ''}
                        {property.description && <span className="st-hint" style={{ marginLeft: 'var(--space-1)' }}>{property.description}</span>}
                        {automaticDate && (
                          <span className="st-hint" style={{ marginLeft: 'var(--space-1)' }}>
                            Defaults to today ({property['x-monaw-source'] === 'utc_date' ? 'UTC' : 'device local time'}).
                          </span>
                        )}
                        <input
                          id={id}
                          type={automaticDate ? 'date' : property.type === 'number' || property.type === 'integer' ? 'number' : 'text'}
                          step={property.type === 'integer' ? 1 : property.type === 'number' ? 'any' : undefined}
                          min={property.minimum}
                          max={property.maximum}
                          minLength={property.minLength}
                          maxLength={property.maxLength}
                          required={required}
                          disabled={!supported}
                          value={typeof parameterValues[key] === 'string' ? parameterValues[key] as string : ''}
                          onChange={(event) => setParameterValues((values) => ({ ...values, [key]: event.target.value }))}
                          className="st-input ui-mt-1"
                        />
                        {!supported && (
                          <span className="st-hint ui-mt-1 ui-block ui-warn-text">
                            This parameter type is unsupported.
                          </span>
                        )}
                      </label>
                    )
                  })}
                  {parameterError && (
                    <p role="alert" className="st-desc ui-mt-2 ui-danger-text">
                      {parameterError}
                    </p>
                  )}
                  <button
                    type="submit"
                    disabled={parameterProperties(selected).some(([, property]) => !['string', 'number', 'integer', 'boolean'].includes(String(property.type)))}
                    className="st-btn st-btn-primary ui-mt-3"
                  >
                    <Icon name="play" size={13} />
                    Run playbook
                  </button>
                  <p className="st-hint ui-mt-2">Runs this saved playbook ID through chat and the normal action approval flow.</p>
                </form>

                {parameterProperties(selected).some(([, property]) => property.type === 'string') && (
                  <form
                    aria-labelledby={dateTitleId}
                    className="st-card ui-p-4"
                    onSubmit={(event) => { event.preventDefault(); void handleSaveDates() }}
                  >
                    <h4 id={dateTitleId} className="st-label">Date defaults</h4>
                    <p className="st-hint ui-mt-1">
                      Choose today’s date only when the saved request is meant to use today. Local dates use this device’s clock.
                    </p>
                    {parameterProperties(selected).filter(([, property]) => property.type === 'string').map(([key, property], index) => {
                      const fieldLabel = `Date default for ${property.title || key}`
                      const fieldId = `playbook-date-source-${index}`
                      return (
                        <div key={key} className="ui-mt-3 ui-stack-1">
                          <label htmlFor={fieldId} className="st-label ui-block">{fieldLabel}</label>
                          <Dropdown
                            id={fieldId}
                            ariaLabel={fieldLabel}
                            buttonRef={index === 0 ? dateRef : undefined}
                            value={dateDefaults[key] || ''}
                            disabled={busy}
                            options={DATE_SOURCE_OPTIONS}
                            ariaDescribedBy={dateError ? dateErrorId : undefined}
                            onChange={(value) => {
                              setDateDefaults((current) => ({ ...current, [key]: value }))
                              setDateError('')
                            }}
                          />
                        </div>
                      )
                    })}
                    {dateError && (
                      <p id={dateErrorId} role="alert" className="st-desc ui-mt-2 ui-danger-text">
                        {dateError}
                      </p>
                    )}
                    <button type="submit" disabled={busy} className="st-btn st-btn-secondary ui-mt-2">
                      Save date defaults
                    </button>
                  </form>
                )}

                <dl className="ui-grid-3 ui-gap-2" style={{ margin: 0 }}>
                  <div className="st-card ui-p-3">
                    <dt className="st-hint">Version</dt>
                    <dd className="st-label ui-mt-1 ui-tabular" style={{ marginLeft: 0 }}>{selected.version}</dd>
                  </div>
                  <div className="st-card ui-p-3">
                    <dt className="st-hint">Successful runs</dt>
                    <dd className="st-label ui-mt-1 ui-tabular" style={{ marginLeft: 0 }}>{selected.success_count}</dd>
                  </div>
                  <div className="st-card ui-p-3">
                    <dt className="st-hint">Last healed</dt>
                    <dd className="st-label ui-mt-1 ui-tabular" style={{ marginLeft: 0 }}>
                      {selected.last_healed_at ? new Date(selected.last_healed_at).toLocaleString() : 'Never'}
                    </dd>
                  </div>
                </dl>

                <div className="st-card">
                  <Disclosure
                    summary={<span className="st-group-label" style={{ marginBottom: 0, paddingInline: 0 }}>Parameters schema</span>}
                    summaryClassName="st-disclosure-summary"
                  >
                    <pre className="st-code ui-overflow-x-auto" style={{ margin: 0, whiteSpace: 'pre' }}>{JSON.stringify(selected.parameters_schema, null, 2)}</pre>
                  </Disclosure>
                </div>

                <div>
                  <h4 className="st-group-label ui-mb-2 ui-tabular" style={{ paddingInline: 0 }}>Steps ({selected.steps.length})</h4>
                  <div className="ui-stack-2">
                    {selected.steps.map((step, index) => (
                      <div key={String(step.step_id || index)} className="st-card">
                        <Disclosure
                          summary={<span className="st-label ui-min-w-0">{String(step.description || step.tool || `Step ${index + 1}`)}</span>}
                          summaryClassName="st-disclosure-summary"
                        >
                          <pre className="st-code ui-overflow-x-auto" style={{ margin: 0, whiteSpace: 'pre' }}>{JSON.stringify(step, null, 2)}</pre>
                        </Disclosure>
                      </div>
                    ))}
                  </div>
                </div>
              </div>
            ) : (
              <div className="st-desc ui-flex ui-h-full ui-center ui-justify-center" style={{ minHeight: '12rem' }}>
                Select a playbook to inspect its steps and details.
              </div>
            )}
          </div>
        </div>
      </DialogShell>

      {confirmDelete && selected && (
        <MessageDialog
          title="Delete playbook?"
          message={`Delete “${selected.name}”? This cannot be undone.`}
          cancelLabel="Cancel"
          confirmLabel="Delete"
          destructive
          onClose={(confirmed) => {
            setConfirmDelete(false)
            if (confirmed) void performDelete()
          }}
        />
      )}
    </>
  )
}

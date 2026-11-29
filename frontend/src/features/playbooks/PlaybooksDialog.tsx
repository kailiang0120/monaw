import { useEffect, useRef, useState } from 'react'
import { Download, Play, Plus, RefreshCw, Trash2, X } from 'lucide-react'
import { deletePlaybook, exportPlaybook, fetchPlaybook, fetchPlaybooks, importPlaybook, updatePlaybookDateDefaults, updatePlaybookSemanticRouting, updatePlaybookTriggers, type Playbook, type PlaybookSummary } from '../../lib/api/playbooks'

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
  const url = URL.createObjectURL(new Blob([JSON.stringify(value, null, 2)], { type: 'application/json' }))
  const link = document.createElement('a')
  link.href = url
  link.download = `${name.replace(/[^a-z0-9-_]+/gi, '-').toLowerCase() || 'playbook'}.playbook.json`
  link.click()
  URL.revokeObjectURL(url)
}

export function PlaybooksDialog({ onClose, onRunPlaybook }: { onClose: () => void; onRunPlaybook: (playbook: Playbook, parameters: Record<string, unknown>) => void }) {
  const [items, setItems] = useState<PlaybookSummary[]>([])
  const [selected, setSelected] = useState<Playbook | null>(null)
  const [documentText, setDocumentText] = useState('')
  const [busy, setBusy] = useState(false)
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
  const dateRef = useRef<HTMLSelectElement>(null)
  const semanticRef = useRef<HTMLInputElement>(null)
  useEffect(() => { setParameterValues({}); setParameterError('') }, [selected?.id])
  useEffect(() => {
    setTriggerText((selected?.trigger_examples || []).join('\n')); setTriggerError(''); setDateError(''); setSemanticError('')
    setSemanticEnabled(selected?.parameters_schema['x-monaw-semantic-routing'] === true)
    setDateDefaults(selected ? Object.fromEntries(parameterProperties(selected).filter(([, property]) => property.type === 'string').map(([key, property]) => [key, property['x-monaw-source'] || ''])) : {})
  }, [selected?.id])
  useEffect(() => { if (triggerError && !busy) triggerRef.current?.focus() }, [triggerError, busy])
  useEffect(() => { if (dateError && !busy) dateRef.current?.focus() }, [dateError, busy])
  useEffect(() => { if (semanticError && !busy) semanticRef.current?.focus() }, [semanticError, busy])

  const refresh = async (selectId?: string) => {
    setBusy(true); setError('')
    try {
      const next = await fetchPlaybooks()
      setItems(next)
      const id = selectId || selected?.id
      if (id && next.some((item) => item.id === id)) {
        const refreshed = await fetchPlaybook(id)
        setSelected(refreshed)
        setTriggerText((refreshed.trigger_examples || []).join('\n'))
        setDateDefaults(Object.fromEntries(parameterProperties(refreshed).filter(([, property]) => property.type === 'string').map(([key, property]) => [key, property['x-monaw-source'] || ''])))
        setSemanticEnabled(refreshed.parameters_schema['x-monaw-semantic-routing'] === true)
        setTriggerError(''); setDateError(''); setSemanticError('')
      }
      else if (!id) setSelected(null)
      else setSelected(null)
    } catch (cause) { setError(cause instanceof Error ? cause.message : 'Could not load playbooks') }
    finally { setBusy(false) }
  }
  useEffect(() => { void refresh() }, [])

  const handleImport = async () => {
    setError(''); setNotice('')
    try {
      const parsed: unknown = JSON.parse(documentText)
      setBusy(true)
      const result = await importPlaybook(parsed)
      setNotice('Playbook imported.')
      setDocumentText('')
      await refresh(result.id)
    } catch (cause) { setError(cause instanceof Error ? cause.message : 'Import failed') }
    finally { setBusy(false) }
  }

  const handleExport = async () => {
    if (!selected) return
    try { downloadJson(selected.name, await exportPlaybook(selected.id)) }
    catch (cause) { setError(cause instanceof Error ? cause.message : 'Export failed') }
  }

  const handleDelete = async () => {
    if (!selected || !window.confirm(`Delete “${selected.name}”? This cannot be undone.`)) return
    setBusy(true); setError('')
    try { await deletePlaybook(selected.id); setSelected(null); await refresh() }
    catch (cause) { setError(cause instanceof Error ? cause.message : 'Delete failed') }
    finally { setBusy(false) }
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
    setBusy(true); setTriggerError(''); setNotice('')
    try {
      const examples = triggerText.split(/\r?\n/).map((line) => line.trim()).filter(Boolean)
      const updated = await updatePlaybookTriggers(selected.id, selected.version, examples)
      setSelected((current) => current?.id === updated.id ? updated : current)
      setItems((current) => current.map((item) => item.id === updated.id ? updated : item))
      setTriggerText(updated.trigger_examples.join('\n'))
      setNotice('Trigger examples saved.')
    } catch (cause) { setTriggerError(cause instanceof Error ? cause.message : 'Could not save trigger examples') }
    finally { setBusy(false) }
  }

  const handleSaveDates = async () => {
    if (!selected) return
    setBusy(true); setDateError(''); setNotice('')
    try {
      const sources = Object.fromEntries(Object.entries(dateDefaults).map(([key, value]) => [key, value || null]))
      const updated = await updatePlaybookDateDefaults(selected.id, selected.version, sources)
      setSelected((current) => current?.id === updated.id ? updated : current)
      setItems((current) => current.map((item) => item.id === updated.id ? updated : item))
      setNotice('Date defaults saved.')
    } catch (cause) { setDateError(cause instanceof Error ? cause.message : 'Could not save date defaults') }
    finally { setBusy(false) }
  }

  const handleSaveSemantic = async () => {
    if (!selected) return
    setBusy(true); setSemanticError(''); setNotice('')
    try {
      const updated = await updatePlaybookSemanticRouting(selected.id, selected.version, semanticEnabled)
      setSelected((current) => current?.id === updated.id ? updated : current)
      setItems((current) => current.map((item) => item.id === updated.id ? updated : item))
      setSemanticEnabled(updated.parameters_schema['x-monaw-semantic-routing'] === true)
      setNotice('Meaning-based matching saved.')
    } catch (cause) { setSemanticError(cause instanceof Error ? cause.message : 'Could not save meaning-based matching') }
    finally { setBusy(false) }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose() }}>
      <section role="dialog" aria-modal="true" aria-labelledby="playbooks-title" className="flex max-h-[85vh] w-full max-w-4xl flex-col overflow-hidden rounded-2xl border border-white/10 bg-neutral-950 text-neutral-100 shadow-2xl">
        <header className="flex items-center justify-between border-b border-white/10 px-5 py-4">
          <div><h2 id="playbooks-title" className="text-base font-semibold">Playbook library</h2><p className="mt-0.5 text-xs text-neutral-400">Saved workflows stored by Monaw on this device.</p></div>
          <button type="button" onClick={onClose} aria-label="Close playbooks" className="rounded-md p-2 text-neutral-400 hover:bg-white/10 hover:text-white"><X size={16} /></button>
        </header>
        <div className="grid min-h-0 flex-1 grid-cols-[minmax(220px,0.8fr)_minmax(0,1.4fr)]">
          <div className="flex min-h-0 flex-col border-r border-white/10">
            <div className="flex items-center justify-between border-b border-white/10 px-4 py-3"><span className="text-xs text-neutral-400">{items.length} saved</span><button type="button" onClick={() => void refresh()} disabled={busy} aria-label="Refresh playbooks" className="rounded p-1.5 text-neutral-400 hover:bg-white/10"><RefreshCw size={14} /></button></div>
            <div className="min-h-0 flex-1 overflow-y-auto p-2">
              {items.map((item) => <button type="button" key={item.id} disabled={busy} onClick={() => { void fetchPlaybook(item.id).then(setSelected).catch((cause) => setError(cause.message)) }} className={`mb-1 w-full rounded-lg p-3 text-left hover:bg-white/[0.06] ${selected?.id === item.id ? 'bg-white/[0.08]' : ''}`}><span className="block truncate text-sm">{item.name}</span><span className="mt-1 block truncate text-[11px] text-neutral-500">v{item.version} · {item.success_count} successful runs</span></button>)}
              {!items.length && !busy && <p className="p-4 text-xs text-neutral-500">No playbooks saved yet.</p>}
            </div>
            <div className="border-t border-white/10 p-3"><label htmlFor="playbook-import" className="mb-2 flex items-center gap-2 text-xs font-medium"><Plus size={14} />Import playbook JSON</label><textarea id="playbook-import" value={documentText} onChange={(event) => setDocumentText(event.target.value)} placeholder="Paste a .playbook.json document" className="h-20 w-full resize-y rounded-md border border-white/10 bg-black/30 p-2 text-xs outline-none focus:border-emerald-400/60"/><button type="button" disabled={busy || !documentText.trim()} onClick={() => void handleImport()} className="mt-2 w-full rounded-md bg-emerald-500/15 px-3 py-2 text-xs text-emerald-200 disabled:opacity-40">Import</button></div>
          </div>
          <div className="min-h-0 overflow-y-auto p-5">
            {selected ? <>
              <div className="flex items-start justify-between gap-3"><div><h3 className="text-lg font-semibold">{selected.name}</h3><p className="mt-1 text-sm text-neutral-400">{selected.trigger_intent}</p></div><div className="flex gap-2"><button type="button" onClick={() => void handleExport()} className="rounded-md border border-white/10 p-2 text-neutral-300 hover:bg-white/10" aria-label="Export playbook"><Download size={15}/></button><button type="button" onClick={() => void handleDelete()} disabled={busy} className="rounded-md border border-white/10 p-2 text-red-300 hover:bg-red-500/10" aria-label="Delete playbook"><Trash2 size={15}/></button></div></div>
              <form aria-labelledby="playbook-trigger-label" className="mt-4 rounded-lg border border-white/10 p-3" onSubmit={(event) => { event.preventDefault(); void handleSaveTriggers() }}>
                <label id="playbook-trigger-label" htmlFor="playbook-trigger-examples" className="block text-xs font-semibold text-neutral-200">Additional trigger phrases</label>
                <p id="playbook-trigger-help" className="mt-1 text-[11px] text-neutral-400">One exact phrase per line. Include each manual string parameter as {'{{name}}'}; automatic dates can be omitted. Ambiguous matches use the normal agent instead.</p>
                <textarea ref={triggerRef} id="playbook-trigger-examples" name="trigger_examples" value={triggerText} disabled={busy} onChange={(event) => { setTriggerText(event.target.value); setTriggerError('') }} aria-describedby={triggerError ? 'playbook-trigger-help playbook-trigger-error' : 'playbook-trigger-help'} aria-invalid={Boolean(triggerError)} className="mt-2 min-h-20 w-full resize-y rounded-md border border-white/20 bg-black/30 p-2 text-sm focus-visible:outline focus-visible:outline-2 focus-visible:outline-emerald-400" />
                {triggerError && <p id="playbook-trigger-error" role="alert" className="mt-2 text-xs text-red-300">{triggerError}</p>}
                <button type="submit" disabled={busy} className="mt-2 rounded-md bg-white/10 px-3 py-2 text-xs text-neutral-100 disabled:opacity-40">Save trigger phrases</button>
              </form>
              <form aria-labelledby="playbook-semantic-title" className="mt-4 rounded-lg border border-white/10 p-3" onSubmit={(event) => { event.preventDefault(); void handleSaveSemantic() }}>
                <h4 id="playbook-semantic-title" className="text-xs font-semibold text-neutral-200">Meaning-based matching</h4>
                <p id="playbook-semantic-help" className="mt-1 text-[11px] text-neutral-400">Use the model to match requests by meaning. This uses model tokens and can select a different workflow; normal permissions still apply. Only string parameters without automatic date defaults are supported. Exact phrases do not use the model.</p>
                <div className="mt-2 flex items-center gap-2"><input ref={semanticRef} id="playbook-semantic-enabled" name="semantic_enabled" type="checkbox" checked={semanticEnabled} disabled={busy} onChange={(event) => { setSemanticEnabled(event.target.checked); setSemanticError('') }} aria-describedby={semanticError ? 'playbook-semantic-help playbook-semantic-error' : 'playbook-semantic-help'} aria-invalid={Boolean(semanticError)} className="accent-emerald-400" /><label htmlFor="playbook-semantic-enabled" className="text-xs text-neutral-200">Enable meaning-based matching for this playbook</label></div>
                {semanticError && <p id="playbook-semantic-error" role="alert" className="mt-2 text-xs text-red-300">{semanticError}</p>}
                <button type="submit" disabled={busy} className="mt-2 rounded-md bg-white/10 px-3 py-2 text-xs text-neutral-100 disabled:opacity-40">Save matching preference</button>
              </form>
              <div className="mt-4 rounded-lg border border-emerald-400/15 bg-emerald-400/[0.04] p-3">
                <h4 className="text-xs font-semibold text-emerald-100">Run with parameters</h4>
                {parameterProperties(selected).map(([key, property], index) => {
                  const automaticDate = ['local_date', 'utc_date'].includes(String(property['x-monaw-source']))
                  const required = Array.isArray(selected.parameters_schema.required) && selected.parameters_schema.required.includes(key) && !automaticDate
                  const id = `playbook-param-${selected.id}-${index}`
                  if (property.type === 'boolean') return <label key={key} htmlFor={id} className="mt-3 flex items-center gap-2 text-xs text-neutral-300"><input id={id} type="checkbox" checked={parameterValues[key] === true} onChange={(event) => setParameterValues((values) => ({ ...values, [key]: event.target.checked }))} className="accent-emerald-400" />{property.title || key}{required ? ' *' : ''}</label>
                  const supported = ['string', 'number', 'integer'].includes(String(property.type))
                  return <label key={key} htmlFor={id} className="mt-3 block text-xs text-neutral-300">{property.title || key}{required ? ' *' : ''}{property.description && <span className="ml-1 text-[10px] text-neutral-500">{property.description}</span>}{automaticDate && <span className="ml-1 text-[10px] text-neutral-400">Defaults to today ({property['x-monaw-source'] === 'utc_date' ? 'UTC' : 'device local time'}).</span>}<input id={id} type={automaticDate ? 'date' : property.type === 'number' || property.type === 'integer' ? 'number' : 'text'} step={property.type === 'integer' ? 1 : property.type === 'number' ? 'any' : undefined} min={property.minimum} max={property.maximum} minLength={property.minLength} maxLength={property.maxLength} required={required} disabled={!supported} value={typeof parameterValues[key] === 'string' ? parameterValues[key] as string : ''} onChange={(event) => setParameterValues((values) => ({ ...values, [key]: event.target.value }))} className="mt-1 block w-full rounded-md border border-white/10 bg-black/30 px-3 py-2 text-sm outline-none focus:border-emerald-400/50 disabled:opacity-50" />{!supported && <span className="mt-1 block text-[10px] text-amber-300">This parameter type is unsupported.</span>}</label>
                })}
                {parameterError && <p role="alert" className="mt-2 text-xs text-red-300">{parameterError}</p>}
                <button type="button" disabled={parameterProperties(selected).some(([, property]) => !['string', 'number', 'integer', 'boolean'].includes(String(property.type)))} onClick={handleRun} className="mt-3 inline-flex items-center gap-2 rounded-md bg-emerald-500/15 px-3 py-2 text-xs text-emerald-100 disabled:cursor-not-allowed disabled:opacity-40"><Play size={13}/>Run playbook</button>
                <p className="mt-2 text-[11px] text-neutral-500">Runs this saved playbook ID through chat and the normal action approval flow.</p>
              </div>
              {parameterProperties(selected).some(([, property]) => property.type === 'string') && <form aria-labelledby="playbook-date-title" className="mt-4 rounded-lg border border-white/10 p-3" onSubmit={(event) => { event.preventDefault(); void handleSaveDates() }}>
                <h4 id="playbook-date-title" className="text-xs font-semibold text-neutral-200">Date defaults</h4>
                <p className="mt-1 text-[11px] text-neutral-400">Choose today’s date only when the saved request is meant to use today. Local dates use this device’s clock.</p>
                {parameterProperties(selected).filter(([, property]) => property.type === 'string').map(([key, property], index) => <label key={key} htmlFor={`playbook-date-source-${index}`} className="mt-3 block text-xs text-neutral-300">Date default for {property.title || key}<select ref={index === 0 ? dateRef : undefined} id={`playbook-date-source-${index}`} name={`source-${key}`} disabled={busy} aria-invalid={Boolean(dateError)} aria-describedby={dateError ? 'playbook-date-error' : undefined} value={dateDefaults[key] || ''} onChange={(event) => { setDateDefaults((current) => ({ ...current, [key]: event.target.value })); setDateError('') }} className="mt-1 block w-full rounded-md border border-white/20 bg-neutral-900 px-3 py-2 text-sm focus-visible:outline focus-visible:outline-2 focus-visible:outline-emerald-400"><option value="">Provide each run</option><option value="local_date">Today, device local time</option><option value="utc_date">Today, UTC</option></select></label>)}
                {dateError && <p id="playbook-date-error" role="alert" className="mt-2 text-xs text-red-300">{dateError}</p>}
                <button type="submit" disabled={busy} className="mt-2 rounded-md bg-white/10 px-3 py-2 text-xs text-neutral-100 disabled:opacity-40">Save date defaults</button>
              </form>}
              <dl className="mt-5 grid grid-cols-3 gap-3 text-xs"><div className="rounded-lg bg-white/[0.04] p-3"><dt className="text-neutral-500">Version</dt><dd className="mt-1">{selected.version}</dd></div><div className="rounded-lg bg-white/[0.04] p-3"><dt className="text-neutral-500">Successful runs</dt><dd className="mt-1">{selected.success_count}</dd></div><div className="rounded-lg bg-white/[0.04] p-3"><dt className="text-neutral-500">Last healed</dt><dd className="mt-1">{selected.last_healed_at ? new Date(selected.last_healed_at).toLocaleString() : 'Never'}</dd></div></dl>
              <h4 className="mb-2 mt-6 text-xs font-semibold uppercase tracking-wide text-neutral-400">Parameters</h4><pre className="overflow-x-auto rounded-lg bg-black/30 p-3 text-[11px] text-neutral-300">{JSON.stringify(selected.parameters_schema, null, 2)}</pre>
              <h4 className="mb-2 mt-6 text-xs font-semibold uppercase tracking-wide text-neutral-400">Steps ({selected.steps.length})</h4><div className="space-y-2">{selected.steps.map((step, index) => <div key={String(step.step_id || index)} className="rounded-lg border border-white/[0.08] p-3"><p className="text-xs font-medium">{String(step.description || step.tool || `Step ${index + 1}`)}</p><pre className="mt-2 overflow-x-auto text-[10px] text-neutral-500">{JSON.stringify(step, null, 2)}</pre></div>)}</div>
            </> : <div className="flex h-full min-h-48 items-center justify-center text-sm text-neutral-500">Select a playbook to inspect its steps and details.</div>}
            {notice && <p role="status" className="mt-4 text-xs text-emerald-300">{notice}</p>}{error && <p role="alert" className="mt-4 text-xs text-red-300">{error}</p>}
          </div>
        </div>
      </section>
    </div>
  )
}

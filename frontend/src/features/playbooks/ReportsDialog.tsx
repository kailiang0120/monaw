import { useEffect, useId, useRef, useState } from 'react'
import { DialogShell } from '../../components/ui/DialogShell'
import { Icon } from '../../components/ui/Icon'
import * as reports from '../../lib/api/reports'
import type { WorkflowBinding } from '../../lib/api/types'
import { ReportFindings } from './ReportFindings'
import { ReportExportRecovery } from './ReportExportRecovery'
import { initialConfig, ReportSources, sampleDates } from './ReportSources'

interface Props {
  workspace?: string
  initialBinding?: WorkflowBinding
  initialDate?: string
  onSchedule?: (version: reports.Version) => void
  onOpenExportChat?: (conversationId: string) => void
  onClose: () => void
}

const keyOf = (version: reports.Version) => version.workflow_id + '/' + version.version
const errorMessage = (cause: unknown) => cause instanceof Error ? cause.message : 'Could not complete the comparison.'

export function ReportsDialog({ workspace, initialBinding, initialDate, onSchedule, onOpenExportChat, onClose }: Props) {
  const id = useId()
  const focusTarget = useRef<HTMLHeadingElement>(null)
  const scrollArea = useRef<HTMLDivElement>(null)
  const [root, setRoot] = useState(workspace ?? '')
  const [versions, setVersions] = useState<reports.Version[]>([])
  const [selected, setSelected] = useState<reports.Version>()
  const [config, setConfig] = useState(() => initialConfig(true))
  const [day, setDay] = useState(sampleDates[0])
  const [busy, setBusy] = useState(true)
  const [error, setError] = useState('')
  const [name, setName] = useState('Daily inventory')
  const [result, setResult] = useState<reports.ReportResult>()
  const [previousRun, setPreviousRun] = useState('')
  const [decisions, setDecisions] = useState<Record<string, reports.Decision>>({})
  const [panel, setPanel] = useState<'inputs' | 'results' | 'history' | 'snapshot' | 'save' | 'delete'>('inputs')
  const [runs, setRuns] = useState<reports.RunSummary[]>([])
  const [saved, setSaved] = useState(false)

  function choose(version?: reports.Version, sample = true, folder = root) {
    const next = version?.config ?? initialConfig(sample, sample ? '' : folder)
    setConfig(next)
    setSelected(version)
    setDay(next.sample ? sampleDates[0] : reports.businessDate())
    setName(version?.name ?? 'Daily inventory')
    setPreviousRun('')
    setDecisions({})
    setSaved(false)
    setResult(undefined)
    setError('')
    setPanel('inputs')
  }

  useEffect(() => {
    let active = true
    void reports.library().then(data => {
      if (!active) return
      setRoot(workspace || data.workspace_dir)
      setVersions(data.versions)
      if (initialBinding) {
        const version = data.versions.find(v => v.workflow_id === initialBinding.workflow_id && v.version === initialBinding.version)
        if (!version) throw new Error('The scheduled version has been removed. Select another workflow.')
        choose(version)
        if (initialDate) setDay(initialDate)
      }
    }).catch(cause => { if (active) setError(errorMessage(cause)) })
      .finally(() => { if (active) setBusy(false) })
    return () => { active = false }
  }, [workspace, initialBinding, initialDate])

  useEffect(() => {
    focusTarget.current?.focus()
    if (scrollArea.current) scrollArea.current.scrollTop = 0
  }, [panel, error, result?.business_date])
  const perform = async (action: () => Promise<void>) => {
    setBusy(true)
    setError('')
    try { await action() } catch (cause) { setError(errorMessage(cause)) } finally { setBusy(false) }
  }
  const run = (nextDay: string, nextConfig = config, choices: Record<string, reports.Decision> = {}) =>
    perform(async () => {
      try {
        const data = await reports.runTrial({
          config: nextConfig, business_date: nextDay, confirm_write: !nextConfig.sample,
          binding: selected && reports.bindingOf(selected), previous_run: previousRun,
          decisions: choices, input_id: Object.keys(choices).length ? result?.input_id : undefined,
        })
        setResult(data)
        setDay(nextDay)
        setPreviousRun(data.id)
        setDecisions(choices)
        setConfig(data.config)
        if (selected && !selected.schedule_ready && !data.config.sample) {
          const updated = await reports.library()
          setVersions(updated.versions)
          setSelected(updated.versions.find(v => keyOf(v) === keyOf(selected)))
        }
        setSaved(false)
        setPanel('results')
      } catch (cause) {
        setResult(undefined)
        setPanel('inputs')
        throw cause
      }
    })

  function decide(rule: string, choice: reports.Decision | null) {
    const next = { ...decisions }
    const rules = { ...config.rules }
    if (choice) next[rule] = choice
    else {
      const row = result?.findings.find(item => item.rules.some(r => r.id === rule))
      const index = row?.rules.findIndex(r => r.id === rule) ?? 0
      for (const dependent of row?.rules.slice(index) ?? []) {
        delete rules[dependent.id]
        delete next[dependent.id]
      }
    }
    void run(day, { ...config, rules }, next)
  }

  const save = () => perform(async () => {
    if (!result) return
    const version = await reports.saveVersion(result.id, name.trim(), selected?.version ?? 0)
    setVersions(current => [version, ...current.filter(v => keyOf(v) !== keyOf(version))])
    setSelected(version)
    setSaved(true)
    setPanel('results')
  })

  const changed = selected && JSON.stringify(selected.config) !== JSON.stringify(config)
  const exportRun = result && !result.config.sample ? result.export_run : undefined
  const latest = !selected || !versions.some(v => v.workflow_id === selected.workflow_id && v.version > selected.version)
  const edit = () => { setPanel('inputs'); setError(''); setResult(undefined); setDecisions({}) }
  const headings = { inputs: 'Compare reports', results: 'Inventory comparison', history: 'Verified batches',
    save: 'Save workflow', snapshot: 'Past comparison', delete: 'Delete report workflow?' }
  const steps = {
    read_reports: <>Read {config.shop.path} and {config.warehouse.path} for the selected business date.</>,
    map_fields: <>Check dates and map sellable quantities from {config.shop.columns.quantity} and {config.warehouse.columns.quantity}.</>,
    compare_inventory: <>Match SKU and location. Apply {Object.keys(config.rules).length} remembered rules. Flag stockouts and leave ambiguous rows for review.</>,
    verify_csv: config.sample ? 'Check the sample CSV for download.' : 'Write a new CSV in ' + config.workspace_dir + '/' + config.output_dir + ' and verify every saved row.',
  }

  return <DialogShell ariaLabelledBy={id} onClose={() => { if (!busy) onClose() }} onBackdropClose={null}
    className="dialog-surface dialog-surface--wide">
    <header className="dialog-header">
      <div className="ui-min-w-0">
        <h2 className="dialog-title" id={id} ref={focusTarget} tabIndex={-1}>{headings[panel]}</h2>
        <p className="st-desc ui-mt-1">{selected ? selected.name + ' · v' + selected.version : 'Sellable inventory'} · Local only</p>
      </div>
      <button type="button" onClick={onClose} disabled={busy} className="st-btn st-btn-icon ui-shrink-0" aria-label="Close comparison">
        <Icon name="close" size={16} />
      </button>
    </header>
    <div
      ref={scrollArea}
      className="st-scroll ui-min-h-0 ui-flex-1 ui-overflow-y-auto ui-p-5"
      style={{ overscrollBehavior: 'contain', scrollPaddingBottom: '6rem' }}
      aria-busy={busy}
    >
      {error && <p role="alert" className="ui-mb-3 ui-break-words ui-text-control ui-danger-text">{error}</p>}
      <fieldset disabled={busy} className="ui-min-w-0" style={{ border: 0, padding: 0, margin: 0 }}>
        <legend className="sr-only">{headings[panel]}</legend>
        <div className="ui-stack-4">
          {panel === 'inputs' && <form className="ui-stack-4" onSubmit={e => { e.preventDefault(); void run(day) }}>
            <div className="ui-flex ui-wrap ui-center ui-gap-2">
              {([true, false] as const).map(sample => <button type="button" key={String(sample)}
                className={'st-btn st-btn-sm ' + (!selected && config.sample === sample ? 'st-btn-secondary' : 'st-btn-ghost')}
                aria-pressed={!selected && config.sample === sample} onClick={() => choose(undefined, sample)}>
                {sample ? 'Two-day sample' : 'Local files'}
              </button>)}
              {versions.length > 0 && <select aria-label="Saved report workflows" name="version"
                className="st-input ui-ml-auto" style={{ maxWidth: '16rem' }} value={selected ? keyOf(selected) : ''}
                onChange={event => choose(versions.find(v => keyOf(v) === event.target.value))}>
                <option value="">Saved workflows…</option>
                {versions.map(v => <option key={keyOf(v)} value={keyOf(v)}>{v.name} · v{v.version}{v.config.sample ? ' (sample)' : ''}</option>)}
              </select>}
            </div>
            <ReportSources config={config} day={day} setDay={setDay} onChange={setConfig} />
            {selected && <p className="st-desc">{changed ? 'Draft changes need a new trial. ' : ''}
              {Object.keys(config.rules).length} remembered rules. Changes to either source require fresh confirmation.
            </p>}
            <div className="ui-flex ui-wrap ui-center ui-gap-2">
              {selected && <>
                <button type="button" className="st-btn st-btn-secondary" onClick={() => void perform(async () => {
                  setRuns(await reports.history(selected.workflow_id))
                  setPanel('history')
                })}><Icon name="history" size={14} />History</button>
                <button type="button" className="st-btn st-btn-ghost" onClick={() => setPanel('delete')}>Delete workflow</button>
              </>}
              <button type="submit" className="st-btn st-btn-primary ui-ml-auto">{config.sample ? 'Compare reports' : 'Compare and save CSV'}</button>
            </div>
          </form>}
          {panel === 'history' && <div className="ui-stack-2">
            {runs.map(run => <button key={run.id} type="button" className="dialog-list-item ui-w-full ui-text-left ui-text-control ui-ink"
              style={{ cursor: 'pointer' }}
              onClick={() => void perform(async () => { setResult(await reports.loadResult(run.id)); setPanel('snapshot') })}>
              {run.summary}
            </button>)}
            <button type="button" className="st-btn st-btn-secondary" onClick={edit}>Back to inputs</button>
          </div>}
          {result && (panel === 'results' || panel === 'snapshot') && <>
            {saved && <p role="status" className="st-label">Saved version {selected?.version}. Existing schedules keep their current version.</p>}
            <ReportFindings result={result} decide={decide} readOnly={panel === 'snapshot'}>
              {exportRun?.source === 'desktop' && <ReportExportRecovery key={result.id} run={exportRun}
                undone={result.output_undone} setBusy={setBusy}
                onUndone={() => setResult(current => current?.id === result.id ? { ...current, output_undone: true } : current)} />}
            </ReportFindings>
            <div
              className="ui-flex ui-wrap ui-center ui-gap-2 ui-bg-ground ui-py-2 ui-border-t"
              style={{ position: 'sticky', bottom: 0 }}
            >
              <button type="button" className="st-btn st-btn-ghost" onClick={() => void perform(() => reports.download(result))}>
                <Icon name="download" size={14} />Download CSV
              </button>
              {exportRun?.conversation_id && onOpenExportChat && <button type="button" className="st-btn st-btn-ghost"
                onClick={() => onOpenExportChat(exportRun.conversation_id)}>
                <Icon name="chat" size={14} />Open export chat
              </button>}
              {panel === 'snapshot' ? <button type="button" className="st-btn st-btn-secondary ui-ml-auto" onClick={() => setPanel('history')}>Back to history</button>
                : <>
                  <button type="button" className="st-btn st-btn-secondary" onClick={edit}>Change inputs</button>
                  {config.sample && day === sampleDates[0] &&
                    <button type="button" className="st-btn st-btn-secondary" onClick={() => void run(sampleDates[1])}>Run day 2</button>}
                  {result.one_off ? <button type="button" className="st-btn st-btn-primary ui-ml-auto" onClick={() => void run(day)}>Retest without one-time rules</button>
                    : (!selected || changed) && latest ?
                      <button type="button" className="st-btn st-btn-primary ui-ml-auto" onClick={() => setPanel('save')}>{selected ? 'Save new version' : 'Save as workflow'}</button>
                      : selected?.schedule_ready && !changed && !config.sample && onSchedule &&
                      <button type="button" className="st-btn st-btn-primary ui-ml-auto" onClick={() => onSchedule(selected)}>
                        <Icon name="calendar" size={14} />Schedule
                      </button>}
                </>}
            </div>
            {panel === 'results' && !latest && <p className="st-desc">Select the latest version to save changes.</p>}
            {panel === 'results' && selected && !changed && !config.sample && !selected.schedule_ready &&
              <p className="st-desc">Change the business date and test a second batch to enable scheduling.</p>}
            {panel === 'results' && result.one_off && <p className="st-desc">One-time rules expire when you change batches. Retest the saved rules before creating a version.</p>}
          </>}
          {panel === 'save' && result && <form className="ui-stack-4" onSubmit={e => { e.preventDefault(); void save() }}>
            <label className="st-label ui-block" htmlFor={id + 'name'}>Workflow name *
              <input id={id + 'name'} name="name" className="st-input ui-mt-1" required maxLength={120} value={name} onChange={e => setName(e.target.value)} />
            </label>
            <ol className="st-desc ui-stack-2 ui-break-words" style={{ listStyle: 'decimal', paddingLeft: '1.25rem', margin: 0 }}>
              {config.steps.map(step => <li key={step}>{steps[step]}</li>)}
            </ol>
            <p className="st-hint">The workflow stores source settings and rules. Each run reads the files again. Results and source rows stay in local history.</p>
            <div className="ui-flex ui-justify-end ui-gap-2">
              <button type="button" className="st-btn st-btn-secondary" onClick={() => setPanel('results')}>Back</button>
              <button type="submit" className="st-btn st-btn-primary">Save version {(selected?.version ?? 0) + 1}</button>
            </div>
          </form>}
          {panel === 'delete' && selected && <>
            <p className="st-desc">Delete every version and the local run history for {selected.name}? Scheduled runs will stop with an error. CSV files stay on disk.</p>
            <div className="ui-flex ui-justify-end ui-gap-2">
              <button type="button" className="st-btn st-btn-secondary" onClick={edit}>Cancel</button>
              <button type="button" className="st-btn st-btn-danger" onClick={() => void perform(async () => {
                await reports.deleteWorkflow(selected.workflow_id)
                setVersions(versions.filter(v => v.workflow_id !== selected.workflow_id))
                choose()
              })}>Delete all versions</button>
            </div>
          </>}
        </div>
      </fieldset>
      {busy && <p role="status" className="st-desc ui-mt-3">Working locally…</p>}
    </div>
  </DialogShell>
}

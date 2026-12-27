import { useId, useState } from 'react'
import { FolderInput } from '../../components/ui/Panel'
import { columns, sides, type ReportConfig, type Side, type Source } from '../../lib/api/reports'

export const sampleDates = ['2026-12-10', '2026-12-11']

export function initialConfig(sample: boolean, workspace = ''): ReportConfig {
  const source = (side: Side): Source => ({ path: side + '-{date}.csv', sheet: '', supplier: '', columns })
  return {
    template: 'inventory.v1', steps: ['read_reports', 'map_fields', 'compare_inventory', 'verify_csv'],
    sample, workspace_dir: workspace, shop: source('shop'), warehouse: source('warehouse'), output_dir: '.', rules: {},
  }
}

const fields = { ...columns, quantity: 'Sellable quantity', supplier: 'Supplier (optional)' }
const names = { shop: 'Shop', warehouse: 'Warehouse' }
export const resolveName = (path: string, day: string) => path.split('{date}').join(day)

function SourceFields({ side, source, workspace, day, onChange }: {
  side: Side; source: Source; workspace: string; day: string; onChange: (source: Source) => void
}) {
  const [error, setError] = useState('')
  const id = useId()
  const pick = async () => {
    try {
      const chosen = await window.electronAPI?.selectReport?.(workspace)
      if (!chosen) return
      const root = workspace.replace(/\\/g, '/').replace(/\/+$/, '') + '/'
      const path = chosen.replace(/\\/g, '/')
      if (!path.toLowerCase().startsWith(root.toLowerCase())) {
        setError('Choose a report inside the selected workspace.')
        return
      }
      setError('')
      onChange({ ...source, path: path.slice(root.length), sheet: '' })
    } catch {
      setError('Could not open the file picker. Enter the relative path instead.')
    }
  }

  return <fieldset className="ui-min-w-0 ui-stack-2" style={{ border: 0, padding: 0, margin: 0 }}>
    <legend className="st-label">{names[side]}</legend>
    <FolderInput name={side} ariaLabel={names[side] + ' report'} value={source.path} spellCheck={false}
      onChange={path => { setError(''); onChange({ ...source, path, sheet: /\.xlsx$/i.test(path) ? source.sheet : '' }) }}
      browseAriaLabel={'Choose ' + side + ' report'} onBrowse={window.electronAPI?.selectReport ? pick : undefined} />
    {error && <p role="alert" className="ui-danger-text ui-text-s">{error}</p>}
    <p className="st-hint ui-break-all">{resolveName(source.path, day)}</p>
    {/\.xlsx$/i.test(source.path) && <label className="st-label ui-block" htmlFor={id}>Worksheet *
      <input id={id} name={side + '-sheet'} required className="st-input ui-mt-1" value={source.sheet}
        onChange={e => onChange({ ...source, sheet: e.target.value })} />
    </label>}
    <details>
      <summary className="st-label ui-py-1" style={{ cursor: 'pointer' }}>Column mapping</summary>
      <div className="ui-mt-1 ui-grid-2 ui-gap-2">
        {(Object.keys(fields) as Array<keyof typeof fields>).map(field =>
          <label key={field} htmlFor={id + field} className="st-desc ui-min-w-0">{fields[field]}{field !== 'supplier' && ' *'}
            <input id={id + field} name={side + '-' + field} className="st-input ui-mt-1" required={field !== 'supplier'}
              spellCheck={false} autoCapitalize="none" value={source.columns[field]}
              onChange={e => onChange({ ...source, columns: { ...source.columns, [field]: e.target.value } })} />
          </label>)}
      </div>
      {!source.columns.supplier && <label className="st-desc ui-mt-2 ui-block" htmlFor={id + 'fixed'}>Fixed supplier (optional)
        <input id={id + 'fixed'} name={side + '-supplier-name'} className="st-input ui-mt-1" value={source.supplier}
          onChange={e => onChange({ ...source, supplier: e.target.value })} />
      </label>}
    </details>
  </fieldset>
}

export function ReportSources({ config, day, setDay, onChange }: {
  config: ReportConfig; day: string; setDay: (value: string) => void; onChange: (config: ReportConfig) => void
}) {
  const id = useId()
  if (config.sample) return <fieldset style={{ border: 0, padding: 0, margin: 0 }}>
    <legend className="st-label ui-mb-2">Business date</legend>
    <div className="ui-flex ui-wrap ui-gap-3">
      {sampleDates.map((date, index) => <label key={date} htmlFor={id + date} className="st-desc ui-flex ui-center ui-gap-2">
        <input type="radio" name="sample-day" id={id + date} checked={date === day} onChange={() => setDay(date)} />
        Day {index + 1} · {date}
      </label>)}
    </div>
    <p className="st-desc ui-mt-3">Five fictional products at WH1. Compare two days without connecting a store or model.</p>
  </fieldset>
  return <div className="ui-stack-4">
    <div className="ui-flex ui-wrap ui-gap-3 ui-end">
      <div className="ui-min-w-0" style={{ flex: '1 1 16rem' }}>
        <label className="st-label ui-mb-1 ui-block" htmlFor={id + 'workspace'}>Workspace</label>
        <FolderInput id={id + 'workspace'} name="workspace" value={config.workspace_dir} placeholder="Default workspace"
          onChange={workspace_dir => onChange({ ...config, workspace_dir })} />
      </div>
      <label htmlFor={id + 'date'} className="st-label" style={{ flex: '0 0 11rem' }}>Business date *
        <input type="date" id={id + 'date'} name="date" className="st-input ui-mt-1" required value={day}
          onChange={e => setDay(e.target.value)} />
      </label>
    </div>
    <p className="st-desc">Select two exported CSV or XLSX files. Use <code>{'{date}'}</code> in daily filenames. Map both quantities to sellable stock.</p>
    <div className="ui-grid-2 ui-gap-4">
      {sides.map(side => <SourceFields key={side} side={side} source={config[side]} workspace={config.workspace_dir}
        day={day} onChange={source => onChange({ ...config, [side]: source })} />)}
    </div>
    <label className="st-label ui-block" htmlFor={id + 'out'}>Output folder within workspace *
      <input className="st-input ui-mt-1" id={id + 'out'} name="output" required value={config.output_dir}
        onChange={e => onChange({ ...config, output_dir: e.target.value })} />
    </label>
    <p className="st-hint">Use a period for the workspace root. Each comparison writes a separate CSV. The original files stay unchanged.</p>
  </div>
}

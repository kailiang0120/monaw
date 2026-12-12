import { useId, useState, type ReactNode } from 'react'
import { CheckCircle2 } from 'lucide-react'
import { sides, type Decision, type Finding, type ReportResult, type Rule } from '../../lib/api/reports'

const labels = { risk: 'Stockout', review: 'To review', difference: 'Difference', match: 'Match' }
const colors = { risk: 'st-badge-danger', review: 'st-badge-warn', difference: 'st-badge-accent', match: '' }
const changes = { new: 'New', ongoing: 'Ongoing', recovered: 'Recovered' }
type Decide = (id: string, value: Decision | null) => void

function RuleAction({ rule, item, decide }: { rule: Rule; item: Finding; decide: Decide }) {
  const id = useId()
  const [value, setValue] = useState('')
  if (rule.value) return <div className="flex flex-wrap items-center gap-2">
    <span>{rule.kind === 'pack' ? 'Pack size ' + rule.value : rule.kind === 'alias' ? 'Matched SKUs' : 'Separate lots'}
      {' · '}{rule.remember ? 'Remembered in this configuration' : 'This run only'}</span>
    <button type="button" className="st-btn st-btn-ghost st-btn-sm" onClick={() => decide(rule.id, null)}>Undo rule</button>
  </div>
  const pack = rule.kind === 'pack'
  const factor = pack ? Number(value) : 1
  const valid = Number.isInteger(factor) && factor > 0 && factor <= 1000000
  const total = item.warehouse.reduce((n, row) => n + BigInt(row.quantity), 0n)
  const apply = (remember: boolean) => decide(rule.id, { value: factor, remember })
  return <form className="space-y-2" aria-label={rule.label} onSubmit={event => {
    event.preventDefault()
    apply((event.nativeEvent as SubmitEvent).submitter?.getAttribute('value') === 'remember')
  }}>
    {pack && <div className="flex flex-wrap items-center gap-2">
      <label htmlFor={id}>{rule.label}</label>
      <input id={id} name="factor" className="st-input max-w-24" type="number" min="1" max="1000000"
        step="1" required value={value} onChange={event => setValue(event.target.value)} />
      {valid && <output htmlFor={id}>{String(total)} × {factor} = {String(total * BigInt(factor))} {item.shop[0].unit}</output>}
    </div>}
    <div className="flex flex-wrap gap-2">
      <button type="submit" className="st-btn st-btn-secondary st-btn-sm">Apply once</button>
      <button type="submit" value="remember" className="st-btn st-btn-primary st-btn-sm">Remember rule</button>
    </div>
    <p className="st-hint">Remembered rules apply to this workflow, product, location, supplier and units after saving the version.</p>
  </form>
}

function quantity(rows: Finding['shop']) {
  if (!rows.length) return 'Missing'
  if (rows.length > 1) return rows.length + ' rows'
  return (rows[0].quantity || 'Unknown') + ' ' + rows[0].unit
}

export function ReportFindings({ result, decide, readOnly, children }: {
  result: ReportResult; decide: Decide; readOnly: boolean; children?: ReactNode
}) {
  const [filter, setFilter] = useState('')
  const [limit, setLimit] = useState(50)
  const { counts, findings } = result
  const shown = findings.filter(item => !filter || filter === item.status)
  return <section aria-label="Comparison results" className="space-y-3">
    <details className="st-hint">
      <summary className="cursor-pointer">
        <span className="st-badge st-badge-ok"><CheckCircle2 size={12} aria-hidden="true" />{result.output_undone ? 'Verified result' : 'Verified CSV'}</span>
        <span className="st-desc ml-2 tabular-nums">{result.business_date} · {findings.length - (counts.review ?? 0)} of {findings.length} keys compared</span>
        {result.duplicate && <span className="st-hint ml-2">Existing batch</span>}
      </summary>
      <p className="mt-2 break-all">{result.evidence.rows} rows · SHA-256 {result.evidence.sha256}</p>
      {result.output && !result.output_undone && <p className="mt-1 break-all">Saved to {result.output}</p>}
    </details>
    {!result.export_run && result.output_undone &&
      <p role="status" className="st-desc">CSV removed. You can still download the verified result.</p>}
    {children}
    <p role="status" className="st-label">
      {counts.new ?? 0} new stockouts · {counts.ongoing ?? 0} ongoing · {counts.recovered ?? 0} recovered
      <span className="st-hint ml-2">{result.baseline ? 'Compared with ' + result.baseline : 'First batch for these rules'}</span>
    </p>
    <div className="flex flex-wrap gap-1.5" role="group" aria-label="Filter findings">
      {(['', 'risk', 'difference', 'review', 'match'] as const).map(key =>
        <button type="button" key={key} aria-pressed={key === filter}
          className={'st-btn st-btn-sm ' + (filter === key ? 'st-btn-secondary' : 'st-btn-ghost')}
          onClick={() => { setFilter(key); setLimit(50) }}>
          {key ? labels[key] + ' ' + (counts[key] ?? 0) : 'All ' + findings.length}
        </button>)}
    </div>
    <div className="divide-y divide-st-border overflow-hidden rounded-xl border border-st-border">
      <div aria-hidden="true" className="grid grid-cols-[1.3fr_1fr_1fr_1fr] gap-2 bg-st-muted px-3 py-2 text-xs text-st-text-muted">
        <span>SKU · Location</span><span>Shop</span><span>Warehouse</span><span>Finding</span>
      </div>
      {shown.slice(0, limit).map(item => <details key={JSON.stringify([item.sku, item.location])} className="group text-xs">
        <summary className="cursor-pointer px-3 py-2.5 hover:bg-st-hover focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-st-focus">
          <span className="inline-grid w-[calc(100%-1rem)] grid-cols-[1.3fr_1fr_1fr_1fr] items-center gap-2 break-words align-middle">
            <span className="font-medium">{item.sku} <span className="st-hint">{item.location}</span></span>
            <span>{quantity(item.shop)}</span><span>{quantity(item.warehouse)}</span>
            <span><span className={'st-badge ' + colors[item.status]}>{labels[item.status]}</span>
              {item.change && <span className="st-hint ml-1">{changes[item.change]}</span>}</span>
          </span>
        </summary>
        <div className="space-y-3 bg-st-muted px-4 py-3">
          <div className="grid gap-3 sm:grid-cols-2">
            {sides.map(side => <div key={side} className="min-w-0 space-y-1 break-words">
              <p className="font-medium">{result.sources[side]}</p>
              {item[side].map(row => <p key={row.row} className="text-st-text-muted">
                Row {row.row} · {row.sku} · {row.location} · {row.quantity || 'Blank'} {row.unit} · {row.date} {row.supplier}
              </p>)}
              {!item[side].length && <p>No corresponding row</p>}
            </div>)}
          </div>
          <p className="font-medium">{item.reason}</p>
          {!readOnly && !result.config.sample && item.rules.length > 0 &&
            <p className="st-hint">Changing a rule reruns the comparison and saves a separate CSV.</p>}
          {!readOnly && item.rules.map(rule => <RuleAction key={rule.id} rule={rule} item={item} decide={decide} />)}
        </div>
      </details>)}
      {!shown.length && <p className="st-desc p-3">No findings in this category.</p>}
    </div>
    {shown.length > limit && <button type="button" className="st-btn st-btn-ghost" onClick={() => setLimit(limit + 50)}>Show more</button>}
  </section>
}

import { useId, useState, type ReactNode } from 'react'
import { Icon } from '../../components/ui/Icon'
import { sides, type Decision, type Finding, type ReportResult, type Rule } from '../../lib/api/reports'

const labels = { risk: 'Stockout', review: 'To review', difference: 'Difference', match: 'Match' }
const colors = { risk: 'st-badge-danger', review: 'st-badge-warn', difference: 'st-badge-accent', match: '' }
const changes = { new: 'New', ongoing: 'Ongoing', recovered: 'Recovered' }
type Decide = (id: string, value: Decision | null) => void

function RuleAction({ rule, item, decide }: { rule: Rule; item: Finding; decide: Decide }) {
  const id = useId()
  const [value, setValue] = useState('')
  if (rule.value) return <div className="ui-flex ui-wrap ui-center ui-gap-2">
    <span>{rule.kind === 'pack' ? 'Pack size ' + rule.value : rule.kind === 'alias' ? 'Matched SKUs' : 'Separate lots'}
      {' · '}{rule.remember ? 'Remembered in this configuration' : 'This run only'}</span>
    <button type="button" className="st-btn st-btn-ghost st-btn-sm" onClick={() => decide(rule.id, null)}>Undo rule</button>
  </div>
  const pack = rule.kind === 'pack'
  const factor = pack ? Number(value) : 1
  const valid = Number.isInteger(factor) && factor > 0 && factor <= 1000000
  const total = item.warehouse.reduce((n, row) => n + BigInt(row.quantity), 0n)
  const apply = (remember: boolean) => decide(rule.id, { value: factor, remember })
  return <form className="ui-stack-2" aria-label={rule.label} onSubmit={event => {
    event.preventDefault()
    apply((event.nativeEvent as SubmitEvent).submitter?.getAttribute('value') === 'remember')
  }}>
    {pack && <div className="ui-flex ui-wrap ui-center ui-gap-2">
      <label htmlFor={id}>{rule.label}</label>
      <input id={id} name="factor" className="st-input" style={{ maxWidth: '6rem' }} type="number" min="1" max="1000000"
        step="1" required value={value} onChange={event => setValue(event.target.value)} />
      {valid && <output htmlFor={id}>{String(total)} × {factor} = {String(total * BigInt(factor))} {item.shop[0].unit}</output>}
    </div>}
    <div className="ui-flex ui-wrap ui-gap-2">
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
  return <section aria-label="Comparison results" className="ui-stack-3">
    <details className="st-hint">
      <summary style={{ cursor: 'pointer' }}>
        <span className="st-badge st-badge-ok"><Icon name="success" size={12} />{result.output_undone ? 'Verified result' : 'Verified CSV'}</span>
        <span className="st-desc ui-tabular" style={{ marginLeft: 'var(--space-2)' }}>{result.business_date} · {findings.length - (counts.review ?? 0)} of {findings.length} keys compared</span>
        {result.duplicate && <span className="st-hint" style={{ marginLeft: 'var(--space-2)' }}>Existing batch</span>}
      </summary>
      <p className="ui-mt-2 ui-break-all">{result.evidence.rows} rows · SHA-256 {result.evidence.sha256}</p>
      {result.output && !result.output_undone && <p className="ui-mt-1 ui-break-all">Saved to {result.output}</p>}
    </details>
    {!result.export_run && result.output_undone &&
      <p role="status" className="st-desc">CSV removed. You can still download the verified result.</p>}
    {children}
    <p role="status" className="st-label">
      {counts.new ?? 0} new stockouts · {counts.ongoing ?? 0} ongoing · {counts.recovered ?? 0} recovered
      <span className="st-hint" style={{ marginLeft: 'var(--space-2)' }}>{result.baseline ? 'Compared with ' + result.baseline : 'First batch for these rules'}</span>
    </p>
    <div className="ui-flex ui-wrap ui-gap-1" role="group" aria-label="Filter findings">
      {(['', 'risk', 'difference', 'review', 'match'] as const).map(key =>
        <button type="button" key={key} aria-pressed={key === filter}
          className={'st-btn st-btn-sm ' + (filter === key ? 'st-btn-secondary' : 'st-btn-ghost')}
          onClick={() => { setFilter(key); setLimit(50) }}>
          {key ? labels[key] + ' ' + (counts[key] ?? 0) : 'All ' + findings.length}
        </button>)}
    </div>
    <div className="ui-border ui-radius ui-overflow-hidden ui-bg-raised">
      <div
        aria-hidden="true"
        className="ui-grid ui-gap-2 ui-bg-sunken ui-px-3 ui-py-2 ui-text-s ui-ink-2 ui-border-b"
        style={{ gridTemplateColumns: '1.3fr 1fr 1fr 1fr' }}
      >
        <span>SKU · Location</span><span>Shop</span><span>Warehouse</span><span>Finding</span>
      </div>
      {shown.slice(0, limit).map((item, idx) => <details key={JSON.stringify([item.sku, item.location])} className={`ui-text-s ${idx > 0 ? 'ui-border-t' : ''}`.trim()}>
        <summary className="ui-px-3 ui-py-2" style={{ cursor: 'pointer' }}>
          <span
            className="ui-grid ui-center ui-gap-2 ui-break-words"
            style={{
              display: 'inline-grid',
              width: 'calc(100% - 1rem)',
              gridTemplateColumns: '1.3fr 1fr 1fr 1fr',
              verticalAlign: 'middle',
            }}
          >
            <span className="ui-font-medium">{item.sku} <span className="st-hint">{item.location}</span></span>
            <span>{quantity(item.shop)}</span><span>{quantity(item.warehouse)}</span>
            <span><span className={'st-badge ' + colors[item.status]}>{labels[item.status]}</span>
              {item.change && <span className="st-hint" style={{ marginLeft: 'var(--space-1)' }}>{changes[item.change]}</span>}</span>
          </span>
        </summary>
        <div className="ui-stack-3 ui-bg-sunken ui-px-4 ui-py-3 ui-border-t">
          <div className="ui-grid-2 ui-gap-3">
            {sides.map(side => <div key={side} className="ui-min-w-0 ui-stack-1 ui-break-words">
              <p className="ui-font-medium">{result.sources[side]}</p>
              {item[side].map(row => <p key={row.row} className="ui-ink-2">
                Row {row.row} · {row.sku} · {row.location} · {row.quantity || 'Blank'} {row.unit} · {row.date} {row.supplier}
              </p>)}
              {!item[side].length && <p>No corresponding row</p>}
            </div>)}
          </div>
          <p className="ui-font-medium">{item.reason}</p>
          {!readOnly && !result.config.sample && item.rules.length > 0 &&
            <p className="st-hint">Changing a rule reruns the comparison and saves a separate CSV.</p>}
          {!readOnly && item.rules.map(rule => <RuleAction key={rule.id} rule={rule} item={item} decide={decide} />)}
        </div>
      </details>)}
      {!shown.length && <p className="st-desc ui-p-3">No findings in this category.</p>}
    </div>
    {shown.length > limit && <button type="button" className="st-btn st-btn-ghost" onClick={() => setLimit(limit + 50)}>Show more</button>}
  </section>
}

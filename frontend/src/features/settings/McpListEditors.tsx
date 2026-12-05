import { useEffect, useRef, useState } from 'react'
import { Plus, Trash2 } from 'lucide-react'
import { Dropdown, type DropdownOption } from '../../components/Dropdown'

export function EditableList({
  title,
  emptyText,
  addLabel,
  values,
  placeholder,
  onAdd,
  onChange,
  onRemove,
}: {
  title: string
  emptyText: string
  addLabel: string
  values: string[]
  placeholder: (index: number) => string
  onAdd: () => void
  onChange: (index: number, value: string) => void
  onRemove: (index: number) => void
}) {
  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between gap-3">
        <p className="st-label">{title}</p>
        <button type="button" onClick={onAdd} className="st-btn st-btn-ghost">
          <Plus size={12} aria-hidden="true" />
          {addLabel}
        </button>
      </div>
      {values.length === 0 ? (
        <p className="st-hint">{emptyText}</p>
      ) : (
        values.map((value, itemIndex) => (
          <div key={`${title}-${itemIndex}`} className="flex gap-2">
            <input
              value={value}
              aria-label={`${title} ${itemIndex + 1}`}
              onChange={(e) => onChange(itemIndex, e.target.value)}
              placeholder={placeholder(itemIndex)}
              className="st-input min-w-0 flex-1 font-mono text-xs"
            />
            <button
              type="button"
              onClick={() => onRemove(itemIndex)}
              className="st-btn st-btn-ghost st-btn-icon shrink-0"
              aria-label={`Remove ${title} item ${itemIndex + 1}`}
            >
              <Trash2 size={13} aria-hidden="true" />
            </button>
          </div>
        ))
      )}
    </div>
  )
}

type KeyValueRow = { id: number; key: string; value: string }

function entriesEqual(a: Record<string, string>, b: Record<string, string>): boolean {
  const keysA = Object.keys(a)
  const keysB = Object.keys(b)
  return keysA.length === keysB.length && keysA.every((key, index) => key === keysB[index] && a[key] === b[key])
}

function rowsToRecord(rows: KeyValueRow[]): Record<string, string> {
  const next: Record<string, string> = {}
  for (const row of rows) {
    if (!Object.prototype.hasOwnProperty.call(next, row.key)) {
      next[row.key] = row.value
    }
  }
  return next
}

export function KeyValueEditor({
  title,
  addLabel,
  emptyText,
  entries,
  keyPlaceholder,
  valuePlaceholder,
  defaultValue = '',
  valueOptions,
  onCommit,
}: {
  title: string
  addLabel: string
  emptyText: string
  entries: Record<string, string>
  keyPlaceholder: string
  valuePlaceholder: string
  defaultValue?: string
  valueOptions?: DropdownOption<string>[]
  onCommit: (next: Record<string, string>) => void
}) {
  const nextRowId = useRef(0)
  const [rows, setRows] = useState<KeyValueRow[]>(() =>
    Object.entries(entries).map(([key, value]) => ({ id: ++nextRowId.current, key, value })),
  )

  useEffect(() => {
    setRows((current) => {
      if (entriesEqual(rowsToRecord(current), entries)) return current
      return Object.entries(entries).map(([key, value]) => ({ id: ++nextRowId.current, key, value }))
    })
  }, [entries])

  const keyCounts = rows.reduce<Record<string, number>>((counts, row) => {
    counts[row.key] = (counts[row.key] ?? 0) + 1
    return counts
  }, {})
  const duplicateKeys = Object.entries(keyCounts)
    .filter(([key, count]) => key !== '' && count > 1)
    .map(([key]) => key)

  const commitRows = (nextRows: KeyValueRow[]) => {
    setRows(nextRows)
    onCommit(rowsToRecord(nextRows))
  }

  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between gap-3">
        <p className="st-label">{title}</p>
        <button
          type="button"
          onClick={() => setRows((current) => [...current, { id: ++nextRowId.current, key: '', value: defaultValue }])}
          className="st-btn st-btn-ghost"
        >
          <Plus size={12} aria-hidden="true" />
          {addLabel}
        </button>
      </div>
      {duplicateKeys.length > 0 && (
        <p role="alert" className="st-desc" style={{ color: 'var(--st-danger)' }}>
          Duplicate names are ignored until renamed: {duplicateKeys.join(', ')}
        </p>
      )}
      {rows.length === 0 ? (
        <p className="st-hint">{emptyText}</p>
      ) : (
        rows.map((row, entryIndex) => {
          const isDuplicate = row.key !== '' && (keyCounts[row.key] ?? 0) > 1
          return (
            <div key={row.id} className="grid grid-cols-[1fr_1fr_auto] gap-2">
              <input
                value={row.key}
                aria-label={`${title} name ${entryIndex + 1}`}
                aria-invalid={isDuplicate || undefined}
                onChange={(e) => {
                  const key = e.target.value
                  commitRows(rows.map((item) => (item.id === row.id ? { ...item, key } : item)))
                }}
                placeholder={keyPlaceholder}
                className="st-input min-w-0 font-mono text-xs"
              />
              {valueOptions ? (
                <Dropdown
                  ariaLabel={`${title} value ${entryIndex + 1}`}
                  value={row.value}
                  options={valueOptions}
                  onChange={(value) => commitRows(rows.map((item) => (item.id === row.id ? { ...item, value } : item)))}
                  size="sm"
                />
              ) : (
                <input
                  value={row.value}
                  aria-label={`${title} value ${entryIndex + 1}`}
                  onChange={(e) => {
                    const value = e.target.value
                    commitRows(rows.map((item) => (item.id === row.id ? { ...item, value } : item)))
                  }}
                  placeholder={valuePlaceholder}
                  className="st-input min-w-0 font-mono text-xs"
                />
              )}
              <button
                type="button"
                onClick={() => commitRows(rows.filter((item) => item.id !== row.id))}
                className="st-btn st-btn-ghost st-btn-icon"
                aria-label={`Remove ${title} item ${entryIndex + 1}`}
              >
                <Trash2 size={13} aria-hidden="true" />
              </button>
            </div>
          )
        })
      )}
    </div>
  )
}

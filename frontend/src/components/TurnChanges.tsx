import { useState } from 'react'
import { Icon } from './ui/Icon'
import type { ToolCall } from '../hooks/useChat'
import { collectTurnChanges, type TurnChange, type TurnChangeAction } from '../lib/turnChanges'

const COLLAPSED_LIMIT = 6

const ACTION_LABEL: Record<TurnChangeAction, string> = {
  created: 'Created',
  edited: 'Edited',
  appended: 'Appended',
  folder: 'New folder',
  copied: 'Copied',
  moved: 'Moved',
  deleted: 'Deleted',
}

function ActionIcon({ action }: { action: TurnChangeAction }) {
  if (action === 'deleted') return <Icon name="delete" size={12} className="ui-shrink-0 ui-danger-text" />
  if (action === 'folder') return <Icon name="folder-add" size={12} className="ui-shrink-0 ui-accent-text" />
  if (action === 'created' || action === 'copied') return <Icon name="file-add" size={12} className="ui-shrink-0 ui-ok-text" />
  return <Icon name="edit" size={12} className="ui-shrink-0 ui-warn-text" />
}

function splitPath(path: string): { name: string; dir: string } {
  const normalized = path.replace(/[\\/]+$/, '')
  const index = Math.max(normalized.lastIndexOf('/'), normalized.lastIndexOf('\\'))
  return index < 0
    ? { name: normalized, dir: '' }
    : { name: normalized.slice(index + 1), dir: normalized.slice(0, index) }
}

function ChangeRow({ change, first }: { change: TurnChange; first: boolean }) {
  const { name, dir } = splitPath(change.path)
  return (
    <li
      className={`ui-flex ui-min-w-0 ui-center ui-gap-2 ui-px-3 ui-py-1 ${first ? '' : 'ui-border-t'}`.trim()}
      title={change.from ? `${change.from} → ${change.path}` : change.path}
    >
      <ActionIcon action={change.action} />
      <span
        className={`ui-min-w-0 ui-break-all ui-mono ui-text-s ${change.action === 'deleted' ? 'ui-ink-2' : 'ui-ink'}`}
        style={change.action === 'deleted' ? { textDecoration: 'line-through' } : undefined}
      >
        {name}
      </span>
      {dir && <span className="ui-min-w-0 ui-truncate ui-mono ui-text-s ui-ink-2">{dir}</span>}
      <span className="ui-ml-auto ui-shrink-0 ui-text-s ui-ink-2">{ACTION_LABEL[change.action]}</span>
    </li>
  )
}

/** The files one reply wrote, at the end of that reply. */
export function TurnChanges({ toolCalls }: { toolCalls?: ToolCall[] }) {
  const [open, setOpen] = useState(false)
  const [showAll, setShowAll] = useState(false)
  const { files, commands } = collectTurnChanges(toolCalls)
  if (files.length === 0) return null
  const visible = showAll ? files : files.slice(0, COLLAPSED_LIMIT)
  const hidden = files.length - visible.length
  const title = `${files.length} ${files.length === 1 ? 'file' : 'files'} changed`

  return (
    <section aria-label="Changes in this reply">
      <details
        className="st-disclosure"
        onToggle={(event) => {
          const isOpen = event.currentTarget.open
          setOpen(isOpen)
          if (!isOpen) setShowAll(false)
        }}
      >
        <summary
          className="st-disclosure-summary ui-radius ui-ink-2"
          style={{ justifyContent: 'flex-start', paddingInline: 0 }}
        >
          <Icon name="file" size={14} className="ui-shrink-0" />
          <span className="ui-shrink-0 ui-font-medium">{title}</span>
          {!open && (
            <span className="ui-truncate ui-mono ui-text-s ui-ink-2">
              {splitPath(files[0].path).name}{files.length > 1 && ' …'}
            </span>
          )}
          <Icon name="chevron-down" size={13} className="st-disclosure-chevron ui-ml-auto ui-shrink-0" />
        </summary>
        <ul className="ui-mt-1 ui-border ui-radius ui-bg-raised ui-overflow-hidden" style={{ listStyle: 'none', padding: 0, margin: 'var(--space-1) 0 0' }}>
          {visible.map((change, index) => <ChangeRow key={change.path} change={change} first={index === 0} />)}
        </ul>
        {hidden > 0 && (
          <button
            type="button"
            onClick={() => setShowAll(true)}
            className="ghost-button ui-w-full ui-justify-start ui-mt-1"
          >
            <Icon name="chevron-down" size={12} /> Show {hidden} more
          </button>
        )}
        {commands > 0 && (
          <p className="ui-flex ui-center ui-gap-2 ui-px-3 ui-py-1 ui-text-s ui-ink-2">
            <Icon name="terminal" size={12} /> Files changed by shell commands are not listed.
          </p>
        )}
      </details>
    </section>
  )
}

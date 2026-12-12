import { useState } from 'react'
import { ChevronDown, FilePen, FilePlus2, Files, FileX2, FolderPlus, Terminal } from 'lucide-react'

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
  if (action === 'deleted') return <FileX2 size={12} className="shrink-0 text-st-danger" aria-hidden />
  if (action === 'folder') return <FolderPlus size={12} className="shrink-0 text-accent-light" aria-hidden />
  if (action === 'created' || action === 'copied') return <FilePlus2 size={12} className="shrink-0 text-st-ok" aria-hidden />
  return <FilePen size={12} className="shrink-0 text-st-warn" aria-hidden />
}

function splitPath(path: string): { name: string; dir: string } {
  const normalized = path.replace(/[\\/]+$/, '')
  const index = Math.max(normalized.lastIndexOf('/'), normalized.lastIndexOf('\\'))
  return index < 0
    ? { name: normalized, dir: '' }
    : { name: normalized.slice(index + 1), dir: normalized.slice(0, index) }
}

function ChangeRow({ change }: { change: TurnChange }) {
  const { name, dir } = splitPath(change.path)
  return (
    <li className="flex min-w-0 items-center gap-2 px-3 py-1.5" title={change.from ? `${change.from} → ${change.path}` : change.path}>
      <ActionIcon action={change.action} />
      <span className={`min-w-0 break-all font-mono text-xs ${change.action === 'deleted' ? 'text-st-text-muted line-through' : 'text-st-text'}`}>{name}</span>
      {dir && <span className="min-w-0 truncate font-mono text-[11px] text-st-text-faint">{dir}</span>}
      <span className="ml-auto shrink-0 text-[10px] uppercase tracking-wide text-st-text-faint">{ACTION_LABEL[change.action]}</span>
    </li>
  )
}

/** The files one reply wrote, at the end of that reply. */
export function TurnChanges({ toolCalls }: { toolCalls?: ToolCall[] }) {
  const [showAll, setShowAll] = useState(false)
  const { files, commands } = collectTurnChanges(toolCalls)
  if (files.length === 0) return null
  const visible = showAll ? files : files.slice(0, COLLAPSED_LIMIT)
  const hidden = files.length - visible.length
  const title = `${files.length} ${files.length === 1 ? 'file' : 'files'} changed`

  return (
    <section aria-label="Changes in this reply">
      <details className="group" onToggle={(event) => { if (!event.currentTarget.open) setShowAll(false) }}>
        <summary className="flex max-w-[482px] cursor-pointer list-none items-center gap-2 rounded-md py-1.5 pr-2 text-xs text-st-text-muted hover:text-st-text focus-visible:outline focus-visible:outline-2 focus-visible:outline-st-focus [&::-webkit-details-marker]:hidden">
          <Files size={14} className="shrink-0" aria-hidden />
          <span className="shrink-0 font-medium">{title}</span>
          <span className="truncate font-mono text-[11px] text-st-text-faint group-open:hidden">
            {splitPath(files[0].path).name}{files.length > 1 && ' …'}
          </span>
          <ChevronDown size={13} className="ml-auto shrink-0 group-open:rotate-180" aria-hidden />
        </summary>
        <ul className="mt-1 divide-y divide-st-border rounded-lg border border-st-border">
          {visible.map((change) => <ChangeRow key={change.path} change={change} />)}
        </ul>
        {hidden > 0 && (
          <button
            type="button"
            onClick={() => setShowAll(true)}
            className="flex w-full items-center gap-1 px-3 py-1.5 text-xs text-st-text-muted hover:text-st-text focus:outline-none focus-visible:ring-2 focus-visible:ring-st-focus"
          >
            <ChevronDown size={12} aria-hidden /> Show {hidden} more
          </button>
        )}
        {commands > 0 && (
          <p className="flex items-center gap-1.5 px-3 py-1.5 text-xs text-st-text-muted">
            <Terminal size={12} aria-hidden /> Files changed by shell commands are not listed.
          </p>
        )}
      </details>
    </section>
  )
}

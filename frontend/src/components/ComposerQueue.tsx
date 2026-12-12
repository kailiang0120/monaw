import { useEffect, useState } from 'react'
import { FileText, Pencil, X } from 'lucide-react'
import type { QueuedMessage } from '../hooks/useChat'

export function ComposerAttachment({ file, onRemove, disabled }: { file: File; onRemove: () => void; disabled: boolean }) {
  const isImage = file.type.startsWith('image/') || (!file.type && /\.(apng|avif|bmp|gif|jpe?g|png|svg|webp)$/i.test(file.name))
  const [previewUrl, setPreviewUrl] = useState('')
  const [previewFailed, setPreviewFailed] = useState(false)

  useEffect(() => {
    if (!isImage) return
    const url = URL.createObjectURL(file)
    setPreviewUrl(url)
    setPreviewFailed(false)
    return () => URL.revokeObjectURL(url)
  }, [file, isImage])

  return (
    <div
      className={isImage
        ? 'relative h-24 w-28 shrink-0 overflow-hidden rounded-xl border border-st-border bg-st-sunken'
        : 'inline-flex max-w-[220px] items-center gap-1.5 rounded-lg border border-st-border bg-st-sunken py-1 pl-2 pr-1 text-[11px] text-st-text-muted'}
    >
      {isImage ? (
        previewFailed ? (
          <span className="flex h-full items-center justify-center px-2 text-center text-[11px] text-st-text-faint">Preview unavailable</span>
        ) : previewUrl ? (
          <img src={previewUrl} alt={`Preview of ${file.name}`} className="h-full w-full object-contain" onError={() => setPreviewFailed(true)} />
        ) : null
      ) : (
        <>
          <FileText size={12} className="shrink-0 text-st-text-faint" />
          <span className="truncate" title={file.name}>{file.name}</span>
        </>
      )}
      <button
        type="button"
        onClick={onRemove}
        className={isImage
          ? 'absolute right-1 top-1 flex h-6 w-6 items-center justify-center rounded-full border border-st-border-strong bg-st-surface text-st-text shadow-sm transition-colors hover:bg-st-hover focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-accent disabled:opacity-50'
          : 'flex h-6 w-6 shrink-0 items-center justify-center rounded text-st-text-faint hover:bg-st-hover hover:text-st-text disabled:opacity-50'}
        aria-label={`Remove ${file.name}`}
        disabled={disabled}
      >
        <X size={14} />
      </button>
    </div>
  )
}

/** Messages waiting to run as the next turns, above the composer. */
export function QueuedMessages({ items, paused, isStreaming, onEdit, onRemove, onSendNow }: {
  items: QueuedMessage[]
  paused: boolean
  isStreaming: boolean
  onEdit: (item: QueuedMessage) => void
  onRemove: (id: string) => void
  onSendNow: (id: string) => void
}) {
  const held = paused && !isStreaming
  return (
    <div className="rounded-t-[13px] border-b border-st-border bg-st-muted/50 px-3.5 py-2" role="group" aria-label="Queued messages">
      <p className="px-1 pb-1 text-[10px] uppercase tracking-wide text-st-text-faint">
        {held ? 'Queued · held after Stop' : 'Queued · sends when this reply ends'}
      </p>
      <ul className="space-y-0.5">
        {items.map((item, index) => (
          <li key={item.id} className="flex items-center gap-2 rounded-lg px-1 py-1 text-xs text-st-text hover:bg-st-hover">
            <span className="w-4 shrink-0 text-right text-[10px] tabular-nums text-st-text-faint">{index + 1}</span>
            <span className="min-w-0 flex-1 truncate" title={item.text}>{item.text}</span>
            {item.attachments.length > 0 && (
              <span className="shrink-0 text-[10px] text-st-text-faint">{item.attachments.length} file{item.attachments.length > 1 ? 's' : ''}</span>
            )}
            {held && index === 0 && (
              <button type="button" onClick={() => onSendNow(item.id)} className="shrink-0 rounded-md px-1.5 py-0.5 text-[11px] text-accent-light hover:bg-accent-soft">
                Send now
              </button>
            )}
            {item.attachments.length === 0 && (
              <button type="button" onClick={() => onEdit(item)} aria-label={`Edit queued message ${index + 1}`} title="Edit"
                className="flex h-6 w-6 shrink-0 items-center justify-center rounded text-st-text-faint hover:bg-st-hover hover:text-st-text">
                <Pencil size={12} />
              </button>
            )}
            <button type="button" onClick={() => onRemove(item.id)} aria-label={`Remove queued message ${index + 1}`} title="Remove"
              className="flex h-6 w-6 shrink-0 items-center justify-center rounded text-st-text-faint hover:bg-st-hover hover:text-st-text">
              <X size={12} />
            </button>
          </li>
        ))}
      </ul>
    </div>
  )
}

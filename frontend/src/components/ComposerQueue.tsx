import { useEffect, useState } from 'react'
import { Icon } from './ui/Icon'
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
        ? 'ui-relative ui-shrink-0 ui-overflow-hidden ui-radius ui-border ui-bg-sunken'
        : 'composer-attachment-chip'}
      style={isImage ? { height: '6rem', width: '7rem' } : { paddingRight: 'var(--space-1)' }}
    >
      {isImage ? (
        previewFailed ? (
          <span className="ui-flex ui-h-full ui-center ui-justify-center ui-px-2 ui-text-center ui-text-s ui-ink-2">
            Preview unavailable
          </span>
        ) : previewUrl ? (
          <img
            src={previewUrl}
            alt={`Preview of ${file.name}`}
            className="ui-h-full ui-w-full"
            style={{ objectFit: 'contain' }}
            onError={() => setPreviewFailed(true)}
          />
        ) : null
      ) : (
        <>
          <Icon name="file" size={12} className="ui-shrink-0 ui-ink-2" />
          <span className="ui-truncate" title={file.name}>{file.name}</span>
        </>
      )}
      <button
        type="button"
        onClick={onRemove}
        className={isImage ? 'icon-btn ui-absolute' : 'icon-btn ui-shrink-0'}
        style={isImage
          ? { top: 4, right: 4, width: 24, height: 24, background: 'var(--raised)' }
          : { width: 22, height: 22, border: 0 }}
        aria-label={`Remove ${file.name}`}
        disabled={disabled}
      >
        <Icon name="close" size={12} />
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
    <div className="composer-queue" role="group" aria-label="Queued messages">
      <p className="ui-px-1 ui-text-s ui-ink-2">
        {held ? 'Queued · held after Stop' : 'Queued · sends when this reply ends'}
      </p>
      <ul className="ui-stack-1" style={{ listStyle: 'none', margin: 0, padding: 0 }}>
        {items.map((item, index) => (
          <li key={item.id} className="ui-flex ui-center ui-gap-2 ui-radius ui-px-1 ui-py-1 ui-text-s ui-ink">
            <span className="ui-shrink-0 ui-text-right ui-tabular ui-ink-2" style={{ width: '1rem' }}>{index + 1}</span>
            <span className="ui-min-w-0 ui-flex-1 ui-truncate" title={item.text}>{item.text}</span>
            {item.attachments.length > 0 && (
              <span className="ui-shrink-0 ui-ink-2">{item.attachments.length} file{item.attachments.length > 1 ? 's' : ''}</span>
            )}
            {held && index === 0 && (
              <button
                type="button"
                onClick={() => onSendNow(item.id)}
                className="st-btn st-btn-ghost ui-shrink-0"
                style={{ height: 24, paddingInline: 'var(--space-2)', fontSize: '12px' }}
              >
                Send now
              </button>
            )}
            {item.attachments.length === 0 && (
              <button
                type="button"
                onClick={() => onEdit(item)}
                aria-label={`Edit queued message ${index + 1}`}
                title="Edit"
                className="icon-btn ui-shrink-0"
                style={{ width: 24, height: 24 }}
              >
                <Icon name="edit" size={12} />
              </button>
            )}
            <button
              type="button"
              onClick={() => onRemove(item.id)}
              aria-label={`Remove queued message ${index + 1}`}
              title="Remove"
              className="icon-btn ui-shrink-0"
              style={{ width: 24, height: 24 }}
            >
              <Icon name="close" size={12} />
            </button>
          </li>
        ))}
      </ul>
    </div>
  )
}

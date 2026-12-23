import { useRef } from 'react'
import { Icon, Spinner } from './ui/Icon'
import { DialogShell } from './ui/DialogShell'
import { useAttachmentObjectUrl } from '../hooks/useAttachmentObjectUrl'
import { downloadAttachment } from '../lib/api/files'
import type { UploadedAttachment } from '../lib/api/types'

/** In-app lightbox for image attachments, so chat never opens a second window. */
export function ImagePreviewDialog({
  attachment,
  onClose,
}: {
  attachment: UploadedAttachment
  onClose: () => void
}) {
  const { url: src, failed, markFailed } = useAttachmentObjectUrl(attachment)
  const closeRef = useRef<HTMLButtonElement>(null)

  // Portal out of the message list: animated (transformed) ancestors would
  // otherwise trap the fixed overlay inside the bubble.
  return (
    <DialogShell
      ariaLabel={`Image preview: ${attachment.name}`}
      onClose={onClose}
      initialFocusRef={closeRef}
      overlayClassName="ui-p-5"
      className="dialog-surface dialog-surface--fullscreen"
    >
      <header className="dialog-header">
        <h2 className="dialog-title ui-min-w-0 ui-truncate" title={attachment.name}>{attachment.name}</h2>
        <div className="ui-flex ui-shrink-0 ui-center ui-gap-1">
          <button
            type="button"
            onClick={() => void downloadAttachment(attachment)}
            className="st-btn st-btn-ghost st-btn-icon"
            aria-label="Download image"
            title="Download image"
          >
            <Icon name="download" size={15} />
          </button>
          <button
            ref={closeRef}
            type="button"
            onClick={onClose}
            className="st-btn st-btn-ghost st-btn-icon"
            aria-label="Close preview"
          >
            <Icon name="close" size={15} />
          </button>
        </div>
      </header>
      <div className="image-preview-frame ui-p-2" style={{ minWidth: '17.5rem' }}>
        {!failed && src ? (
          <img
            src={src}
            alt={attachment.name}
            style={{ maxHeight: 'calc(100vh - 10rem)', maxWidth: 'calc(100vw - 5rem)', objectFit: 'contain' }}
            onError={markFailed}
          />
        ) : failed ? (
          <span className="ui-col ui-center ui-gap-2 ui-text-s ui-ink-2">
            <Icon name="image" size={24} className="ui-ink-2" />
            Preview unavailable
          </span>
        ) : (
          <Spinner size={20} label="Loading image" />
        )}
      </div>
    </DialogShell>
  )
}

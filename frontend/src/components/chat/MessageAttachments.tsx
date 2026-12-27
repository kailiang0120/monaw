import { useState } from 'react'
import { Icon, Spinner } from '../ui/Icon'
import { useAttachmentObjectUrl } from '../../hooks/useAttachmentObjectUrl'
import { downloadAttachment } from '../../lib/api/files'
import type { UploadedAttachment } from '../../lib/api/types'

const MIN_IMAGE_PREVIEW_DIMENSION_PX = 16

function hasTinyImageDimensions(attachment: UploadedAttachment): boolean {
  const width = attachment.width ?? 0
  const height = attachment.height ?? 0
  if (!width || !height) return false
  return width < MIN_IMAGE_PREVIEW_DIMENSION_PX || height < MIN_IMAGE_PREVIEW_DIMENSION_PX
}

export function AttachmentStrip({
  attachments,
  compact = false,
  onPreview,
  onOpen,
}: {
  attachments?: UploadedAttachment[]
  compact?: boolean
  onPreview: (attachment: UploadedAttachment) => void
  /** Files of a reply open in their own app. Without this, they download. */
  onOpen?: (attachment: UploadedAttachment) => void
}) {
  if (!attachments?.length) return null
  const images = attachments.filter(
    (attachment) => attachment.mime_type.startsWith('image/') && !hasTinyImageDimensions(attachment),
  )
  const files = attachments.filter((attachment) => !attachment.mime_type.startsWith('image/'))

  return (
    <div className={compact ? 'ui-mt-2 ui-stack-2' : 'ui-stack-2'}>
      {images.length > 0 && (
        <div
          className="image-strip-scroll ui-flex ui-gap-2 ui-overflow-x-auto"
          style={{ paddingBottom: 'var(--space-1)' }}
        >
          {images.map((attachment) => (
            <ImageAttachmentCard
              key={attachment.id}
              attachment={attachment}
              compact={compact}
              onPreview={onPreview}
            />
          ))}
        </div>
      )}
      {files.length > 0 && (
        <div className="ui-flex ui-wrap ui-gap-1">
          {files.map((attachment) => onOpen ? (
            <button
              type="button"
              key={attachment.id}
              onClick={() => onOpen(attachment)}
              className="reply-file"
              title={`Open ${attachment.name}`}
              aria-label={`Open ${attachment.name}`}
            >
              <Icon name="file" size={16} className="ui-shrink-0 ui-ink-2" />
              <span className="ui-min-w-0 ui-truncate">{attachment.name}</span>
              <span className="reply-file-action">Open <Icon name="external" size={13} /></span>
            </button>
          ) : (
            <button
              type="button"
              key={attachment.id}
              onClick={() => void downloadAttachment(attachment)}
              className={compact ? 'user-bubble-chip' : 'composer-attachment-chip'}
              style={{ maxWidth: '15rem' }}
              title={attachment.path}
            >
              <Icon name="file" size={12} className="ui-shrink-0" />
              <span className="ui-truncate">{attachment.name}</span>
              {!compact && <Icon name="download" size={11} className="ui-shrink-0 ui-ink-2" />}
            </button>
          ))}
        </div>
      )}
    </div>
  )
}

function ImageAttachmentCard({
  attachment,
  compact,
  onPreview,
}: {
  attachment: UploadedAttachment
  compact: boolean
  onPreview: (attachment: UploadedAttachment) => void
}) {
  const [tooSmall, setTooSmall] = useState(false)
  const { url: previewHref, failed: previewFailed, markFailed } = useAttachmentObjectUrl(attachment, true)

  if (tooSmall) return null

  return (
    <button
      type="button"
      onClick={() => onPreview(attachment)}
      className={compact
        ? 'user-bubble-media ui-block ui-shrink-0 ui-overflow-hidden'
        : 'ui-block ui-shrink-0 ui-overflow-hidden ui-border ui-radius ui-bg-sunken'}
      style={{ width: compact ? '9rem' : '11rem', padding: 0 }}
      title="Open image preview"
      aria-label={`Open image ${attachment.name}`}
    >
      <span
        className={compact
          ? 'user-bubble-media-frame ui-relative ui-flex ui-w-full ui-center ui-justify-center ui-overflow-hidden'
          : 'ui-relative ui-flex ui-w-full ui-center ui-justify-center ui-overflow-hidden ui-bg-sunken'}
        style={{ height: compact ? '6rem' : '8rem' }}
      >
        {!previewFailed && previewHref ? (
          <img
            src={previewHref}
            alt={attachment.name}
            className="ui-h-full ui-w-full ui-p-1"
            style={{ objectFit: 'contain' }}
            loading="lazy"
            onLoad={(event) => {
              const image = event.currentTarget
              if (
                image.naturalWidth > 0
                && image.naturalHeight > 0
                && (image.naturalWidth < MIN_IMAGE_PREVIEW_DIMENSION_PX
                  || image.naturalHeight < MIN_IMAGE_PREVIEW_DIMENSION_PX)
              ) {
                setTooSmall(true)
              }
            }}
            onError={markFailed}
          />
        ) : previewFailed ? (
          <span className="ui-col ui-h-full ui-w-full ui-center ui-justify-center ui-gap-2 ui-px-4 ui-text-center">
            <Icon
              name="image"
              size={24}
              className={compact ? undefined : 'ui-ink-2'}
              style={compact ? { opacity: 0.8 } : undefined}
            />
            <span className={compact ? 'ui-text-s' : 'ui-text-s ui-ink-2'}>
              Preview unavailable
            </span>
          </span>
        ) : (
          <Spinner size={20} label="Loading preview" />
        )}
      </span>
    </button>
  )
}

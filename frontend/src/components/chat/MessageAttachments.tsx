import { useState } from 'react'
import { Download, FileText, Image, Loader2 } from 'lucide-react'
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
}: {
  attachments?: UploadedAttachment[]
  compact?: boolean
  onPreview: (attachment: UploadedAttachment) => void
}) {
  if (!attachments?.length) return null
  const images = attachments.filter(
    (attachment) => attachment.mime_type.startsWith('image/') && !hasTinyImageDimensions(attachment),
  )
  const files = attachments.filter((attachment) => !attachment.mime_type.startsWith('image/'))

  return (
    <div className={compact ? 'mt-2 space-y-2' : 'space-y-2'}>
      {images.length > 0 && (
        <div className="image-strip-scroll flex gap-2 overflow-x-auto pb-1">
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
        <div className="flex flex-wrap gap-1.5">
          {files.map((attachment) => (
            <button
              type="button"
              key={attachment.id}
              onClick={() => void downloadAttachment(attachment)}
              className={`inline-flex max-w-[240px] items-center gap-1.5 rounded-lg px-2 py-1 text-[11px] transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--st-focus)] ${
                compact
                  ? 'user-bubble-chip'
                  : 'border border-st-border bg-st-sunken text-st-text-muted hover:border-st-border-strong hover:text-st-text'
              }`}
              title={attachment.path}
            >
              <FileText size={12} className="shrink-0" />
              <span className="truncate">{attachment.name}</span>
              {!compact && <Download size={11} className="shrink-0 text-st-text-faint" />}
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
      className={`group block shrink-0 overflow-hidden rounded-xl border transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--st-focus)] ${
        compact
          ? 'user-bubble-media w-36'
          : 'w-44 border-st-border bg-st-sunken hover:border-st-border-strong hover:bg-st-hover'
      }`}
      title="Open image preview"
      aria-label={`Open image ${attachment.name}`}
    >
      <span
        className={`relative flex w-full items-center justify-center overflow-hidden ${
          compact ? 'user-bubble-media-frame h-24' : 'h-32 bg-st-sunken'
        }`}
      >
        {!previewFailed && previewHref ? (
          <img
            src={previewHref}
            alt={attachment.name}
            className="h-full w-full object-contain p-1"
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
          <span className="flex h-full w-full flex-col items-center justify-center gap-2 px-4 text-center">
            <Image size={24} className={compact ? 'opacity-80' : 'text-st-text-faint'} aria-hidden />
            <span className={compact ? 'text-[11px]' : 'text-[11px] text-st-text-muted'}>
              Preview unavailable
            </span>
          </span>
        ) : (
          <Loader2 size={20} className="animate-spin text-st-text-faint" aria-label="Loading preview" />
        )}
      </span>
    </button>
  )
}

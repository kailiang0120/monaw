import { apiFetch, BASE } from './client'
import type { UploadedAttachment } from './types'

function fileUrl(attachment: Pick<UploadedAttachment, 'id' | 'conversation_id'>, preview = false): string {
  const suffix = preview ? '/preview' : ''
  const query = attachment.conversation_id
    ? `?conversation_id=${encodeURIComponent(attachment.conversation_id)}`
    : ''
  return `${BASE}/api/files/${encodeURIComponent(attachment.id)}${suffix}${query}`
}

export async function fetchAttachmentObjectUrl(
  attachment: Pick<UploadedAttachment, 'id' | 'conversation_id'>,
  preview = false,
): Promise<string> {
  const response = await apiFetch(fileUrl(attachment, preview))
  if (!response.ok) throw new Error('Failed to fetch attachment')
  return URL.createObjectURL(await response.blob())
}

/** Open the file itself in its default app. Outside the desktop app, download a copy instead. */
export async function openAttachment(
  attachment: Pick<UploadedAttachment, 'id' | 'name' | 'conversation_id'>,
): Promise<void> {
  const open = window.electronAPI?.openAttachment
  if (!open) return downloadAttachment(attachment)
  const problem = await open(attachment.id, attachment.conversation_id)
  if (problem) throw new Error(problem)
}

export async function downloadAttachment(
  attachment: Pick<UploadedAttachment, 'id' | 'name' | 'conversation_id'>,
): Promise<void> {
  const objectUrl = await fetchAttachmentObjectUrl(attachment)
  try {
    const anchor = document.createElement('a')
    anchor.href = objectUrl
    anchor.download = attachment.name
    anchor.rel = 'noreferrer'
    anchor.click()
  } finally {
    window.setTimeout(() => URL.revokeObjectURL(objectUrl), 1_000)
  }
}

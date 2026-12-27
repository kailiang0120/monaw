import { apiFetch, BASE, JSON_HEADERS, throwApiError } from './client'
import type { UploadedAttachment } from './types'

function fileToBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => {
      const value = String(reader.result ?? '')
      resolve(value.includes(',') ? value.split(',', 2)[1] : value)
    }
    reader.onerror = () => reject(reader.error ?? new Error('Unable to read file'))
    reader.readAsDataURL(file)
  })
}

export async function uploadAttachment(
  file: File,
  conversationId: string | null,
  options: Pick<UploadedAttachment, 'kind' | 'shared_with' | 'allow_tools'> = {},
): Promise<UploadedAttachment> {
  const dataBase64 = await fileToBase64(file)
  const res = await apiFetch(`${BASE}/api/uploads`, {
    method: 'POST',
    headers: JSON_HEADERS,
    body: JSON.stringify({
      filename: file.name,
      mime_type: file.type,
      size: file.size,
      conversation_id: conversationId,
      data_base64: dataBase64,
      ...options,
    }),
  })

  if (!res.ok) return throwApiError(res, 'Upload failed')
  return res.json()
}

/** Remove a file whose message was not sent. One a message already uses stays. */
export async function discardUpload(id: string): Promise<void> {
  await apiFetch(`${BASE}/api/uploads/${encodeURIComponent(id)}`, { method: 'DELETE' })
}

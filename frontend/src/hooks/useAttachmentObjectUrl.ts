import { useCallback, useEffect, useState } from 'react'
import { fetchAttachmentObjectUrl } from '../lib/api/files'
import type { UploadedAttachment } from '../lib/api/types'

/** Fetch and cache a temporary object URL for an uploaded attachment with automatic cleanup. */
export function useAttachmentObjectUrl(attachment: UploadedAttachment, thumbnail = false) {
  const [url, setUrl] = useState('')
  const [failed, setFailed] = useState(false)

  useEffect(() => {
    let active = true
    let objectUrl = ''
    setUrl('')
    setFailed(false)
    void (thumbnail ? fetchAttachmentObjectUrl(attachment, true) : fetchAttachmentObjectUrl(attachment))
      .then((value) => {
        objectUrl = value
        if (active) setUrl(value)
        else URL.revokeObjectURL(value)
      })
      .catch(() => {
        if (active) setFailed(true)
      })
    return () => {
      active = false
      if (objectUrl) URL.revokeObjectURL(objectUrl)
    }
  }, [attachment, thumbnail])

  const markFailed = useCallback(() => setFailed(true), [])

  return { url, failed, markFailed }
}

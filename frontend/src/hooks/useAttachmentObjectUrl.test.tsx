import { act, cleanup, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { fetchAttachmentObjectUrl } from '../lib/api/files'
import type { UploadedAttachment } from '../lib/api/types'
import { useAttachmentObjectUrl } from './useAttachmentObjectUrl'

vi.mock('../lib/api/files', () => ({
  fetchAttachmentObjectUrl: vi.fn(),
}))

function PreviewProbe({ attachment, thumbnail = false }: { attachment: UploadedAttachment; thumbnail?: boolean }) {
  const { url, failed } = useAttachmentObjectUrl(attachment, thumbnail)
  return <div data-url={url} data-failed={String(failed)}>{url || (failed ? 'failed' : 'loading')}</div>
}

const attachmentA: UploadedAttachment = {
  id: 'att-a',
  name: 'a.png',
  mime_type: 'image/png',
  size: 100,
  path: 'a.png',
}

const attachmentB: UploadedAttachment = {
  id: 'att-b',
  name: 'b.png',
  mime_type: 'image/png',
  size: 200,
  path: 'b.png',
}

describe('useAttachmentObjectUrl', () => {
  afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
  })

  it('fetches an object URL and revokes it on unmount', async () => {
    vi.mocked(fetchAttachmentObjectUrl).mockResolvedValue('blob:url-a')
    const revoke = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {})

    const view = render(<PreviewProbe attachment={attachmentA} thumbnail />)

    await waitFor(() => expect(screen.getByText('blob:url-a')).toBeInTheDocument())
    expect(fetchAttachmentObjectUrl).toHaveBeenCalledWith(attachmentA, true)

    view.unmount()
    expect(revoke).toHaveBeenCalledWith('blob:url-a')
  })

  it('revokes stale resolved URLs when the attachment changes mid-flight', async () => {
    let resolveFirst!: (value: string) => void
    vi.mocked(fetchAttachmentObjectUrl)
      .mockImplementationOnce(() => new Promise((resolve) => { resolveFirst = resolve }))
      .mockResolvedValueOnce('blob:url-b')
    const revoke = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {})

    const view = render(<PreviewProbe attachment={attachmentA} />)
    view.rerender(<PreviewProbe attachment={attachmentB} />)

    await waitFor(() => expect(screen.getByText('blob:url-b')).toBeInTheDocument())
    await act(async () => {
      resolveFirst('blob:stale-a')
      await Promise.resolve()
    })

    expect(revoke).toHaveBeenCalledWith('blob:stale-a')
    expect(screen.getByText('blob:url-b')).toBeInTheDocument()
  })
})

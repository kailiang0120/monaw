import { afterEach, describe, expect, it, vi } from 'vitest'
import { writeClipboardText } from './clipboard'

describe('writeClipboardText', () => {
  afterEach(() => {
    delete (window as { electronAPI?: unknown }).electronAPI
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it('prefers the Electron clipboard bridge without calling navigator.clipboard', async () => {
    const browserWrite = vi.fn().mockResolvedValue(undefined)
    const desktopWrite = vi.fn().mockResolvedValue(undefined)
    vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText: browserWrite } })
    Object.defineProperty(window, 'electronAPI', {
      configurable: true,
      value: { writeClipboardText: desktopWrite },
    })

    await writeClipboardText('hello-desktop')

    expect(desktopWrite).toHaveBeenCalledWith('hello-desktop')
    expect(browserWrite).not.toHaveBeenCalled()
  })

  it('falls back to navigator.clipboard when the Electron bridge is absent', async () => {
    const browserWrite = vi.fn().mockResolvedValue(undefined)
    vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText: browserWrite } })

    await writeClipboardText('hello-browser')

    expect(browserWrite).toHaveBeenCalledWith('hello-browser')
  })

  it('throws when no clipboard API is available', async () => {
    vi.stubGlobal('navigator', { ...navigator, clipboard: undefined })

    await expect(writeClipboardText('missing')).rejects.toThrow('Clipboard unavailable')
  })
})

/** Write text to the system clipboard, preferring the Electron preload bridge. */
export async function writeClipboardText(text: string): Promise<void> {
  if (window.electronAPI?.writeClipboardText) {
    await window.electronAPI.writeClipboardText(text)
    return
  }
  if (!navigator.clipboard?.writeText) {
    throw new Error('Clipboard unavailable')
  }
  await navigator.clipboard.writeText(text)
}

import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { AppBar } from './AppBar'

const props = {
  sidebarCollapsed: false,
  onToggleSidebar: () => {},
  onNewChat: () => {},
  status: 'ready' as const,
  approvalMode: 'default' as const,
}

function installElectron(platform: string) {
  let notify: (maximized: boolean) => void = () => {}
  const api = {
    platform,
    windowControl: vi.fn().mockResolvedValue(false),
    isWindowMaximized: vi.fn().mockResolvedValue(false),
    onWindowMaximized: vi.fn((listener: (maximized: boolean) => void) => {
      notify = listener
      return () => { notify = () => {} }
    }),
  }
  ;(window as any).electronAPI = api
  return { api, notify: (maximized: boolean) => notify(maximized) }
}

describe('AppBar window buttons', () => {
  afterEach(() => {
    cleanup()
    delete (window as any).electronAPI
  })

  it('minimizes, maximizes and closes the window on Windows', async () => {
    const { api } = installElectron('win32')
    render(<AppBar {...props} />)

    fireEvent.click(await screen.findByRole('button', { name: 'Minimize' }))
    fireEvent.click(screen.getByRole('button', { name: 'Maximize' }))
    fireEvent.click(screen.getByRole('button', { name: 'Close' }))

    expect(api.windowControl.mock.calls).toEqual([['minimize'], ['toggle-maximize'], ['close']])
  })

  it('offers Restore while the window is maximized', async () => {
    const window = installElectron('win32')
    const { unmount } = render(<AppBar {...props} />)

    await act(async () => window.notify(true))
    expect(screen.getByRole('button', { name: 'Restore' })).toBeInTheDocument()

    await act(async () => window.notify(false))
    expect(screen.getByRole('button', { name: 'Maximize' })).toBeInTheDocument()
    unmount()
  })

  it('leaves macOS with its own traffic lights', () => {
    installElectron('darwin')
    render(<AppBar {...props} />)

    expect(screen.queryByRole('group', { name: 'Window' })).not.toBeInTheDocument()
  })

  it('supports keyboard rename and ignores IME composition Enter', () => {
    const onRenameConversation = vi.fn().mockResolvedValue(true)
    render(<AppBar {...props} conversationTitle="Quarterly report" onRenameConversation={onRenameConversation} />)

    const titleButton = screen.getByRole('button', { name: 'Quarterly report' })
    fireEvent.click(titleButton)
    const input = screen.getByRole('textbox', { name: 'Conversation title' })
    fireEvent.change(input, { target: { value: 'New title' } })
    fireEvent.keyDown(input, { key: 'Enter', isComposing: true })
    expect(onRenameConversation).not.toHaveBeenCalled()

    fireEvent.keyDown(input, { key: 'Enter', isComposing: false })
    expect(onRenameConversation).toHaveBeenCalledWith('New title')
  })

  it('applies distinct color mode classes for each permission level', () => {
    const { rerender } = render(<AppBar {...props} approvalMode="full_access" />)
    expect(screen.getByRole('button', { name: 'Permission mode: Full access' })).toHaveClass('app-bar-mode--full_access')

    rerender(<AppBar {...props} approvalMode="auto_review" />)
    expect(screen.getByRole('button', { name: 'Permission mode: Auto Review' })).toHaveClass('app-bar-mode--auto_review')

    rerender(<AppBar {...props} approvalMode="custom" />)
    expect(screen.getByRole('button', { name: 'Permission mode: Custom' })).toHaveClass('app-bar-mode--custom')
  })
})

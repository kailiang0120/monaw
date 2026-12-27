import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ChangesReview } from './ChangesReview'
import { fetchGitChanges } from '../lib/api/gitChanges'

vi.mock('../lib/api/gitChanges', () => ({
  fetchGitChanges: vi.fn(),
  previewGitUndo: vi.fn(),
  applyGitUndo: vi.fn(),
}))

describe('ChangesReview', () => {
  afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
  })

  it('portals the Workspace changes dialog into the theme container outside AppBar and closes cleanly', async () => {
    vi.mocked(fetchGitChanges).mockResolvedValue({
      files: [],
      unavailable: null,
      excluded_count: 0,
    } as never)

    const { container } = render(
      <div className="theme-dark" data-testid="theme-root">
        <header className="app-bar">
          <ChangesReview conversationId="conv-1" runs={[]} snapshot={null} />
        </header>
      </div>,
    )

    const themeRoot = screen.getByTestId('theme-root')
    const appBar = container.querySelector('header.app-bar')!

    fireEvent.click(screen.getByRole('button', { name: 'Changes' }))

    const dialog = await screen.findByRole('dialog', { name: 'Workspace changes' })
    expect(dialog.parentElement).toBe(themeRoot)
    expect(appBar).not.toContainElement(dialog)
    expect(dialog).toHaveClass('chat-surface', 'ui-bg-sunken', 'below-app-bar')

    fireEvent.click(screen.getByRole('button', { name: 'Back to chat' }))
    expect(screen.queryByRole('dialog', { name: 'Workspace changes' })).not.toBeInTheDocument()
  })
})

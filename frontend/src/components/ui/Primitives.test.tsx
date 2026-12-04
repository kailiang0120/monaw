import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { useRef, useState } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ApprovalActions, useApprovalDecision } from '../ApprovalActions'
import { approveTicket, rejectTicket } from '../../lib/api/approvals'
import { DialogShell, DiscardConfirmBar } from './DialogShell'
import { ItemFeedback } from './ItemFeedback'
import { Disclosure, FolderInput, SearchInput, SegmentedControl } from './Panel'

vi.mock('../../lib/api/approvals', () => ({
  approveTicket: vi.fn(),
  rejectTicket: vi.fn(),
}))

afterEach(() => {
  cleanup()
  delete (window as { electronAPI?: unknown }).electronAPI
  vi.clearAllMocks()
})

describe('Phase 2 UI Primitives', () => {
  it('portals DialogShell into the active theme root and handles backdrop, inner clicks, and Escape', () => {
    const onClose = vi.fn()
    const onEscape = vi.fn()
    const onSubmit = vi.fn((event: React.FormEvent) => event.preventDefault())
    const themeRoot = document.createElement('div')
    themeRoot.className = 'theme-light'
    document.body.appendChild(themeRoot)

    try {
      render(
        <DialogShell
          as="form"
          ariaLabel="Sample dialog"
          onClose={onClose}
          onEscape={onEscape}
          onSubmit={onSubmit}
        >
          <button type="submit">Submit form</button>
        </DialogShell>,
      )

      const dialog = screen.getByRole('dialog', { name: 'Sample dialog' })
      expect(themeRoot.contains(dialog)).toBe(true)

      fireEvent.mouseDown(dialog)
      expect(onClose).not.toHaveBeenCalled()

      const overlay = dialog.parentElement as HTMLElement
      fireEvent.mouseDown(overlay)
      expect(onClose).toHaveBeenCalledTimes(1)

      fireEvent.keyDown(window, { key: 'Escape' })
      expect(onEscape).toHaveBeenCalledTimes(1)

      fireEvent.click(screen.getByRole('button', { name: 'Submit form' }))
      expect(onSubmit).toHaveBeenCalledTimes(1)
    } finally {
      themeRoot.remove()
    }
  })

  it('renders DiscardConfirmBar with alert text and focuses keep-editing button when requested', () => {
    function Harness({ onKeep, onDiscard }: { onKeep: () => void; onDiscard: () => void }) {
      const keepRef = useRef<HTMLButtonElement>(null)
      return (
        <div>
          <button type="button" onClick={() => keepRef.current?.focus()}>
            Focus keep
          </button>
          <DiscardConfirmBar
            message="Lose unsaved edits?"
            keepEditingRef={keepRef}
            onKeepEditing={onKeep}
            onDiscard={onDiscard}
          />
        </div>
      )
    }

    const onKeep = vi.fn()
    const onDiscard = vi.fn()
    render(<Harness onKeep={onKeep} onDiscard={onDiscard} />)

    expect(screen.getByRole('alert')).toHaveTextContent('Lose unsaved edits?')
    fireEvent.click(screen.getByRole('button', { name: 'Focus keep' }))
    expect(screen.getByRole('button', { name: 'Keep editing' })).toHaveFocus()

    fireEvent.click(screen.getByRole('button', { name: 'Keep editing' }))
    expect(onKeep).toHaveBeenCalledTimes(1)

    fireEvent.click(screen.getByRole('button', { name: 'Discard changes' }))
    expect(onDiscard).toHaveBeenCalledTimes(1)
  })

  it('supports SearchInput and Disclosure open/close', () => {
    const onChange = vi.fn()
    render(
      <div>
        <SearchInput value="abc" onChange={onChange} ariaLabel="Search items" placeholder="Filter" />
        <Disclosure summary="Advanced section">
          <p>Hidden details</p>
        </Disclosure>
      </div>,
    )

    const input = screen.getByRole('searchbox', { name: 'Search items' })
    fireEvent.change(input, { target: { value: 'xyz' } })
    expect(onChange).toHaveBeenCalledWith('xyz')

    const summary = screen.getByText('Advanced section')
    const details = summary.closest('details') as HTMLDetailsElement
    expect(details.open).toBe(false)
    fireEvent.click(summary)
    expect(details.open).toBe(true)
  })

  it('supports SegmentedControl group mode and full keyboard navigation in tabs mode', () => {
    function TabsHarness() {
      const [tab, setTab] = useState<'one' | 'two' | 'three'>('one')
      return (
        <>
          <SegmentedControl
            mode="group"
            ariaLabel="View mode"
            value={tab}
            onChange={setTab}
            options={[
              { value: 'one', label: 'One' },
              { value: 'two', label: 'Two' },
              { value: 'three', label: 'Three' },
            ]}
          />
          <SegmentedControl
            mode="tabs"
            ariaLabel="Panel tabs"
            value={tab}
            onChange={setTab}
            options={[
              { value: 'one', label: 'Tab 1', id: 't1', controlsId: 'p1' },
              { value: 'two', label: 'Tab 2', id: 't2', controlsId: 'p2' },
              { value: 'three', label: 'Tab 3', id: 't3', controlsId: 'p3' },
            ]}
          />
        </>
      )
    }

    render(<TabsHarness />)

    const groupBtnTwo = screen.getByRole('button', { name: 'Two' })
    fireEvent.click(groupBtnTwo)
    expect(groupBtnTwo).toHaveAttribute('aria-pressed', 'true')

    const tabTwo = screen.getByRole('tab', { name: 'Tab 2' })
    expect(tabTwo).toHaveAttribute('aria-selected', 'true')
    tabTwo.focus()

    fireEvent.keyDown(tabTwo, { key: 'ArrowRight' })
    const tabThree = screen.getByRole('tab', { name: 'Tab 3' })
    expect(tabThree).toHaveAttribute('aria-selected', 'true')
    expect(tabThree).toHaveFocus()

    fireEvent.keyDown(tabThree, { key: 'Home' })
    const tabOne = screen.getByRole('tab', { name: 'Tab 1' })
    expect(tabOne).toHaveAttribute('aria-selected', 'true')
    expect(tabOne).toHaveFocus()

    fireEvent.keyDown(tabOne, { key: 'End' })
    expect(tabThree).toHaveAttribute('aria-selected', 'true')
    expect(tabThree).toHaveFocus()

    fireEvent.keyDown(tabThree, { key: 'ArrowLeft' })
    expect(tabTwo).toHaveAttribute('aria-selected', 'true')
    expect(tabTwo).toHaveFocus()
  })

  it('handles FolderInput desktop picker and browser fallback notice', async () => {
    function FolderHarness({ showBrowseWithoutElectron }: { showBrowseWithoutElectron?: boolean }) {
      const [path, setPath] = useState('')
      return (
        <FolderInput
          ariaLabel="Folder path"
          browseAriaLabel="Choose folder"
          showBrowseWithoutElectron={showBrowseWithoutElectron}
          value={path}
          onChange={setPath}
        />
      )
    }

    const { rerender } = render(<FolderHarness showBrowseWithoutElectron />)
    fireEvent.click(screen.getByRole('button', { name: 'Choose folder' }))
    expect(screen.getByRole('alert')).toHaveTextContent('Folder browsing is available in the desktop app')
    expect(screen.getByRole('textbox', { name: 'Folder path' })).toHaveFocus()

    const selectDirectory = vi.fn().mockResolvedValue('C:\\workspace\\demo')
    Object.defineProperty(window, 'electronAPI', {
      configurable: true,
      value: { selectDirectory },
    })
    rerender(<FolderHarness showBrowseWithoutElectron />)

    fireEvent.click(screen.getByRole('button', { name: 'Choose folder' }))
    await waitFor(() => {
      expect(screen.getByRole('textbox', { name: 'Folder path' })).toHaveValue('C:\\workspace\\demo')
    })
    expect(selectDirectory).toHaveBeenCalledTimes(1)
  })

  it('orders ApprovalActions Reject left / Approve right and surfaces errors', async () => {
    vi.mocked(approveTicket).mockRejectedValueOnce(new Error('network'))
    vi.mocked(rejectTicket).mockResolvedValueOnce({ status: 'rejected' } as any)
    const onRejected = vi.fn()

    function ApprovalHarness() {
      const { status, error, approve, reject } = useApprovalDecision('ticket-1', { onRejected })
      return (
        <ApprovalActions
          status={status}
          approveLabel="Approve once"
          onApprove={() => void approve()}
          onReject={() => void reject()}
          error={error}
        />
      )
    }

    render(<ApprovalHarness />)
    const buttons = screen.getAllByRole('button')
    expect(buttons[0]).toHaveTextContent('Reject')
    expect(buttons[1]).toHaveTextContent('Approve once')

    fireEvent.click(buttons[1])
    expect(await screen.findByRole('alert')).toHaveTextContent('Could not approve')

    fireEvent.click(buttons[0])
    await waitFor(() => expect(onRejected).toHaveBeenCalledTimes(1))
  })

  it('renders ItemFeedback pending, error with Retry, and success states', () => {
    const retry = vi.fn()
    const { rerender } = render(<ItemFeedback feedback={{ pending: 'Saving' }} />)
    expect(screen.getByRole('status')).toHaveTextContent('Saving…')

    rerender(<ItemFeedback feedback={{ error: 'Request failed', retry }} />)
    expect(screen.getByRole('alert')).toHaveTextContent('Request failed')
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
    expect(retry).toHaveBeenCalledTimes(1)

    rerender(<ItemFeedback feedback={{ success: 'Renamed' }} />)
    expect(screen.getByRole('status')).toHaveTextContent('Renamed')
  })
})

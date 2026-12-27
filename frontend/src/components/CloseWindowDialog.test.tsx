import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { CloseWindowDialog } from './CloseWindowDialog'
import { CloseBehaviorSetting } from '../features/settings/CloseBehaviorSetting'

let requestClose = () => {}
const answerClose = vi.fn(async () => {})
beforeEach(() => {
  // jsdom has no modal dialogs.
  HTMLDialogElement.prototype.showModal = function () { this.open = true }
  answerClose.mockClear()
  window.electronAPI = {
    onCloseRequested: (listener: () => void) => { requestClose = listener; return () => {} }, answerClose,
    getCloseBehavior: vi.fn(async () => 'auto' as const), setCloseBehavior: vi.fn(async (value: CloseBehavior) => value),
  } as unknown as typeof window.electronAPI
})
afterEach(() => { cleanup(); delete window.electronAPI })

it('asks only when the window is closed, and remembers the choice only when told to', () => {
  render(<CloseWindowDialog />)
  expect(screen.queryByText('Close Monaw?')).not.toBeInTheDocument()
  act(() => requestClose())
  expect(answerClose).toHaveBeenLastCalledWith('shown', false)
  fireEvent.click(screen.getByText('Cancel'))
  expect(answerClose).toHaveBeenLastCalledWith('cancel', false)
  expect(screen.queryByText('Close Monaw?')).not.toBeInTheDocument()
  act(() => requestClose())
  fireEvent.click(screen.getByLabelText('Remember my choice'))
  fireEvent.click(screen.getByText('Minimize'))
  expect(answerClose).toHaveBeenLastCalledWith('minimize', true)
  // The tick does not carry over to the next time.
  act(() => requestClose())
  fireEvent.click(screen.getByText('Quit Monaw'))
  expect(answerClose).toHaveBeenLastCalledWith('quit', false)
})

it('shows and saves the setting, and goes back when saving fails', async () => {
  render(<CloseBehaviorSetting />)
  const picker = await screen.findByRole('button', { name: 'When you close the window' })
  expect(picker).toHaveTextContent('Automatic')
  fireEvent.click(picker)
  fireEvent.click(screen.getByRole('option', { name: 'Minimize' }))
  expect(window.electronAPI!.setCloseBehavior).toHaveBeenCalledWith('minimize')
  expect(await screen.findByText(/its tasks keep running/)).toBeVisible()
  vi.mocked(window.electronAPI!.setCloseBehavior!).mockRejectedValueOnce(new Error('disk'))
  fireEvent.click(picker)
  fireEvent.click(screen.getByRole('option', { name: 'Quit Monaw' }))
  expect(await screen.findByRole('alert')).toHaveTextContent('could not be saved')
  expect(picker).toHaveTextContent('Minimize')
})

it('has no setting outside the desktop app', () => {
  delete window.electronAPI
  const { container } = render(<CloseBehaviorSetting />)
  expect(container).toBeEmptyDOMElement()
})

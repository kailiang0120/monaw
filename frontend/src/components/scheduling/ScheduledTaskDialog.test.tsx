import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { ScheduledTask } from '../../lib/api/types'
import { fetchScheduledTaskRuns } from '../../lib/api/scheduledTasks'
import { humanizeCron } from '../../lib/scheduling/humanize'
import { ScheduledRunHistory } from './ScheduledRunHistory'
import { ScheduledTaskDialog } from './ScheduledTaskDialog'

vi.mock('../../lib/api/scheduledTasks', () => ({
  createScheduledTask: vi.fn(),
  updateScheduledTask: vi.fn(),
  runScheduledTaskNow: vi.fn(),
  fetchTelegramChats: vi.fn().mockResolvedValue([]),
  fetchScheduledTaskRuns: vi.fn().mockResolvedValue([]),
  previewSchedule: vi.fn().mockResolvedValue({ next: [] }),
}))

const escape = () => fireEvent.keyDown(document.activeElement ?? window, { key: 'Escape' })

function renderDialog() {
  const onClose = vi.fn()
  render(<ScheduledTaskDialog task={null} onClose={onClose} onSaved={() => {}} onRunConversation={() => {}} />)
  return { onClose }
}

describe('ScheduledTaskDialog keyboard use', () => {
  it('browses from the workspace and keeps the current folder when cancelled', async () => {
    const originalApi = window.electronAPI
    const selectDirectory = vi.fn().mockResolvedValueOnce(null).mockResolvedValueOnce('C:\\Projects\\reports')
    Object.defineProperty(window, 'electronAPI', { configurable: true, writable: true, value: { selectDirectory } })
    try {
      renderDialog()
      fireEvent.change(screen.getByLabelText('Workspace'), { target: { value: 'C:\\Projects\\current' } })
      fireEvent.click(screen.getByRole('button', { name: 'Choose scheduled task folder' }))
      await waitFor(() => expect(selectDirectory).toHaveBeenCalledWith('C:\\Projects\\current'))
      await waitFor(() => expect(screen.getByRole('button', { name: 'Choose scheduled task folder' })).toBeEnabled())
      expect(screen.getByLabelText('Workspace')).toHaveValue('C:\\Projects\\current')
      fireEvent.click(screen.getByRole('button', { name: 'Choose scheduled task folder' }))
      await waitFor(() => expect(screen.getByLabelText('Workspace')).toHaveValue('C:\\Projects\\reports'))
    } finally {
      Object.defineProperty(window, 'electronAPI', { configurable: true, writable: true, value: originalApi })
    }
  })

  beforeEach(() => {
    vi.clearAllMocks()
  })

  afterEach(cleanup)

  it('opens with focus inside the dialog and closes on Escape when nothing changed', () => {
    const { onClose } = renderDialog()

    expect(screen.getByRole('dialog', { name: 'New scheduled task' }).contains(document.activeElement)).toBe(true)
    escape()

    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('asks before discarding edits, and Escape at the prompt keeps editing', () => {
    const { onClose } = renderDialog()
    fireEvent.change(screen.getByLabelText('Title'), { target: { value: 'Morning briefing' } })

    escape()
    expect(onClose).not.toHaveBeenCalled()
    expect(screen.getByText('Close and lose your changes to this task?')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Keep editing' })).toHaveFocus()

    escape()
    expect(screen.queryByText('Close and lose your changes to this task?')).not.toBeInTheDocument()
    expect(screen.getByLabelText('Title')).toHaveValue('Morning briefing')

    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    fireEvent.click(screen.getByRole('button', { name: 'Discard changes' }))
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('closes only the timezone list when Escape is pressed in its search', async () => {
    const { onClose } = renderDialog()
    fireEvent.click(screen.getByRole('button', { name: /At set times/ }))
    fireEvent.click(screen.getByRole('button', { name: 'Timezone' }))
    const search = await screen.findByLabelText('Search timezone')
    await waitFor(() => expect(search).toHaveFocus())

    fireEvent.keyDown(search, { key: 'Escape' })

    expect(screen.queryByLabelText('Search timezone')).not.toBeInTheDocument()
    expect(onClose).not.toHaveBeenCalled()
    expect(screen.queryByText('Close and lose your changes to this task?')).not.toBeInTheDocument()
  })

  it('auto-fills full multi-character title from prompt until Title is edited', () => {
    renderDialog()
    const prompt = screen.getByLabelText('Prompt')
    const title = screen.getByLabelText('Title')

    fireEvent.change(prompt, { target: { value: 'D' } })
    expect(title).toHaveValue('D')
    fireEvent.change(prompt, { target: { value: 'Daily summary' } })
    expect(title).toHaveValue('Daily summary')

    fireEvent.change(title, { target: { value: 'Custom title' } })
    fireEvent.change(prompt, { target: { value: 'Updated prompt' } })
    expect(title).toHaveValue('Custom title')
  })

  it('preserves cron columns when clearing a field and humanizes Every hour', () => {
    expect(humanizeCron('0 * * * *')).toBe('Every hour')
    renderDialog()
    fireEvent.click(screen.getByRole('button', { name: /At set times/ }))
    fireEvent.click(screen.getByRole('button', { name: 'Write a custom expression' }))

    const hourInput = screen.getByLabelText('Cron hour')
    const weekdayInput = screen.getByLabelText('Cron weekday')
    expect(hourInput).toHaveValue('8')
    expect(weekdayInput).toHaveValue('1-5')

    fireEvent.change(hourInput, { target: { value: '' } })
    expect(hourInput).toHaveValue('')
    expect(weekdayInput).toHaveValue('1-5')

    fireEvent.change(hourInput, { target: { value: '9' } })
    expect(hourInput).toHaveValue('9')
    expect(weekdayInput).toHaveValue('1-5')
  })

  it('isolates Escape inside DateTimePicker and guards empty time inputs against NaN', () => {
    const { onClose } = renderDialog()
    fireEvent.click(screen.getByRole('button', { name: /^Once/ }))
    const trigger = screen.getByRole('button', { name: 'Date and time' })
    fireEvent.click(trigger)

    fireEvent.click(screen.getByRole('button', { name: '15' }))
    const hour = screen.getByLabelText('Hour')
    fireEvent.change(hour, { target: { value: '' } })
    expect(trigger).not.toHaveTextContent('NaN')

    fireEvent.keyDown(hour, { key: 'Escape' })
    expect(screen.queryByRole('dialog', { name: 'Choose date and time' })).not.toBeInTheDocument()
    expect(onClose).not.toHaveBeenCalled()
  })
})

describe('ScheduledRunHistory keyboard use', () => {
  afterEach(cleanup)

  it('closes on Escape and shows an error with retry when loading fails', async () => {
    vi.mocked(fetchScheduledTaskRuns).mockRejectedValueOnce(new Error('History unavailable')).mockResolvedValueOnce([])
    const onClose = vi.fn()
    render(
      <ScheduledRunHistory
        task={{ id: 'task-1', title: 'Morning briefing' } as ScheduledTask}
        onClose={onClose}
        onSelectRun={() => {}}
      />,
    )

    expect(screen.getByRole('button', { name: 'Close' })).toHaveFocus()
    expect(await screen.findByRole('alert')).toHaveTextContent('History unavailable')
    expect(screen.queryByText('This task has not run yet.')).not.toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
    expect(await screen.findByText('This task has not run yet.')).toBeInTheDocument()

    fireEvent.keyDown(document.activeElement ?? window, { key: 'Escape' })
    expect(onClose).toHaveBeenCalledTimes(1)
  })
})

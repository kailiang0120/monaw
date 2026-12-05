import { useState } from 'react'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { Dropdown } from './Dropdown'

const OPTIONS = [
  { value: 'low', label: 'Low' },
  { value: 'medium', label: 'Medium' },
  { value: 'high', label: 'High' },
] as const

type Level = (typeof OPTIONS)[number]['value']

function Harness({ onChange = () => {} }: { onChange?: (value: Level) => void }) {
  const [value, setValue] = useState<Level>('medium')
  return (
    <Dropdown<Level>
      ariaLabel="Level"
      value={value}
      options={[...OPTIONS]}
      onChange={(next) => {
        setValue(next)
        onChange(next)
      }}
    />
  )
}

const trigger = () => screen.getByRole('button', { name: 'Level' })
const option = (name: string) => screen.getByRole('option', { name })

describe('Dropdown keyboard use', () => {
  afterEach(cleanup)

  it('opens from the keyboard on the selected option', async () => {
    render(<Harness />)

    trigger().focus()
    fireEvent.keyDown(trigger(), { key: 'ArrowDown' })

    expect(trigger()).toHaveAttribute('aria-expanded', 'true')
    await waitFor(() => expect(option('Medium')).toHaveFocus())
  })

  it('moves between options with arrows, Home and End, wrapping at the ends', async () => {
    render(<Harness />)
    fireEvent.click(trigger())
    await waitFor(() => expect(option('Medium')).toHaveFocus())
    const listbox = screen.getByRole('listbox', { name: 'Level' })

    fireEvent.keyDown(listbox, { key: 'ArrowDown' })
    expect(option('High')).toHaveFocus()
    fireEvent.keyDown(listbox, { key: 'ArrowDown' })
    expect(option('Low')).toHaveFocus()
    fireEvent.keyDown(listbox, { key: 'ArrowUp' })
    expect(option('High')).toHaveFocus()
    fireEvent.keyDown(listbox, { key: 'Home' })
    expect(option('Low')).toHaveFocus()
    fireEvent.keyDown(listbox, { key: 'End' })
    expect(option('High')).toHaveFocus()
  })

  it('selects the focused option and returns focus to the trigger', async () => {
    const onChange = vi.fn()
    render(<Harness onChange={onChange} />)
    fireEvent.keyDown(trigger(), { key: 'ArrowDown' })
    await waitFor(() => expect(option('Medium')).toHaveFocus())
    fireEvent.keyDown(screen.getByRole('listbox'), { key: 'ArrowDown' })

    fireEvent.click(document.activeElement as HTMLElement)

    expect(onChange).toHaveBeenCalledWith('high')
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument()
    expect(trigger()).toHaveFocus()
    expect(trigger()).toHaveTextContent('High')
  })

  it('closes on Escape without letting the key reach an enclosing dialog', async () => {
    const dialogEscape = vi.fn()
    window.addEventListener('keydown', dialogEscape)
    try {
      render(<Harness />)
      fireEvent.click(trigger())
      await waitFor(() => expect(option('Medium')).toHaveFocus())

      fireEvent.keyDown(option('Medium'), { key: 'Escape' })

      expect(screen.queryByRole('listbox')).not.toBeInTheDocument()
      expect(trigger()).toHaveFocus()
      expect(dialogEscape).not.toHaveBeenCalled()
    } finally {
      window.removeEventListener('keydown', dialogEscape)
    }
  })

  it('closes when focus tabs out of the menu', async () => {
    render(<Harness />)
    fireEvent.click(trigger())
    await waitFor(() => expect(option('Medium')).toHaveFocus())

    fireEvent.keyDown(screen.getByRole('listbox'), { key: 'Tab' })

    expect(screen.queryByRole('listbox')).not.toBeInTheDocument()
    expect(trigger()).toHaveFocus()
  })

  it('searches grouped choices and skips unavailable options during keyboard selection', async () => {
    const onChange = vi.fn()
    render(<Dropdown
      ariaLabel="Level"
      value="blocked"
      options={[
        { value: 'blocked', label: 'Unavailable', group: 'Connection', disabled: true },
        { value: 'low', label: 'Low', group: 'Connection' },
        { value: 'high', label: 'High', group: 'Connection' },
      ]}
      onChange={onChange}
      searchable
    />)
    fireEvent.click(trigger())
    const search = screen.getByRole('searchbox', { name: 'Search options' })
    await waitFor(() => expect(search).toHaveFocus())
    expect(screen.getByRole('group', { name: 'Connection' })).toBeInTheDocument()
    expect(option('Unavailable')).toBeDisabled()
    fireEvent.keyDown(search, { key: 'ArrowDown' })
    expect(option('Low')).toHaveFocus()
    fireEvent.keyDown(option('Low'), { key: 'h' })
    expect(search).toHaveFocus()
    expect(search).toHaveValue('h')
    expect(screen.queryByRole('option', { name: 'Low' })).not.toBeInTheDocument()
    fireEvent.keyDown(search, { key: 'Enter' })
    expect(onChange).toHaveBeenCalledWith('high')
    expect(trigger()).toHaveFocus()
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument()
  })

  it('shows empty search message when nothing matches and ignores IME Escape', async () => {
    render(<Dropdown
      ariaLabel="Level"
      value="low"
      options={[
        { value: 'low', label: 'Low' },
        { value: 'high', label: 'High' },
      ]}
      onChange={vi.fn()}
      searchable
    />)
    fireEvent.click(trigger())
    const search = await screen.findByRole('searchbox', { name: 'Search options' })
    fireEvent.change(search, { target: { value: 'zzz' } })
    expect(screen.getByRole('status')).toHaveTextContent('No matches found.')

    fireEvent.keyDown(search, { key: 'Escape', isComposing: true })
    expect(screen.getByRole('listbox')).toBeInTheDocument()
  })
})

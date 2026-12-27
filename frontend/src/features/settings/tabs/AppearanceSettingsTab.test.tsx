import { afterEach, describe, expect, it, beforeEach, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { AppearanceSettingsTab } from './AppearanceSettingsTab'
import { INK_PALETTES, INK_KEY, THEME_KEY, LEGACY_THEME_KEY, subscribeThemeSync } from '../../../lib/theme'

describe('AppearanceSettingsTab', () => {
  afterEach(() => {
    cleanup()
  })

  beforeEach(() => {
    window.localStorage.clear()
    delete document.documentElement.dataset.theme
    delete document.documentElement.dataset.ink
    let meta = document.querySelector<HTMLMetaElement>('meta[name="color-scheme"]')
    if (!meta) {
      meta = document.createElement('meta')
      meta.name = 'color-scheme'
      meta.content = 'light dark'
      document.head.appendChild(meta)
    }
  })

  it('defaults to the Monaw ink palette and lists all 12 palettes', () => {
    render(<AppearanceSettingsTab />)
    const picker = screen.getByRole('button', { name: 'Ink palette' })
    expect(picker).toHaveTextContent('Monaw')
    fireEvent.click(picker)
    expect(screen.getAllByRole('option').map((option) => option.textContent)).toEqual(INK_PALETTES.map((palette) => palette.label))
    expect(screen.getByRole('option', { selected: true })).toHaveTextContent('Monaw')
  })

  it('switches ink palettes and persists selection on documentElement and localStorage', () => {
    render(<AppearanceSettingsTab />)
    const picker = screen.getByRole('button', { name: 'Ink palette' })
    fireEvent.click(picker)
    fireEvent.click(screen.getByRole('option', { name: 'Meadow' }))
    expect(picker).toHaveTextContent('Meadow')
    expect(screen.getByText('Champagne paper, Brunswick green ink, moss mark.')).toBeVisible()
    expect(document.documentElement.dataset.ink).toBe('meadow')
    expect(window.localStorage.getItem(INK_KEY)).toBe('meadow')

    fireEvent.click(picker)
    fireEvent.click(screen.getByRole('option', { name: 'Graphite' }))
    expect(document.documentElement.dataset.ink).toBe('graphite')
    expect(window.localStorage.getItem(INK_KEY)).toBe('graphite')
  })

  it('tells the rest of the window about a new color scheme', () => {
    const onTheme = vi.fn()
    const unsubscribe = subscribeThemeSync({ onTheme })
    render(<AppearanceSettingsTab />)
    fireEvent.click(screen.getByRole('button', { name: 'Light' }))
    expect(onTheme).toHaveBeenLastCalledWith('light', 'light')
    unsubscribe()
    fireEvent.click(screen.getByRole('button', { name: 'Dark' }))
    expect(onTheme).toHaveBeenLastCalledWith('light', 'light')
  })

  it('switches color scheme between Light, Dark, and System', () => {
    render(<AppearanceSettingsTab />)
    const meta = document.querySelector<HTMLMetaElement>('meta[name="color-scheme"]')!

    fireEvent.click(screen.getByRole('button', { name: 'Light' }))
    expect(document.documentElement.dataset.theme).toBe('light')
    expect(meta.content).toBe('light')
    expect(window.localStorage.getItem(THEME_KEY)).toBe('light')
    expect(window.localStorage.getItem(LEGACY_THEME_KEY)).toBe('light')

    fireEvent.click(screen.getByRole('button', { name: 'System' }))
    expect(document.documentElement.dataset.theme).toBeUndefined()
    expect(meta.content).toBe('light dark')
    expect(window.localStorage.getItem(THEME_KEY)).toBe('system')
  })
})

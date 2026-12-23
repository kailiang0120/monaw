import { afterEach, describe, expect, it, beforeEach } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { AppearanceSettingsTab } from './AppearanceSettingsTab'
import { INK_PALETTES, INK_KEY, THEME_KEY, LEGACY_THEME_KEY } from '../../../lib/theme'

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
    const radios = screen.getAllByRole('radio')
    expect(radios).toHaveLength(INK_PALETTES.length)
    expect(screen.getByRole('radio', { name: 'Monaw' })).toBeChecked()
    expect(screen.getByRole('radio', { name: 'Graphite' })).not.toBeChecked()
    expect(screen.getByRole('radio', { name: 'Meadow' })).not.toBeChecked()
  })

  it('switches ink palettes and persists selection on documentElement and localStorage', () => {
    render(<AppearanceSettingsTab />)
    fireEvent.click(screen.getByRole('radio', { name: 'Meadow' }))
    expect(document.documentElement.dataset.ink).toBe('meadow')
    expect(window.localStorage.getItem(INK_KEY)).toBe('meadow')

    fireEvent.click(screen.getByRole('radio', { name: 'Graphite' }))
    expect(document.documentElement.dataset.ink).toBe('graphite')
    expect(window.localStorage.getItem(INK_KEY)).toBe('graphite')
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

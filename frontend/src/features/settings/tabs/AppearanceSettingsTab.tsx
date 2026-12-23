import { useEffect, useState } from 'react'
import { PageHeader, SegmentedControl, SettingRow, SettingsCard } from '../../../components/ui/Panel'
import {
  INK_PALETTES,
  applyInk,
  applyTheme,
  readInk,
  readThemePreference,
  subscribeThemeSync,
  type InkId,
  type ThemePreference,
} from '../../../lib/theme'
import { PAGE_COPY } from '../settingsCopy'

const THEME_OPTIONS: ReadonlyArray<{ value: ThemePreference; label: string }> = [
  { value: 'light', label: 'Light' },
  { value: 'dark', label: 'Dark' },
  { value: 'system', label: 'System' },
]

export function AppearanceSettingsTab() {
  const [themePref, setThemePref] = useState<ThemePreference>(() => readThemePreference())
  const [ink, setInk] = useState<InkId>(() => readInk())

  useEffect(() => subscribeThemeSync({
    onTheme: (nextPref) => setThemePref(nextPref),
    onInk: (nextInk) => setInk(nextInk),
  }), [])

  const selectedPalette = INK_PALETTES.find((item) => item.id === ink) ?? INK_PALETTES[0]

  const handleThemeChange = (next: ThemePreference) => {
    setThemePref(next)
    applyTheme(next, { persist: true })
  }

  const handleInkChange = (next: InkId, originEl: Element | null) => {
    setInk(next)
    applyInk(next, { originEl, persist: true, animate: true })
  }

  return (
    <>
      <PageHeader title={PAGE_COPY.appearance.label} description={PAGE_COPY.appearance.blurb} />
      <div className="ui-stack-3">
        <SettingsCard title="Theme" description="Applies immediately across Monaw and the companion window.">
          <SettingRow label="Color scheme" description="Follow your system setting or pin light or dark mode.">
            <div className="ui-flex ui-justify-end">
              <SegmentedControl<ThemePreference>
                ariaLabel="Color scheme"
                options={THEME_OPTIONS}
                value={themePref}
                onChange={handleThemeChange}
              />
            </div>
          </SettingRow>
        </SettingsCard>

        <SettingsCard
          title="Ink palette"
          description="Monaw is the default. Choose any Living Ink palette to restyle surfaces, ink, and highlights."
        >
          <div className="st-row-stacked">
            <div
              className="inks appearance-inks"
              role="radiogroup"
              aria-label="Ink palette"
            >
              {INK_PALETTES.map((palette) => {
                const checked = ink === palette.id
                return (
                  <label key={palette.id} className="ink-choice">
                    <input
                      type="radio"
                      name="monaw-ink"
                      value={palette.id}
                      checked={checked}
                      className="visually-hidden"
                      onChange={(event) => {
                        const drop = event.currentTarget.parentElement?.querySelector('.ink-drop') ?? null
                        handleInkChange(palette.id, drop)
                      }}
                    />
                    <span className="ink-drop" data-ink={palette.id} aria-hidden="true" />
                    <span>{palette.label}</span>
                  </label>
                )
              })}
            </div>
            <p className="appearance-ink-note" role="status">
              <strong>{selectedPalette.label}:</strong> {selectedPalette.note}
            </p>
          </div>
        </SettingsCard>
      </div>
    </>
  )
}

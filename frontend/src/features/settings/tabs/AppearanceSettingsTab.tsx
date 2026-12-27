import { useEffect, useRef, useState } from 'react'
import { Dropdown } from '../../../components/Dropdown'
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
import { CloseBehaviorSetting } from '../CloseBehaviorSetting'

const THEME_OPTIONS: ReadonlyArray<{ value: ThemePreference; label: string }> = [
  { value: 'light', label: 'Light' },
  { value: 'dark', label: 'Dark' },
  { value: 'system', label: 'System' },
]

const inkDrop = (id: InkId) => <span className="ink-drop appearance-ink-drop" data-ink={id} aria-hidden="true" />

const INK_OPTIONS = INK_PALETTES.map(({ id, label }) => ({ value: id, label, icon: inkDrop(id) }))

export function AppearanceSettingsTab() {
  const [themePref, setThemePref] = useState<ThemePreference>(() => readThemePreference())
  const [ink, setInk] = useState<InkId>(() => readInk())
  const inkTriggerRef = useRef<HTMLButtonElement>(null)

  useEffect(() => subscribeThemeSync({
    onTheme: (nextPref) => setThemePref(nextPref),
    onInk: (nextInk) => setInk(nextInk),
  }), [])

  const selectedPalette = INK_PALETTES.find((item) => item.id === ink) ?? INK_PALETTES[0]

  const handleThemeChange = (next: ThemePreference) => {
    setThemePref(next)
    applyTheme(next, { persist: true })
  }

  const handleInkChange = (next: InkId) => {
    setInk(next)
    applyInk(next, { originEl: inkTriggerRef.current, persist: true, animate: true })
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
          <SettingRow label="Ink palette" description={`${selectedPalette.note}.`} statusDescription>
            <Dropdown<InkId>
              ariaLabel="Ink palette"
              value={ink}
              options={INK_OPTIONS}
              onChange={handleInkChange}
              icon={inkDrop(ink)}
              align="right"
              buttonRef={inkTriggerRef}
            />
          </SettingRow>
        </SettingsCard>
        <CloseBehaviorSetting />
      </div>
    </>
  )
}

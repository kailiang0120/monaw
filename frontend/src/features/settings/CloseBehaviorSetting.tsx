import { useEffect, useState } from 'react'
import { Dropdown } from '../../components/Dropdown'
import { SettingRow, SettingsCard } from '../../components/ui/Panel'

const OPTIONS: Array<{ value: CloseBehavior; label: string; description: string }> = [
  { value: 'auto', label: 'Automatic', description: 'Quits Monaw. Once you have used the mascot, Monaw stays in the tray instead.' },
  { value: 'ask', label: 'Ask every time', description: 'Choose to minimize or quit each time.' },
  { value: 'minimize', label: 'Minimize', description: 'Monaw stays in the taskbar and its tasks keep running.' },
  { value: 'quit', label: 'Quit Monaw', description: 'Monaw and its tasks stop, also when the mascot is in use.' },
]

/** Saved by the desktop app itself, because closing must work without the backend. */
export function CloseBehaviorSetting() {
  const [value, setValue] = useState<CloseBehavior | null>(null)
  const [error, setError] = useState('')
  const api = window.electronAPI

  useEffect(() => {
    let current = true
    api?.getCloseBehavior?.().then((saved) => { if (current) setValue(saved) }, () => {})
    return () => { current = false }
  }, [api])

  if (!value) return null
  const choose = async (next: CloseBehavior) => {
    const before = value
    setValue(next)
    setError('')
    try {
      await api?.setCloseBehavior?.(next)
    } catch {
      setValue(before)
      setError('This choice could not be saved. Try again.')
    }
  }

  return (
    <SettingsCard title="Window">
      <SettingRow label="When you close the window" statusDescription
        description={OPTIONS.find((option) => option.value === value)?.description}>
        <Dropdown<CloseBehavior>
          ariaLabel="When you close the window"
          value={value}
          options={OPTIONS.map(({ value: id, label }) => ({ value: id, label }))}
          onChange={(next) => { void choose(next) }}
          align="right"
        />
      </SettingRow>
      {error && <p role="alert" className="ui-px-4 ui-py-2 ui-text-s ui-danger-text">{error}</p>}
    </SettingsCard>
  )
}

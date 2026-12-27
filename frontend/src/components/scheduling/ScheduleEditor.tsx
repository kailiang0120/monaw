import { useEffect, useState } from 'react'
import type { ScheduleKind } from '../../lib/api/types'
import { Icon } from '../ui/Icon'
import { SegmentedControl } from '../ui/Panel'
import { CronHelper } from './CronHelper'
import { DateTimePicker } from './DateTimePicker'
import { TimezoneSelect } from './TimezoneSelect'

interface Props {
  scheduleKind: ScheduleKind
  cronExpr: string
  intervalSeconds: number
  runAt: string
  timezone: string
  onScheduleKindChange: (value: ScheduleKind) => void
  onCronExprChange: (value: string) => void
  onIntervalSecondsChange: (value: number) => void
  onRunAtChange: (value: string) => void
  onTimezoneChange: (value: string) => void
}

const UNITS = ['minutes', 'hours', 'days'] as const
type Unit = (typeof UNITS)[number]

/**
 * "Cron" means nothing to most people, so the modes are named after what they
 * do. The cron expression itself is still available, one disclosure down.
 */
const KINDS: Array<{ kind: ScheduleKind; label: string; hint: string }> = [
  { kind: 'cron', label: 'At set times', hint: 'Weekdays at 8am, the 1st of every month, and so on.' },
  { kind: 'interval', label: 'Every so often', hint: 'A fixed gap between runs, starting from when you save.' },
  { kind: 'once', label: 'Once', hint: 'A single run at a date and time you choose.' },
]

const CRON_FIELDS = [
  { label: 'Minute', placeholder: '0', hint: '0–59' },
  { label: 'Hour', placeholder: '8', hint: '0–23' },
  { label: 'Day', placeholder: '*', hint: '1–31' },
  { label: 'Month', placeholder: '*', hint: '1–12' },
  { label: 'Weekday', placeholder: '1-5', hint: '0=Sun, 6=Sat' },
] as const

/** Split a cron string into exactly 5 parts, filling with '*' if needed. */
function splitCron(expr: string): [string, string, string, string, string] {
  const parts = expr.trim().split(/\s+/)
  const padded = [...parts, '*', '*', '*', '*', '*'].slice(0, 5)
  return padded as [string, string, string, string, string]
}

export function ScheduleEditor({
  scheduleKind,
  cronExpr,
  intervalSeconds,
  runAt,
  timezone,
  onScheduleKindChange,
  onCronExprChange,
  onIntervalSecondsChange,
  onRunAtChange,
  onTimezoneChange,
}: Props) {
  const [rawCronOpen, setRawCronOpen] = useState(false)
  const [cronDraftParts, setCronDraftParts] = useState<[string, string, string, string, string]>(() => splitCron(cronExpr))
  const interval = secondsToInterval(intervalSeconds)
  const activeKind = KINDS.find((item) => item.kind === scheduleKind)

  useEffect(() => {
    const normalizedDraft = cronDraftParts.map((part) => part.trim() || '*').join(' ')
    if (cronExpr.trim() !== normalizedDraft) {
      setCronDraftParts(splitCron(cronExpr))
    }
    // Only sync from external cronExpr updates; cronDraftParts is read here on purpose.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cronExpr])

  const adjustValue = (delta: number) => {
    const next = Math.max(1, interval.value + delta)
    onIntervalSecondsChange(intervalToSeconds(next, interval.unit))
  }

  const updateCronField = (index: number, raw: string) => {
    const next = [...cronDraftParts] as [string, string, string, string, string]
    next[index] = raw
    setCronDraftParts(next)
    const normalized = next.map((part) => part.trim() || '*').join(' ')
    if (normalized !== cronExpr.trim()) onCronExprChange(normalized)
  }

  const finalizeCronField = (index: number) => {
    const next = [...cronDraftParts] as [string, string, string, string, string]
    if (!next[index].trim()) next[index] = '*'
    setCronDraftParts(next)
    onCronExprChange(next.map((part) => part.trim() || '*').join(' '))
  }

  return (
    <div className="ui-stack-3">
      <SegmentedControl
        ariaLabel="Schedule frequency"
        fullWidth
        value={scheduleKind}
        onChange={onScheduleKindChange}
        options={KINDS.map(({ kind, label }) => ({ value: kind, label }))}
      />
      {activeKind && <p className="st-desc">{activeKind.hint}</p>}

      {scheduleKind === 'cron' && (
        <CronHelper cronExpr={cronExpr} timezone={timezone} onChange={onCronExprChange}>
          <div>
            <button
              type="button"
              aria-expanded={rawCronOpen}
              onClick={() => setRawCronOpen((value) => !value)}
              className="st-btn st-btn-ghost"
            >
              <Icon
                name="chevron-down"
                size={12}
                className="st-disclosure-chevron"
                style={{ transform: rawCronOpen ? 'rotate(180deg)' : undefined }}
              />
              {rawCronOpen ? 'Hide custom expression' : 'Write a custom expression'}
            </button>
            {rawCronOpen && (
              <div
                className="ui-mt-2 ui-grid ui-gap-2"
                style={{ gridTemplateColumns: 'repeat(5, minmax(0, 1fr))' }}
              >
                {CRON_FIELDS.map(({ label, placeholder, hint }, index) => (
                  <div key={label} className="ui-stack-1">
                    <p className="st-hint ui-text-center">{label}</p>
                    <input
                      value={cronDraftParts[index]}
                      aria-label={`Cron ${label.toLowerCase()}`}
                      onChange={(event) => updateCronField(index, event.target.value)}
                      onBlur={() => finalizeCronField(index)}
                      className="st-input ui-text-center ui-mono"
                      placeholder={placeholder}
                      spellCheck={false}
                      autoComplete="off"
                    />
                    <p className="st-hint ui-text-center" style={{ fontSize: 10 }}>{hint}</p>
                  </div>
                ))}
              </div>
            )}
          </div>
        </CronHelper>
      )}

      {scheduleKind === 'interval' && (
        <div className="ui-flex ui-wrap ui-center ui-gap-2">
          <div className="st-stepper">
            <button
              type="button"
              disabled={interval.value <= 1}
              onClick={() => adjustValue(-1)}
              aria-label="Decrease interval"
              className="st-btn st-btn-ghost st-btn-icon"
              style={{ border: 0 }}
            >
              −
            </button>
            <input
              type="number"
              min={1}
              aria-label="Interval value"
              value={interval.value}
              onChange={(event) => {
                const next = Math.max(1, Number(event.target.value) || 1)
                onIntervalSecondsChange(intervalToSeconds(next, interval.unit))
              }}
              className="st-stepper-input st-input-number"
              style={{ width: '3.5rem', border: 0, textAlign: 'center', color: 'var(--ink)' }}
            />
            <button
              type="button"
              onClick={() => adjustValue(1)}
              aria-label="Increase interval"
              className="st-btn st-btn-ghost st-btn-icon"
              style={{ border: 0 }}
            >
              +
            </button>
          </div>

          <SegmentedControl
            ariaLabel="Interval unit"
            className="ui-flex-1"
            fullWidth
            value={interval.unit}
            onChange={(unit) => onIntervalSecondsChange(intervalToSeconds(interval.value, unit))}
            options={UNITS.map((unit) => ({ value: unit, label: unit }))}
          />
        </div>
      )}

      {scheduleKind === 'once' && <DateTimePicker value={runAt} onChange={onRunAtChange} />}

      {scheduleKind !== 'interval' && (
        <div>
          <p className="st-hint ui-mb-1">Times are interpreted in this timezone</p>
          <TimezoneSelect value={timezone} onChange={onTimezoneChange} />
        </div>
      )}
    </div>
  )
}

function secondsToInterval(seconds: number): { value: number; unit: Unit } {
  const n = Math.max(60, Number(seconds) || 3600)
  if (n % 86400 === 0) return { value: n / 86400, unit: 'days' }
  if (n % 3600 === 0) return { value: n / 3600, unit: 'hours' }
  return { value: Math.max(1, Math.round(n / 60)), unit: 'minutes' }
}

function intervalToSeconds(value: number, unit: string): number {
  if (unit === 'days') return value * 86400
  if (unit === 'hours') return value * 3600
  return value * 60
}

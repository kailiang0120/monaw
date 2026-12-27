import { useEffect, useState, type ReactNode } from 'react'
import { previewSchedule } from '../../lib/api/scheduledTasks'
import { humanizeCron } from '../../lib/scheduling/humanize'
import { Spinner } from '../ui/Icon'

const PRESETS = [
  { label: 'Every 15 minutes', value: '*/15 * * * *' },
  { label: 'Every 30 minutes', value: '*/30 * * * *' },
  { label: 'Every hour', value: '0 * * * *' },
  { label: 'Every day at 8am', value: '0 8 * * *' },
  { label: 'Weekdays at 8am', value: '0 8 * * 1-5' },
  { label: 'Mondays at 9am', value: '0 9 * * 1' },
]

interface Props {
  cronExpr: string
  timezone: string
  onChange: (value: string) => void
  /** Rendered between the presets and the preview — used for the raw editor. */
  children?: ReactNode
}

export function CronHelper({ cronExpr, timezone, onChange, children }: Props) {
  const [preview, setPreview] = useState<string[]>([])
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(false)

  // Human-readable interpretation, shown only when it adds something.
  const humanized = (() => {
    if (!cronExpr.trim()) return ''
    try {
      const h = humanizeCron(cronExpr)
      return h !== cronExpr ? h : ''
    } catch {
      return ''
    }
  })()

  useEffect(() => {
    if (!cronExpr.trim()) {
      setPreview([])
      setError('')
      setLoading(false)
      return
    }
    setLoading(true)
    let cancelled = false
    const id = window.setTimeout(async () => {
      try {
        const result = await previewSchedule({ scheduleKind: 'cron', cronExpr, timezone })
        if (!cancelled) {
          setPreview(result.next)
          setError('')
          setLoading(false)
        }
      } catch (err) {
        if (!cancelled) {
          setPreview([])
          setError(err instanceof Error ? err.message : 'Invalid expression')
          setLoading(false)
        }
      }
    }, 300)
    return () => {
      cancelled = true
      window.clearTimeout(id)
    }
  }, [cronExpr, timezone])

  return (
    <div className="ui-stack-3">
      <div>
        <p className="st-hint ui-mb-1">Start from a common schedule</p>
        <div className="ui-flex ui-wrap ui-gap-1">
          {PRESETS.map((preset) => {
            const active = cronExpr.trim() === preset.value
            return (
              <button
                key={preset.value}
                type="button"
                onClick={() => onChange(preset.value)}
                aria-pressed={active}
                className={`st-badge ${active ? 'st-badge-accent' : ''}`.trim()}
              >
                {preset.label}
              </button>
            )
          })}
        </div>
      </div>

      {children}

      <div className="st-note ui-col ui-stretch ui-gap-1">
        <div className="ui-flex ui-center ui-gap-2">
          <span className="st-group-label" style={{ marginBottom: 0, paddingInline: 0 }}>Next runs</span>
          {loading && <Spinner size={10} />}
        </div>
        {error ? (
          <p role="alert" className="ui-danger-text">{error}</p>
        ) : loading && preview.length === 0 ? (
          <p>Calculating next runs…</p>
        ) : preview.length === 0 ? (
          <p>Pick a schedule above to see when this will run.</p>
        ) : (
          <>
            {humanized && (
              <p className="ui-mb-1 ui-accent-text">{humanized}</p>
            )}
            <div className="ui-stack-1">
              {preview.map((value, index) => (
                <p
                  key={value}
                  className="ui-tabular"
                  style={{ color: index === 0 ? 'var(--ink)' : undefined }}
                >
                  {formatPreviewDate(value, timezone)}
                </p>
              ))}
            </div>
          </>
        )}
      </div>
    </div>
  )
}

function formatPreviewDate(value: string, timezone: string): string {
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return value
  const options: Intl.DateTimeFormatOptions = {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  }
  try {
    return date.toLocaleString([], timezone ? { ...options, timeZone: timezone } : options)
  } catch {
    return date.toLocaleString([], options)
  }
}

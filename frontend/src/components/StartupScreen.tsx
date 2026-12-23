import { useEffect, useState } from 'react'
import appLogo from '../assets/Logo.png'

/** Cover the incomplete chat UI until startup finishes, with an escape for slow launches. */
export function StartupScreen({ status, progress, onRetry, onContinue }: {
  status: string
  progress: number
  onRetry: () => void
  onContinue: () => void
}) {
  const [slow, setSlow] = useState(false)
  const percent = Math.round(Math.max(0, Math.min(100, progress)))

  useEffect(() => {
    const timer = window.setTimeout(() => setSlow(true), 20_000)
    return () => window.clearTimeout(timer)
  }, [])

  return (
    <main className="startup-screen">
      <div className="startup-card">
        <img src={appLogo} alt="Monaw" className="startup-logo" draggable={false} />
        <div style={{ width: 'min(15rem, 72vw)' }}>
          <div
            className="startup-progress"
            role="progressbar"
            aria-label="Loading Monaw"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={percent}
          >
            <div className="startup-progress-fill" style={{ width: `${percent}%` }} />
          </div>
          <div className="ui-mt-2 ui-flex ui-center ui-justify-between ui-gap-3 startup-status">
            <p role="status" className="ui-truncate ui-text-left">
              {slow ? 'Startup is taking longer than expected.' : status}
            </p>
            <span className="ui-shrink-0 ui-tabular">{percent}%</span>
          </div>
        </div>
        {slow && (
          <div className="ui-flex ui-wrap ui-justify-center ui-gap-3">
            <button type="button" className="st-btn st-btn-ghost" onClick={onContinue}>Open app</button>
            <button type="button" className="st-btn st-btn-secondary" onClick={onRetry}>Try again</button>
          </div>
        )}
      </div>
    </main>
  )
}

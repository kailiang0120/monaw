import { Icon, Spinner, type IconName } from '../../components/ui/Icon'
import type { SettingsPageId } from '../settings/settingsCopy'
import { EXAMPLE_PROMPT, type GuideStep, type StepState } from './readiness'

const STATE_ICON: Record<StepState, { icon: IconName | null; className: string; label: string }> = {
  ready: { icon: 'success', className: 'ui-accent-text', label: 'Ready' },
  action: { icon: 'warning', className: 'ui-warn-text', label: 'Needs setup' },
  problem: { icon: 'error', className: 'ui-danger-text', label: 'Problem' },
  checking: { icon: null, className: 'ui-ink-2', label: 'Checking' },
}

interface Props {
  required: GuideStep[]
  optional: GuideStep[]
  modelReady: boolean
  /** Running the example also waits for the backend and any active turn. */
  exampleDisabled: boolean
  onOpenSettings: (page: SettingsPageId) => void
  onRunExample: (prompt: string) => void
  onDismiss?: () => void
}

/** First-run checklist: reach one harmless successful task, then show what else is turned on. */
export function FirstRunGuide({ required, optional, modelReady, exampleDisabled, onOpenSettings, onRunExample, onDismiss }: Props) {
  return (
    <section
      aria-labelledby="first-run-title"
      className="ui-w-full ui-text-left"
      style={{ maxWidth: '42rem', userSelect: 'text' }}
    >
      <div className="ui-flex ui-center ui-justify-between ui-gap-3">
        <h2 id="first-run-title" className="section-label" style={{ margin: 0 }}>Get started</h2>
        {onDismiss && (
          <button type="button" onClick={onDismiss} className="ghost-button">
            Hide guide
          </button>
        )}
      </div>

      <ol className="ui-grid-2 ui-gap-2 ui-mt-2" style={{ listStyle: 'none', padding: 0, margin: 'var(--space-2) 0 0' }}>
        {required.map((step) => <StepRow key={step.id} step={step} onOpenSettings={onOpenSettings} />)}
        <li className="ui-flex ui-start ui-gap-2 ui-border ui-radius ui-bg-raised ui-px-3 ui-py-2">
          <Icon name="play" size={14} className="ui-shrink-0 ui-ink-2" style={{ marginTop: '2px' }} />
          <div className="ui-min-w-0 ui-flex-1">
            <p className="ui-text-s ui-font-medium ui-ink" style={{ margin: 0 }}>Try a first task</p>
            <p className="ui-text-s ui-ink-2" style={{ margin: '2px 0 0' }}>Summarize this workspace without changing any files.</p>
            {!modelReady && <p className="ui-text-s ui-ink-2" style={{ margin: '2px 0 0' }}>Connect a model first.</p>}
            <button
              type="button"
              title={EXAMPLE_PROMPT}
              disabled={!modelReady || exampleDisabled}
              onClick={() => onRunExample(EXAMPLE_PROMPT)}
              className="st-btn st-btn-secondary ui-mt-2"
            >
              Run example
            </button>
          </div>
        </li>
      </ol>

      {optional.length > 0 && (
        <>
          <h3 className="section-label ui-mt-3" style={{ margin: 'var(--space-3) 0 0' }}>Turned on</h3>
          <ul className="ui-grid-2 ui-gap-2 ui-mt-2" style={{ listStyle: 'none', padding: 0, margin: 'var(--space-2) 0 0' }}>
            {optional.map((step) => <StepRow key={step.id} step={step} onOpenSettings={onOpenSettings} />)}
          </ul>
        </>
      )}
    </section>
  )
}

function StepRow({ step, onOpenSettings }: { step: GuideStep; onOpenSettings: (page: SettingsPageId) => void }) {
  const { icon, className, label } = STATE_ICON[step.state]
  return (
    <li className="ui-flex ui-start ui-gap-2 ui-border ui-radius ui-bg-raised ui-px-3 ui-py-2">
      {icon
        ? <Icon name={icon} size={14} className={`ui-shrink-0 ${className}`} style={{ marginTop: '2px' }} />
        : <Spinner size={14} className={`ui-shrink-0 ${className}`} />}
      <div className="ui-min-w-0 ui-flex-1">
        <p className="ui-text-s ui-font-medium ui-ink" style={{ margin: 0 }}>
          {step.title}
          <span className="sr-only"> ({label})</span>
        </p>
        <p className="ui-break-words ui-text-s ui-ink-2" style={{ margin: '2px 0 0' }}>{step.detail}</p>
      </div>
      {step.settingsPage && step.actionLabel && (
        <button
          type="button"
          onClick={() => onOpenSettings(step.settingsPage!)}
          aria-label={`${step.actionLabel}: ${step.title}`}
          className="st-btn st-btn-secondary ui-shrink-0"
        >
          {step.actionLabel}
        </button>
      )}
    </li>
  )
}

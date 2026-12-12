import { AlertCircle, CheckCircle2, CircleDot, Loader2, Play, type LucideIcon } from 'lucide-react'

import type { SettingsPageId } from '../settings/settingsCopy'
import { EXAMPLE_PROMPT, type GuideStep, type StepState } from './readiness'

const STATE_ICON: Record<StepState, { icon: LucideIcon; className: string; label: string }> = {
  ready: { icon: CheckCircle2, className: 'text-accent-light', label: 'Ready' },
  action: { icon: CircleDot, className: 'text-st-warn', label: 'Needs setup' },
  problem: { icon: AlertCircle, className: 'text-st-danger', label: 'Problem' },
  checking: { icon: Loader2, className: 'animate-spin text-st-text-faint', label: 'Checking' },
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
    <section aria-labelledby="first-run-title" className="w-full max-w-2xl select-text text-left">
      <div className="flex items-center justify-between gap-3">
        <h2 id="first-run-title" className="text-xs font-semibold uppercase tracking-[0.1em] text-st-text-faint">Get started</h2>
        {onDismiss && (
          <button type="button" onClick={onDismiss} className="rounded-md px-1.5 py-0.5 text-[11px] text-st-text-faint hover:text-st-text focus:outline-none focus-visible:ring-2 focus-visible:ring-st-focus">
            Hide guide
          </button>
        )}
      </div>

      <ol className="mt-2 grid grid-cols-1 gap-2 sm:grid-cols-2">
        {required.map((step) => <StepRow key={step.id} step={step} onOpenSettings={onOpenSettings} />)}
        <li className="flex items-start gap-2.5 rounded-xl border border-st-border bg-st-surface px-3 py-2">
          <Play size={14} className="mt-0.5 shrink-0 text-st-text-faint" aria-hidden="true" />
          <div className="min-w-0 flex-1">
            <p className="text-[12px] font-medium text-st-text">Try a first task</p>
            <p className="mt-0.5 text-[11px] text-st-text-muted">Summarize this workspace without changing any files.</p>
            {!modelReady && <p className="mt-0.5 text-[11px] text-st-text-faint">Connect a model first.</p>}
            <button
              type="button"
              title={EXAMPLE_PROMPT}
              disabled={!modelReady || exampleDisabled}
              onClick={() => onRunExample(EXAMPLE_PROMPT)}
              className="mt-2 rounded-md border border-accent-border px-2 py-1 text-[11px] text-accent-light transition-colors hover:bg-accent-soft focus:outline-none focus-visible:ring-2 focus-visible:ring-st-focus disabled:cursor-not-allowed disabled:opacity-40"
            >
              Run example
            </button>
          </div>
        </li>
      </ol>

      {optional.length > 0 && (
        <>
          <h3 className="mt-3 text-[11px] font-medium uppercase tracking-[0.12em] text-st-text-faint">Turned on</h3>
          <ul className="mt-1.5 grid grid-cols-1 gap-2 sm:grid-cols-2">
            {optional.map((step) => <StepRow key={step.id} step={step} onOpenSettings={onOpenSettings} />)}
          </ul>
        </>
      )}
    </section>
  )
}

function StepRow({ step, onOpenSettings }: { step: GuideStep; onOpenSettings: (page: SettingsPageId) => void }) {
  const { icon: Icon, className, label } = STATE_ICON[step.state]
  return (
    <li className="flex items-start gap-2.5 rounded-xl border border-st-border bg-st-surface px-3 py-2">
      <Icon size={14} className={`mt-0.5 shrink-0 ${className}`} aria-hidden="true" />
      <div className="min-w-0 flex-1">
        <p className="text-[12px] font-medium text-st-text">
          {step.title}
          <span className="sr-only"> ({label})</span>
        </p>
        <p className="mt-0.5 break-words text-[11px] text-st-text-muted">{step.detail}</p>
      </div>
      {step.settingsPage && step.actionLabel && (
        <button
          type="button"
          onClick={() => onOpenSettings(step.settingsPage!)}
          aria-label={`${step.actionLabel}: ${step.title}`}
          className="shrink-0 rounded-md border border-st-border px-2 py-1 text-[11px] text-st-text-muted transition-colors hover:bg-st-hover hover:text-st-text focus:outline-none focus-visible:ring-2 focus-visible:ring-st-focus"
        >
          {step.actionLabel}
        </button>
      )}
    </li>
  )
}

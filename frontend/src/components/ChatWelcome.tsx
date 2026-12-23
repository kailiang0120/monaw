import type { ReactNode } from 'react'
import { Icon, type IconName } from './ui/Icon'
import startMascotImg from '../assets/mascots/idle.webp'
import stillMascotImg from '../assets/Logo.png'

const STARTER_PROMPTS: ReadonlyArray<{
  title: string
  subtitle: string
  prompt: string
  icon: IconName
}> = [
  {
    title: 'Summarize workspace',
    subtitle: 'Overview key files and structure',
    prompt: 'Summarize the key files and structure in this workspace.',
    icon: 'file',
  },
  {
    title: 'Draft & refine',
    subtitle: 'Write clear, concise copy',
    prompt: 'Help me draft a clear, concise message about ',
    icon: 'edit',
  },
  {
    title: 'Plan next steps',
    subtitle: 'Break down a goal into tasks',
    prompt: 'Break down my goal into a clear step-by-step plan: ',
    icon: 'checklist',
  },
  {
    title: 'Debug or build',
    subtitle: 'Review code or solve an issue',
    prompt: 'Review my code and help me improve or fix ',
    icon: 'code',
  },
]

export function ChatWelcomeHero({
  assistantLabel,
  emptyState,
  starterPrompts,
}: {
  assistantLabel: string
  emptyState?: ReactNode
  starterPrompts?: ReactNode
}) {
  const hasGuide = Boolean(emptyState)
  return (
    <div
      className="ui-col ui-center ui-w-full ui-mx-auto ui-text-center"
      style={{ maxWidth: '48rem', gap: hasGuide ? 'var(--space-3)' : 'var(--space-4)', userSelect: 'none' }}
    >
      <div className="ui-flex ui-center ui-justify-center">
        <picture>
          <source media="(prefers-reduced-motion: reduce)" srcSet={stillMascotImg} />
          <img
            src={startMascotImg}
            alt={assistantLabel}
            className="chat-welcome-logo"
            style={{ width: hasGuide ? '3.5rem' : '4.5rem', height: hasGuide ? '3.5rem' : '4.5rem', objectFit: 'contain' }}
            draggable={false}
          />
        </picture>
      </div>
      <div className="ui-stack-1">
        <h2
          className="chat-welcome-title"
          style={{ textWrap: 'balance', fontSize: hasGuide ? 'var(--text-l)' : 'var(--text-xl)' }}
        >
          What can I help you with?
        </h2>
        {!emptyState && (
          <p className="chat-welcome-sub">{assistantLabel} is ready.</p>
        )}
      </div>
      {emptyState}
      {!emptyState && starterPrompts}
    </div>
  )
}

export function StarterPrompts({
  disabled = false,
  onPickPrompt,
}: {
  disabled?: boolean
  onPickPrompt: (prompt: string) => void
}) {
  return (
    <div className="ui-mx-auto ui-mt-1 ui-w-full" style={{ maxWidth: '44rem' }}>
      <div className="chat-starter-grid" role="group" aria-label="Suggested prompts">
        {STARTER_PROMPTS.map(({ title, subtitle, prompt, icon }) => (
          <button
            key={title}
            type="button"
            disabled={disabled}
            onClick={() => onPickPrompt(prompt)}
            className="chat-starter-card"
          >
            <span className="chat-starter-icon">
              <Icon name={icon} size={14} />
            </span>
            <span className="ui-min-w-0 ui-flex-1">
              <span className="ui-block ui-text-control ui-font-medium ui-ink">{title}</span>
              <span className="ui-mt-1 ui-block ui-truncate ui-text-s ui-ink-2">{subtitle}</span>
            </span>
          </button>
        ))}
      </div>
    </div>
  )
}

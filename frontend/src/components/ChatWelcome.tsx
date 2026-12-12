import type { ReactNode } from 'react'
import { Code2, FileText, ListChecks, PenLine } from 'lucide-react'
import startMascotImg from '../assets/mascots/idle.webp'
import stillMascotImg from '../assets/Logo.png'

const STARTER_PROMPTS = [
  {
    title: 'Summarize workspace',
    subtitle: 'Overview key files and structure',
    prompt: 'Summarize the key files and structure in this workspace.',
    Icon: FileText,
  },
  {
    title: 'Draft & refine',
    subtitle: 'Write clear, concise copy',
    prompt: 'Help me draft a clear, concise message about ',
    Icon: PenLine,
  },
  {
    title: 'Plan next steps',
    subtitle: 'Break down a goal into tasks',
    prompt: 'Break down my goal into a clear step-by-step plan: ',
    Icon: ListChecks,
  },
  {
    title: 'Debug or build',
    subtitle: 'Review code or solve an issue',
    prompt: 'Review my code and help me improve or fix ',
    Icon: Code2,
  },
] as const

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
    <div className={`mx-auto flex w-full max-w-3xl select-none flex-col items-center text-center ${hasGuide ? 'gap-3' : 'gap-4'}`}>
      <div className="relative flex items-center justify-center">
        <div
          aria-hidden="true"
          className={`pointer-events-none absolute rounded-full opacity-60 blur-2xl ${hasGuide ? 'h-20 w-20' : 'h-28 w-28'}`}
          style={{ background: 'radial-gradient(circle, var(--st-accent-soft) 0%, transparent 72%)' }}
        />
        <picture className="relative">
          <source media="(prefers-reduced-motion: reduce)" srcSet={stillMascotImg} />
          <img
            src={startMascotImg}
            alt={assistantLabel}
            className={`object-contain drop-shadow-[0_8px_20px_rgba(79,122,43,0.16)] ${hasGuide ? 'h-14 w-14' : 'h-20 w-20'}`}
            draggable={false}
          />
        </picture>
      </div>
      <div className="space-y-1">
        <h2
          className={`font-semibold tracking-[-0.025em] text-st-text ${hasGuide ? 'text-xl sm:text-2xl' : 'text-2xl sm:text-[28px]'}`}
          style={{ textWrap: 'balance' }}
        >
          What can I help you with?
        </h2>
        {!emptyState && (
          <p className="text-[13px] text-st-text-faint">{assistantLabel} is ready.</p>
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
    <div className="mx-auto mt-1 w-full max-w-2xl">
      <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2" role="group" aria-label="Suggested prompts">
        {STARTER_PROMPTS.map(({ title, subtitle, prompt, Icon }) => (
          <button
            key={title}
            type="button"
            disabled={disabled}
            onClick={() => onPickPrompt(prompt)}
            className="chat-starter-card"
          >
            <span className="mt-0.5 inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border border-st-border bg-st-muted text-st-text-muted">
              <Icon size={14} aria-hidden="true" />
            </span>
            <span className="min-w-0 flex-1">
              <span className="block text-[13px] font-medium text-st-text">{title}</span>
              <span className="mt-0.5 block truncate text-[12px] text-st-text-faint">{subtitle}</span>
            </span>
          </button>
        ))}
      </div>
    </div>
  )
}

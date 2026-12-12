import { useState } from 'react'
import { CheckCircle2, Clock, Infinity, Shield, ShieldCheck, ShieldX } from 'lucide-react'
import { resolveAccessGrant } from '../lib/api/accessGrants'
import { ApiError } from '../lib/api/client'
import type { AccessGrantDecision } from '../lib/api/types'
import type { AccessGrantNotice } from '../hooks/useChat'

interface Props {
  ticket: AccessGrantNotice
  onResolved: () => void
}

export function AccessGrantCard({ ticket, onResolved }: Props) {
  const [resolving, setResolving] = useState(false)
  const [error, setError] = useState('')

  const handleDecision = async (decision: AccessGrantDecision) => {
    setResolving(true)
    setError('')
    try {
      await resolveAccessGrant(ticket.ticket_id, decision)
      onResolved()
    } catch (resolveError) {
      if (resolveError instanceof ApiError && resolveError.status === 404) {
        // Already answered, expired, or replaced: move on to whatever is still pending.
        onResolved()
        return
      }
      // Keep the card so the user can retry; closing it would leave the run waiting silently.
      setError('Could not send your decision. Try again or dismiss.')
    } finally {
      setResolving(false)
    }
  }

  const typeLabel = ticket.target_type === 'app' ? 'Application' : 'Path'
  const TypeIcon = ticket.target_type === 'app' ? Shield : ShieldCheck
  const requested = `${ticket.requested_access ? `${ticket.requested_access} · ` : ''}${ticket.display_name}`
  const detail = [
    ticket.target_identifier !== ticket.display_name ? ticket.target_identifier : '',
    ticket.action_context,
  ].filter(Boolean).join(' — ')

  return (
    <div className="bg-transparent px-4 pt-2">
      <section
        aria-label="Access required"
        className="panel mx-auto flex max-w-3xl animate-slide-up flex-wrap items-center gap-x-3 gap-y-2 rounded-xl px-4 py-2.5"
      >
        <div className="flex min-w-0 flex-1 basis-64 items-start gap-2.5">
          <TypeIcon size={15} className="mt-0.5 shrink-0 text-st-warn" aria-hidden />
          <div className="min-w-0 text-xs">
            <p className="flex min-w-0 items-baseline gap-1.5">
              <span className="shrink-0 font-medium text-st-warn">{typeLabel} access</span>
              <span className="truncate font-mono text-st-text" title={requested}>{requested}</span>
            </p>
            {detail && (
              <p className="mt-0.5 truncate text-[11px] text-st-text-faint" title={detail}>{detail}</p>
            )}
            {error && (
              <p className="mt-0.5 text-[11px] text-st-danger" role="alert">
                {error}{' '}
                <button type="button" onClick={onResolved} className="underline hover:opacity-80">
                  Dismiss
                </button>
              </p>
            )}
          </div>
        </div>

        <div className="flex min-w-0 flex-wrap items-center gap-1.5">
          <DecisionButton
            icon={Clock}
            label="Allow once"
            disabled={resolving}
            onClick={() => handleDecision('once')}
          />
          <DecisionButton
            icon={CheckCircle2}
            label="This session"
            disabled={resolving}
            onClick={() => handleDecision('session')}
          />
          <DecisionButton
            icon={Infinity}
            label="Always"
            disabled={resolving}
            onClick={() => handleDecision('always')}
            tone="emerald"
          />
          <DecisionButton
            icon={ShieldX}
            label="Deny"
            disabled={resolving}
            onClick={() => handleDecision('deny')}
            tone="red"
          />
        </div>
      </section>
    </div>
  )
}

function DecisionButton({
  icon: Icon,
  label,
  disabled,
  onClick,
  tone = 'neutral',
}: {
  icon: typeof Clock
  label: string
  disabled: boolean
  onClick: () => void
  tone?: 'neutral' | 'emerald' | 'red'
}) {
  const toneClass = {
    neutral: 'border-st-border bg-st-sunken text-st-text hover:bg-st-hover',
    emerald: 'border-st-ok-border bg-st-ok-soft text-st-ok hover:border-st-ok',
    red: 'border-st-danger-border bg-st-danger-soft text-st-danger hover:border-st-danger',
  }[tone]

  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      className={`flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-xs font-medium transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-st-focus disabled:opacity-50 ${toneClass}`}
    >
      <Icon size={12} aria-hidden />
      {label}
    </button>
  )
}

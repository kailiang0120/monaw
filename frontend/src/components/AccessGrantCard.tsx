import { useState } from 'react'
import { Icon, type IconName } from './ui/Icon'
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
  const typeIcon: IconName = ticket.target_type === 'app' ? 'shield' : 'folder'
  const requested = `${ticket.requested_access ? `${ticket.requested_access} · ` : ''}${ticket.display_name}`
  const detail = [
    ticket.target_identifier !== ticket.display_name ? ticket.target_identifier : '',
    ticket.action_context,
  ].filter(Boolean).join(' — ')

  return (
    <div className="ui-px-4" style={{ paddingTop: 'var(--space-2)' }}>
      <section
        aria-label="Access required"
        className="action-card ui-mx-auto ui-flex ui-wrap ui-center ui-gap-3"
        style={{ maxWidth: '48rem', marginBlock: 0 }}
      >
        <div className="ui-flex ui-min-w-0 ui-flex-1 ui-start ui-gap-2" style={{ flexBasis: '16rem' }}>
          <Icon name={typeIcon} size={15} className="ui-shrink-0 ui-warn-text" style={{ marginTop: 2 }} />
          <div className="ui-min-w-0 ui-text-s">
            <p className="ui-flex ui-min-w-0 ui-baseline ui-gap-1">
              <span className="ui-shrink-0 ui-font-medium ui-warn-text">{typeLabel} access</span>
              <span className="ui-truncate ui-mono ui-ink" title={requested}>{requested}</span>
            </p>
            {detail && (
              <p className="ui-mt-1 ui-truncate ui-ink-2" title={detail}>{detail}</p>
            )}
            {error && (
              <p className="ui-mt-1 ui-danger-text ui-flex ui-center ui-gap-2" role="alert">
                <span>{error}</span>
                <button
                  type="button"
                  onClick={onResolved}
                  className="st-btn st-btn-ghost"
                  style={{ height: 22, paddingInline: 'var(--space-2)' }}
                >
                  Dismiss
                </button>
              </p>
            )}
          </div>
        </div>

        <div className="ui-flex ui-min-w-0 ui-wrap ui-center ui-gap-1">
          <DecisionButton
            icon="clock"
            label="Allow once"
            disabled={resolving}
            onClick={() => handleDecision('once')}
          />
          <DecisionButton
            icon="success"
            label="This session"
            disabled={resolving}
            onClick={() => handleDecision('session')}
          />
          <DecisionButton
            icon="repeat"
            label="Always"
            disabled={resolving}
            onClick={() => handleDecision('always')}
            tone="emerald"
          />
          <DecisionButton
            icon="block"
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
  icon,
  label,
  disabled,
  onClick,
  tone = 'neutral',
}: {
  icon: IconName
  label: string
  disabled: boolean
  onClick: () => void
  tone?: 'neutral' | 'emerald' | 'red'
}) {
  const toneClass = {
    neutral: 'st-btn st-btn-secondary',
    emerald: 'st-btn st-btn-primary',
    red: 'st-btn st-btn-danger',
  }[tone]

  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      className={toneClass}
    >
      <Icon name={icon} size={12} />
      {label}
    </button>
  )
}

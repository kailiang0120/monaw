import type { BrowserActionOutcome } from '../lib/browserAction'

export function BrowserVerificationStatus({ outcome, detail = false }: { outcome?: BrowserActionOutcome; detail?: boolean }) {
  if (!outcome) return null
  const labels = { executed: 'Dispatched · not verified', verified: 'Verified', failed: 'Verification failed', uncertain: 'Outcome uncertain', needs_review: 'Needs review' }
  return (
    <span className={`ui-text-s ${outcome.status === 'verified' ? 'ui-ok-text' : 'ui-warn-text'}`}>
      {labels[outcome.status]}
      {detail && outcome.status !== 'verified' && (
        <span className="ui-mt-1 ui-block ui-ink-2">
          {outcome.status === 'executed'
            ? 'The command was dispatched. The intended page change has not been confirmed.'
            : 'Inspect the current page before retrying. The action may already have taken effect.'}
        </span>
      )}
      {detail && outcome.recovery?.reason_code && (
        <span className="ui-mt-1 ui-block ui-ink-2">{outcome.recovery.reason_code.replace(/_/g, ' ')}</span>
      )}
    </span>
  )
}

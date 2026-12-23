import { useEffect, useState } from 'react'
import type { ActionDescriptor } from '../lib/api/types'
import { fetchApprovalPreview } from '../lib/api/approvals'

/** Show public action facts and a separate authenticated preview while approval is pending. */
export function ActionApprovalCard({
  action,
  ticketId,
  onPreviewReady,
}: {
  action?: ActionDescriptor
  ticketId?: string
  onPreviewReady?: (ready: boolean) => void
}) {
  const [preview, setPreview] = useState<Record<string, unknown> | null>(null)
  const [error, setError] = useState('')
  useEffect(() => {
    let active = true
    setPreview(null)
    setError('')
    onPreviewReady?.(false)
    if (ticketId && action?.preview_required) {
      void fetchApprovalPreview(ticketId)
        .then((result) => {
          if (!active) return
          if (result.authorization_binding !== action.authorization_binding)
            throw new Error('Changed action')
          setPreview(result.parameters)
          onPreviewReady?.(true)
        })
        .catch(() => {
          if (active)
            setError(
              'Action details are unavailable. Reject this request and ask the agent to try again.',
            )
        })
    }
    return () => {
      active = false
    }
  }, [ticketId, action?.preview_required, action?.authorization_binding, onPreviewReady])
  if (!action?.action_id) return null
  const scope = action.data_scope
  const target = action.target
  const destination = action.destination || target?.origin || target?.app || target?.server_id
  const effects: Record<string, string> = {
    none: 'Reads information',
    local_mutation: 'Changes local state',
    external_mutation: 'May send data or change the remote service',
    irreversible: 'May permanently change or remove data',
    unknown: 'Effects cannot be fully inspected before execution',
  }
  return (
    <div className="action-card action-card--warn ui-stack-2 ui-text-s ui-ink" style={{ padding: 'var(--space-3)' }}>
      <dl className="ui-grid ui-gap-2" style={{ gridTemplateColumns: 'auto 1fr', margin: 0 }}>
        <dt className="ui-ink-2">Action</dt>
        <dd className="ui-break-words" style={{ margin: 0 }}>{action.action_kind.replace(/_/g, ' ')}</dd>
        <dt className="ui-ink-2">Destination</dt>
        <dd className="ui-break-all" style={{ margin: 0 }}>{destination || 'Not known'}</dd>
        {!!action.also_sends_to?.length && (
          <>
            <dt className="ui-ink-2">Also sends to</dt>
            <dd className="ui-break-all" style={{ margin: 0 }}>{action.also_sends_to.join(', ')}</dd>
          </>
        )}
        {target?.page_id !== undefined && (
          <>
            <dt className="ui-ink-2">Tab</dt>
            <dd style={{ margin: 0 }}>{target.page_id}</dd>
          </>
        )}
        {action.side_effect && (
          <>
            <dt className="ui-ink-2">Effect</dt>
            <dd className="ui-break-words" style={{ margin: 0 }}>
              {effects[action.side_effect] || action.side_effect.replace(/_/g, ' ')}
            </dd>
          </>
        )}
        {!!scope?.file_count && (
          <>
            <dt className="ui-ink-2">Files</dt>
            <dd style={{ margin: 0 }}>
              {scope.file_count} selected
              {scope.size_bytes !== undefined
                ? ` · ${scope.size_bytes.toLocaleString()} bytes`
                : ''}
            </dd>
          </>
        )}
      </dl>
      {ticketId && action.preview_required && (
        <section aria-label="Action details" className="ui-stack-2">
          {preview ? (
            <>
              <dl
                className="ui-stack-2 ui-overflow-y-auto ui-radius ui-bg-sunken ui-p-3"
                style={{ maxHeight: '16rem', margin: 0 }}
              >
                {Object.entries(preview).map(([key, value]) => (
                  <div key={key}>
                    <dt className="st-label" style={{ textTransform: 'capitalize' }}>{key.replace(/_/g, ' ')}</dt>
                    <dd style={{ margin: 0 }}>
                      <pre className="ui-pre-wrap ui-break-all ui-mono ui-text-s" style={{ margin: 0 }}>
                        {typeof value === 'string' ? value : JSON.stringify(value, null, 2)}
                      </pre>
                    </dd>
                  </div>
                ))}
              </dl>
              <p className="st-hint">Known secrets and environment values are hidden.</p>
            </>
          ) : (
            <p role={error ? 'alert' : 'status'} className="st-desc">
              {error || 'Loading action details…'}
            </p>
          )}
        </section>
      )}
      {!!Object.keys(action.connector_preview || {}).length && (
        <dl
          aria-label="GitHub action details"
          className="ui-stack-2 ui-overflow-y-auto ui-radius ui-bg-sunken ui-p-3 ui-ink"
          style={{ maxHeight: '16rem', margin: 0 }}
        >
          {Object.entries(action.connector_preview || {}).map(([key, value]) => (
            <div key={key}>
              <dt className="ui-font-medium" style={{ textTransform: 'capitalize' }}>{key.replace(/_/g, ' ')}</dt>
              <dd className="ui-pre-wrap ui-break-words" style={{ margin: 0 }}>{String(value)}</dd>
            </div>
          ))}
        </dl>
      )}
      {!!scope?.files?.length && (
        <ul className="ui-stack-1 ui-break-all" aria-label="Selected files" style={{ listStyle: 'none', margin: 0, padding: 0 }}>
          {scope.files.map((file, i) => (
            <li key={i}>
              {file.name || file.path?.split(/[\\/]/).pop() || 'Selected file'}
              {file.size_bytes !== undefined ? ` (${file.size_bytes.toLocaleString()} bytes)` : ''}
            </li>
          ))}
        </ul>
      )}
      {action.opaque ? (
        <p className="ui-warn-text">
          Monaw cannot see everything this action does. Approving lets it run once; it does not
          limit what it sends or where.
        </p>
      ) : (
        <p className="ui-ink-2">
          Approval applies once to this action and destination. Changed details require a new check.
          {action.side_effect === 'external_mutation' &&
            action.target?.page_id !== undefined &&
            ' Scripts on the page can still change what is sent after you approve.'}
        </p>
      )}
      {action.human_only && (
        <p className="ui-warn-text">
          This action needs your decision. Its external effects may not be reversible.
        </p>
      )}
    </div>
  )
}

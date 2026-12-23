import { useState, type ReactNode } from 'react'

/** Fold lengthy historical text while keeping it searchable and keyboard accessible. */
export function FoldableMessage({
  content,
  eligible,
  children,
}: {
  content: string
  eligible: boolean
  children: ReactNode
}) {
  const [expanded, setExpanded] = useState(false)
  const isLong = content.length > 1600 || content.split('\n').length > 20
  if (!eligible || !isLong) return <>{children}</>

  const preview = content.trim().replace(/\s+/g, ' ').slice(0, 220)
  return (
    <details className="message-fold" open={expanded} onToggle={(event) => setExpanded(event.currentTarget.open)}>
      <summary
        className="ui-radius ui-py-1 ui-text-s"
        style={{ cursor: 'pointer', listStyle: 'none' }}
      >
        <span className="message-fold-label">{expanded ? 'Show less' : 'Show full message'}</span>
        {!expanded && (
          <span
            className="ui-mt-1 ui-block ui-break-words ui-text-s ui-font-regular"
            style={{ opacity: 0.9 }}
          >
            {preview}…
          </span>
        )}
      </summary>
      <div style={{ paddingTop: 'var(--space-1)' }}>{children}</div>
    </details>
  )
}

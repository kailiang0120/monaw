import type { CSSProperties } from 'react'

interface UnifiedDiffProps {
  text: string
  label: string
  className?: string
  style?: CSSProperties
  compact?: boolean
}

/** Keep the original diff text selectable, with theme-aware line highlighting. */
export function UnifiedDiff({ text, label, className = '', style, compact = true }: UnifiedDiffProps) {
  let before = 0
  let after = 0
  const lines = text.split('\n')
  return (
    <pre
      aria-label={label}
      className={`diff-table ui-pre-wrap ui-break-words ui-py-2 ui-ink-2 ${className}`.trim()}
      style={{
        margin: 0,
        overflow: 'auto',
        fontSize: compact ? 'var(--text-s)' : undefined,
        lineHeight: 1.5,
        ...style,
      }}
    >
      {lines.map((line, index) => {
        const hunk = /^@@ -\d+(?:,(\d+))? \+\d+(?:,(\d+))? @@/.exec(line)
        let kind = 'context'
        if (hunk) {
          before = Number(hunk[1] ?? 1)
          after = Number(hunk[2] ?? 1)
          kind = 'hunk'
        } else {
          const inHunk = before > 0 || after > 0
          if (line.startsWith('+') && (inHunk || !line.startsWith('+++ '))) {
            kind = 'added'
            after = Math.max(0, after - 1)
          } else if (line.startsWith('-') && (inHunk || !line.startsWith('--- '))) {
            kind = 'removed'
            before = Math.max(0, before - 1)
          } else if (inHunk && line.startsWith(' ')) {
            before = Math.max(0, before - 1)
            after = Math.max(0, after - 1)
          }
        }
        const lineClass = kind === 'added'
          ? 'diff-line--add'
          : kind === 'removed'
            ? 'diff-line--del'
            : kind === 'hunk'
              ? 'diff-line--hunk'
              : ''
        return (
          <span key={index} className={`ui-block ui-px-3 ${lineClass}`.trim()}>
            {line}{index < lines.length - 1 ? '\n' : ''}
          </span>
        )
      })}
    </pre>
  )
}

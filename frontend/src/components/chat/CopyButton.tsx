import { useEffect, useRef, useState } from 'react'
import { Icon } from '../ui/Icon'
import { writeClipboardText } from '../../lib/clipboard'

/** Compact clipboard button with transient confirmation and error feedback. */
export function CopyButton({
  text,
  label,
  copiedLabel = 'Copied',
  className = '',
}: {
  text: string
  label: string
  copiedLabel?: string
  className?: string
}) {
  const [state, setState] = useState<'idle' | 'copied' | 'error'>('idle')
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  useEffect(() => () => {
    if (timerRef.current !== null) clearTimeout(timerRef.current)
  }, [])

  const handleCopy = async () => {
    if (timerRef.current !== null) {
      clearTimeout(timerRef.current)
      timerRef.current = null
    }
    try {
      await writeClipboardText(text)
      setState('copied')
      timerRef.current = setTimeout(() => {
        timerRef.current = null
        setState('idle')
      }, 2000)
    } catch {
      setState('error')
      timerRef.current = setTimeout(() => {
        timerRef.current = null
        setState('idle')
      }, 2500)
    }
  }

  const accessibleLabel = state === 'copied'
    ? copiedLabel
    : state === 'error'
      ? 'Copy failed'
      : label

  return (
    <button
      type="button"
      onClick={() => void handleCopy()}
      aria-label={accessibleLabel}
      title={accessibleLabel}
      className={`${state === 'idle' ? 'icon-btn' : 'st-btn st-btn-ghost'} ${className}`.trim()}
    >
      {state === 'copied' ? (
        <>
          <Icon name="check" size={14} className="ui-ok-text" />
          <span className="ui-ok-text">Copied</span>
        </>
      ) : state === 'error' ? (
        <span role="status" className="ui-danger-text">Copy failed</span>
      ) : (
        <Icon name="copy" size={14} />
      )}
    </button>
  )
}

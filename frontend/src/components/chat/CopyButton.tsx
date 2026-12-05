import { useEffect, useRef, useState } from 'react'
import { Check, Copy } from 'lucide-react'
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
      className={`inline-flex h-6 items-center gap-1 rounded-md px-1.5 text-[11px] font-medium text-st-text-faint transition-colors hover:bg-st-hover hover:text-st-text focus:outline-none focus-visible:ring-2 focus-visible:ring-st-focus ${className}`}
    >
      {state === 'copied' ? (
        <>
          <Check size={12} className="text-st-ok" aria-hidden="true" />
          <span className="text-st-ok">Copied</span>
        </>
      ) : state === 'error' ? (
        <span role="status" className="text-st-danger">Copy failed</span>
      ) : (
        <Copy size={12} aria-hidden="true" />
      )}
    </button>
  )
}

import { forwardRef, type TextareaHTMLAttributes } from 'react'
import { X } from 'lucide-react'
import { ConnectorIcon } from './ConnectorIcon'

export interface ComposerConnector {
  providerId: string
  label: string
}

interface Props extends TextareaHTMLAttributes<HTMLTextAreaElement> {
  connectors: ComposerConnector[]
  onRemoveConnector: (providerId: string) => void
}

/** Keep connector selections as removable tokens alongside the editable task. */
export const ComposerInput = forwardRef<HTMLTextAreaElement, Props>(function ComposerInput(
  { connectors, onRemoveConnector, disabled, className = '', ...textareaProps },
  ref,
) {
  return (
    <div className="flex min-w-0 flex-wrap items-start gap-x-2 gap-y-1.5">
      {connectors.map((connector) => (
        <span key={connector.providerId} className="inline-flex h-7 max-w-full shrink-0 items-center gap-1.5 rounded-lg border border-accent-border bg-accent-soft pl-2 pr-1 text-xs font-medium text-accent-light">
          <span className="inline-flex h-4 w-4 shrink-0 items-center justify-center [&>*]:h-4 [&>*]:w-4">
            <ConnectorIcon providerId={connector.providerId} />
          </span>
          <span className="min-w-0 truncate">{connector.label}</span>
          <button
            type="button"
            aria-label={`Remove ${connector.label} connector`}
            title={`Remove ${connector.label}`}
            disabled={disabled}
            onClick={() => onRemoveConnector(connector.providerId)}
            className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-md text-st-text-muted hover:bg-st-hover hover:text-st-text focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent-border disabled:opacity-50"
          >
            <X size={12} aria-hidden="true" />
          </button>
        </span>
      ))}
      <textarea
        {...textareaProps}
        ref={ref}
        disabled={disabled}
        className={`chat-composer-input min-h-9 max-h-44 min-w-0 flex-1 basis-40 resize-none bg-transparent py-1 text-[14.5px] leading-relaxed outline-none disabled:opacity-50 ${className}`}
      />
    </div>
  )
})

import { forwardRef, type TextareaHTMLAttributes } from 'react'
import { Icon } from './ui/Icon'
import { ConnectorIcon } from './ConnectorIcon'

export interface ComposerConnector {
  providerId: string
  label: string
  /** Set when this is a skill instead of a connected app. */
  skill?: string
}

interface Props extends TextareaHTMLAttributes<HTMLTextAreaElement> {
  connectors: ComposerConnector[]
  onRemoveConnector: (providerId: string) => void
}

/** Keep app and skill selections as removable tokens alongside the editable task. */
export const ComposerInput = forwardRef<HTMLTextAreaElement, Props>(function ComposerInput(
  { connectors, onRemoveConnector, disabled, className = '', ...textareaProps },
  ref,
) {
  return (
    <div className="ui-flex ui-min-w-0 ui-wrap ui-start ui-gap-2">
      {connectors.map((connector) => (
        <span key={connector.providerId} className="composer-connector-chip ui-max-w-full ui-shrink-0">
          <span className="ui-inline-flex ui-shrink-0 ui-center ui-justify-center" style={{ width: 16, height: 16 }}>
            {connector.skill ? <Icon name="plugin" size={13} /> : <ConnectorIcon providerId={connector.providerId} />}
          </span>
          <span className="ui-min-w-0 ui-truncate">{connector.label}</span>
          <button
            type="button"
            aria-label={`Remove ${connector.label} ${connector.skill ? 'skill' : 'connector'}`}
            title={`Remove ${connector.label}`}
            disabled={disabled}
            onClick={() => onRemoveConnector(connector.providerId)}
            className="icon-btn ui-shrink-0"
            style={{ width: 18, height: 18, border: 0 }}
          >
            <Icon name="close" size={11} />
          </button>
        </span>
      ))}
      <textarea
        {...textareaProps}
        ref={ref}
        disabled={disabled}
        className={className ? `chat-composer-input ui-min-w-0 ui-flex-1 ${className}` : 'chat-composer-input ui-min-w-0 ui-flex-1'}
        style={{ flexBasis: '10rem' }}
      />
    </div>
  )
})

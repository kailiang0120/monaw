import { useId } from 'react'
import { Icon } from '../../../components/ui/Icon'
import { Dropdown } from '../../../components/Dropdown'
import {
  CONNECTION_PORTAL_OPTIONS,
  CONNECTION_PORTALS,
  CONNECTION_SECRET_FIELDS,
  type ConnectionPortalId,
  type ConnectionSecretId,
  type ConnectionSecretStatuses,
  type ConnectionSecretValues,
} from './connectionPortalConfig'

interface Props {
  selectedPortal: ConnectionPortalId
  values: ConnectionSecretValues
  statuses: ConnectionSecretStatuses
  clearedSecrets?: Set<ConnectionSecretId>
  showSecrets: boolean
  onPortalChange: (portal: ConnectionPortalId) => void
  onSecretChange: (secret: ConnectionSecretId, value: string) => void
  onClearSecret?: (secret: ConnectionSecretId) => void
  onUndoClearSecret?: (secret: ConnectionSecretId) => void
  onToggleSecrets: () => void
}

export function ConnectionPortalPanel({
  selectedPortal,
  values,
  statuses,
  clearedSecrets,
  showSecrets,
  onPortalChange,
  onSecretChange,
  onClearSecret,
  onUndoClearSecret,
  onToggleSecrets,
}: Props) {
  const portal = CONNECTION_PORTALS.find((item) => item.id === selectedPortal) ?? CONNECTION_PORTALS[0]

  return (
    <div className="ui-stack-4">
      <div className="ui-stack-1">
        <span className="st-group-label" style={{ paddingInline: 0 }}>Service</span>
        <Dropdown<ConnectionPortalId>
          value={portal.id}
          options={CONNECTION_PORTAL_OPTIONS}
          onChange={onPortalChange}
          ariaLabel="Portal"
        />
      </div>

      <p className="st-hint">{portal.description}</p>

      {portal.secretIds.map((secret) => {
        const field = CONNECTION_SECRET_FIELDS[secret]
        return (
          <SecretField
            key={secret}
            label={field.label}
            statusLabel={field.statusLabel}
            placeholder={field.placeholder}
            value={values[secret]}
            saved={statuses[secret]}
            pendingClear={Boolean(clearedSecrets?.has(secret))}
            show={showSecrets}
            onChange={(value) => onSecretChange(secret, value)}
            onDelete={() => (onClearSecret ? onClearSecret(secret) : onSecretChange(secret, ''))}
            onUndoDelete={onUndoClearSecret ? () => onUndoClearSecret(secret) : undefined}
            onToggle={onToggleSecrets}
          />
        )
      })}

      <p className="st-hint">
        Credentials are encrypted. Saved values stay hidden.
      </p>
    </div>
  )
}

/** Edit one stored credential without ever showing its saved value. */
export function SecretField({
  label,
  statusLabel,
  placeholder,
  value,
  saved,
  pendingClear,
  show,
  onChange,
  onDelete,
  onUndoDelete,
  onToggle,
}: {
  label: string
  statusLabel: string
  placeholder: string
  value: string
  saved: boolean
  pendingClear: boolean
  show: boolean
  onChange: (value: string) => void
  onDelete: () => void
  onUndoDelete?: () => void
  onToggle: () => void
}) {
  const inputId = useId()
  return (
    <div className="ui-stack-2">
      <div className="ui-flex ui-center ui-gap-1">
        <label className="st-label" htmlFor={inputId}>{label}</label>
        {saved && !pendingClear ? (
          <Icon name="check" size={13} className="ui-ok-text" />
        ) : (
          <Icon name="minus" size={13} className="ui-ink-2" />
        )}
        <span className="sr-only">{statusLabel}: {saved && !pendingClear ? 'yes' : 'no'}</span>
      </div>
      <div className="ui-relative">
        <input
          id={inputId}
          name={inputId}
          type={show ? 'text' : 'password'}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          placeholder={placeholder}
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          className="st-input st-input-with-action"
        />
        <button
          type="button"
          onClick={onToggle}
          className="st-btn st-btn-icon st-input-action"
          style={{ border: 0, background: 'transparent' }}
          aria-label={show ? 'Hide secret' : 'Show secret'}
          aria-pressed={show}
        >
          <Icon name={show ? 'eye-off' : 'eye'} size={15} />
        </button>
      </div>
      {pendingClear ? (
        <div className="ui-flex ui-center ui-gap-2 ui-text-s ui-warn-text">
          <span>Will clear on save</span>
          {onUndoDelete && (
            <button type="button" onClick={onUndoDelete} className="model-picker-retry">
              Undo
            </button>
          )}
        </div>
      ) : saved && !value && (
        <div>
          <button
            type="button"
            onClick={onDelete}
            className="st-btn st-btn-ghost ui-danger-text"
            aria-label={`Remove stored ${label}`}
          >
            Clear saved credential
          </button>
        </div>
      )}
    </div>
  )
}

import { useId } from 'react'
import { Check, Eye, EyeOff, Minus } from 'lucide-react'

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
    <div className="space-y-4">
      <div className="space-y-1.5">
        <span className="st-group-label">Service</span>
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

function SecretField({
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
    <div className="space-y-1.5">
      <div className="flex items-center gap-1.5">
        <label className="st-label" htmlFor={inputId}>{label}</label>
        {saved && !pendingClear ? (
          <Check size={11} style={{ color: 'var(--st-ok)' }} strokeWidth={3} aria-hidden="true" />
        ) : (
          <Minus size={11} style={{ color: 'var(--st-text-faint)' }} strokeWidth={3} aria-hidden="true" />
        )}
        <span className="sr-only">{statusLabel}: {saved && !pendingClear ? 'yes' : 'no'}</span>
      </div>
      <div className="relative">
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
          className="st-btn st-btn-ghost st-btn-icon st-input-action"
          aria-label={show ? 'Hide secret' : 'Show secret'}
          aria-pressed={show}
        >
          {show ? <EyeOff size={14} aria-hidden="true" /> : <Eye size={14} aria-hidden="true" />}
        </button>
      </div>
      {pendingClear ? (
        <div className="flex items-center gap-2 text-[11px]" style={{ color: 'var(--st-warn)' }}>
          <span>Will clear on save</span>
          {onUndoDelete && (
            <button
              type="button"
              onClick={onUndoDelete}
              className="hover:underline focus:outline-none focus-visible:underline"
              style={{ color: 'var(--st-accent-text)' }}
            >
              Undo
            </button>
          )}
        </div>
      ) : saved && !value && (
        <button
          type="button"
          onClick={onDelete}
          className="text-[11px] hover:underline focus:outline-none focus-visible:underline"
          style={{ color: 'var(--st-danger)' }}
          aria-label={`Remove stored ${label}`}
        >
          Clear saved credential
        </button>
      )}
    </div>
  )
}

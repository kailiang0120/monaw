import { useId } from 'react'
import { Icon, Spinner } from './ui/Icon'
import type { ModelOptions } from '../lib/api/types'
import {
  connectionGroupLabel,
  isRemovedService,
  isUnofferedModel,
  modelLabel,
  modelSelectionKey,
  modelUnavailableReason,
  reasoningEffortsForProvider,
  selectModel,
  toolLimitLabel,
  type ModelSelection,
} from '../lib/modelSelection'
import { Dropdown, type DropdownOption } from './Dropdown'

interface Props {
  value: ModelSelection
  catalog: ModelOptions
  onChange: (selection: ModelSelection) => void
  disabled?: boolean
  loading?: boolean
  onRetry?: () => void
  label?: string
  compact?: boolean
  followDefault?: boolean
  onFollowDefault?: () => void
}

/** Share the global dropdown, catalog labels, and capabilities across screens. */
export function ModelPicker({
  value,
  catalog,
  onChange,
  disabled,
  loading = false,
  onRetry,
  label = 'Model',
  compact = false,
  followDefault = false,
  onFollowDefault,
}: Props) {
  const id = useId()
  const selectedKey = modelSelectionKey(value)
  const choices = catalog.providers.flatMap((connection) => connection.models.map((model_name) => {
    const selection = { provider: connection.id, model_name }
    return {
      selection,
      value: modelSelectionKey(selection),
      label: modelLabel(selection, catalog),
      group: connectionGroupLabel(connection),
      disabled: connection.available === false,
      limit: toolLimitLabel(selection, catalog),
    }
  }))
  const selectedListed = choices.some((choice) => choice.value === selectedKey)
  const selectedConnection = catalog.providers.find((connection) => connection.id === value.provider)
  const removed = isRemovedService(value.provider, catalog)
  const missingLabel = !selectedConnection
    ? 'catalog unavailable'
    : selectedConnection.available === false ? 'unavailable'
      : isUnofferedModel(value, catalog) ? 'your saved choice' : 'not listed'
  const options: DropdownOption<string>[] = choices.map(({ limit, ...choice }) => ({
    ...choice,
    label: `${choice.label}${limit ? ` · ${limit}` : ''}${choice.disabled ? ' · unavailable' : ''}`,
    shortLabel: `${choice.label}${limit ? ` · ${limit}` : ''}`,
  }))
  if (!selectedListed) {
    options.unshift({
      value: selectedKey,
      label: removed ? modelLabel(value, catalog) : `${selectedConnection ? modelLabel(value, catalog) : value.model_name} · ${missingLabel}`,
      shortLabel: modelLabel(value, catalog),
      disabled: true,
    })
  }
  if (onFollowDefault) {
    options.unshift({ value: 'default', label: 'Follow the default model', alwaysVisible: true })
  }
  const efforts = reasoningEffortsForProvider(value.provider, value.model_name, catalog)
  const reason = loading || followDefault ? '' : modelUnavailableReason(value, catalog)
  const displayValue = followDefault ? 'default' : selectedKey
  const displayOptions = loading ? [{ value: displayValue, label: 'Loading models…' }] : options
  const title = loading ? 'Loading models…'
    : followDefault ? 'Follow the default model'
      : selectedConnection ? modelLabel(value, catalog) : value.model_name
  const effortOptions: DropdownOption<ModelSelection['reasoning_effort']>[] = efforts.map((effort) => ({
    value: effort,
    // Codex shows "low" as Light, so a ChatGPT sign-in uses the same word.
    label: effort === 'xhigh' ? 'Extra high' : effort === 'low' && value.provider === 'codex' ? 'Light' : effort[0].toUpperCase() + effort.slice(1),
  }))
  if (!efforts.includes(value.reasoning_effort)) {
    effortOptions.unshift({ value: value.reasoning_effort, label: `${value.reasoning_effort} · unavailable`, disabled: true })
  }

  const chooseModel = (key: string) => {
    if (key === 'default') {
      onFollowDefault?.()
      return
    }
    const choice = choices.find((entry) => entry.value === key)
    if (choice && !choice.disabled) {
      onChange(selectModel(value, choice.selection.provider, choice.selection.model_name, catalog))
    }
  }

  return (
    <div
      aria-busy={loading || undefined}
      className={compact ? 'ui-min-w-0 ui-flex ui-wrap ui-center ui-justify-end ui-gap-2' : 'ui-min-w-0 ui-stack-2'}
    >
      <div className={compact ? 'ui-min-w-0' : ''} style={compact ? { maxWidth: '42vw' } : undefined}>
        <label className={compact ? 'sr-only' : 'st-label ui-mb-1 ui-block'} htmlFor={`${id}-model`}>{label}</label>
        <Dropdown
          id={`${id}-model`}
          ariaLabel={label}
          ariaDescribedBy={reason ? `${id}-status` : undefined}
          value={displayValue}
          options={displayOptions}
          onChange={chooseModel}
          disabled={disabled || loading}
          searchable={!loading && choices.length > 10}
          searchLabel="Search models"
          size={compact ? 'sm' : 'md'}
          align={compact ? 'right' : 'left'}
          className={compact ? 'composer-model-control' : ''}
          icon={compact ? loading
            ? <Spinner size={12} className="composer-model-icon" />
            : <Icon name="chip" size={14} className="composer-model-icon" /> : undefined}
          title={`${label}: ${title}`}
        />
      </div>
      {!loading && !followDefault && efforts.length > 0 && (
        <div style={compact ? { width: '6.8rem' } : undefined}>
          <label className={compact ? 'sr-only' : 'st-label ui-mb-1 ui-block'} htmlFor={`${id}-effort`}>Reasoning effort</label>
          <Dropdown
            id={`${id}-effort`}
            ariaLabel="Reasoning effort"
            value={value.reasoning_effort}
            options={effortOptions}
            disabled={disabled || !!reason}
            size={compact ? 'sm' : 'md'}
            align={compact ? 'right' : 'left'}
            onChange={(reasoning_effort) => onChange({ ...value, reasoning_effort })}
          />
        </div>
      )}
      {reason && (
        <div className="model-picker-status">
          <span id={`${id}-status`} role="status">{reason}</span>
          {!selectedConnection && !removed && onRetry && (
            <button type="button" className="model-picker-retry" onClick={onRetry}>Retry</button>
          )}
        </div>
      )}
    </div>
  )
}

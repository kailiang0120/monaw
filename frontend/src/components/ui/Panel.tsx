import {
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
  type RefObject,
} from 'react'
import { createPortal } from 'react-dom'
import { ChevronDown, FolderOpen, Info, Search, type LucideIcon } from 'lucide-react'
import { getThemePortalContainer } from '../../lib/portal'

/**
 * Building blocks for configuration surfaces — the settings modal and the
 * scheduled-task dialog.
 *
 * Controls pair a short label with a brief summary. Longer explanations can
 * live behind an info button to keep the configuration surface compact.
 *
 * Styling lives in styles/settings.css and reads the theme tokens, so these
 * components carry no per-theme logic.
 */

/** Descriptions longer than this sit behind an info button instead of under the label. */
const INLINE_DESCRIPTION_MAX = 90

/** Rows at or above this height (3+ lines or stacked content) top-align their controls. */
export const ROW_TOP_ALIGN_HEIGHT_PX = 72

function syncRowAlignment(row: HTMLElement) {
  const height = row.getBoundingClientRect().height || row.offsetHeight
  if (height >= ROW_TOP_ALIGN_HEIGHT_PX) {
    if (row.dataset.align !== 'top') row.dataset.align = 'top'
  } else if (row.dataset.align !== undefined) {
    delete row.dataset.align
  }
}

function useRowAlignment(ref: RefObject<HTMLDivElement | null>) {
  useLayoutEffect(() => {
    const row = ref.current
    if (!row) return
    syncRowAlignment(row)
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(() => syncRowAlignment(row))
    observer.observe(row)
    return () => observer.disconnect()
  }, [ref])
}

function useCardRowAlignment(ref: RefObject<HTMLElement | null>) {
  useLayoutEffect(() => {
    const card = ref.current
    if (!card) return

    const observed = new Set<HTMLElement>()
    const resizeObserver = typeof ResizeObserver === 'undefined'
      ? null
      : new ResizeObserver((entries) => {
          for (const entry of entries) {
            if (entry.target instanceof HTMLElement) syncRowAlignment(entry.target)
          }
        })

    const scan = () => {
      const rows = card.querySelectorAll<HTMLElement>('.st-row:not([data-row-managed="true"])')
      const next = new Set(rows)
      for (const row of observed) {
        if (!next.has(row)) {
          resizeObserver?.unobserve(row)
          observed.delete(row)
        }
      }
      for (const row of next) {
        if (!observed.has(row)) {
          observed.add(row)
          resizeObserver?.observe(row)
        }
        syncRowAlignment(row)
      }
    }

    scan()
    const mutationObserver = typeof MutationObserver === 'undefined'
      ? null
      : new MutationObserver(scan)
    mutationObserver?.observe(card, { childList: true, subtree: true })

    return () => {
      mutationObserver?.disconnect()
      resizeObserver?.disconnect()
    }
  }, [ref])
}

/** A row or card label with its description, or an info button when the description is long. */
function RowText({ label, description, heading, keepVisible, descriptionInInfo }: {
  label?: string
  description?: string
  heading?: boolean
  /** The description is a live status, not help text, so it always shows. */
  keepVisible?: boolean
  descriptionInInfo?: boolean
}) {
  const behindInfo = Boolean(label && description && !keepVisible && (descriptionInInfo || description.length > INLINE_DESCRIPTION_MAX))
  const Label = heading ? 'h4' : 'p'
  return (
    <div className="min-w-0">
      {label && (
        <div className="flex items-center gap-1">
          <Label className="st-label">{label}</Label>
          {behindInfo && <InfoTip label={`About ${label}`} description={description!} inline />}
        </div>
      )}
      {description && !behindInfo && <p className="st-desc mt-1">{description}</p>}
    </div>
  )
}

/** A bordered group of related settings, with an optional title and blurb. */
export function SettingsCard({
  title,
  description,
  action,
  header,
  footnote,
  ariaLabelledBy,
  children,
}: {
  title?: string
  description?: string
  action?: ReactNode
  header?: ReactNode
  footnote?: ReactNode
  ariaLabelledBy?: string
  children: ReactNode
}) {
  const cardRef = useRef<HTMLElement>(null)
  useCardRowAlignment(cardRef)

  return (
    <section ref={cardRef} aria-labelledby={ariaLabelledBy} className="st-card">
      {header ? (
        <header className="st-card-head flex flex-wrap items-start justify-between gap-3">
          {header}
        </header>
      ) : (title || action) && (
        <header className="st-card-head flex items-center justify-between gap-4">
          <RowText label={title} description={description} heading />
          {action && <div className="shrink-0">{action}</div>}
        </header>
      )}
      <div>{children}</div>
      {footnote && <div className="st-card-foot st-hint">{footnote}</div>}
    </section>
  )
}

/** Label + description on the left, control on the right. */
export function SettingRow({
  label,
  description,
  children,
  wide,
  statusDescription,
  descriptionInInfo,
}: {
  label: string
  description?: string
  children: ReactNode
  /** Give the control more room, for wide inputs like paths. */
  wide?: boolean
  /** The description reports state, so it stays visible however long it is. */
  statusDescription?: boolean
  /** Put explanatory copy in the info button even when it is short. */
  descriptionInInfo?: boolean
}) {
  const rowRef = useRef<HTMLDivElement>(null)
  useRowAlignment(rowRef)

  return (
    <div ref={rowRef} data-row-managed="true" className="st-row">
      <RowText label={label} description={description} keepVisible={statusDescription} descriptionInInfo={descriptionInInfo} />
      <div className={wide ? 'st-row-control-auto w-1/2 min-w-0' : 'st-row-control'}>{children}</div>
    </div>
  )
}

/** Label + description with the control on its own line underneath. */
export function StackedRow({
  label,
  description,
  action,
  children,
}: {
  label: string
  description?: string
  action?: ReactNode
  children: ReactNode
}) {
  return (
    <div className="st-row-stacked">
      <div className="mb-2 flex items-center justify-between gap-4">
        <RowText label={label} description={description} />
        {action && <div className="shrink-0">{action}</div>}
      </div>
      {children}
    </div>
  )
}

/**
 * A real on/off switch.
 *
 * The input stays a native checkbox (visually hidden) so it keeps keyboard
 * behaviour and shows up in the accessibility tree; `aria-label` carries the
 * short name so the surrounding description never muddies the accessible name.
 */
export function Switch({
  label,
  checked,
  onChange,
  disabled,
}: {
  label: string
  checked: boolean
  onChange: (checked: boolean) => void
  disabled?: boolean
}) {
  return (
    <label className="inline-flex items-center">
      <input
        type="checkbox"
        className="st-switch-input sr-only"
        aria-label={label}
        checked={checked}
        disabled={disabled}
        onChange={(event) => onChange(event.target.checked)}
      />
      <span className="st-switch" aria-hidden="true" />
    </label>
  )
}

/** A full settings row whose control is a switch. */
export function SwitchRow({
  label,
  description,
  checked,
  onChange,
  disabled,
}: {
  label: string
  description?: string
  checked: boolean
  onChange: (checked: boolean) => void
  disabled?: boolean
}) {
  const rowRef = useRef<HTMLDivElement>(null)
  useRowAlignment(rowRef)

  return (
    <div ref={rowRef} data-row-managed="true" className="st-row">
      <RowText label={label} description={description} />
      <div className="st-row-control-auto st-row-switch">
        <Switch label={label} checked={checked} onChange={onChange} disabled={disabled} />
      </div>
    </div>
  )
}

/** A number input with a trailing unit, used for limits and quotas. */
export function NumberRow({
  label,
  description,
  ariaLabel,
  unit,
  value,
  min,
  max,
  onChange,
}: {
  label: string
  description?: string
  ariaLabel: string
  unit?: string
  value: number
  min?: number
  max?: number
  onChange: (value: string) => void
}) {
  const rowRef = useRef<HTMLDivElement>(null)
  useRowAlignment(rowRef)

  return (
    <div ref={rowRef} data-row-managed="true" className="st-row st-number-row">
      <RowText label={label} description={description} />
      <div className="st-row-control-auto flex items-center gap-2">
        <input
          type="number"
          aria-label={ariaLabel}
          min={min}
          max={max}
          value={value}
          onChange={(event) => onChange(event.target.value)}
          className="st-input st-input-number"
        />
        {unit && <span className="st-hint min-w-[10ch] shrink-0 whitespace-nowrap">{unit}</span>}
      </div>
    </div>
  )
}

/** A short highlighted note. Use sparingly — one per card at most. */
export function Note({
  tone = 'info',
  icon: Icon,
  role,
  children,
}: {
  tone?: 'neutral' | 'info' | 'warn' | 'danger'
  icon?: LucideIcon
  role?: 'alert' | 'status'
  children: ReactNode
}) {
  const toneClass = {
    neutral: 'st-note',
    info: 'st-note st-note-info',
    warn: 'st-note st-note-warn',
    danger: 'st-note st-note-danger',
  }[tone]

  return (
    <div role={role} className={`${toneClass} flex gap-2`}>
      {Icon && <Icon size={14} className="mt-0.5 shrink-0" aria-hidden="true" />}
      <div className="min-w-0">{children}</div>
    </div>
  )
}

/** A small status chip. */
export function Badge({
  tone = 'neutral',
  className = '',
  children,
}: {
  tone?: 'neutral' | 'ok' | 'warn' | 'danger' | 'accent'
  className?: string
  children: ReactNode
}) {
  const toneClass = {
    neutral: 'st-badge',
    ok: 'st-badge st-badge-ok',
    warn: 'st-badge st-badge-warn',
    danger: 'st-badge st-badge-danger',
    accent: 'st-badge st-badge-accent',
  }[tone]

  return <span className={className ? `${toneClass} ${className}` : toneClass}>{children}</span>
}

/** A selectable card used where the choice needs explaining, not just naming. */
export function ChoiceCard({
  title,
  summary,
  description,
  hint,
  selected,
  tone = 'neutral',
  ariaLabel,
  onSelect,
}: {
  title: string
  summary: string
  description?: string
  hint?: string
  selected: boolean
  tone?: 'neutral' | 'ok' | 'warn' | 'danger'
  ariaLabel: string
  onSelect: () => void
}) {
  return (
    <div className="relative h-full">
      <button
        type="button"
        aria-label={ariaLabel}
        aria-pressed={selected}
        data-tone={tone}
        onClick={onSelect}
        className={`st-choice h-full ${description ? 'pr-10' : ''}`}
      >
        <span className="st-label block">{title}</span>
        <span className="st-desc mt-1 block">{summary}</span>
        {hint && <span className="mt-2 block"><Badge tone={tone}>{hint}</Badge></span>}
      </button>
      {description && <InfoTip label={`About ${title}`} description={description} />}
    </div>
  )
}

/**
 * A help button that shows a longer explanation on hover, focus or click. On a
 * choice card it sits apart so reading the details never selects the choice;
 * `inline` places it next to a row's label instead.
 */
export function InfoTip({ label, description, inline }: { label: string; description: string; inline?: boolean }) {
  const id = useId()
  const triggerRef = useRef<HTMLButtonElement>(null)
  const tooltipRef = useRef<HTMLDivElement>(null)
  const [open, setOpen] = useState(false)
  const [position, setPosition] = useState({ top: 0, left: 0, width: 280 })

  useLayoutEffect(() => {
    if (!open) return
    const place = () => {
      const rect = triggerRef.current?.getBoundingClientRect()
      if (!rect) return
      const width = Math.min(280, window.innerWidth - 24)
      const height = tooltipRef.current?.offsetHeight ?? 0
      setPosition({
        width,
        left: Math.max(12, Math.min(rect.right - width, window.innerWidth - width - 12)),
        top: rect.bottom + height + 8 <= window.innerHeight ? rect.bottom : Math.max(12, rect.top - height),
      })
    }
    place()
    window.addEventListener('resize', place)
    window.addEventListener('scroll', place, true)
    return () => {
      window.removeEventListener('resize', place)
      window.removeEventListener('scroll', place, true)
    }
  }, [open])

  useEffect(() => {
    if (!open) return
    const dismiss = (event: PointerEvent) => {
      if (!triggerRef.current?.contains(event.target as Node) && !tooltipRef.current?.contains(event.target as Node)) setOpen(false)
    }
    const escape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.stopPropagation()
        setOpen(false)
      }
    }
    window.addEventListener('pointerdown', dismiss)
    window.addEventListener('keydown', escape, true)
    return () => {
      window.removeEventListener('pointerdown', dismiss)
      window.removeEventListener('keydown', escape, true)
    }
  }, [open])

  const container = getThemePortalContainer(triggerRef.current)
  return (
    <span
      className={inline ? 'inline-flex shrink-0' : 'absolute right-2 top-2'}
      onMouseEnter={() => setOpen(true)}
      onMouseLeave={() => setOpen(false)}
    >
      <button
        ref={triggerRef}
        type="button"
        aria-label={label}
        aria-describedby={open ? id : undefined}
        onFocus={() => setOpen(true)}
        onBlur={() => setOpen(false)}
        onClick={() => setOpen(true)}
        className={inline ? 'st-info-button st-info-button-inline' : 'st-info-button'}
      >
        <Info size={14} aria-hidden="true" />
      </button>
      {open && createPortal(
        <div ref={tooltipRef} id={id} role="tooltip" className="st-info-tip" style={position}>
          {description}
        </div>,
        container,
      )}
    </span>
  )
}

/** Read-only key/value line, for paths and other computed values. */
export function ReadOnlyValue({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <p className="st-hint mb-1">{label}</p>
      <p className="st-code">{value || '—'}</p>
    </div>
  )
}

/** Header at the top of each settings page. */
export function PageHeader({
  title,
  description,
  action,
}: {
  title: string
  description?: string
  action?: ReactNode
}) {
  return (
    <div className={`st-page-header mb-3 flex justify-between gap-4 ${description ? 'items-start' : 'items-center'}`}>
      <div className="min-w-0">
        <h3 className="st-page-title">{title}</h3>
        {description && <p className="st-page-desc mt-1.5">{description}</p>}
      </div>
      {action && <div className="shrink-0">{action}</div>}
    </div>
  )
}

/** Standard themed search field with leading magnifying glass icon. */
export function SearchInput({
  value,
  onChange,
  ariaLabel,
  placeholder = 'Search',
  className = '',
  inputClassName = '',
  inputRef,
  id,
  maxLength,
}: {
  value: string
  onChange: (value: string) => void
  ariaLabel: string
  placeholder?: string
  className?: string
  inputClassName?: string
  inputRef?: RefObject<HTMLInputElement>
  id?: string
  maxLength?: number
}) {
  return (
    <div className={`relative ${className}`.trim()}>
      <Search
        size={13}
        aria-hidden="true"
        className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-st-text-faint"
      />
      <input
        ref={inputRef}
        id={id}
        type="search"
        value={value}
        maxLength={maxLength}
        onChange={(event) => onChange(event.target.value)}
        placeholder={placeholder}
        aria-label={ariaLabel}
        className={`st-input st-search ${inputClassName}`.trim()}
      />
    </div>
  )
}

export interface SegmentedOption<T extends string> {
  value: T
  label: string
  id?: string
  controlsId?: string
}

/** Segmented toggle bar supporting both ARIA tabs and pressed toggle groups. */
export function SegmentedControl<T extends string>({
  options,
  value,
  onChange,
  ariaLabel,
  mode = 'group',
  fullWidth = false,
  className = '',
  itemClassName = '',
}: {
  options: ReadonlyArray<SegmentedOption<T>>
  value: T
  onChange: (value: T) => void
  ariaLabel: string
  mode?: 'group' | 'tabs'
  fullWidth?: boolean
  className?: string
  itemClassName?: string
}) {
  const buttonRefs = useRef<Array<HTMLButtonElement | null>>([])
  const isTabs = mode === 'tabs'

  const handleKeyDown = (index: number, event: ReactKeyboardEvent<HTMLButtonElement>) => {
    if (!isTabs || options.length === 0) return
    const nextIndex =
      event.key === 'ArrowRight'
        ? (index + 1) % options.length
        : event.key === 'ArrowLeft'
          ? (index + options.length - 1) % options.length
          : event.key === 'Home'
            ? 0
            : event.key === 'End'
              ? options.length - 1
              : null
    if (nextIndex === null) return
    event.preventDefault()
    onChange(options[nextIndex].value)
    buttonRefs.current[nextIndex]?.focus()
  }

  return (
    <div
      role={isTabs ? 'tablist' : 'group'}
      aria-label={ariaLabel}
      className={`st-segment ${fullWidth ? 'w-full' : ''} ${className}`.trim()}
    >
      {options.map((option, index) => {
        const selected = option.value === value
        return (
          <button
            key={option.value}
            ref={(node) => {
              buttonRefs.current[index] = node
            }}
            type="button"
            id={option.id}
            role={isTabs ? 'tab' : undefined}
            aria-controls={isTabs ? option.controlsId : undefined}
            aria-selected={isTabs ? selected : undefined}
            aria-pressed={isTabs ? undefined : selected}
            tabIndex={isTabs ? (selected ? 0 : -1) : undefined}
            onClick={() => onChange(option.value)}
            onKeyDown={(event) => handleKeyDown(index, event)}
            className={`st-segment-item ${fullWidth ? 'flex-1' : ''} ${itemClassName}`.trim()}
          >
            {option.label}
          </button>
        )
      })}
    </div>
  )
}

/** Accessible `<details>`/`<summary>` disclosure with animated chevron and CSS tokens. */
export function Disclosure({
  summary,
  trailing,
  children,
  defaultOpen,
  className = '',
  summaryClassName = '',
  contentClassName = '',
  iconSize = 13,
  showChevron = true,
}: {
  summary: ReactNode
  trailing?: ReactNode
  children: ReactNode
  defaultOpen?: boolean
  className?: string
  summaryClassName?: string
  contentClassName?: string
  iconSize?: number
  showChevron?: boolean
}) {
  return (
    <details open={defaultOpen} className={`st-disclosure ${className}`.trim()}>
      <summary className={summaryClassName || 'flex items-center justify-between gap-2 px-3.5 py-2.5 text-xs hover:bg-st-hover'}>
        <span className="min-w-0 flex-1">{summary}</span>
        {(trailing || showChevron) && (
          <span className="flex shrink-0 items-center gap-2">
            {trailing}
            {showChevron && (
              <ChevronDown
                size={iconSize}
                className="st-disclosure-chevron shrink-0 text-st-text-faint"
                aria-hidden="true"
              />
            )}
          </span>
        )}
      </summary>
      <div className={contentClassName || 'st-divider-t p-3'}>{children}</div>
    </details>
  )
}

/** Path input paired with an Electron directory picker and browser fallback notice. */
export function FolderInput({
  value,
  onChange,
  ariaLabel,
  id,
  name,
  placeholder = 'Folder path',
  disabled = false,
  mono = true,
  browseLabel = 'Browse',
  browseAriaLabel,
  showBrowseWithoutElectron = false,
  onBrowse,
  onChoosingChange,
  inputRef,
  autoCapitalize,
  spellCheck,
}: {
  value: string
  onChange: (value: string) => void
  ariaLabel?: string
  id?: string
  name?: string
  placeholder?: string
  disabled?: boolean
  mono?: boolean
  browseLabel?: string
  browseAriaLabel?: string
  showBrowseWithoutElectron?: boolean
  onBrowse?: () => void | Promise<void>
  onChoosingChange?: (choosing: boolean) => void
  inputRef?: RefObject<HTMLInputElement>
  autoCapitalize?: string
  spellCheck?: boolean
}) {
  const localInputRef = useRef<HTMLInputElement>(null)
  const resolvedInputRef = inputRef ?? localInputRef
  const [choosing, setChoosing] = useState(false)
  const [browseError, setBrowseError] = useState('')
  const mountedRef = useRef(true)

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  const canBrowse = Boolean(onBrowse) || Boolean(window.electronAPI?.selectDirectory) || showBrowseWithoutElectron

  const handleBrowse = async () => {
    setBrowseError('')
    if (onBrowse) {
      await onBrowse()
      return
    }
    if (!window.electronAPI?.selectDirectory) {
      resolvedInputRef.current?.focus()
      setBrowseError('Enter the folder path here. Folder browsing is available in the desktop app.')
      return
    }
    setChoosing(true)
    onChoosingChange?.(true)
    try {
      const selected = await window.electronAPI.selectDirectory(value || undefined)
      if (mountedRef.current && selected) {
        onChange(selected)
      }
    } catch (cause) {
      if (mountedRef.current) {
        setBrowseError(cause instanceof Error ? cause.message : 'Could not open the folder picker')
      }
    } finally {
      if (mountedRef.current) {
        setChoosing(false)
        onChoosingChange?.(false)
      }
    }
  }

  return (
    <div>
      <div className="flex min-w-0 items-center gap-2">
        <input
          ref={resolvedInputRef}
          id={id}
          name={name}
          value={value}
          disabled={disabled || choosing}
          aria-label={ariaLabel}
          onChange={(event) => {
            if (browseError) setBrowseError('')
            onChange(event.target.value)
          }}
          placeholder={placeholder}
          autoCapitalize={autoCapitalize}
          spellCheck={spellCheck}
          className={`st-input min-w-0 flex-1 ${mono ? 'font-mono text-xs' : ''}`.trim()}
        />
        {canBrowse && (
          <button
            type="button"
            disabled={disabled || choosing}
            aria-label={browseAriaLabel}
            onClick={() => void handleBrowse()}
            className="st-btn st-btn-secondary shrink-0"
          >
            <FolderOpen size={14} aria-hidden="true" />
            {choosing ? 'Choosing…' : browseLabel}
          </button>
        )}
      </div>
      {browseError && (
        <p role="alert" className="st-desc mt-2 text-st-danger">
          {browseError}
        </p>
      )}
    </div>
  )
}

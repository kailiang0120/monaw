import type { CSSProperties } from 'react'

export type IconName =
  | 'add'
  | 'archive'
  | 'arrow-down'
  | 'arrow-left'
  | 'arrow-right'
  | 'arrow-up'
  | 'attach'
  | 'block'
  | 'book'
  | 'bot'
  | 'box'
  | 'calendar'
  | 'chat'
  | 'check'
  | 'checklist'
  | 'chevron-down'
  | 'chevron-left'
  | 'chevron-right'
  | 'chevron-up'
  | 'chip'
  | 'clock'
  | 'close'
  | 'code'
  | 'copy'
  | 'database'
  | 'delete'
  | 'desktop'
  | 'download'
  | 'drag'
  | 'edit'
  | 'error'
  | 'expand'
  | 'external'
  | 'eye'
  | 'eye-off'
  | 'file'
  | 'file-add'
  | 'folder'
  | 'folder-add'
  | 'folder-open'
  | 'globe'
  | 'history'
  | 'hourglass'
  | 'image'
  | 'info'
  | 'key'
  | 'microphone'
  | 'minus'
  | 'moon'
  | 'more'
  | 'palette'
  | 'pause'
  | 'paw'
  | 'play'
  | 'plug'
  | 'plugin'
  | 'power'
  | 'pulse'
  | 'refresh'
  | 'repeat'
  | 'save'
  | 'search'
  | 'settings'
  | 'shield'
  | 'shrink'
  | 'sidebar'
  | 'spreadsheet'
  | 'status'
  | 'stop'
  | 'success'
  | 'sun'
  | 'terminal'
  | 'theme'
  | 'undo'
  | 'user'
  | 'warning'
  | 'wrench'

export interface IconProps {
  name: IconName
  size?: number
  className?: string
  label?: string
  play?: boolean
  style?: CSSProperties
}

/**
 * Wrapper around Living Ink's animated SVG icon set.
 * Uses `key={name}` so React replaces the `<svg>` cleanly when the icon name changes
 * while `living-ink/icons` mutates its internal `<path>` children via MutationObserver.
 */
export function Icon({ name, size, className = '', label, play, style }: IconProps) {
  const mergedStyle: CSSProperties | undefined = size !== undefined
    ? { width: size, height: size, ...style }
    : style

  return (
    <svg
      key={name}
      className={className ? `glyph ${className}` : 'glyph'}
      data-icon={name}
      data-play={play ? '' : undefined}
      role={label ? 'img' : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
      style={mergedStyle}
    >
      <use href={`#icon-${name}`} />
    </svg>
  )
}

/** Living Ink ink-drop busy indicator (replaces Lucide Loader2). */
export function Spinner({
  size = 14,
  className = '',
  label,
}: {
  size?: number
  className?: string
  label?: string
}) {
  return (
    <span
      className={className ? `ink-spinner ${className}` : 'ink-spinner'}
      role={label ? 'status' : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
      style={{ width: size, height: size }}
    />
  )
}

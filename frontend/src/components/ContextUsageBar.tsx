import { useEffect, useId, useRef, useState } from 'react'
import { Icon } from './ui/Icon'
import type { ContextUsage } from '../lib/api/types'

interface Props {
  usage: ContextUsage | null
  onCompact?: () => void
  compactDisabled?: boolean
}

const COLOR_STOPS = {
  safe: 'var(--ok)',
  warm: 'var(--warn)',
  near: 'var(--warn)',
  danger: 'var(--danger)',
} as const

function clampPercentage(value: number): number {
  if (!Number.isFinite(value)) return 0
  return Math.max(0, Math.min(100, value))
}

function formatTokens(value: number): string {
  if (value >= 1000) {
    const compact = value >= 10000 ? Math.round(value / 1000) : Math.round((value / 1000) * 10) / 10
    return `${compact}k`
  }
  return String(value)
}

function getBarColor(percentage: number): string {
  if (percentage >= 90) return COLOR_STOPS.danger
  if (percentage >= 80) return COLOR_STOPS.near
  if (percentage >= 60) return COLOR_STOPS.warm
  return COLOR_STOPS.safe
}

function getStatusBadge(percentage: number): { label: string; className: string } {
  if (percentage >= 90) return { label: 'Summarizing soon', className: 'st-badge st-badge-danger' }
  if (percentage >= 80) return { label: 'Approaching limit', className: 'st-badge st-badge-warn' }
  if (percentage >= 60) return { label: 'Getting warm', className: 'st-badge st-badge-warn' }
  return { label: 'Plenty of room', className: 'st-badge st-badge-ok' }
}

/** Show context as a ring button that opens the token breakdown and compact action. */
export function ContextUsageBar({ usage, onCompact, compactDisabled = false }: Props) {
  const [open, setOpen] = useState(false)
  const panelId = useId()
  const containerRef = useRef<HTMLDivElement>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)

  useEffect(() => {
    if (!open) return
    const handleMouseDown = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpen(false)
      }
    }
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !e.isComposing && e.keyCode !== 229) {
        e.stopPropagation()
        e.preventDefault()
        setOpen(false)
        triggerRef.current?.focus()
      }
    }
    document.addEventListener('mousedown', handleMouseDown)
    window.addEventListener('keydown', handleKeyDown, true)
    return () => {
      document.removeEventListener('mousedown', handleMouseDown)
      window.removeEventListener('keydown', handleKeyDown, true)
    }
  }, [open])

  if (!usage) {
    return (
      <span
        className="context-usage-ring context-usage-ring-empty"
        aria-label="Context usage available after the first message"
        title="Context usage available after the first message"
      >
        <span className="context-usage-ring-track" aria-hidden="true" />
      </span>
    )
  }

  const percentage = clampPercentage(usage.percentage)
  const color = getBarColor(percentage)
  const statusBadge = getStatusBadge(percentage)

  const messages = usage.breakdown.find((item) => item.key === 'messages')?.tokens ?? 0
  const system = usage.breakdown
    .filter((item) => ['runtime_prompt', 'skills', 'memory_retrieval'].includes(item.key))
    .reduce((total, item) => total + item.tokens, 0)
  const tools = usage.breakdown
    .filter((item) => ['builtin_tools', 'mcp_tools'].includes(item.key))
    .reduce((total, item) => total + item.tokens, 0)
  const free = Math.max(0, usage.free_tokens)
  const toolCalls = usage.tool_call_count ?? 0

  const safeLimit = usage.limit > 0 ? usage.limit : 1
  const segments = [
    { key: 'messages', value: messages, color: 'var(--accent)' },
    { key: 'system', value: system, color: 'var(--info)' },
    { key: 'tools', value: tools, color: 'var(--warn)' },
  ]

  const summaryRows = [
    { label: 'Messages', value: messages, color: 'var(--accent)' },
    { label: 'System', value: system, color: 'var(--info)' },
    {
      label: 'Tools',
      value: tools,
      color: 'var(--warn)',
      sublabel: toolCalls > 0 ? `${toolCalls} ${toolCalls === 1 ? 'call' : 'calls'}` : undefined,
    },
    { label: 'Free', value: free, color: 'var(--line-strong)' },
  ]

  return (
    <div ref={containerRef} className="ui-relative ui-flex ui-center">
      <button
        ref={triggerRef}
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="context-usage-ring"
        aria-label={`Context usage ${Math.round(percentage)}% — click to ${open ? 'hide' : 'show'} breakdown`}
        aria-expanded={open}
        aria-controls={open ? panelId : undefined}
      >
        <span
          className="context-usage-ring-track"
          aria-hidden="true"
          style={{
            background: `conic-gradient(${color} ${percentage * 3.6}deg, var(--line-strong) 0deg)`,
          }}
        />
      </button>

      {open && (
        <div
          id={panelId}
          className="context-usage-popover"
          style={{ maxWidth: 'calc(100vw - 2rem)', padding: 0, overflow: 'hidden' }}
        >
          <div className="ui-flex ui-center ui-justify-between ui-gap-2 ui-border-b ui-px-3 ui-py-2">
            <span className="ui-text-s ui-font-strong ui-ink">Context window</span>
            <div className="ui-flex ui-center ui-gap-2">
              <span className={statusBadge.className}>{statusBadge.label}</span>
              <span className="ui-text-s ui-font-strong ui-tabular ui-ink">
                {Math.round(percentage)}%
              </span>
            </div>
          </div>

          <div className="ui-px-3 ui-pt-3" style={{ paddingTop: 'var(--space-3)' }}>
            <div className="ui-flex ui-w-full ui-overflow-hidden ui-bg-sunken ui-radius" style={{ height: 6 }}>
              {segments.map((segment) => {
                if (segment.value <= 0) return null
                const widthPercent = clampPercentage((segment.value / safeLimit) * 100)
                return (
                  <div
                    key={segment.key}
                    style={{
                      height: '100%',
                      width: `${widthPercent}%`,
                      minWidth: 2,
                      background: segment.color,
                    }}
                  />
                )
              })}
            </div>
            <div className="ui-mt-2 ui-flex ui-center ui-justify-between ui-gap-2 ui-text-s ui-tabular">
              <span className="ui-font-medium ui-ink-2">
                {formatTokens(usage.used)} / {formatTokens(usage.limit)}
              </span>
              <span className="ui-ink-2">Auto at {formatTokens(usage.compaction_at)}</span>
            </div>
          </div>

          <div className="ui-grid-2 ui-gap-2 ui-p-3">
            {summaryRows.map((row) => (
              <div key={row.label} className="ui-border ui-radius ui-bg-sunken ui-px-2 ui-py-2">
                <div className="ui-flex ui-center ui-gap-1">
                  <span
                    aria-hidden="true"
                    style={{ width: 8, height: 8, borderRadius: '50%', background: row.color, flexShrink: 0 }}
                  />
                  <span className="ui-text-s ui-ink-2">{row.label}</span>
                </div>
                <div className="ui-mt-1 ui-flex ui-baseline ui-justify-between ui-gap-1">
                  <span className="ui-text-s ui-font-strong ui-tabular ui-ink">
                    {formatTokens(row.value)}
                  </span>
                  {row.sublabel && (
                    <span className="ui-text-s ui-tabular ui-ink-2">{row.sublabel}</span>
                  )}
                </div>
              </div>
            ))}
          </div>

          <div className="ui-flex ui-center ui-justify-between ui-gap-2 ui-border-t ui-bg-sunken ui-px-3 ui-py-2">
            <span
              className="ui-text-s ui-ink-2"
              title={usage.estimator ? 'Approximate tokens used by your messages, instructions, and tools. Actual model usage may vary.' : undefined}
            >
              {usage.estimator ? 'Estimated tokens' : 'Compact chat'}
            </span>
            {onCompact && (
              <button
                type="button"
                onClick={() => {
                  setOpen(false)
                  onCompact()
                }}
                disabled={compactDisabled}
                title="Summarize this chat and use it as future context (/compact)"
                className="st-btn st-btn-secondary ui-shrink-0"
              >
                <Icon name="shrink" size={14} />
                Auto compact
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  )
}

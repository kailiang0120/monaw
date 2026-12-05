import { useEffect, useId, useRef, useState } from 'react'
import { Minimize2 } from 'lucide-react'
import type { ContextUsage } from '../lib/api/types'

interface Props {
  usage: ContextUsage | null
  onCompact?: () => void
  compactDisabled?: boolean
}

const COLOR_STOPS = {
  safe: 'var(--st-ok)',
  warm: 'var(--st-warn)',
  near: 'var(--st-warn)',
  danger: 'var(--st-danger)',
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

/** Show context as a full-size ring that opens the token breakdown and compact action. */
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
  const pulseClass = percentage >= 90 ? 'animate-pulse motion-reduce:animate-none' : ''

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
    { key: 'messages', value: messages, color: 'var(--st-accent)' },
    { key: 'system', value: system, color: 'var(--st-info)' },
    { key: 'tools', value: tools, color: 'var(--st-warn)' },
  ]

  const summaryRows = [
    { label: 'Messages', value: messages, color: 'var(--st-accent)' },
    { label: 'System', value: system, color: 'var(--st-info)' },
    {
      label: 'Tools',
      value: tools,
      color: 'var(--st-warn)',
      sublabel: toolCalls > 0 ? `${toolCalls} ${toolCalls === 1 ? 'call' : 'calls'}` : undefined,
    },
    { label: 'Free', value: free, color: 'var(--st-border-strong)' },
  ]

  return (
    <div ref={containerRef} className="relative flex items-center">
      {/* Keep a 28px hit area while the visible ring stays slightly smaller. */}
      <button
        ref={triggerRef}
        type="button"
        onClick={() => setOpen((v) => !v)}
        className={`context-usage-ring ${pulseClass}`}
        aria-label={`Context usage ${Math.round(percentage)}% — click to ${open ? 'hide' : 'show'} breakdown`}
        aria-expanded={open}
        aria-controls={open ? panelId : undefined}
      >
        <span
          className="context-usage-ring-track"
          aria-hidden="true"
          style={{
            background: `conic-gradient(${color} ${percentage * 3.6}deg, var(--st-border-strong) 0deg)`,
          }}
        />
      </button>

      {/* Upward popover */}
      {open && (
        <div
          id={panelId}
          className="panel absolute bottom-full right-0 z-40 mb-2.5 w-72 max-w-[calc(100vw-2rem)] overflow-hidden rounded-xl border-st-border-strong"
        >
          <div className="flex items-center justify-between gap-2 border-b border-st-border px-3.5 py-2.5">
            <span className="text-xs font-semibold text-st-text">Context window</span>
            <div className="flex items-center gap-1.5">
              <span className={statusBadge.className}>{statusBadge.label}</span>
              <span className="text-xs font-semibold tabular-nums text-st-text">
                {Math.round(percentage)}%
              </span>
            </div>
          </div>

          <div className="px-3.5 pt-3">
            <div className="flex h-2 w-full overflow-hidden rounded-full bg-st-sunken">
              {segments.map((segment) => {
                if (segment.value <= 0) return null
                const widthPercent = clampPercentage((segment.value / safeLimit) * 100)
                return (
                  <div
                    key={segment.key}
                    className="h-full transition-all duration-300 motion-reduce:transition-none"
                    style={{
                      width: `${widthPercent}%`,
                      minWidth: '2px',
                      background: segment.color,
                    }}
                  />
                )
              })}
            </div>
            <div className="mt-1.5 flex items-center justify-between gap-2 text-[11px] tabular-nums">
              <span className="font-medium text-st-text-muted">
                {formatTokens(usage.used)} / {formatTokens(usage.limit)}
              </span>
              <span className="text-st-text-faint">Auto at {formatTokens(usage.compaction_at)}</span>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-1.5 px-3.5 py-3">
            {summaryRows.map((row) => (
              <div
                key={row.label}
                className="rounded-lg border border-st-border bg-st-sunken px-2.5 py-2"
              >
                <div className="flex items-center gap-1.5">
                  <span
                    className="h-2 w-2 shrink-0 rounded-full"
                    style={{ background: row.color }}
                    aria-hidden="true"
                  />
                  <span className="text-[10px] font-medium text-st-text-faint">{row.label}</span>
                </div>
                <div className="mt-1 flex items-baseline justify-between gap-1.5">
                  <span className="text-xs font-semibold tabular-nums text-st-text">
                    {formatTokens(row.value)}
                  </span>
                  {row.sublabel && (
                    <span className="text-[10px] tabular-nums text-st-text-faint">
                      {row.sublabel}
                    </span>
                  )}
                </div>
              </div>
            ))}
          </div>

          <div className="flex items-center justify-between gap-2 border-t border-st-border bg-st-sunken px-3.5 py-2.5">
            <span
              className="text-[11px] text-st-text-faint"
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
                className="st-btn st-btn-secondary st-btn-sm shrink-0"
              >
                <Minimize2 size={12} aria-hidden="true" />
                Auto compact
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  )
}

import { useEffect, useRef, useState } from 'react'
import type { ContextUsage } from '../lib/api/types'

interface Props {
  usage: ContextUsage | null
}

const COLOR_STOPS = {
  safe: '#22c55e',
  warm: '#eab308',
  near: '#f97316',
  danger: '#ef4444',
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

function getStatusLabel(percentage: number): string {
  if (percentage >= 90) return 'Summarizing soon'
  if (percentage >= 80) return 'Approaching limit'
  if (percentage >= 60) return 'Getting warm'
  return 'Plenty of room'
}

/** Show context as a full-size ring that opens the token breakdown. */
export function ContextUsageBar({ usage }: Props) {
  const [open, setOpen] = useState(false)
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
  const pulseClass = percentage >= 90 ? 'animate-pulse' : ''

  const messages = usage.breakdown.find((item) => item.key === 'messages')?.tokens ?? 0
  const system = usage.breakdown
    .filter((item) => ['runtime_prompt', 'skills', 'memory_retrieval'].includes(item.key))
    .reduce((total, item) => total + item.tokens, 0)
  const tools = usage.breakdown
    .filter((item) => ['builtin_tools', 'mcp_tools'].includes(item.key))
    .reduce((total, item) => total + item.tokens, 0)
  const summaryRows = [
    { label: 'Messages', value: messages },
    { label: 'System', value: system },
    { label: 'Tools', value: tools, toolCalls: usage.tool_call_count ?? 0 },
    { label: 'Free', value: Math.max(0, usage.free_tokens) },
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
        <div className="panel absolute bottom-full right-0 z-40 mb-2.5 w-56 overflow-hidden rounded-xl border-st-border-strong">
          {/* Header strip */}
          <div className="flex items-center justify-between border-b border-st-border px-3 py-2">
            <span className="text-[10px] font-semibold uppercase tracking-[0.14em] text-st-text-faint">
              Context
            </span>
            <span className="text-[10px] font-semibold tabular-nums text-st-text">
              {Math.round(percentage)}% · {formatTokens(usage.used)} / {formatTokens(usage.limit)}
            </span>
          </div>

          {/* Progress bar */}
          <div className="px-3 pt-2.5">
            <div className="h-1 w-full overflow-hidden rounded-full bg-st-sunken">
              <div
                className="h-full rounded-full transition-all duration-300"
                style={{ width: `${percentage}%`, background: color }}
              />
            </div>
            <div className="mt-1 flex items-center justify-between">
              <span className="text-[9px] text-st-text-faint">{getStatusLabel(percentage)}</span>
              <span className="text-[9px] text-st-text-faint">summarizes at {formatTokens(usage.compaction_at)}</span>
            </div>
          </div>

          {/* Token breakdown grid */}
          <div className="grid grid-cols-4 gap-x-2 px-3 pb-3 pt-2.5">
            {summaryRows.map((row) => (
              <div key={row.label}>
                <p className="text-[8px] font-semibold uppercase tracking-[0.12em] text-st-text-faint">
                  {row.label}
                </p>
                <p className="mt-0.5 text-[11px] font-medium tabular-nums text-st-text-muted">
                  {formatTokens(row.value)}
                </p>
                {'toolCalls' in row && (row.toolCalls ?? 0) > 0 && (
                  <p className="mt-0.5 text-[9px] font-medium tabular-nums text-st-text-faint">
                    {row.toolCalls} calls
                  </p>
                )}
              </div>
            ))}
          </div>

          {usage.estimator && (
            <p
              className="border-t border-st-border px-3 py-1.5 text-[9px] text-st-text-faint"
              title="Approximate tokens used by your messages, instructions, and tools. Actual model usage may vary."
            >
              Estimated token usage
            </p>
          )}
        </div>
      )}
    </div>
  )
}

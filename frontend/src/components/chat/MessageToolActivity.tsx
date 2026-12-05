import { useEffect, useMemo, useRef, useState } from 'react'
import { Check, ChevronDown, ChevronRight, Loader2, SquareTerminal, Wrench, XCircle } from 'lucide-react'
import { BrowserVerificationStatus } from '../BrowserVerificationStatus'
import { ExecutionEnvironment, runsOnHost } from '../ExecutionEnvironment'
import { FileChangePreview, type FileChangePreviewData } from '../FileChangePreview'
import type { ActivityItem, ToolCall } from '../../hooks/useChat'
import { fetchMessageToolCalls } from '../../lib/api/conversations'
import type { ExecutionEnvironment as Environment } from '../../lib/api/types'
import { browserActionOutcome } from '../../lib/browserAction'
import { isBrowserTool, toolDisplayName } from '../../lib/toolNames'

export type DisplayActivity =
  | { id: string; type: 'progress'; content: string }
  | { id: string; type: 'tools'; toolCalls: ToolCall[] }

function recordValue(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null
}

export function normalizeFileChangePreview(value: unknown): FileChangePreviewData | null {
  const payload = recordValue(value)
  if (!payload) return null

  // Agent file tools return their planner preview under `preview`; the
  // file-mutation HTTP endpoint returns the same fields at the top level.
  const nestedPreview = recordValue(payload.preview)
  const candidate = nestedPreview && Array.isArray(nestedPreview.files)
    ? nestedPreview
    : payload
  const diff = recordValue(candidate.preview)
  if (!Array.isArray(candidate.files) || candidate.files.length === 0 || candidate.files.length > 20
    || !diff || (diff.kind !== 'unified_diff' && diff.kind !== 'summary')) return null
  if (!payload.mutation_id && candidate.version !== 1) return null
  if (diff.reason !== undefined && !['binary_or_undecodable', 'input_limit', 'line_limit', 'output_limit'].includes(String(diff.reason))) return null
  if (diff.truncated !== undefined && typeof diff.truncated !== 'boolean') return null

  const files = candidate.files.flatMap((item) => {
    const file = recordValue(item)
    if (!file || typeof file.path !== 'string' || file.path.length === 0 || file.path.length > 4096 || /[\u0000-\u001f\u007f]/.test(file.path)) return []
    const before = recordValue(file.before)
    const after = recordValue(file.after)
    const stateIsSafe = (state: Record<string, unknown> | null) => state !== null
      && typeof state.exists === 'boolean'
      && typeof state.kind === 'string'
      && (state.size === null || (typeof state.size === 'number' && Number.isInteger(state.size) && state.size >= 0 && state.size <= 1_000_000_000_000))
    if (!stateIsSafe(before) || !stateIsSafe(after)) return []
    return [{
      path: file.path,
      role: typeof file.role === 'string' && file.role.length <= 40 && !/[\u0000-\u001f\u007f]/.test(file.role) ? file.role : undefined,
      before: before ?? undefined,
      after: after ?? undefined,
    }]
  })
  if (files.length === 0 || files.length !== candidate.files.length || (typeof diff.text === 'string' && diff.text.length > 48 * 1024)
    || (diff.kind === 'unified_diff' && typeof diff.text !== 'string')) return null

  return {
    mutation_id: typeof payload.mutation_id === 'string' && payload.mutation_id.length <= 128 ? payload.mutation_id : undefined,
    revision: typeof payload.revision === 'number' ? payload.revision : undefined,
    operation: typeof candidate.operation === 'string' && candidate.operation.length <= 40 ? candidate.operation : undefined,
    files,
    preview: diff,
    undo_capability: candidate.undo_capability === 'available' || candidate.undo_capability === 'unavailable' ? candidate.undo_capability : undefined,
    apply_available: typeof payload.apply_available === 'boolean' ? payload.apply_available : undefined,
    reason_code: typeof payload.reason_code === 'string' && payload.reason_code.length <= 128 ? payload.reason_code : null,
    expires_in_seconds: typeof payload.expires_in_seconds === 'number' ? payload.expires_in_seconds : undefined,
  }
}

function readFileChangePreview(output?: string): FileChangePreviewData | null {
  if (!output || output.length > 100_000) return null
  try {
    return normalizeFileChangePreview(JSON.parse(output))
  } catch {
    return null
  }
}

export function groupDisplayActivities(activityItems: ActivityItem[], answer: string): DisplayActivity[] {
  const groups: DisplayActivity[] = []
  for (const item of activityItems) {
    if (item.type === 'progress') {
      const content = item.content.trim()
      if (content && !answer.trim().startsWith(content)) {
        groups.push({ id: item.id, type: 'progress', content })
      }
      continue
    }
    const previous = groups[groups.length - 1]
    if (previous?.type === 'tools') {
      previous.toolCalls.push(item.toolCall)
    } else {
      groups.push({ id: item.id, type: 'tools', toolCalls: [item.toolCall] })
    }
  }
  return groups
}

function callRanOnHost(toolCall: ToolCall): boolean {
  return Boolean(toolCall.onHost)
    || (toolCall.output !== undefined && runsOnHost(toolEnvironment(toolCall.output)))
}

function HostBadge() {
  return (
    <span className="status-pill shrink-0 border-st-warn-border bg-st-warn-soft text-st-warn">
      On your PC
    </span>
  )
}

function toolCallKey(toolCall: ToolCall, index: number): string {
  return toolCall.id || `${toolCall.tool}-${index}`
}

function toolCallStatus(toolCall: ToolCall): 'running' | 'error' | 'finished' | 'waiting' {
  if (toolCall.pending === true) return 'running'
  const normalizedStatus = String(toolCall.status || '').toLowerCase()
  if (normalizedStatus === 'error') return 'error'
  if (normalizedStatus && normalizedStatus !== 'pending') return 'finished'
  const done = toolCall.output !== undefined
  if (done && (toolCall.output?.startsWith('Error:') || toolCall.output?.startsWith('error:'))) {
    return 'error'
  }
  return done ? 'finished' : 'waiting'
}

function ToolTabStatusIcon({ status }: { status: ReturnType<typeof toolCallStatus> }) {
  if (status === 'running') {
    return <Loader2 className="shrink-0 animate-spin text-accent-light" size={13} aria-hidden />
  }
  if (status === 'error') {
    return <XCircle className="shrink-0 text-st-danger" size={13} aria-hidden />
  }
  if (status === 'finished') {
    return <Check className="shrink-0 text-st-ok" size={13} aria-hidden />
  }
  return <Wrench className="shrink-0 text-st-text-faint" size={13} aria-hidden />
}

function toolInputSummary(toolCall: ToolCall): string {
  const raw = toolCall.input || ''
  try {
    const parsed = JSON.parse(raw)
    if (typeof parsed === 'object' && parsed !== null) {
      if (toolCall.tool.startsWith('mcp__chrome-devtools__')) {
        // Keep typed values, script bodies and URL credentials out of row titles.
        return [typeof parsed.pageId === 'number' ? `Tab ${parsed.pageId}` : '',
          typeof parsed.uid === 'string' ? `Element ${parsed.uid}` : ''].filter(Boolean).join(' · ')
      }
      const preview = parsed.command || parsed.cmd || parsed.code || parsed.url || parsed.path || parsed.query || parsed.content || parsed.selector || parsed.text || parsed.action || ''
      if (typeof preview === 'string' && preview.length > 0) {
        return preview.replace(/\s+/g, ' ').trim()
      }
    }
  } catch { /* not JSON */ }
  return raw.length > 180 ? `${raw.slice(0, 177)}...` : raw
}

function toolCallActivityLabel(toolCall: ToolCall): string {
  const summary = toolInputSummary(toolCall)
  const status = toolCallStatus(toolCall)
  if (/^exec(?:_|$)/.test(toolCall.tool) && summary && summary !== '{}') {
    const verb = status === 'running' ? 'Running' : status === 'error' ? 'Failed' : 'Ran'
    return `${verb} ${summary}`
  }
  const verb = status === 'running' ? 'Using' : status === 'error' ? 'Failed' : 'Used'
  return `${verb} ${toolDisplayName(toolCall.tool)}${summary && summary !== '{}' ? ` · ${summary}` : ''}`
}

export function ToolActivityGroup({
  messageId,
  toolCalls,
}: {
  messageId: string
  toolCalls: ToolCall[]
}) {
  const [expanded, setExpanded] = useState(false)
  const pendingTool = toolCalls.find((call) => call.pending)
  const allCommands = toolCalls.every((call) => /^exec(?:_|$)/.test(call.tool))
  const allBrowser = toolCalls.every((call) => isBrowserTool(call.tool))
  // Repeat the host badge here: the rows below are hidden until the group opens.
  const onHost = toolCalls.some(callRanOnHost)
  const label = pendingTool
    ? toolCallActivityLabel(pendingTool)
    : allCommands ? `Ran ${toolCalls.length === 1 ? 'command' : 'commands'}`
      : allBrowser ? 'Used browser'
        : `Used ${toolCalls.length === 1 ? 'tool' : 'tools'}`

  return (
    <div className="text-xs">
      <button
        type="button"
        aria-expanded={expanded}
        onClick={() => setExpanded((value) => !value)}
        className="flex w-full min-w-0 items-center gap-2 rounded-md py-1 text-left text-st-text-muted hover:text-st-text focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-st-focus"
      >
        {allCommands ? <SquareTerminal size={14} className="shrink-0" aria-hidden />
          : <Wrench size={14} className="shrink-0" aria-hidden />}
        <span className="min-w-0 flex-1 truncate" title={label}>{label}</span>
        {onHost && <HostBadge />}
        {expanded ? <ChevronDown size={13} className="shrink-0" aria-hidden />
          : <ChevronRight size={13} className="shrink-0" aria-hidden />}
      </button>
      {expanded && (
        <div className="mt-1">
          <ToolCallScroller messageId={messageId} toolCalls={toolCalls} />
        </div>
      )}
    </div>
  )
}

function ToolCallScroller({
  messageId,
  toolCalls,
}: {
  messageId?: string
  toolCalls: ToolCall[]
}) {
  const [resolvedCalls, setResolvedCalls] = useState(toolCalls)
  const [expandedId, setExpandedId] = useState<string | null>(null)
  const [loadingDetails, setLoadingDetails] = useState(false)
  const [detailsError, setDetailsError] = useState('')
  const detailsRequestedRef = useRef(false)
  const expandedToolCall = resolvedCalls.find((toolCall, index) => toolCallKey(toolCall, index) === expandedId)

  useEffect(() => {
    setResolvedCalls((previous) => {
      const loadedDetails = new Map(previous.flatMap((call, index) =>
        call.previewOnly === false ? [[toolCallKey(call, index), call] as const] : [],
      ))
      return toolCalls.map((call, index) =>
        call.previewOnly ? loadedDetails.get(toolCallKey(call, index)) ?? call : call,
      )
    })
    setDetailsError('')
    setLoadingDetails(false)
    detailsRequestedRef.current = false
  }, [toolCalls])

  useEffect(() => {
    if (
      messageId === undefined
      || expandedToolCall?.previewOnly !== true
      || detailsRequestedRef.current
    ) {
      return
    }
    const numericMessageId = Number(messageId)
    if (!Number.isFinite(numericMessageId)) {
      return
    }

    const abortController = new AbortController()
    let cancelled = false
    detailsRequestedRef.current = true
    setLoadingDetails(true)
    setDetailsError('')
    void fetchMessageToolCalls(numericMessageId, abortController.signal)
      .then((toolCallRows) => {
        if (cancelled) return
        setResolvedCalls(
          toolCallRows.map((toolCall) => ({
            id: String(toolCall.id),
            tool: toolCall.tool_name,
            input: toolCall.input,
            output: toolCall.output,
            pending: false,
            status: toolCall.status,
            previewOnly: false,
            onHost: toolCall.on_host ?? false,
          })),
        )
      })
      .catch((error: unknown) => {
        if (cancelled) return
        if (error instanceof DOMException && error.name === 'AbortError') return
        detailsRequestedRef.current = false
        setDetailsError(error instanceof Error ? error.message : 'Failed to load tool details')
      })
      .finally(() => {
        if (!cancelled) setLoadingDetails(false)
      })
    return () => {
      cancelled = true
      abortController.abort()
    }
  }, [expandedToolCall?.previewOnly, messageId])

  return (
    <ol className="space-y-1" aria-label="Tool calls">
      {resolvedCalls.map((toolCall, index) => {
        const key = toolCallKey(toolCall, index)
        const status = toolCallStatus(toolCall)
        const isExpanded = expandedId === key
        const label = toolCallActivityLabel(toolCall)
        const environment = toolCall.output !== undefined ? toolEnvironment(toolCall.output) : undefined
        const filePreview = isExpanded ? readFileChangePreview(toolCall.output) : null
        const outcome = browserActionOutcome(toolCall.tool, toolCall.output)

        return (
          <li
            key={key}
            className={`min-w-0 overflow-hidden rounded-lg border ${isExpanded ? 'mb-2 border-st-border bg-st-sunken' : 'border-transparent'}`}
          >
            <button
              type="button"
              aria-expanded={isExpanded}
              onClick={() => setExpandedId(isExpanded ? null : key)}
              className="flex w-full min-w-0 items-center gap-2 px-2 py-1.5 text-left transition-colors hover:bg-st-hover focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-st-focus"
              title={label}
            >
              {/^(?:exec|exec_)/.test(toolCall.tool)
                ? <SquareTerminal size={13} className="shrink-0 text-st-text-faint" aria-hidden />
                : <Wrench size={13} className="shrink-0 text-st-text-faint" aria-hidden />}
              <span className="min-w-0 flex-1 truncate font-mono text-xs text-st-text-muted">{label}</span>
              {callRanOnHost(toolCall) && <HostBadge />}
              {outcome && !toolCall.pending ? <BrowserVerificationStatus outcome={outcome} /> : <ToolTabStatusIcon status={status} />}
              <span className="shrink-0 text-st-text-faint" aria-hidden>
                {isExpanded ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
              </span>
            </button>
            {isExpanded && (
              <div className="space-y-3 border-t border-st-border px-2.5 py-2.5">
                {toolCall.previewOnly && loadingDetails && (
                  <p className="text-[11px] italic text-st-text-faint">Loading full tool details...</p>
                )}
                {detailsError && (
                  <p className="text-[11px] text-st-warn">{detailsError}</p>
                )}
                {toolCall.input && <ToolPayloadInline label="Input" value={toolCall.input} />}
                {toolCall.output !== undefined ? (
                  <>
                    <ExecutionEnvironment environment={environment} />
                    <BrowserVerificationStatus outcome={outcome} detail />
                    {filePreview && <FileChangePreview preview={filePreview} />}
                    <ToolPayloadInline label="Result" value={toolCall.output} />
                  </>
                ) : toolCall.pending ? (
                  <p className="text-[11px] italic text-st-text-faint">Running...</p>
                ) : null}
              </div>
            )}
          </li>
        )
      })}
    </ol>
  )
}

function ToolPayloadInline({ label, value }: { label: string; value: string }) {
  const [showFull, setShowFull] = useState(false)
  const formattedValue = useMemo(() => formatToolPayload(value), [value])
  const truncated = !showFull && formattedValue.length > 800
  const displayValue = truncated ? `${formattedValue.slice(0, 800)}…` : formattedValue
  return (
    <div>
      <p className="section-label">{label}</p>
      <pre className="mt-1 whitespace-pre-wrap break-words rounded-lg border border-st-border bg-st-sunken p-3 font-mono text-xs leading-5 text-st-text-muted">
        {displayValue}
      </pre>
      {truncated && (
        <button
          type="button"
          onClick={() => setShowFull(true)}
          className="mt-1 text-xs text-accent-light hover:underline"
        >
          {label === 'Input' ? 'Show full input' : 'Show full result'}
        </button>
      )}
    </div>
  )
}

function formatToolPayload(value: string): string {
  const trimmed = value.trim()
  if (trimmed.length > 50_000 || (!trimmed.startsWith('{') && !trimmed.startsWith('['))) {
    return value
  }
  try {
    return JSON.stringify(JSON.parse(trimmed), null, 2)
  } catch {
    return value
  }
}

function toolEnvironment(value: string): Environment | undefined {
  try {
    const environment = JSON.parse(value)?.sandbox?.execution_environment
    if (!environment || typeof environment !== 'object') return undefined
    const textFields = ['backend', 'summary', 'workspace', 'execution_workspace', 'shell',
      'filesystem', 'network', 'writes', 'reason', 'scope']
    if (!textFields.every((key) => typeof environment[key] === 'string')
      || typeof environment.approval_required !== 'boolean'
      || (environment.image !== undefined && typeof environment.image !== 'string')) return undefined
    return environment as Environment
  } catch {
    return undefined
  }
}

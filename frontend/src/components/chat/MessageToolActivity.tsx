import { useEffect, useMemo, useState } from 'react'
import { Icon, Spinner } from '../ui/Icon'
import { Disclosure } from '../ui/Panel'
import { BrowserVerificationStatus } from '../BrowserVerificationStatus'
import { ExecutionEnvironment, runsOnHost } from '../ExecutionEnvironment'
import { FileChangePreview, type FileChangePreviewData } from '../FileChangePreview'
import type { ActivityItem, ToolCall } from '../../hooks/useChat'
import { fetchMessageToolCalls } from '../../lib/api/conversations'
import type { ExecutionEnvironment as Environment } from '../../lib/api/types'
import { browserActionOutcome } from '../../lib/browserAction'
import { isBrowserTool, toolPhrase } from '../../lib/toolNames'
import { toolResultSentence } from '../../lib/toolResult'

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
    || Boolean(toolCall.output?.includes('"execution_environment"') && runsOnHost(toolEnvironment(toolCall.output)))
}

function HostBadge() {
  return (
    <span className="st-badge st-badge-warn ui-shrink-0">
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
  if (['error', 'failed', 'blocked', 'denied', 'cancelled', 'rejected', 'interrupted'].includes(normalizedStatus)) return 'error'
  if (normalizedStatus && normalizedStatus !== 'pending') return 'finished'
  const done = toolCall.output !== undefined
  if (done && (toolCall.output?.startsWith('Error:') || toolCall.output?.startsWith('error:'))) {
    return 'error'
  }
  return done ? 'finished' : 'waiting'
}

/** Why a call did not finish. Refused, stopped and timed-out calls did not simply fail. */
function toolCallFailure(toolCall: ToolCall): string {
  const output = toolCall.output ?? ''
  // History may cut the output, so read the first fields rather than parse it.
  const field = (name: string) => output.slice(0, 2_000).match(new RegExp(`"${name}"\\s*:\\s*"([a-z_]+)"`))?.[1] ?? ''
  const status = field('status') || String(toolCall.status || '').toLowerCase()
  const reason = field('reason_code')
  if (reason === 'approval_timed_out') return 'No approval in time'
  if (reason === 'approval_unavailable') return 'Could not ask for approval'
  if (/time(?:d_?)?out/.test(reason) || status === 'timeout') return 'Timed out'
  if (status === 'cancelled') return 'Stopped'
  if (status === 'blocked') return 'Blocked'
  if (status === 'denied') return reason === 'user_denied' ? 'You rejected' : 'Refused'
  return 'Failed'
}

function ToolTabStatusIcon({ status }: { status: ReturnType<typeof toolCallStatus> }) {
  if (status === 'running') {
    return <Spinner size={13} />
  }
  if (status === 'error') {
    return <Icon name="error" className="ui-shrink-0 ui-danger-text" size={13} />
  }
  if (status === 'finished') {
    return <Icon name="check" className="ui-shrink-0 ui-ok-text" size={13} />
  }
  return <Icon name="wrench" className="ui-shrink-0 ui-ink-2" size={13} />
}

// Text the backend keeps out of chat history, such as commands and file contents.
const HIDDEN_TEXT = '[OMITTED]'
const PREVIEW_FIELDS = ['command', 'cmd', 'code', 'url', 'path', 'source', 'query', 'content', 'selector', 'text', 'expression', 'title', 'name', 'app', 'page', 'action']

/** One readable detail of the call. Never raw JSON; that is in the opened row. */
function toolInputSummary(toolCall: ToolCall): string {
  const raw = toolCall.input || ''
  const browser = isBrowserTool(toolCall.tool)
  try {
    const parsed = JSON.parse(raw)
    if (typeof parsed === 'object' && parsed !== null) {
      if (browser) {
        // Only a numeric tab ID is safe to include in the folded row.
        return Number.isSafeInteger(parsed.pageId) ? `Tab ${parsed.pageId}` : ''
      }
      const preview = PREVIEW_FIELDS.map((field) => parsed[field])
        .find((value) => typeof value === 'string' && value.trim() && value !== HIDDEN_TEXT)
      return preview ? preview.replace(/\s+/g, ' ').trim() : ''
    }
  } catch { /* not JSON */ }
  // Truncated history may contain part of a typed value or a URL with credentials.
  if (browser || /^\s*[{[]/.test(raw) || raw === 'Tool input omitted') return ''
  return raw.length > 180 ? `${raw.slice(0, 177)}...` : raw
}

/** What the call does in plain words, and the detail it acts on. */
function toolCallActivity(toolCall: ToolCall): { action: string; detail: string } {
  const detail = toolInputSummary(toolCall)
  const status = toolCallStatus(toolCall)
  // A visible command says more than "a command".
  const command = /^exec(?:_start)?$/.test(toolCall.tool) && detail !== ''
  if (toolCall.status === 'interrupted' && toolCall.output === undefined) {
    return { action: `No result: ${toolPhrase(toolCall.tool, 'action')}`, detail }
  }
  if (status === 'error') {
    return { action: command ? `${toolCallFailure(toolCall)}:` : `${toolCallFailure(toolCall)}: ${toolPhrase(toolCall.tool, 'action')}`, detail }
  }
  if (command) return { action: status === 'running' ? 'Running' : 'Ran', detail }
  return { action: toolPhrase(toolCall.tool, status === 'running' ? 'doing' : 'done'), detail }
}

/** Browser steps name an action, then the tab: "browser · open page · Tab 7". */
function separator(toolCall: ToolCall): string {
  return isBrowserTool(toolCall.tool) ? ' · ' : ' '
}

function toolCallActivityLabel(toolCall: ToolCall): string {
  const { action, detail } = toolCallActivity(toolCall)
  return detail ? `${action}${separator(toolCall)}${detail}` : action
}

/** The action in ordinary text, with the path, command or address set apart. */
function ToolCallLabel({ toolCall }: { toolCall: ToolCall }) {
  const { action, detail } = toolCallActivity(toolCall)
  return <>{action}{detail && <>{separator(toolCall)}<span className="ui-mono">{detail}</span></>}</>
}

/** A shorter pause between steps is normal and not worth a changing label. */
const PREPARING_AFTER_MS = 4_000
/** A model can think or write for minutes without a word. From here on, count the wait so it does not look stuck. */
const COUNT_AFTER_S = 20

function waitedLabel(seconds: number): string {
  return seconds < 60 ? `${seconds}s` : `${Math.floor(seconds / 60)}m ${seconds % 60}s`
}

export function ToolActivityGroup({
  messageId,
  toolCalls,
  live = false,
  answering = false,
}: {
  messageId: string
  toolCalls: ToolCall[]
  /** The reply is still running: name the step at work, not only the count. */
  live?: boolean
  /** Reply text is arriving, so the work after the last step is already visible. */
  answering?: boolean
}) {
  const [expanded, setExpanded] = useState(false)
  // Writing a large file takes the model minutes before the next step appears. Do not look stuck on the last one.
  const between = live && !answering && !toolCalls.some((call) => call.pending)
  const [preparing, setPreparing] = useState(false)
  useEffect(() => {
    setPreparing(false)
    if (!between) return
    const timer = window.setTimeout(() => setPreparing(true), PREPARING_AFTER_MS)
    return () => window.clearTimeout(timer)
  }, [between, toolCalls.length])
  const [waited, setWaited] = useState(0)
  useEffect(() => {
    setWaited(0)
    if (!between) return
    const since = Date.now()
    const timer = window.setInterval(() => setWaited(Math.floor((Date.now() - since) / 1000)), 1000)
    return () => window.clearInterval(timer)
  }, [between, toolCalls.length])
  const allCommands = toolCalls.every((call) => /^exec(?:_|$)/.test(call.tool))
  const hasCommand = toolCalls.some((call) => call.tool === 'exec' || call.tool === 'exec_start')
  // Repeat the host badge here: the rows below are hidden until the group opens.
  const onHost = toolCalls.some(callRanOnHost)
  const label = `${toolCalls.length} tool ${toolCalls.length === 1 ? 'call' : 'calls'}`
  // Parallel calls can finish out of order, so prefer one that is still running.
  const step = live ? toolCalls.filter((call) => call.pending).pop() ?? toolCalls[toolCalls.length - 1] : undefined
  const stepLabel = step && toolCallActivityLabel(step)

  return (
    <div className="ui-text-s">
      <button
        type="button"
        aria-expanded={expanded}
        onClick={() => setExpanded((value) => !value)}
        className="ui-flex ui-w-full ui-min-w-0 ui-center ui-gap-2 ui-radius ui-py-1 ui-text-left ui-ink-2"
        style={{ border: 0, background: 'transparent', paddingInline: 0 }}
      >
        <Icon name={allCommands ? 'terminal' : 'wrench'} size={14} className="ui-shrink-0" />
        {step && preparing ? (
          <>
            <span className="ui-min-w-0 ui-truncate">Preparing the next step…</span>
            {waited >= COUNT_AFTER_S && <span aria-hidden="true" className="ui-shrink-0 ui-ink-2 ui-tabular">{waitedLabel(waited)}</span>}
            <Spinner size={13} />
            <span className="ui-shrink-0 ui-ml-auto">{label}</span>
          </>
        ) : step ? (
          <>
            <span className="ui-min-w-0 ui-truncate" title={stepLabel}><ToolCallLabel toolCall={step} /></span>
            <ToolTabStatusIcon status={toolCallStatus(step)} />
            <span className="ui-shrink-0 ui-ml-auto">{label}</span>
          </>
        ) : <span className="ui-min-w-0 ui-flex-1 ui-truncate" title={label}>{label}</span>}
        {onHost && <HostBadge />}
        <Icon
          name="chevron-down"
          size={13}
          className="ui-shrink-0"
          style={expanded ? { transform: 'rotate(180deg)' } : undefined}
        />
      </button>
      {expanded && (
        <div className="ui-mt-1">
          {hasCommand && <p className="ui-mb-1 ui-ink-2">Check Changes for file edits made by shell commands.</p>}
          <ToolCallScroller key={messageId} messageId={messageId} toolCalls={toolCalls} active={live} />
        </div>
      )}
    </div>
  )
}

export function ToolCallScroller({
  messageId,
  toolCalls,
  active = false,
}: {
  messageId?: string
  toolCalls: ToolCall[]
  active?: boolean
}) {
  const [details, setDetails] = useState<Map<string, ToolCall> | null>(null)
  const [expandedId, setExpandedId] = useState<string | null>(null)
  const [detailsError, setDetailsError] = useState('')
  // A message can contain several UI groups. Resolve only this group's summaries by ID.
  const resolvedCalls = toolCalls.map(call => {
    // A stopped stream can end before a pending call receives a result.
    if (call.pending && !active) return { ...call, pending: false, status: 'interrupted' }
    return call.previewOnly && call.id ? details?.get(call.id) ?? call : call
  })
  const expandedToolCall = resolvedCalls.find((call, index) => toolCallKey(call, index) === expandedId)
  const numericMessageId = Number(messageId)
  const loadingDetails = expandedToolCall?.previewOnly === true && Number.isSafeInteger(numericMessageId)
    && numericMessageId > 0 && !details && !detailsError

  useEffect(() => {
    if (!loadingDetails) return
    const abortController = new AbortController()
    void fetchMessageToolCalls(numericMessageId, abortController.signal)
      .then((toolCallRows) => {
        if (abortController.signal.aborted) return
        setDetails(new Map<string, ToolCall>(
          toolCallRows.map((toolCall) => [String(toolCall.id), {
            id: String(toolCall.id),
            tool: toolCall.tool_name,
            input: toolCall.input,
            output: toolCall.output,
            pending: false,
            status: toolCall.status,
            previewOnly: toolCall.preview_only ?? false,
            onHost: toolCall.on_host ?? false,
            browserOutcome: toolCall.browser_outcome ?? undefined,
          }]),
        ))
      })
      .catch((error: unknown) => {
        if (abortController.signal.aborted) return
        setDetailsError(error instanceof Error ? error.message : 'Failed to load tool details')
      })
    return () => abortController.abort()
  }, [loadingDetails, numericMessageId])

  return (
    <ol className="ui-stack-1" aria-label="Tool calls" style={{ listStyle: 'none', margin: 0, padding: 0 }}>
      {resolvedCalls.map((toolCall, index) => {
        const key = toolCallKey(toolCall, index)
        const status = toolCallStatus(toolCall)
        const isExpanded = expandedId === key
        const label = toolCallActivityLabel(toolCall)
        const environment = isExpanded && toolCall.output !== undefined ? toolEnvironment(toolCall.output) : undefined
        const filePreview = isExpanded ? readFileChangePreview(toolCall.output) : null
        const outcome = toolCall.browserOutcome ?? browserActionOutcome(toolCall.tool, toolCall.output)

        return (
          <li
            key={key}
            className={isExpanded ? 'tool-activity-card ui-min-w-0 ui-mb-2' : 'ui-min-w-0 ui-overflow-hidden ui-radius'}
            style={isExpanded ? { marginTop: 0 } : undefined}
          >
            <button
              type="button"
              aria-expanded={isExpanded}
              onClick={() => {
                setDetailsError('')
                setExpandedId(isExpanded ? null : key)
              }}
              className="ui-flex ui-w-full ui-min-w-0 ui-center ui-gap-2 ui-px-2 ui-py-1 ui-text-left ui-ink-2"
              style={{ border: 0, background: 'transparent' }}
              title={label}
            >
              <Icon
                name={/^(?:exec|exec_)/.test(toolCall.tool) ? 'terminal' : 'wrench'}
                size={13}
                className="ui-shrink-0 ui-ink-2"
              />
              <span className="ui-min-w-0 ui-flex-1 ui-truncate ui-text-s ui-ink-2"><ToolCallLabel toolCall={toolCall} /></span>
              {callRanOnHost(toolCall) && <HostBadge />}
              {outcome && !toolCall.pending ? <BrowserVerificationStatus outcome={outcome} /> : <ToolTabStatusIcon status={status} />}
              <span className="ui-shrink-0 ui-ink-2" aria-hidden>
                <Icon name={isExpanded ? 'chevron-down' : 'chevron-right'} size={12} />
              </span>
            </button>
            {isExpanded && (
              <div className="ui-stack-3 ui-border-t ui-px-3 ui-py-2">
                {toolCall.previewOnly && loadingDetails && (
                  <p className="ui-text-s ui-ink-2" style={{ fontStyle: 'italic' }}>Loading full tool details...</p>
                )}
                {toolCall.previewOnly && details && (
                  <p className="ui-text-s ui-ink-2">Only a preview is available for this call.</p>
                )}
                {detailsError && (
                  <p className="ui-text-s ui-warn-text">{detailsError}</p>
                )}
                {toolCall.output !== undefined ? (
                  <>
                    {!outcome && (
                      <p className="ui-text-s ui-ink ui-break-words">
                        {toolResultSentence(toolCall.tool, toolCall.output, status === 'error')}
                      </p>
                    )}
                    <ExecutionEnvironment environment={environment} compact />
                    <BrowserVerificationStatus outcome={outcome} detail />
                    {filePreview && <FileChangePreview preview={filePreview} />}
                  </>
                ) : toolCall.pending ? (
                  <p className="ui-text-s ui-ink-2" style={{ fontStyle: 'italic' }}>Running...</p>
                ) : null}
                <Disclosure
                  summary="Technical details"
                  summaryClassName="st-disclosure-summary ui-ink-2"
                  contentClassName="ui-stack-3 ui-px-3 ui-py-2"
                >
                  <p className="ui-text-s ui-ink-2">Tool: <span className="ui-mono">{toolCall.tool}</span></p>
                  {toolCall.input && <ToolPayloadInline label="Input" value={toolCall.input} />}
                  {toolCall.output !== undefined && <ToolPayloadInline label="Result" value={toolCall.output} />}
                </Disclosure>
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
      <pre className="ui-mt-1 ui-pre-wrap ui-break-words ui-radius ui-border ui-bg-sunken ui-p-3 ui-mono ui-text-s ui-ink-2">
        {displayValue}
      </pre>
      {label === 'Input' && value.includes(HIDDEN_TEXT) && <p className="ui-mt-1 ui-text-s ui-ink-2">For privacy, chat history leaves out text marked {HIDDEN_TEXT}.</p>}
      {truncated && (
        <button
          type="button"
          onClick={() => setShowFull(true)}
          className="st-btn st-btn-ghost ui-mt-1"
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

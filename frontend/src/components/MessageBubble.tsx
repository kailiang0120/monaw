import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { ActionApprovalCard } from './ActionApprovalCard'
import { BrowserVerificationStatus } from './BrowserVerificationStatus'
import { browserActionOutcome } from '../lib/browserAction'
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  CircleDashed,
  ChevronDown,
  ChevronRight,
  Download,
  FileText,
  Image,
  Loader2,
  Play,
  SquareTerminal,
  Wrench,
  X,
  XCircle,
} from 'lucide-react'
import mascotAlert from '../assets/mascots/alert.gif'
import mascotCurious from '../assets/mascots/curious.gif'
import mascotSuccess from '../assets/mascots/success.gif'
import mascotThinking from '../assets/mascots/thinking.gif'
import mascotAlertStill from '../assets/mascots/curious.png'
import mascotSuccessStill from '../assets/mascots/good.png'
import mascotThinkingStill from '../assets/mascots/thinking.png'
import { ImagePreviewDialog } from './ImagePreviewDialog'
import { FileChangePreview, type FileChangePreviewData } from './FileChangePreview'
import { TurnChanges } from './TurnChanges'
import { FoldableMessage } from './FoldableMessage'
import { useVisibleInterval } from '../hooks/useVisibleInterval'
import { approveTicket, rejectTicket } from '../lib/api/approvals'
import { fetchMessageToolCalls } from '../lib/api/conversations'
import { downloadAttachment, fetchAttachmentObjectUrl } from '../lib/api/files'
import { chatMarkdownUrlTransform, resolveChatLink } from '../lib/chatLinks'
import { formatAgentResponse } from '../lib/formatAgentResponse'
import { DEFAULT_AGENT_NAME, resolveAgentName } from '../lib/identity'
import { isBrowserTool, toolDisplayName } from '../lib/toolNames'
import type { UploadedAttachment } from '../lib/api/types'
import type { ActivityItem, ApprovalNotice, Message, ToolCall } from '../hooks/useChat'
import { ExecutionEnvironment, runsOnHost } from './ExecutionEnvironment'
import type { ExecutionEnvironment as Environment } from '../lib/api/types'

const MIN_IMAGE_PREVIEW_DIMENSION_PX = 16
const FORMATTED_RESPONSE_CACHE_LIMIT = 300
const formattedResponseCache = new Map<string, string>()

type DisplayActivity =
  | { id: string; type: 'progress'; content: string }
  | { id: string; type: 'tools'; toolCalls: ToolCall[] }

function cachedFormatAgentResponse(message: Message): string {
  const revision = message.contentRevision ?? message.content.length
  const key = `${message.id}:${revision}`
  const cached = formattedResponseCache.get(key)
  if (cached !== undefined) return cached
  const formatted = formatAgentResponse(message.content)
  formattedResponseCache.set(key, formatted)
  if (formattedResponseCache.size > FORMATTED_RESPONSE_CACHE_LIMIT) {
    const firstKey = formattedResponseCache.keys().next().value
    if (firstKey) formattedResponseCache.delete(firstKey)
  }
  return formatted
}

function formatResponseDuration(durationMs: number): string {
  if (!Number.isFinite(durationMs) || durationMs < 0) return ''
  if (durationMs < 1000) return `${Math.max(0.1, durationMs / 1000).toFixed(1)}s`
  if (durationMs < 60_000) return `${(durationMs / 1000).toFixed(1)}s`

  const totalSeconds = durationMs / 1000
  const minutes = Math.floor(totalSeconds / 60)
  const seconds = (totalSeconds % 60).toFixed(1)
  return `${minutes}m ${seconds}s`
}

function recordValue(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null
}

function normalizeFileChangePreview(value: unknown): FileChangePreviewData | null {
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

export const MessageBubble = memo(function MessageBubble({
  message,
  agentName = DEFAULT_AGENT_NAME,
  foldLongContent = false,
}: {
  message: Message
  agentName?: string
  foldLongContent?: boolean
}) {
  const isUser = message.role === 'user'
  const assistantLabel = resolveAgentName(agentName)
  const [previewAttachment, setPreviewAttachment] = useState<UploadedAttachment | null>(null)
  const closePreview = useCallback(() => setPreviewAttachment(null), [])
  const previewDialog = previewAttachment
    ? <ImagePreviewDialog attachment={previewAttachment} onClose={closePreview} />
    : null

  if (isUser) {
    return (
      <div className="mb-2 flex justify-end animate-slide-up">
        <div className="max-w-[78%] rounded-2xl rounded-tr-md bg-accent px-3.5 py-2 text-sm leading-relaxed text-white shadow-lg shadow-accent/10">
          <FoldableMessage content={message.content} eligible={foldLongContent}>
            <div className="whitespace-pre-wrap break-words">{message.content}</div>
          </FoldableMessage>
          <AttachmentStrip attachments={message.attachments} compact onPreview={setPreviewAttachment} />
          {message.steeringStatus && (
            <p className="mt-1 text-[10px] text-white">
              {message.steeringStatus === 'applied' ? 'Applied to the running task' : 'Waiting for the next step'}
            </p>
          )}
        </div>
        {previewDialog}
      </div>
    )
  }

  const visibleContent = message.previewContent || message.content
  const hasBody = visibleContent.trim().length > 0
  const formattedContent = useMemo(
    () => (hasBody ? cachedFormatAgentResponse({ ...message, content: visibleContent }) : ''),
    [hasBody, message, visibleContent],
  )
  const runStatus = message.streaming ? 'streaming' : message.runStatus ?? 'complete'
  const mascotSrc = runStatus === 'streaming' ? mascotThinking
    : runStatus === 'complete' ? mascotSuccess
      : runStatus === 'error' ? mascotAlert : mascotCurious
  const mascotStillSrc = runStatus === 'streaming' ? mascotThinkingStill
    : runStatus === 'complete' ? mascotSuccessStill : mascotAlertStill
  const activityItems: ActivityItem[] = message.activityItems ?? message.toolCalls?.map((toolCall, index) => ({
    id: toolCall.id || `${toolCall.tool}-${index}`,
    type: 'tool' as const,
    toolCall,
  })) ?? []
  const displayActivities = groupDisplayActivities(activityItems, message.content)

  return (
    <article className="mb-5 space-y-2.5" aria-label={`${assistantLabel} response`}>
      <div className="flex items-center gap-2 border-b border-white/[0.08] pb-1.5">
        <picture className="h-7 w-7 shrink-0" >
          <source media="(prefers-reduced-motion: reduce)" srcSet={mascotStillSrc} />
          <img src={mascotSrc} alt={`${assistantLabel} mascot`} className="h-full w-full object-contain" draggable={false} />
        </picture>
        {(message.streaming || message.responseDurationMs !== undefined) ? (
          <WorkDuration
            streaming={message.streaming === true}
            receivingText={Boolean(message.previewContent)}
            startedAtMs={message.responseStartedAtMs}
            durationMs={message.responseDurationMs}
          />
        ) : <span className="text-xs text-neutral-500">{assistantLabel}</span>}
      </div>

      {displayActivities.map((item) => item.type === 'progress'
        ? <p key={item.id} className="text-sm leading-relaxed text-neutral-300" role="status" aria-live="polite">{item.content}</p>
        : <ToolActivityGroup key={item.id} messageId={message.id} toolCalls={item.toolCalls} />)}

      {message.playbookRun && (
        <section className="rounded-lg border border-white/[0.08] bg-white/[0.025] px-3 py-2 text-xs" aria-label="Playbook replay status" role="status" aria-live="polite">
          <p className={message.playbookRun.status === 'error' ? 'text-red-300' : message.playbookRun.status === 'needs_review' ? 'text-amber-200' : message.playbookRun.status === 'ok' ? 'text-emerald-200' : 'text-neutral-300'}>
            {message.playbookRun.status === 'running' ? `Running playbook${message.playbookRun.name ? `: ${message.playbookRun.name}` : ''}`
              : message.playbookRun.status === 'ok' ? `Playbook completed${message.playbookRun.name ? `: ${message.playbookRun.name}` : ''}`
                : message.playbookRun.status === 'cancelled' ? 'Playbook stopped for a new instruction'
                : message.playbookRun.status === 'needs_review' ? `Playbook needs review${message.playbookRun.name ? `: ${message.playbookRun.name}` : ''}${message.playbookRun.failedStep === undefined ? '' : ` at step ${message.playbookRun.failedStep + 1}`}`
                  : `Playbook stopped with an error${message.playbookRun.name ? `: ${message.playbookRun.name}` : ''}${message.playbookRun.failedStep === undefined ? '' : ` at step ${message.playbookRun.failedStep + 1}`}`}
          </p>
          {message.playbookRun.match === 'semantic' && <p className="mt-1 text-neutral-400">Matched by meaning using the model.</p>}
          {message.playbookRun.healedSteps.length > 0 && (
            <p className="mt-1 text-neutral-400">
              Repaired steps: {message.playbookRun.healedSteps.map(({ step, version }) => `${step + 1} (version ${version})`).join(', ')}
            </p>
          )}
        </section>
      )}

      {(runStatus === 'paused' || runStatus === 'error') && (
        <p className={runStatus === 'error' ? 'text-xs text-red-300' : 'text-xs text-amber-300'}>
          {runStatus === 'error' ? 'Stopped with an error' : 'Paused'}
        </p>
      )}

      {message.approvals && message.approvals.length > 0 && (
        <div className="space-y-2">
          {message.approvals.map((a, i) => (
            <ApprovalCard key={`${a.ticket_id}-${i}`} notice={a} />
          ))}
        </div>
      )}

      {hasBody && (
        <FoldableMessage content={visibleContent} eligible={foldLongContent && !message.streaming}>
          <div className="agent-prose max-w-none text-sm leading-relaxed text-neutral-200">
            <ReactMarkdown
              remarkPlugins={[remarkGfm]}
              urlTransform={chatMarkdownUrlTransform}
              components={{
                pre({ children }) {
                  return (
                    <pre className="my-4 overflow-x-auto rounded-xl border border-white/[0.08] bg-black/30 p-4">
                      {children}
                    </pre>
                  )
                },
                code({ className, children, ...props }) {
                  const isInline = !className
                  if (isInline) {
                    return (
                      <code
                        className="rounded-md border border-white/[0.08] bg-white/[0.06] px-1.5 py-0.5 font-mono text-xs code-token"
                        {...props}
                      >
                        {children}
                      </code>
                    )
                  }

                  return (
                    <code className={`font-mono text-xs text-neutral-200 ${className ?? ''}`} {...props}>
                      {children}
                    </code>
                  )
                },
                table({ children }) {
                  return (
                    <div className="my-4 overflow-x-auto rounded-xl border border-white/[0.08] bg-white/[0.025]">
                      <table className="min-w-full border-collapse text-left text-xs text-neutral-200">
                        {children}
                      </table>
                    </div>
                  )
                },
                th({ children }) {
                  return (
                    <th className="border-b border-white/[0.08] bg-white/[0.04] px-3 py-2 font-semibold text-neutral-100">
                      {children}
                    </th>
                  )
                },
                td({ children }) {
                  return (
                    <td className="border-t border-white/[0.06] px-3 py-2 align-top">
                      {children}
                    </td>
                  )
                },
                a({ children, href }) {
                  const target = resolveChatLink(href, message.attachments)
                  if (target.kind === 'external') {
                    return (
                      <a href={target.href} target="_blank" rel="noreferrer">
                        {children}
                      </a>
                    )
                  }
                  if (target.kind === 'anchor') return <a href={target.href}>{children}</a>
                  if (target.kind === 'attachment') {
                    const { attachment } = target
                    const isImage = attachment.mime_type.startsWith('image/')
                    return (
                      <a
                        href="#"
                        title={attachment.name}
                        onClick={(event) => {
                          event.preventDefault()
                          if (isImage) setPreviewAttachment(attachment)
                          else void downloadAttachment(attachment)
                        }}
                      >
                        {children}
                      </a>
                    )
                  }
                  // Local or in-app targets have nowhere to go; keep the text only.
                  return <span title={href}>{children}</span>
                },
              }}
            >
              {formattedContent}
            </ReactMarkdown>
          </div>
        </FoldableMessage>
      )}

      <AttachmentStrip attachments={message.attachments} onPreview={setPreviewAttachment} />
      {/* The reply's summary of what it wrote, once its work is done. */}
      {!message.streaming && <TurnChanges toolCalls={message.toolCalls} />}
      {previewDialog}
    </article>
  )
})

function groupDisplayActivities(activityItems: ActivityItem[], answer: string): DisplayActivity[] {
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

function WorkDuration({
  streaming,
  receivingText,
  startedAtMs,
  durationMs,
}: {
  streaming: boolean
  receivingText: boolean
  startedAtMs?: number
  durationMs?: number
}) {
  const [now, setNow] = useState(() => Date.now())
  useVisibleInterval(() => setNow(Date.now()), streaming && startedAtMs !== undefined ? 100 : null)
  const duration = streaming && startedAtMs !== undefined
    ? formatResponseDuration(Math.max(0, now - startedAtMs))
    : durationMs !== undefined ? formatResponseDuration(durationMs) : ''
  const activity = streaming ? (receivingText ? 'Writing' : 'Working') : 'Worked'
  const label = `${activity}${duration ? ` for ${duration}` : ''}`

  return (
    <div className="text-xs text-neutral-500" role="status" aria-live="off">
      {label}
    </div>
  )
}

function AttachmentStrip({
  attachments,
  compact = false,
  onPreview,
}: {
  attachments?: UploadedAttachment[]
  compact?: boolean
  onPreview: (attachment: UploadedAttachment) => void
}) {
  if (!attachments?.length) return null
  const images = attachments.filter(
    (attachment) => attachment.mime_type.startsWith('image/') && !hasTinyImageDimensions(attachment),
  )
  const files = attachments.filter((attachment) => !attachment.mime_type.startsWith('image/'))

  return (
    <div className={compact ? 'mt-2 space-y-2' : 'space-y-2'}>
      {images.length > 0 && (
        <div className="image-strip-scroll flex gap-2 overflow-x-auto pb-1">
          {images.map((attachment) => (
            <ImageAttachmentCard
              key={attachment.id}
              attachment={attachment}
              compact={compact}
              onPreview={onPreview}
            />
          ))}
        </div>
      )}
      {files.length > 0 && (
        <div className="flex flex-wrap gap-1.5">
          {files.map((attachment) => (
            <button
              type="button"
              key={attachment.id}
              onClick={() => void downloadAttachment(attachment)}
              className={`inline-flex max-w-[240px] items-center gap-1.5 rounded-lg px-2 py-1 text-[11px] transition-colors ${
                compact
                  ? 'bg-black/15 text-white/85 hover:bg-black/25'
                  : 'border border-white/[0.08] bg-white/[0.03] text-neutral-400 hover:border-white/[0.14] hover:text-neutral-200'
              }`}
              title={attachment.path}
            >
              <FileText size={12} className="shrink-0" />
              <span className="truncate">{attachment.name}</span>
              {!compact && <Download size={11} className="shrink-0 text-neutral-600" />}
            </button>
          ))}
        </div>
      )}
    </div>
  )
}

function hasTinyImageDimensions(attachment: UploadedAttachment): boolean {
  const width = attachment.width ?? 0
  const height = attachment.height ?? 0
  if (!width || !height) return false
  return width < MIN_IMAGE_PREVIEW_DIMENSION_PX || height < MIN_IMAGE_PREVIEW_DIMENSION_PX
}

function ImageAttachmentCard({
  attachment,
  compact,
  onPreview,
}: {
  attachment: UploadedAttachment
  compact: boolean
  onPreview: (attachment: UploadedAttachment) => void
}) {
  const [previewFailed, setPreviewFailed] = useState(false)
  const [tooSmall, setTooSmall] = useState(false)
  const [previewHref, setPreviewHref] = useState('')

  useEffect(() => {
    let active = true
    let objectUrl = ''
    void fetchAttachmentObjectUrl(attachment, true)
      .then((value) => {
        objectUrl = value
        if (active) setPreviewHref(value)
        else URL.revokeObjectURL(value)
      })
      .catch(() => {
        if (active) setPreviewFailed(true)
      })
    return () => {
      active = false
      if (objectUrl) URL.revokeObjectURL(objectUrl)
    }
  }, [attachment])

  if (tooSmall) return null

  return (
    <button
      type="button"
      onClick={() => onPreview(attachment)}
      className={`group block shrink-0 overflow-hidden rounded-xl border transition-colors ${
        compact
          ? 'w-36 border-white/15 bg-black/10 hover:bg-black/15'
          : 'w-44 border-white/[0.08] bg-white/[0.025] hover:border-white/[0.16] hover:bg-white/[0.04]'
      }`}
      title="Open image preview"
      aria-label={`Open image ${attachment.name}`}
    >
      <span
        className={`relative flex w-full items-center justify-center overflow-hidden bg-black/25 ${
          compact ? 'h-24' : 'h-32'
        }`}
      >
        {!previewFailed && previewHref ? (
          <img
            src={previewHref}
            alt={attachment.name}
            className="h-full w-full object-contain p-1"
            loading="lazy"
            onLoad={(event) => {
              const image = event.currentTarget
              if (
                image.naturalWidth > 0
                && image.naturalHeight > 0
                && (image.naturalWidth < MIN_IMAGE_PREVIEW_DIMENSION_PX
                  || image.naturalHeight < MIN_IMAGE_PREVIEW_DIMENSION_PX)
              ) {
                setTooSmall(true)
              }
            }}
            onError={() => setPreviewFailed(true)}
          />
        ) : previewFailed ? (
          <span className="flex h-full w-full flex-col items-center justify-center gap-2 px-4 text-center">
            <Image size={24} className={compact ? 'text-white/70' : 'text-neutral-500'} aria-hidden />
            <span className={compact ? 'text-[11px] text-white/80' : 'text-[11px] text-neutral-400'}>
              Preview unavailable
            </span>
          </span>
        ) : (
          <Loader2 size={20} className="animate-spin text-neutral-500" aria-label="Loading preview" />
        )}
      </span>
    </button>
  )
}

function ToolActivityGroup({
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
        className="flex w-full min-w-0 items-center gap-2 rounded-md py-1 text-left text-neutral-400 hover:text-neutral-200 focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent/30"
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

function callRanOnHost(toolCall: ToolCall): boolean {
  return Boolean(toolCall.onHost)
    || (toolCall.output !== undefined && runsOnHost(toolEnvironment(toolCall.output)))
}

function HostBadge() {
  return (
    <span className="status-pill shrink-0 border-amber-400/20 bg-amber-400/10 text-amber-200">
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
    return <XCircle className="shrink-0 text-red-300" size={13} aria-hidden />
  }
  if (status === 'finished') {
    return <Check className="shrink-0 text-emerald-300" size={13} aria-hidden />
  }
  return <Wrench className="shrink-0 text-neutral-500" size={13} aria-hidden />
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
              className={`min-w-0 overflow-hidden rounded-lg border ${isExpanded ? 'mb-2 border-white/[0.06] bg-black/15' : 'border-transparent'}`}
            >
              <button
                type="button"
                aria-expanded={isExpanded}
                onClick={() => setExpandedId(isExpanded ? null : key)}
                className="flex w-full min-w-0 items-center gap-2 px-2 py-1.5 text-left transition-colors hover:bg-white/[0.04] focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent/30"
                title={label}
              >
                {/^(?:exec|exec_)/.test(toolCall.tool)
                  ? <SquareTerminal size={13} className="shrink-0 text-neutral-500" aria-hidden />
                  : <Wrench size={13} className="shrink-0 text-neutral-500" aria-hidden />}
                <span className="min-w-0 flex-1 truncate font-mono text-xs text-neutral-400">{label}</span>
                {callRanOnHost(toolCall) && <HostBadge />}
                {outcome && !toolCall.pending ? <BrowserVerificationStatus outcome={outcome} /> : <ToolTabStatusIcon status={status} />}
                <span className="shrink-0 text-neutral-600" aria-hidden>
                  {isExpanded ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
                </span>
              </button>
              {isExpanded && (
                <div className="space-y-3 border-t border-white/[0.06] px-2.5 py-2.5">
                  {toolCall.previewOnly && loadingDetails && (
                    <p className="text-[11px] italic text-neutral-500">Loading full tool details...</p>
                  )}
                  {detailsError && (
                    <p className="text-[11px] text-amber-300">{detailsError}</p>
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
                    <p className="text-[11px] italic text-neutral-500">Running...</p>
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
      <pre className="mt-1 whitespace-pre-wrap break-words rounded-lg border border-white/[0.04] bg-black/20 p-3 font-mono text-xs leading-5 text-neutral-400">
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

function ApprovalCard({ notice }: { notice: ApprovalNotice }) {
  const [localStatus, setLocalStatus] = useState<'idle' | 'approving' | 'rejecting' | 'approved' | 'rejected'>('idle')
  const [error, setError] = useState('')
  const [previewReadyId, setPreviewReadyId] = useState('')
  const onPreviewReady = useCallback((ready: boolean) => {
    setPreviewReadyId(ready ? notice.ticket_id : '')
  }, [notice.ticket_id])
  const filePreview = useMemo(() => normalizeFileChangePreview(notice.file_preview), [notice.file_preview])

  const handleApprove = async () => {
    setLocalStatus('approving')
    setError('')
    try {
      await approveTicket(notice.ticket_id)
      setLocalStatus('approved')
    } catch {
      setLocalStatus('idle')
      setError('Could not approve. The request is still pending; try again.')
    }
  }

  const handleReject = async () => {
    setLocalStatus('rejecting')
    setError('')
    try {
      await rejectTicket(notice.ticket_id)
      setLocalStatus('rejected')
    } catch {
      setLocalStatus('idle')
      setError('Could not reject. The request is still pending; try again.')
    }
  }

  if (notice.type !== 'required' || localStatus === 'approved' || localStatus === 'rejected') {
    const denied = notice.decision === 'deny' || localStatus === 'rejected'
    const resolved = !denied && (localStatus === 'approved' || notice.type === 'resolved')
    const resumed = notice.type === 'resumed'
    const automatic = notice.resolved_by?.startsWith('auto_review')
    const Icon = denied ? XCircle : resolved ? CheckCircle2 : resumed ? Play : XCircle
    const label = denied ? (automatic ? 'Denied by Auto Review' : 'Rejected')
      : resolved ? (automatic ? 'Approved by Auto Review' : 'Approved') : resumed ? 'Executing' : 'Rejected'
    const tone = !denied && (resolved || resumed)
      ? 'border-emerald-400/20 bg-emerald-400/10 text-emerald-300'
      : 'border-red-400/20 bg-red-400/10 text-red-300'

    return (
      <div className={`flex items-start gap-2 rounded-xl border px-3 py-2 text-xs ${tone}`}>
        <Icon size={14} className="shrink-0" />
        <div className="min-w-0">
          <span className="font-medium">{label}</span>
          <p className="mt-1 text-neutral-400">{notice.action}</p>
          <ExecutionEnvironment environment={notice.execution_environment} />
          <ActionApprovalCard action={notice.action_descriptor} />
          {(denied || automatic) && notice.reason && <p className="mt-1 text-neutral-300">{notice.reason}</p>}
        </div>
      </div>
    )
  }

  return (
    <div className="rounded-xl border border-amber-400/25 bg-amber-400/10 p-3">
      <div className="mb-3 flex items-start gap-3">
        <AlertTriangle size={16} className="mt-0.5 shrink-0 text-amber-300" />
        <div className="min-w-0 flex-1">
          <p className="text-xs font-semibold text-amber-200">Approval required</p>
          <p className="mt-1 text-[11px] leading-relaxed text-neutral-200">{notice.action}</p>
          <ExecutionEnvironment environment={notice.execution_environment} />
          <ActionApprovalCard action={notice.action_descriptor} ticketId={notice.ticket_id} onPreviewReady={onPreviewReady} />
          {notice.reason && (
            <p className="mt-1 text-[10px] text-neutral-500">{notice.reason}</p>
          )}
        </div>
      </div>
      {filePreview && (
        <div className="mb-3 pl-7">
          <FileChangePreview preview={filePreview} />
        </div>
      )}
      {error && <p role="alert" className="mb-3 pl-7 text-xs text-red-300">{error}</p>}
      <div className="flex items-center gap-2 pl-7">
        <button
          type="button"
          onClick={handleApprove}
          disabled={localStatus !== 'idle' || (!!notice.action_descriptor?.preview_required && previewReadyId !== notice.ticket_id)}
          className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-500 px-3 py-1.5 text-xs font-medium text-white transition-colors hover:bg-emerald-400 disabled:opacity-50"
        >
          {localStatus === 'approving' ? <CircleDashed size={12} className="animate-spin" /> : <Check size={12} />}
          {localStatus === 'approving' ? 'Approving' : notice.action_descriptor ? 'Approve once' : 'Approve'}
        </button>
        <button
          type="button"
          onClick={handleReject}
          disabled={localStatus !== 'idle'}
          className="ghost-button rounded-lg px-3 py-1.5 text-xs font-medium disabled:opacity-50"
        >
          {localStatus === 'rejecting' ? <CircleDashed size={12} className="animate-spin" /> : <X size={12} />}
          {localStatus === 'rejecting' ? 'Rejecting' : 'Reject'}
        </button>
      </div>
    </div>
  )
}

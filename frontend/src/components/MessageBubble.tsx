import { isValidElement, memo, useCallback, useMemo, useState, type ReactNode } from 'react'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import mascotAlert from '../assets/mascots/alert.gif'
import mascotCurious from '../assets/mascots/curious.gif'
import mascotSuccess from '../assets/mascots/success.gif'
import mascotThinking from '../assets/mascots/thinking.gif'
import mascotAlertStill from '../assets/mascots/curious.png'
import mascotSuccessStill from '../assets/mascots/good.png'
import mascotThinkingStill from '../assets/mascots/thinking.png'
import type { ActivityItem, Message } from '../hooks/useChat'
import { useVisibleInterval } from '../hooks/useVisibleInterval'
import { downloadAttachment } from '../lib/api/files'
import type { UploadedAttachment } from '../lib/api/types'
import { chatMarkdownUrlTransform, resolveChatLink } from '../lib/chatLinks'
import { formatAgentResponse } from '../lib/formatAgentResponse'
import { DEFAULT_AGENT_NAME, resolveAgentName } from '../lib/identity'
import { FoldableMessage } from './FoldableMessage'
import { ImagePreviewDialog } from './ImagePreviewDialog'
import { TurnChanges } from './TurnChanges'
import { ApprovalCard } from './chat/MessageApprovalCard'
import { AttachmentStrip } from './chat/MessageAttachments'
import { CopyButton } from './chat/CopyButton'
import { groupDisplayActivities, ToolActivityGroup } from './chat/MessageToolActivity'

const FORMATTED_RESPONSE_CACHE_LIMIT = 300
const formattedResponseCache = new Map<string, string>()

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

function extractTextContent(node: ReactNode): string {
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(extractTextContent).join('')
  if (isValidElement<{ children?: ReactNode }>(node)) {
    return extractTextContent(node.props.children)
  }
  return ''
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
  const visibleContent = message.previewContent || message.content
  const hasBody = visibleContent.trim().length > 0
  const formattedContent = useMemo(
    () => (!isUser && hasBody ? cachedFormatAgentResponse({ ...message, content: visibleContent }) : ''),
    [hasBody, isUser, message, visibleContent],
  )

  if (isUser) {
    return (
      <div className="mb-2 flex justify-end animate-slide-up">
        <div className="max-w-[78%] rounded-2xl rounded-tr-md bg-accent px-3.5 py-2 text-sm leading-relaxed text-accent-on shadow-sm">
          <FoldableMessage content={message.content} eligible={foldLongContent}>
            <div className="whitespace-pre-wrap break-words">{message.content}</div>
          </FoldableMessage>
          <AttachmentStrip attachments={message.attachments} compact onPreview={setPreviewAttachment} />
          {message.steeringStatus && (
            <p className="mt-1 text-[10px] text-accent-on">
              {message.steeringStatus === 'applied' ? 'Applied to the running task' : 'Waiting for the next step'}
            </p>
          )}
        </div>
        {previewDialog}
      </div>
    )
  }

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
      <div className="flex items-center gap-2 border-b border-st-border pb-1.5">
        <picture className="h-7 w-7 shrink-0">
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
        ) : <span className="text-xs text-st-text-faint">{assistantLabel}</span>}
        {!message.streaming && hasBody && (
          <CopyButton text={visibleContent} label="Copy response" className="ml-auto" />
        )}
      </div>

      {displayActivities.map((item) => item.type === 'progress'
        ? <p key={item.id} className="text-sm leading-relaxed text-st-text-muted" role="status" aria-live="polite">{item.content}</p>
        : <ToolActivityGroup key={item.id} messageId={message.id} toolCalls={item.toolCalls} />)}

      {message.playbookRun && (
        <section className="rounded-lg border border-st-border bg-st-sunken px-3 py-2 text-xs" aria-label="Playbook replay status" role="status" aria-live="polite">
          <p className={message.playbookRun.status === 'error' ? 'text-st-danger' : message.playbookRun.status === 'needs_review' ? 'text-st-warn' : message.playbookRun.status === 'ok' ? 'text-st-ok' : 'text-st-text-muted'}>
            {message.playbookRun.status === 'running' ? `Running playbook${message.playbookRun.name ? `: ${message.playbookRun.name}` : ''}`
              : message.playbookRun.status === 'ok' ? `Playbook completed${message.playbookRun.name ? `: ${message.playbookRun.name}` : ''}`
                : message.playbookRun.status === 'cancelled' ? 'Playbook stopped for a new instruction'
                : message.playbookRun.status === 'needs_review' ? `Playbook needs review${message.playbookRun.name ? `: ${message.playbookRun.name}` : ''}${message.playbookRun.failedStep === undefined ? '' : ` at step ${message.playbookRun.failedStep + 1}`}`
                  : `Playbook stopped with an error${message.playbookRun.name ? `: ${message.playbookRun.name}` : ''}${message.playbookRun.failedStep === undefined ? '' : ` at step ${message.playbookRun.failedStep + 1}`}`}
          </p>
          {message.playbookRun.match === 'semantic' && <p className="mt-1 text-st-text-muted">Matched by meaning using the model.</p>}
          {message.playbookRun.healedSteps.length > 0 && (
            <p className="mt-1 text-st-text-muted">
              Repaired steps: {message.playbookRun.healedSteps.map(({ step, version }) => `${step + 1} (version ${version})`).join(', ')}
            </p>
          )}
        </section>
      )}

      {(runStatus === 'paused' || runStatus === 'error') && (
        <p className={runStatus === 'error' ? 'text-xs text-st-danger' : 'text-xs text-st-warn'}>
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
          <div className="agent-prose max-w-none text-sm leading-relaxed text-st-text">
            <ReactMarkdown
              remarkPlugins={[remarkGfm]}
              urlTransform={chatMarkdownUrlTransform}
              components={{
                pre({ children }) {
                  const codeText = extractTextContent(children).replace(/\n$/, '')
                  return (
                    <div className="group/code relative my-4">
                      <pre className="overflow-x-auto rounded-xl border border-st-border bg-st-sunken p-4 pr-14">
                        {children}
                      </pre>
                      {codeText && (
                        <CopyButton
                          text={codeText}
                          label="Copy code"
                          className="absolute right-2.5 top-2.5 border border-st-border bg-st-surface opacity-0 transition-opacity group-hover/code:opacity-100 group-focus-within/code:opacity-100 focus-visible:opacity-100"
                        />
                      )}
                    </div>
                  )
                },
                code({ className, children, ...props }) {
                  const isInline = !className
                  if (isInline) {
                    return (
                      <code
                        className="rounded-md border border-st-border bg-st-muted px-1.5 py-0.5 font-mono text-xs code-token"
                        {...props}
                      >
                        {children}
                      </code>
                    )
                  }

                  return (
                    <code className={`font-mono text-xs text-st-text ${className ?? ''}`} {...props}>
                      {children}
                    </code>
                  )
                },
                table({ children }) {
                  return (
                    <div className="my-4 overflow-x-auto rounded-xl border border-st-border bg-st-sunken">
                      <table className="min-w-full border-collapse text-left text-xs text-st-text">
                        {children}
                      </table>
                    </div>
                  )
                },
                th({ children }) {
                  return (
                    <th className="border-b border-st-border bg-st-muted px-3 py-2 font-semibold text-st-text">
                      {children}
                    </th>
                  )
                },
                td({ children }) {
                  return (
                    <td className="border-t border-st-border px-3 py-2 align-top">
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
    <div className="text-xs tabular-nums text-st-text-faint" role="status" aria-live="off">
      {label}
    </div>
  )
}

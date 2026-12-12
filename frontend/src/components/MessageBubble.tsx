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
import { isBrowserAction } from '../lib/browserActivity'
import { chatMarkdownUrlTransform, resolveChatLink } from '../lib/chatLinks'
import { formatAgentResponse } from '../lib/formatAgentResponse'
import { DEFAULT_AGENT_NAME, resolveAgentName } from '../lib/identity'
import { CompletedRunActions } from './CompilePlaybookAction'
import { FoldableMessage } from './FoldableMessage'
import { ImagePreviewDialog } from './ImagePreviewDialog'
import { PhantomLiveView } from './PhantomLiveView'
import { ApprovalCard } from './chat/MessageApprovalCard'
import { AttachmentStrip } from './chat/MessageAttachments'
import { CopyButton } from './chat/CopyButton'
import { ReplyActivity } from './chat/ReplyActivity'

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

function extractCodeLanguage(node: ReactNode): string {
  const candidates = Array.isArray(node) ? node : [node]
  for (const child of candidates) {
    if (isValidElement<{ className?: string }>(child) && typeof child.props.className === 'string') {
      const match = /language-([\w-]+)/.exec(child.props.className)
      if (match?.[1]) return match[1]
    }
  }
  return 'code'
}

function latestProgressActivity(activityItems: ActivityItem[] | undefined, answer: string): string {
  if (!activityItems?.length) return ''
  const trimmedAnswer = answer.trim()
  for (let index = activityItems.length - 1; index >= 0; index -= 1) {
    const item = activityItems[index]
    if (item.type !== 'progress') continue
    const content = item.content.trim()
    if (content && !trimmedAnswer.startsWith(content)) return content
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
      <div className="mb-5 mt-6 flex justify-end animate-slide-up first:mt-0">
        <div className="max-w-[78%] rounded-2xl rounded-tr-md bg-accent px-4 py-2.5 text-[14.5px] leading-[1.6] text-accent-on shadow-sm">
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
  const inputRequest = message.streaming ? message.inputRequest : undefined
  const mascotSrc = inputRequest ? mascotCurious : runStatus === 'streaming' ? mascotThinking
    : runStatus === 'complete' ? mascotSuccess
      : runStatus === 'error' ? mascotAlert : mascotCurious
  const mascotStillSrc = inputRequest ? mascotAlertStill : runStatus === 'streaming' ? mascotThinkingStill
    : runStatus === 'complete' ? mascotSuccessStill : mascotAlertStill
  const latestProgress = latestProgressActivity(message.activityItems, visibleContent)
  const waitingForApproval = message.approvals?.some(item => item.type === 'required')
  const browserActive = message.toolCalls?.length && isBrowserAction(message.toolCalls[message.toolCalls.length - 1].tool)

  return (
    <article className="chat-assistant-turn mb-7 space-y-3" aria-label={`${assistantLabel} response`}>
      <div className="flex items-center gap-2.5">
        <picture className="h-7 w-7 shrink-0">
          <source media="(prefers-reduced-motion: reduce)" srcSet={mascotStillSrc} />
          <img src={mascotSrc} alt={`${assistantLabel} mascot`} className="h-full w-full object-contain" draggable={false} />
        </picture>
        <span className="text-[13px] font-semibold tracking-[-0.01em] text-st-text">{assistantLabel}</span>
        {!inputRequest && (message.streaming || message.responseDurationMs !== undefined) && (
          <>
            <span className="text-st-border-strong" aria-hidden="true">·</span>
            <WorkDuration
              streaming={message.streaming === true}
              receivingText={Boolean(message.previewContent)}
              startedAtMs={message.responseStartedAtMs}
              durationMs={message.responseDurationMs}
            />
          </>
        )}
      </div>

      {inputRequest ? null : message.streaming ? (
        !hasBody && !browserActive && !waitingForApproval ? (
          <div className="flex items-center gap-2 text-[13px] text-st-text-muted" role="status" aria-live="polite">
            <span className="chat-working-dot" aria-hidden="true" />
            <span>{latestProgress || 'Thinking…'}</span>
          </div>
        ) : latestProgress ? (
          <p className="text-[13px] leading-relaxed text-st-text-muted" role="status" aria-live="polite">
            {latestProgress}
          </p>
        ) : null
      ) : (!hasBody && latestProgress) ? (
        <p className="text-[14.5px] leading-[1.6] text-st-text-muted">{latestProgress}</p>
      ) : null}

      {(runStatus === 'paused' || runStatus === 'error') && (
        <p className={runStatus === 'error' ? 'text-xs text-st-danger' : 'text-xs text-st-warn'}>
          {runStatus === 'error' ? 'Stopped with an error' : 'Paused'}
        </p>
      )}

      {hasBody && (
        <FoldableMessage content={visibleContent} eligible={foldLongContent && !message.streaming}>
          <div className="agent-prose max-w-none leading-relaxed text-st-text">
            <ReactMarkdown
              remarkPlugins={[remarkGfm]}
              urlTransform={chatMarkdownUrlTransform}
              components={{
                pre({ children }) {
                  const codeText = extractTextContent(children).replace(/\n$/, '')
                  const language = extractCodeLanguage(children)
                  return (
                    <div className="my-4 overflow-hidden rounded-xl border border-st-border bg-st-sunken">
                      <div className="flex items-center justify-between border-b border-st-border bg-st-muted/60 px-3.5 py-1.5">
                        <span className="font-mono text-[11px] text-st-text-faint">{language}</span>
                        {codeText && <CopyButton text={codeText} label="Copy code" />}
                      </div>
                      <pre className="overflow-x-auto p-4 text-[13px] leading-relaxed">
                        {children}
                      </pre>
                    </div>
                  )
                },
                code({ className, children, ...props }) {
                  return (
                    <code className={`font-mono ${className ?? ''}`} {...props}>
                      {children}
                    </code>
                  )
                },
                table({ children }) {
                  return (
                    <div
                      tabIndex={0}
                      role="region"
                      aria-label="Table"
                      className="my-4 overflow-x-auto rounded-xl border border-st-border bg-st-sunken focus:outline-none focus-visible:ring-2 focus-visible:ring-st-focus"
                    >
                      <table className="min-w-full border-collapse text-left text-xs text-st-text">
                        {children}
                      </table>
                    </div>
                  )
                },
                th({ children }) {
                  return (
                    <th className="border-b border-st-border bg-st-muted px-3.5 py-2.5 font-semibold text-st-text">
                      {children}
                    </th>
                  )
                },
                td({ children }) {
                  return (
                    <td className="border-t border-st-border px-3.5 py-2.5 align-top">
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
      <PhantomLiveView message={message} />
      <ReplyActivity message={message} />
      {inputRequest && (
        <div role="status" aria-label="Needs your input" className="space-y-1.5 border-l-2 border-accent pl-3">
          <p className="text-xs font-medium text-accent-light">Needs your input</p>
          <p className="whitespace-pre-wrap break-words text-[14.5px] leading-relaxed text-st-text">{inputRequest.question}</p>
          <p className="text-xs leading-relaxed text-st-text-muted">
            {inputRequest.kind === 'handoff'
              ? 'Complete this step in Chrome. Keep passwords and verification codes out of chat.'
              : 'Reply to continue'}
          </p>
        </div>
      )}
      {message.approvals && message.approvals.length > 0 && (
        <div className="space-y-2.5">
          {message.approvals.map((a, i) => (
            <ApprovalCard key={`${a.ticket_id}-${i}`} notice={a} />
          ))}
        </div>
      )}
      {!message.streaming && (hasBody || Boolean(message.toolCalls?.length)) && (
        <div className="chat-message-actions flex items-center pt-0.5">
          {hasBody && <CopyButton text={visibleContent} label="Copy response" />}
          <CompletedRunActions message={message} />
        </div>
      )}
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

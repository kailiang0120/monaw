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
import { openAttachment } from '../lib/api/files'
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

/** A progress note keeps its inline formatting, such as file names in code style, on one plain line of text. */
function ProgressText({ text }: { text: string }) {
  return (
    <ReactMarkdown allowedElements={['code', 'strong', 'em']} unwrapDisallowed>
      {text}
    </ReactMarkdown>
  )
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
  const [openProblem, setOpenProblem] = useState('')
  const openFile = (attachment: UploadedAttachment) => {
    setOpenProblem('')
    openAttachment(attachment).catch((error: unknown) => {
      setOpenProblem(`Could not open ${attachment.name}. ${error instanceof Error ? error.message : 'Try again.'}`)
    })
  }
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
      <div className="msg-user-row">
        <div className="msg-user-bubble">
          <FoldableMessage content={message.content} eligible={foldLongContent}>
            <div className="ui-pre-wrap ui-break-words">{message.content}</div>
          </FoldableMessage>
          <AttachmentStrip attachments={message.attachments} compact onPreview={setPreviewAttachment} />
          {message.steeringStatus && (
            <p className="ui-mt-1 ui-text-s" style={{ opacity: 0.9 }}>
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
  const waitingForApproval = message.streaming !== false && message.approvals?.some(item => item.type === 'required')
  const toolRunning = message.toolCalls?.some(call => call.pending)
  const browserActive = message.toolCalls?.length && isBrowserAction(message.toolCalls[message.toolCalls.length - 1].tool)

  return (
    <article className="chat-assistant-turn msg-assistant-turn ui-stack-3" aria-label={`${assistantLabel} response`}>
      <div className="msg-assistant-head" style={{ marginBottom: 0 }}>
        <picture className="msg-assistant-mascot">
          <source media="(prefers-reduced-motion: reduce)" srcSet={mascotStillSrc} />
          <img
            src={mascotSrc}
            alt={`${assistantLabel} mascot`}
            className="ui-w-full ui-h-full"
            style={{ objectFit: 'contain' }}
            draggable={false}
          />
        </picture>
        <span className="msg-assistant-name">{assistantLabel}</span>
        {!inputRequest && (message.streaming || message.responseDurationMs !== undefined) && (
          <>
            <span className="ui-ink-2" aria-hidden="true">·</span>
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
        !hasBody && !browserActive && !waitingForApproval && (latestProgress || !toolRunning) ? (
          <div className="ui-flex ui-center ui-gap-2 ui-text-s ui-ink-2" role="status" aria-live="polite">
            <span className="chat-working-dot" aria-hidden="true" />
            <span>{latestProgress ? <ProgressText text={latestProgress} /> : 'Thinking…'}</span>
          </div>
        ) : latestProgress ? (
          <p className="ui-text-s ui-ink-2" role="status" aria-live="polite">
            <ProgressText text={latestProgress} />
          </p>
        ) : null
      ) : (!hasBody && latestProgress) ? (
        <p className="ui-text-m ui-ink-2"><ProgressText text={latestProgress} /></p>
      ) : null}

      {message.notice && <p className="ui-text-s ui-warn-text" role="note">{message.notice}</p>}

      {(runStatus === 'paused' || runStatus === 'error') && (
        <p className={runStatus === 'error' ? 'ui-text-s ui-danger-text' : 'ui-text-s ui-warn-text'}>
          {runStatus === 'error' ? 'Stopped with an error' : 'Paused'}
        </p>
      )}

      {hasBody && (
        <FoldableMessage content={visibleContent} eligible={foldLongContent && !message.streaming}>
          <div className="agent-prose ui-full-measure ui-ink">
            <ReactMarkdown
              remarkPlugins={[remarkGfm]}
              urlTransform={chatMarkdownUrlTransform}
              components={{
                pre({ children }) {
                  const codeText = extractTextContent(children).replace(/\n$/, '')
                  const language = extractCodeLanguage(children)
                  return (
                    <div className="code-block-card">
                      <div className="code-block-head">
                        <span>{language}</span>
                        {codeText && <CopyButton text={codeText} label="Copy code" />}
                      </div>
                      <pre className="ui-overflow-x-auto ui-p-3 ui-text-s" style={{ margin: 0, border: 0, borderRadius: 0 }}>
                        {children}
                      </pre>
                    </div>
                  )
                },
                code({ className, children, ...props }) {
                  return (
                    <code className={className ? `ui-mono ${className}` : 'ui-mono'} {...props}>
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
                      className="ui-table-wrap ui-mt-3 ui-mb-3"
                    >
                      <table className="ui-table" style={{ margin: 0 }}>
                        {children}
                      </table>
                    </div>
                  )
                },
                th({ children }) {
                  return <th>{children}</th>
                },
                td({ children }) {
                  return <td>{children}</td>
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
                          else openFile(attachment)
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

      <AttachmentStrip attachments={message.attachments} onPreview={setPreviewAttachment} onOpen={openFile} />
      {openProblem && <p className="ui-text-s ui-danger-text" role="alert">{openProblem}</p>}
      <PhantomLiveView message={message} />
      <ReplyActivity message={message} />
      {inputRequest && (
        // The composer shows the question, next to where it is answered.
        <p className="ui-text-s ui-ink-2">
          {inputRequest.kind === 'handoff' ? 'Waiting for you to finish a step in Chrome' : 'Waiting for your reply'}
        </p>
      )}
      {message.approvals && message.approvals.length > 0 && (
        <div className="ui-stack-2">
          {message.approvals.map((a, i) => (
            <ApprovalCard key={`${a.ticket_id}-${i}`} notice={a} waiting={message.streaming !== false} />
          ))}
        </div>
      )}
      {!message.streaming && (hasBody || Boolean(message.toolCalls?.length)) && (
        <div className="chat-message-actions">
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
    <div className="msg-assistant-meta" role="status" aria-live="off">
      {label}
    </div>
  )
}

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from 'react'
import { ArrowDown, Loader2 } from 'lucide-react'
import { ChatWelcomeHero } from './ChatWelcome'
import { MessageBubble } from './MessageBubble'
import type { Message } from '../hooks/useChat'
import { DEFAULT_AGENT_NAME, resolveAgentName } from '../lib/identity'

const VIRTUALIZE_MESSAGE_THRESHOLD = 40
const VIRTUAL_OVERSCAN = 6
const VIRTUAL_VIEWPORT_FALLBACK_PX = 720
const MIN_ESTIMATED_MESSAGE_HEIGHT_PX = 88
const MAX_ESTIMATED_MESSAGE_HEIGHT_PX = 760

/** Keep the latest user turn expanded; older turns may fold long content. */
function latestTurnStart(messages: Message[]): number {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    if (messages[index].role === 'user') return index
  }
  return Math.max(0, messages.length - 1)
}

function estimateMessageHeight(message: Message): number {
  const contentLength = (message.previewContent || message.content).length
  const attachmentCount = message.attachments?.length ?? 0
  if (message.role === 'user') {
    return Math.min(
      MAX_ESTIMATED_MESSAGE_HEIGHT_PX,
      Math.max(MIN_ESTIMATED_MESSAGE_HEIGHT_PX, 76 + Math.ceil(contentLength / 90) * 20 + attachmentCount * 44),
    )
  }

  const toolCount = message.toolCalls?.length ?? 0
  const stepCount = message.stepProgress?.length ?? 0
  return Math.min(
    MAX_ESTIMATED_MESSAGE_HEIGHT_PX,
    Math.max(
      MIN_ESTIMATED_MESSAGE_HEIGHT_PX,
      132 + Math.ceil(contentLength / 90) * 22 + Math.min(toolCount, 4) * 46 + Math.min(stepCount, 4) * 28 + attachmentCount * 72,
    ),
  )
}

interface Props {
  messages: Message[]
  isLoadingHistory?: boolean
  isLoadingOlderHistory?: boolean
  hasMoreHistory?: boolean
  conversationId?: string | null
  agentName?: string
  onLoadOlderMessages?: () => void
  /** Shown in an empty chat in place of the idle line, e.g. the first-run guide. */
  emptyState?: ReactNode
  starterPrompts?: ReactNode
  afterMessages?: ReactNode
}

export function ChatWindow({
  messages,
  isLoadingHistory,
  isLoadingOlderHistory = false,
  hasMoreHistory = false,
  conversationId,
  agentName = DEFAULT_AGENT_NAME,
  onLoadOlderMessages,
  emptyState,
  starterPrompts,
  afterMessages,
}: Props) {
  const scrollContainerRef = useRef<HTMLDivElement>(null)
  const contentRef = useRef<HTMLDivElement>(null)
  const jumpButtonRef = useRef<HTMLButtonElement>(null)
  const scrollFrameRef = useRef<number | null>(null)
  const followLatestRef = useRef(true)
  const [showJumpToLatest, setShowJumpToLatest] = useState(false)
  const [transcriptViewport, setTranscriptViewport] = useState({
    scrollTop: 0,
    height: VIRTUAL_VIEWPORT_FALLBACK_PX,
  })
  const assistantLabel = resolveAgentName(agentName)
  const hasTranscript = messages.length > 0
  const latestMessage = messages[messages.length - 1]
  const latestMessageId = latestMessage?.id
  const pendingApproval = latestMessage?.streaming && latestMessage.approvals?.some((notice) => notice.type === 'required')
  const latestMessageStartsTurn = latestMessage?.role === 'assistant'
    && latestMessage.streaming === true
    && messages[messages.length - 2]?.role === 'user'
  const followLatest = useCallback(() => {
    const container = scrollContainerRef.current
    if (!container || !followLatestRef.current) return
    container.scrollTop = container.scrollHeight
  }, [])
  const scheduleFollowLatest = useCallback(() => {
    if (scrollFrameRef.current !== null) return
    scrollFrameRef.current = window.requestAnimationFrame(() => {
      scrollFrameRef.current = null
      followLatest()
    })
  }, [followLatest])
  const updateTranscriptViewport = useCallback((container: HTMLDivElement | null) => {
    if (!container) return
    const next = {
      scrollTop: container.scrollTop,
      height: container.clientHeight || VIRTUAL_VIEWPORT_FALLBACK_PX,
    }
    setTranscriptViewport((current) => (
      Math.abs(current.scrollTop - next.scrollTop) < 1 && Math.abs(current.height - next.height) < 1
        ? current
        : next
    ))
  }, [])
  const hideJumpToLatest = useCallback((container: HTMLDivElement | null = scrollContainerRef.current) => {
    if (jumpButtonRef.current && document.activeElement === jumpButtonRef.current) {
      container?.focus({ preventScroll: true })
    }
    setShowJumpToLatest(false)
  }, [])
  const handleTranscriptScroll = useCallback((container: HTMLDivElement) => {
    const distanceToBottom = container.scrollHeight - container.clientHeight - container.scrollTop
    const isNearBottom = distanceToBottom <= 80
    followLatestRef.current = isNearBottom
    if (isNearBottom) hideJumpToLatest(container)
    else setShowJumpToLatest(true)
    updateTranscriptViewport(container)
  }, [hideJumpToLatest, updateTranscriptViewport])

  const jumpToLatest = useCallback(() => {
    const container = scrollContainerRef.current
    if (!container) return
    followLatestRef.current = true
    hideJumpToLatest(container)
    const prefersReducedMotion = typeof window.matchMedia === 'function'
      && window.matchMedia('(prefers-reduced-motion: reduce)').matches
    if (!prefersReducedMotion && typeof container.scrollTo === 'function') {
      container.scrollTo({ top: container.scrollHeight, behavior: 'smooth' })
    } else {
      container.scrollTop = container.scrollHeight
    }
    container.focus({ preventScroll: true })
  }, [hideJumpToLatest])

  useLayoutEffect(() => {
    // The empty and loading views have neither ref. Observe both nodes when
    // the transcript actually mounts, including the first turn of a new chat.
    if (!hasTranscript) return
    const container = scrollContainerRef.current
    const content = contentRef.current
    if (!container || !content) return
    updateTranscriptViewport(container)
    if (typeof ResizeObserver === 'undefined') return

    const resizeObserver = new ResizeObserver(() => {
      // An approval can grow the current message without changing its ID.
      // The composer wrapping to another row can also shrink the viewport.
      if (followLatestRef.current) {
        updateTranscriptViewport(container)
        scheduleFollowLatest()
      } else {
        handleTranscriptScroll(container)
      }
    })
    resizeObserver.observe(container)
    resizeObserver.observe(content)
    return () => resizeObserver.disconnect()
  }, [hasTranscript, handleTranscriptScroll, scheduleFollowLatest, updateTranscriptViewport])

  useEffect(() => {
    if (latestMessageStartsTurn) {
      followLatestRef.current = true
      hideJumpToLatest()
    }
    scheduleFollowLatest()
  }, [hideJumpToLatest, latestMessageId, latestMessageStartsTurn, scheduleFollowLatest])

  useEffect(() => {
    followLatestRef.current = true
    hideJumpToLatest()
    scheduleFollowLatest()
  }, [conversationId, hideJumpToLatest, scheduleFollowLatest])

  useEffect(() => {
    if (messages.length === 0) hideJumpToLatest()
  }, [hideJumpToLatest, messages.length])

  useEffect(() => {
    return () => {
      if (scrollFrameRef.current !== null) {
        window.cancelAnimationFrame(scrollFrameRef.current)
        scrollFrameRef.current = null
      }
    }
  }, [])


  return (
    <section className="chat-surface relative flex min-h-0 flex-1 flex-col">
      {/* The title lives in the app bar; this only fades the transcript under it. */}
      <div className="chat-title-fade pointer-events-none absolute inset-x-0 top-0 z-20 h-8" aria-hidden="true" />

      {isLoadingHistory && messages.length === 0 ? (
        <div className="flex flex-1 select-none flex-col items-center justify-center gap-3 text-st-text-faint">
          <Loader2 size={24} className="animate-spin text-st-text-faint" />
          <p className="text-sm font-medium">Loading conversation</p>
        </div>
      ) : messages.length === 0 ? (
        <div className="flex min-h-0 flex-1 select-none flex-col overflow-y-auto px-5 py-4 sm:px-6">
          {/* Auto margins centre the content but keep its top reachable when the guide overflows. */}
          <div className="my-auto">
            <ChatWelcomeHero
              assistantLabel={assistantLabel}
              emptyState={emptyState}
              starterPrompts={starterPrompts}
            />
          </div>
        </div>
      ) : (
        <div
          ref={scrollContainerRef}
          tabIndex={-1}
          aria-label="Chat transcript"
          onClickCapture={(event) => {
            // Keep the reading position when the user opens or closes older content.
            if (event.target instanceof Element && event.target.closest('summary')) {
              followLatestRef.current = false
            }
          }}
          onScroll={(event) => handleTranscriptScroll(event.currentTarget)}
          className="flex-1 overflow-y-auto scroll-pb-20 px-5 pb-16 pt-8 focus:outline-none sm:px-6"
        >
          <div ref={contentRef} className="mx-auto max-w-3xl">
            {hasMoreHistory && (
              <div className="mb-5 flex justify-center">
                <button
                  type="button"
                  onClick={onLoadOlderMessages}
                  disabled={isLoadingOlderHistory}
                  className="inline-flex items-center gap-2 rounded-lg border border-st-border bg-st-surface px-3.5 py-1.5 text-xs font-medium text-st-text-muted transition-colors hover:bg-st-hover hover:text-st-text disabled:cursor-not-allowed disabled:opacity-60"
                >
                  {isLoadingOlderHistory && <Loader2 size={13} className="animate-spin" />}
                  {isLoadingOlderHistory ? 'Loading earlier' : 'Load earlier messages'}
                </button>
              </div>
            )}
            <MessageList
              agentName={assistantLabel}
              messages={messages}
              scrollContainerRef={scrollContainerRef}
              viewport={transcriptViewport}
            />
            {afterMessages}
          </div>
        </div>
      )}

      {messages.length > 0 && showJumpToLatest && (
        <div className="pointer-events-none absolute inset-x-0 bottom-3 z-20 flex justify-center">
          <button
            ref={jumpButtonRef}
            type="button"
            onClick={jumpToLatest}
            className="pointer-events-auto inline-flex items-center gap-1.5 rounded-lg border border-st-border-strong bg-st-surface/95 px-3.5 py-1.5 text-xs font-medium text-st-text shadow-md backdrop-blur-md transition-colors hover:bg-st-hover focus:outline-none focus-visible:ring-2 focus-visible:ring-st-focus"
          >
            <ArrowDown size={13} aria-hidden="true" />
            {pendingApproval ? 'Review pending approval'
              : latestMessage?.streaming && latestMessage.inputRequest ? 'View question' : 'Jump to latest'}
          </button>
        </div>
      )}

    </section>
  )
}

function MessageList({
  messages,
  agentName,
  scrollContainerRef,
  viewport,
}: {
  messages: Message[]
  agentName: string
  scrollContainerRef: RefObject<HTMLDivElement>
  viewport: { scrollTop: number; height: number }
}) {
  const currentTurnStart = latestTurnStart(messages)
  if (messages.length < VIRTUALIZE_MESSAGE_THRESHOLD) {
    return (
      <>
        {messages.map((msg, index) => (
          <MessageBubble key={msg.id} message={msg} agentName={agentName} foldLongContent={index < currentTurnStart} />
        ))}
      </>
    )
  }

  return (
    <VirtualizedMessageList
      agentName={agentName}
      messages={messages}
      scrollContainerRef={scrollContainerRef}
      viewport={viewport}
    />
  )
}

function VirtualizedMessageList({
  messages,
  agentName,
  scrollContainerRef,
  viewport,
}: {
  messages: Message[]
  agentName: string
  scrollContainerRef: RefObject<HTMLDivElement>
  viewport: { scrollTop: number; height: number }
}) {
  const currentTurnStart = latestTurnStart(messages)
  const heightByIdRef = useRef<Map<string, number>>(new Map())
  const previousLayoutRef = useRef<{ firstId?: string; lastId?: string; totalHeight: number } | null>(null)
  const [heightRevision, setHeightRevision] = useState(0)

  useEffect(() => {
    const visibleIds = new Set(messages.map((message) => message.id))
    let removed = false
    for (const id of heightByIdRef.current.keys()) {
      if (!visibleIds.has(id)) {
        heightByIdRef.current.delete(id)
        removed = true
      }
    }
    if (removed) setHeightRevision((value) => value + 1)
  }, [messages])

  const onHeightChange = useCallback((id: string, height: number) => {
    if (!Number.isFinite(height) || height <= 0) return
    const previous = heightByIdRef.current.get(id)
    if (previous !== undefined && Math.abs(previous - height) < 1) return
    heightByIdRef.current.set(id, height)
    setHeightRevision((value) => value + 1)
  }, [])

  const layout = useMemo(() => {
    const offsets: number[] = [0]
    for (const message of messages) {
      const measuredHeight = heightByIdRef.current.get(message.id)
      offsets.push(offsets[offsets.length - 1] + (measuredHeight ?? estimateMessageHeight(message)))
    }

    const totalHeight = offsets[offsets.length - 1] ?? 0
    const viewportTop = Math.max(0, Math.min(viewport.scrollTop, Math.max(0, totalHeight - viewport.height)))
    const viewportBottom = viewportTop + Math.max(viewport.height, VIRTUAL_VIEWPORT_FALLBACK_PX)
    let start = 0
    while (start < messages.length && offsets[start + 1] < viewportTop) {
      start += 1
    }
    start = Math.max(0, start - VIRTUAL_OVERSCAN)

    let end = start
    while (end < messages.length && offsets[end] <= viewportBottom) {
      end += 1
    }
    end = Math.min(messages.length, end + VIRTUAL_OVERSCAN)

    const topPadding = offsets[start] ?? 0
    const bottomPadding = Math.max(0, totalHeight - (offsets[end] ?? totalHeight))
    return {
      bottomPadding,
      end,
      start,
      topPadding,
      totalHeight,
      visibleMessages: messages.slice(start, end),
    }
  }, [heightRevision, messages, viewport])

  useLayoutEffect(() => {
    const firstId = messages[0]?.id
    const lastId = messages[messages.length - 1]?.id
    const previous = previousLayoutRef.current
    if (
      previous
      && firstId !== previous.firstId
      && lastId === previous.lastId
      && scrollContainerRef.current
    ) {
      const heightDelta = layout.totalHeight - previous.totalHeight
      if (heightDelta > 0) {
        scrollContainerRef.current.scrollTop += heightDelta
      }
    }
    previousLayoutRef.current = { firstId, lastId, totalHeight: layout.totalHeight }
  }, [layout.totalHeight, messages, scrollContainerRef])

  return (
    <div aria-label="Conversation messages">
      {layout.topPadding > 0 && <div aria-hidden style={{ height: layout.topPadding }} />}
      {layout.visibleMessages.map((message, index) => (
        <MeasuredMessageRow
          key={message.id}
          agentName={agentName}
          message={message}
          foldLongContent={layout.start + index < currentTurnStart}
          onHeightChange={onHeightChange}
        />
      ))}
      {layout.bottomPadding > 0 && <div aria-hidden style={{ height: layout.bottomPadding }} />}
    </div>
  )
}

function MeasuredMessageRow({
  message,
  agentName,
  foldLongContent,
  onHeightChange,
}: {
  message: Message
  agentName: string
  foldLongContent: boolean
  onHeightChange: (id: string, height: number) => void
}) {
  const rowRef = useRef<HTMLDivElement>(null)

  useLayoutEffect(() => {
    const node = rowRef.current
    if (!node) return

    let frame = 0
    const measure = () => {
      frame = 0
      onHeightChange(message.id, node.getBoundingClientRect().height)
    }
    const scheduleMeasure = () => {
      if (frame) return
      frame = window.requestAnimationFrame(measure)
    }

    scheduleMeasure()
    if (typeof ResizeObserver === 'undefined') {
      return () => {
        if (frame) window.cancelAnimationFrame(frame)
      }
    }

    const observer = new ResizeObserver(scheduleMeasure)
    observer.observe(node)
    return () => {
      if (frame) window.cancelAnimationFrame(frame)
      observer.disconnect()
    }
  }, [message.id, onHeightChange])

  return (
    <div ref={rowRef} className="flow-root">
      <MessageBubble message={message} agentName={agentName} foldLongContent={foldLongContent} />
    </div>
  )
}

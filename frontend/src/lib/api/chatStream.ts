import { apiFetch, BASE, decodeApiError, JSON_HEADERS } from './client'
import type {
  AccessGrantRequiredEvent,
  ApprovalEvent,
  PlanEvent,
  StepEvent,
  UploadedAttachment,
  TurnStartedEvent,
  SteeringAppliedEvent,
} from './types'

const DEBUG_ENDPOINT = String(import.meta.env.VITE_DEBUG_INGEST_URL || '').trim()
const DEBUG_SESSION_ID = DEBUG_ENDPOINT
  ? String(import.meta.env.VITE_DEBUG_SESSION_ID || '').trim()
    || (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID().slice(0, 8)
      : `debug-${Date.now().toString(36)}`)
  : ''
const DEBUG_HEADERS = {
  'Content-Type': 'application/json',
  ...(DEBUG_SESSION_ID ? { 'X-Debug-Session-Id': DEBUG_SESSION_ID } : {}),
}

/** Set only by the run that registered a live browser capture. */
export interface BrowserPreview {
  page_id: string
  origin: string
}

export interface UserInputRequest {
  request_id: string
  question: string
  kind: 'answer' | 'handoff'
}

interface ChatStreamHandlers {
  onResponsePreview?: (data: { content: string; reset?: boolean }) => void
  onTurnStarted?: (data: TurnStartedEvent) => void
  onSteeringApplied?: (data: SteeringAppliedEvent) => void
  onUserInputRequired?: (data: UserInputRequest) => void
  onToken: (token: string) => void
  onToolStart: (data: { tool: string; input: unknown; call_id?: string }) => void
  onToolEnd: (data: { output: string; call_id?: string; status?: string; browser_preview?: BrowserPreview }) => void
  onDone: (data: DoneEvent) => void
  onError: (msg: string, data?: StreamErrorEvent) => void
  onApprovalRequired?: (data: ApprovalEvent) => void
  onApprovalResolved?: (data: ApprovalEvent) => void
  onExecutionResumed?: (data: ApprovalEvent) => void
  onAccessGrantRequired?: (data: AccessGrantRequiredEvent) => void
  onToolResumed?: (data: { tool: string; output: string }) => void
  onPing?: () => void
  onHeartbeat?: () => void
  onActivity?: () => void
  onThinking?: (content: string) => void
  /** `notice` marks a limit on the whole reply rather than a passing step. */
  onProgress?: (content: string, notice?: boolean) => void
  onPlan?: (plan: PlanEvent) => void
  onStepStart?: (data: StepEvent) => void
  onStepComplete?: (data: StepEvent) => void
  onObservation?: (data: StepEvent) => void
  onRetry?: (data: StepEvent) => void
  onPlaybookEvent?: (event: PlaybookStreamEvent) => void
}

export type PlaybookStreamEvent =
  | { type: 'start'; playbook_id: string; name: string; match?: 'selected' | 'exact' | 'semantic' }
  | { type: 'healed'; playbook_id: string; step: number; version: number }
  | { type: 'complete'; playbook_id: string; status: 'ok' | 'error' | 'needs_review' | 'cancelled'; failed_step?: number; healed_steps: Array<{ step: number; version: number }> }

interface DoneEvent {
  conversation_id?: string
  summary?: string
  status?: 'complete' | 'paused' | 'error'
  incomplete?: boolean
  reason_code?: string
  attachments?: UploadedAttachment[]
  response_duration_ms?: number | null
}

interface StreamErrorEvent {
  code?: string
  message?: string
}

interface ChatStreamState {
  evtCounts: Record<string, number>
  sawDone: boolean
  sawTerminal: boolean
}

function sendDebugEvent(
  message: string,
  hypothesisId: string,
  data: Record<string, unknown>
) {
  if (!DEBUG_ENDPOINT) return
  fetch(DEBUG_ENDPOINT, {
    method: 'POST',
    headers: DEBUG_HEADERS,
    body: JSON.stringify({
      sessionId: DEBUG_SESSION_ID || undefined,
      hypothesisId,
      location: 'lib/api/chatStream',
      message,
      data,
      timestamp: Date.now(),
    }),
  }).catch(() => {})
}

function bumpEvt(state: ChatStreamState, key: string) {
  state.evtCounts[key] = (state.evtCounts[key] ?? 0) + 1
}

function dispatchSseEvent(
  eventType: string,
  raw: string,
  state: ChatStreamState,
  handlers: ChatStreamHandlers
) {
  try {
    const json = JSON.parse(raw)
    if (eventType === 'turn_started') {
      handlers.onTurnStarted?.(json)
    } else if (eventType === 'steering_applied') {
      handlers.onSteeringApplied?.(json)
    } else if (eventType === 'user_input_required'
      && typeof json.request_id === 'string' && json.request_id.trim() && json.request_id.length <= 64
      && typeof json.question === 'string' && json.question.trim()
      && (json.kind === 'answer' || json.kind === 'handoff')) {
      handlers.onUserInputRequired?.({ request_id: json.request_id, question: json.question.trim(), kind: json.kind })
    } else if (eventType === 'token') {
      bumpEvt(state, 'token')
      handlers.onToken(json.content)
    } else if (eventType === 'response_preview') {
      handlers.onResponsePreview?.(json)
    } else if (eventType === 'tool_start') {
      bumpEvt(state, 'tool_start')
      handlers.onToolStart(json)
    } else if (eventType === 'tool_end') {
      bumpEvt(state, 'tool_end')
      handlers.onToolEnd(json)
    } else if (eventType === 'done') {
      bumpEvt(state, 'done')
      state.sawDone = true
      state.sawTerminal = true
      handlers.onDone(json)
    } else if (eventType === 'error') {
      bumpEvt(state, 'error')
      state.sawTerminal = true
      handlers.onError(json.message, json)
    } else if (eventType === 'approval_required') {
      bumpEvt(state, 'approval_required')
      handlers.onApprovalRequired?.(json)
    } else if (eventType === 'approval_resolved') {
      bumpEvt(state, 'approval_resolved')
      handlers.onApprovalResolved?.(json)
    } else if (eventType === 'execution_resumed') {
      bumpEvt(state, 'execution_resumed')
      handlers.onExecutionResumed?.(json)
    } else if (eventType === 'thinking') {
      bumpEvt(state, 'thinking')
      handlers.onThinking?.(json.content)
    } else if (eventType === 'progress') {
      bumpEvt(state, 'progress')
      handlers.onProgress?.(json.content, json.notice === true)
    } else if (eventType === 'plan') {
      bumpEvt(state, 'plan')
      handlers.onPlan?.(json)
    } else if (eventType === 'step_start') {
      bumpEvt(state, 'step_start')
      handlers.onStepStart?.(json)
    } else if (eventType === 'step_complete') {
      bumpEvt(state, 'step_complete')
      handlers.onStepComplete?.(json)
    } else if (eventType === 'observation') {
      bumpEvt(state, 'observation')
      handlers.onObservation?.(json)
    } else if (eventType === 'retry') {
      bumpEvt(state, 'retry')
      handlers.onRetry?.(json)
    } else if (eventType === 'playbook_start' && typeof json.playbook_id === 'string' && typeof json.name === 'string') {
      bumpEvt(state, 'playbook_start')
      handlers.onPlaybookEvent?.({ type: 'start', playbook_id: json.playbook_id, name: json.name,
        ...(['selected', 'exact', 'semantic'].includes(json.match) ? { match: json.match } : {}) })
    } else if (eventType === 'playbook_healed' && typeof json.playbook_id === 'string'
      && Number.isInteger(json.step) && Number.isInteger(json.version)) {
      bumpEvt(state, 'playbook_healed')
      handlers.onPlaybookEvent?.({ type: 'healed', playbook_id: json.playbook_id, step: json.step, version: json.version })
    } else if (eventType === 'playbook_complete' && typeof json.playbook_id === 'string'
      && ['ok', 'error', 'needs_review', 'cancelled'].includes(json.status) && Array.isArray(json.healed_steps)) {
      const healedSteps = json.healed_steps.filter((item: unknown): item is { step: number; version: number } =>
        !!item && typeof item === 'object' && Number.isInteger((item as { step?: unknown }).step)
        && Number.isInteger((item as { version?: unknown }).version))
      bumpEvt(state, 'playbook_complete')
      handlers.onPlaybookEvent?.({
        type: 'complete', playbook_id: json.playbook_id, status: json.status,
        ...(Number.isInteger(json.failed_step) ? { failed_step: json.failed_step } : {}), healed_steps: healedSteps,
      })
    } else if (eventType === 'access_grant_required') {
      bumpEvt(state, 'access_grant_required')
      handlers.onAccessGrantRequired?.(json)
    } else if (eventType === 'tool_resumed') {
      bumpEvt(state, 'tool_resumed')
      handlers.onToolResumed?.(json)
    } else if (eventType === 'ping') {
      handlers.onPing?.()
    } else if (eventType === 'heartbeat') {
      bumpEvt(state, 'heartbeat')
      handlers.onHeartbeat?.()
    }
  } catch {
    bumpEvt(state, 'json_parse_error')
    sendDebugEvent('json_parse_error', 'H4', {
      eventType,
      rawTail: raw.slice(-200),
    })
  }
}

function processSseFrame(
  frame: string,
  state: ChatStreamState,
  handlers: ChatStreamHandlers
) {
  if (!frame.trim()) return

  let eventType = ''
  const dataLines: string[] = []

  for (const rawLine of frame.split('\n')) {
    const line = rawLine.replace(/\r$/, '')
    if (line.startsWith('event: ')) {
      eventType = line.slice(7).trim()
    } else if (line.startsWith('data: ')) {
      dataLines.push(line.slice(6))
    }
  }

  if (dataLines.length === 0) return
  dispatchSseEvent(eventType, dataLines.join('\n'), state, handlers)
}

function processSseBuffer(
  buffer: string,
  flush: boolean,
  state: ChatStreamState,
  handlers: ChatStreamHandlers
) {
  let remaining = buffer.replace(/\r\n/g, '\n')

  while (true) {
    const frameEnd = remaining.indexOf('\n\n')
    if (frameEnd === -1) break
    const frame = remaining.slice(0, frameEnd)
    remaining = remaining.slice(frameEnd + 2)
    processSseFrame(frame, state, handlers)
  }

  if (flush && remaining.trim()) {
    processSseFrame(remaining, state, handlers)
    return ''
  }

  return remaining
}

export function chatStream(
  message: string,
  conversationId: string | null,
  attachments: UploadedAttachment[],
  onToken: (token: string) => void,
  onToolStart: (data: { tool: string; input: unknown; call_id?: string }) => void,
  onToolEnd: ChatStreamHandlers['onToolEnd'],
  onDone: (data: DoneEvent) => void,
  onError: (msg: string, data?: StreamErrorEvent) => void,
  onApprovalRequired?: (data: ApprovalEvent) => void,
  onApprovalResolved?: (data: ApprovalEvent) => void,
  onExecutionResumed?: (data: ApprovalEvent) => void,
  onThinking?: (content: string) => void,
  onProgress?: (content: string, notice?: boolean) => void,
  onPlan?: (plan: PlanEvent) => void,
  onStepStart?: (data: StepEvent) => void,
  onStepComplete?: (data: StepEvent) => void,
  onObservation?: (data: StepEvent) => void,
  onRetry?: (data: StepEvent) => void,
  onAccessGrantRequired?: (data: AccessGrantRequiredEvent) => void,
  onToolResumed?: (data: { tool: string; output: string }) => void,
  onPing?: () => void,
  onHeartbeat?: () => void,
  onActivity?: () => void,
  onTurnStarted?: (data: TurnStartedEvent) => void,
  onSteeringApplied?: (data: SteeringAppliedEvent) => void,
  workspaceDir?: string,
  runId?: string,
  // Follow this already-running turn (replayed from its start) instead of starting one.
  followRunId?: string,
  onResponsePreview?: (data: { content: string; reset?: boolean }) => void,
  playbook?: { id: string; parameters?: Record<string, unknown> },
  onPlaybookEvent?: (event: PlaybookStreamEvent) => void,
  onUserInputRequired?: (data: UserInputRequest) => void,
): () => void {
  const controller = new AbortController()

  ;(async () => {
    const state: ChatStreamState = {
      evtCounts: {},
      sawDone: false,
      sawTerminal: false,
    }

    const handlers: ChatStreamHandlers = {
      onResponsePreview,
      onTurnStarted,
      onSteeringApplied,
      onUserInputRequired,
      onToken,
      onToolStart,
      onToolEnd,
      onDone,
      onError,
      onApprovalRequired,
      onApprovalResolved,
      onExecutionResumed,
      onAccessGrantRequired,
      onToolResumed,
      onPing,
      onHeartbeat,
      onActivity,
      onThinking,
      onProgress,
      onPlan,
      onStepStart,
      onStepComplete,
      onObservation,
      onRetry,
      onPlaybookEvent,
    }

    try {
      const res = followRunId
        ? await apiFetch(`${BASE}/api/chat/runs/${encodeURIComponent(followRunId)}/events`, { signal: controller.signal })
        : await apiFetch(`${BASE}/api/chat`, {
          method: 'POST',
          headers: JSON_HEADERS,
          body: JSON.stringify({
            message, conversation_id: conversationId, run_id: runId, attachments, workspace_dir: workspaceDir,
            ...(playbook ? { playbook_id: playbook.id, playbook_parameters: playbook.parameters ?? {} } : {}),
          }),
          signal: controller.signal,
        })
      if (controller.signal.aborted) return

      sendDebugEvent('fetch_response', 'H2', {
        ok: res.ok,
        status: res.status,
        hasBody: !!res.body,
      })

      if (!res.ok) {
        const error = await decodeApiError(res, 'Request failed')
        onError(error.message, { code: error.code, message: error.message })
        return
      }

      if (!res.body) {
        onError('Response stream is unavailable')
        return
      }

      const reader = res.body.getReader()
      const decoder = new TextDecoder()
      let buffer = ''

      while (true) {
        const { done, value } = await reader.read()
        if (controller.signal.aborted) {
          await reader.cancel()
          break
        }
        if (done) {
          buffer += decoder.decode()
          buffer = processSseBuffer(buffer, true, state, handlers)
          sendDebugEvent('final_buffer_flushed', 'H3', {
            bufferLenAfterFlush: buffer.length,
            sawDone: state.sawDone,
            sawTerminal: state.sawTerminal,
            evtCounts: state.evtCounts,
          })

          if (!state.sawTerminal) {
            bumpEvt(state, 'stream_interrupted')
            sendDebugEvent('stream_closed_without_terminal_event', 'H3', {
              conversationId,
              evtCounts: state.evtCounts,
            })
            state.sawTerminal = true
            const message = 'The connection ended before the response finished. Please try again.'
            handlers.onError(message, { code: 'stream_interrupted', message })
          }
          break
        }

        if (value && value.length > 0) {
          handlers.onActivity?.()
        }
        buffer += decoder.decode(value, { stream: true })
        buffer = processSseBuffer(buffer, false, state, handlers)
      }
    } catch (err: any) {
      sendDebugEvent('catch', 'H2', {
        name: err?.name,
        errMsg: String(err?.message ?? err).slice(0, 200),
      })
      if (!controller.signal.aborted && err.name !== 'AbortError') onError(err.message ?? 'Stream error')
    }
  })()

  return () => controller.abort()
}

/** Named callbacks for small chat surfaces; shares the desktop stream protocol. */
export function startChatStream(request: {
  message: string; conversationId: string | null; attachments: UploadedAttachment[]; runId: string
}, handlers: ChatStreamHandlers): () => void {
  return chatStream(request.message, request.conversationId, request.attachments,
    handlers.onToken, handlers.onToolStart, handlers.onToolEnd, handlers.onDone, handlers.onError,
    handlers.onApprovalRequired, handlers.onApprovalResolved, handlers.onExecutionResumed,
    handlers.onThinking, handlers.onProgress, handlers.onPlan, handlers.onStepStart,
    handlers.onStepComplete, handlers.onObservation, handlers.onRetry, handlers.onAccessGrantRequired,
    handlers.onToolResumed, handlers.onPing, handlers.onHeartbeat, handlers.onActivity,
    handlers.onTurnStarted, handlers.onSteeringApplied, undefined, request.runId, undefined,
    handlers.onResponsePreview, undefined, handlers.onPlaybookEvent, handlers.onUserInputRequired)
}
